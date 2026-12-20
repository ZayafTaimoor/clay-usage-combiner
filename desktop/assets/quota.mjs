// GPT/Codex quota handling. Clay never buys credits or changes billing: "credits available" means
// the gateway can still route the model to one of the signed-in accounts. When none can, Clay says so
// and moves the turn to the fallback Claude model.
import fs from 'node:fs/promises';

export const FALLBACK = 'claude-opus-5-5';
export const EFFORT = {claude:['low', 'medium', 'high', 'xhigh', 'max'], gpt:['minimal', 'low', 'medium', 'high', 'xhigh']};
const EXHAUSTED = /usage_limit_reached|usage limit has been reached|insufficient_quota|exceeded your current quota|credit[_ ]balance|out of credits|quota[_ ]exceeded|cooling down/i;

export const isGpt = model => typeof model === 'string' && !/^claude-/.test(model) && model !== 'sonnet' && model !== 'opus';

// Seconds from "retry after 1h21m24s", "resets in 3m", or a Retry-After header value.
export function retrySeconds(text, header) {
  if (header && /^\d+$/.test(String(header).trim())) return Number(header);
  const m = /(?:retry after|resets? in|try again in)\s*((?:\d+\s*[dhms]\s*)+)/i.exec(String(text || ''));
  if (!m) return undefined;
  let total = 0;
  for (const [, n, unit] of m[1].matchAll(/(\d+)\s*([dhms])/gi)) total += Number(n) * {d:86400, h:3600, m:60, s:1}[unit.toLowerCase()];
  return total || undefined;
}

export function classify(text, header, now = Date.now()) {
  if (typeof text !== 'string' || !EXHAUSTED.test(text)) return null;
  const seconds = retrySeconds(text, header);
  return {resetsAt: seconds ? now + seconds * 1000 : undefined};
}

export function notice(model, resetsAt, switched = true) {
  const when = resetsAt ? ` (resets around ${new Date(resetsAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})})` : '';
  return `⚠ GPT usage limit exhausted for ${model}${when}, and no GPT credits are available on your signed-in accounts. ` +
    (switched ? 'Clay switched this chat to Claude Opus 5.5.' : 'Send your next message to continue on Claude Opus 5.5.');
}

// Validated reasoning level for a model, or undefined.
export function effortFor(model, level) {
  return (isGpt(model) ? EFFORT.gpt : EFFORT.claude).includes(level) ? level : undefined;
}

// Keeps limited models in memory and in quota.json so the picker survives reloads.
export function createQuota({file, now = Date.now, fetch: get = globalThis.fetch, base, key} = {}) {
  const limited = new Map();
  let loaded;
  const load = () => loaded ||= (file ? fs.readFile(file, 'utf8') : Promise.reject()).then(text => {
    for (const [model, until] of Object.entries(JSON.parse(text))) if (typeof until === 'number') limited.set(model, until);
  }).catch(() => {});
  const save = () => file ? fs.writeFile(file, JSON.stringify(Object.fromEntries(limited))).catch(() => {}) : undefined;
  function list() {
    for (const [model, until] of limited) if (until <= now()) limited.delete(model);
    return Object.fromEntries(limited);
  }
  async function record(model, resetsAt) {
    await load();
    limited.set(model, resetsAt || now() + 15 * 60 * 1000);
    await save();
  }
  async function clear(model) {
    await load();
    if (limited.delete(model)) await save();
  }
  // Free check: the gateway's token counter answers 429 for models whose every credential is exhausted.
  async function probe(model) {
    if (!isGpt(model) || !base) return null;
    try {
      const response = await get(base + '/v1/messages/count_tokens', {method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
        headers:{'x-api-key':key, 'anthropic-version':'2023-06-01', 'content-type':'application/json'},
        body:JSON.stringify({model, messages:[{role:'user', content:'.'}]})});
      if (response.ok) { await clear(model); return null; }
      if (![402, 403, 429].includes(response.status)) return null;
      const hit = classify(await response.text(), response.headers.get('retry-after'), now());
      if (hit) await record(model, hit.resetsAt);
      return hit;
    } catch { return null; }
  }
  return {list:async () => (await load(), list()), record, clear, probe};
}

// Wraps a chat writer. With `hold`, a quota error that arrives before any real output is kept back so
// the turn can be retried on the fallback model; after output or tool use, everything passes through.
// `announce(sessionId)` returns a message shown once, ahead of the first event of the run.
export function watch(inner, {hold = true, announce} = {}) {
  const state = {hit:null, started:false, sessionId:null};
  const writer = {
    ...inner,
    send(event) {
      if (event?.kind === 'session_created' && event.newSessionId) state.sessionId = event.newSessionId;
      // Only provider errors count: an error event, or the CLI's "API Error: 429 …" assistant text.
      const text = event?.kind === 'error' ? event.content
        : event?.kind === 'text' && /^\s*API Error/i.test(event.content || '') ? event.content : undefined;
      const found = typeof text === 'string' ? classify(text) : null;
      const hit = found && !state.started ? found : null;
      if (found && state.started) state.late = found;
      if (hit) { state.hit = hit; if (hold) return; }
      if (hold && state.hit && !state.started && ['complete', 'stream_end', 'status'].includes(event?.kind)) return;
      if (announce && event?.sessionId && event.kind !== 'session_created') {
        const message = announce(event.sessionId);
        announce = undefined;
        inner.send.call(this, message);
      }
      if (!hit && ['text', 'tool_use', 'stream_delta', 'thinking', 'permission_request'].includes(event?.kind)) state.started = true;
      return inner.send.call(this, event);
    }
  };
  return {writer, state};
}
