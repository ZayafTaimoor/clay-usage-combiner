// Composer controls added by Clay: per-chat Bypass, provider-specific effort, GPT quota status,
// and a small live progress panel for the running prompt.
const LEVELS = {
  claude: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max']],
  gpt: [['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high']],
};
const DEFAULT = { claude: 'high', gpt: 'medium' };
const NOTICE = /^⚠ GPT usage limit exhausted/;

export const isGpt = id => typeof id === 'string' && !id.startsWith('claude-') && id !== 'sonnet' && id !== 'opus';
export const family = id => (isGpt(id) ? 'gpt' : 'claude');
export const reasoning = id => (isGpt(id) ? /^(gpt-|codex-|o\d)/i.test(id) : /^claude-/.test(id));

// Short label for a tool call: "Edit · desktop.mjs", "Bash · npm test".
export function toolLabel(name, input = {}) {
  const target = input.file_path || input.notebook_path || input.path || input.pattern || input.url || input.description || input.command || input.query || '';
  const short = String(target).split(/[\\/]/).filter(Boolean).pop() || '';
  const text = (name || 'Tool') + (short ? ' · ' + short : '');
  return text.length > 60 ? text.slice(0, 59) + '…' : text;
}

// Pure progress state used by the panel and the tests.
export function progressState() {
  const s = { running: false, started: 0, ended: 0, todos: [], steps: [], current: '', session: null };
  return {
    s,
    start(now, session) { Object.assign(s, { running: true, started: now, ended: 0, todos: [], steps: [], current: 'Thinking…', session }); },
    event(e, now) {
      if (!s.running || !e || (s.session && e.sessionId && e.sessionId !== s.session)) return false;
      if (e.kind === 'session_created' && e.newSessionId) { s.session = e.newSessionId; return false; }
      if (e.kind === 'tool_use') {
        if (e.toolName === 'TodoWrite' && Array.isArray(e.toolInput?.todos)) s.todos = e.toolInput.todos.slice(0, 50);
        if (s.current && s.current !== 'Thinking…' && s.current !== 'Writing reply…') s.steps.push(s.current);
        s.current = e.toolName === 'TodoWrite' ? 'Updating plan' : toolLabel(e.toolName, e.toolInput);
        return true;
      }
      if (e.kind === 'thinking') { s.current = 'Thinking…'; return true; }
      if (e.kind === 'stream_delta' || (e.kind === 'text' && e.role === 'assistant')) { s.current = 'Writing reply…'; return true; }
      if (e.kind === 'complete' || e.kind === 'error') { s.running = false; s.ended = now; s.current = e.kind === 'error' ? 'Stopped with an error' : 'Done'; return true; }
      return false;
    },
    lines(now) {
      const secs = Math.max(0, Math.round(((s.running ? now : s.ended) - s.started) / 1000));
      const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      const out = [(s.running ? 'Working' : s.current) + ' · ' + time];
      const total = s.todos.length;
      if (total) {
        const done = s.todos.filter(t => t.status === 'completed').length;
        const active = s.todos.find(t => t.status === 'in_progress');
        out.push(`Chunk ${Math.min(done + (active ? 1 : 0), total) || done}/${total}` + (active ? ': ' + (active.activeForm || active.content) : done === total ? ': all done' : ''));
      } else if (s.steps.length) out.push(`Step ${s.steps.length + (s.running ? 1 : 0)}`);
      if (s.running) out.push('Now: ' + s.current);
      const recent = total ? s.todos.filter(t => t.status === 'completed').map(t => t.content) : s.steps;
      for (const item of recent.slice(-2).reverse()) out.push('✓ ' + item);
      return out.slice(0, 5).map(line => (line.length > 70 ? line.slice(0, 69) + '…' : line));
    },
  };
}

export function installControls(headers, state = {}) {
  const current = () => localStorage.getItem('claude-model') || window.clayModels?.DEFAULT;
  const chatKey = () => /^\/session\/([\w-]+)/.exec(location.pathname)?.[1] || 'new';
  const bypass = new Map(); // memory only: off for every new chat and after a restart
  let limited = {}, fallback = 'claude-opus-5-5', path = location.pathname;

  const effortKey = id => 'clay-effort:' + id;
  const levelOf = id => {
    const saved = localStorage.getItem(effortKey(id));
    return LEVELS[family(id)].some(([v]) => v === saved) ? saved : null;
  };

  window.clayChatOptions = () => {
    const id = current();
    const options = { bypass: bypass.get(chatKey()) === true };
    const level = reasoning(id) && levelOf(id);
    if (level) options.effort = level;
    return options;
  };

  const style = document.createElement('style');
  style.textContent = `
    #clay-controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:flex-start;max-width:56rem;margin:0 auto 6px;font:12px/1.2 system-ui,sans-serif}
    #clay-controls button,#clay-controls label{border:1px solid rgba(127,127,127,.35);border-radius:999px;padding:4px 10px;background:rgba(127,127,127,.08);color:inherit;display:inline-flex;gap:6px;align-items:center}
    #clay-controls button{cursor:pointer}
    #clay-controls .cc-bypass[aria-pressed=true]{background:#b42318;border-color:#b42318;color:#fff;font-weight:600}
    #clay-controls input[type=range]{width:110px;accent-color:var(--cc-accent,#d97757)}
    #clay-controls label[data-family=gpt]{--cc-accent:#10a37f}
    #clay-controls .cc-quota{border:1px solid #b54708;color:#b54708;border-radius:999px;padding:4px 10px}
    .dark #clay-controls .cc-quota{color:#fdb022;border-color:#fdb022}
    #clay-bypass-badge{position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:60;background:#b42318;color:#fff;padding:4px 12px;border-radius:999px;font:600 12px system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25)}
    #clay-progress{position:fixed;right:16px;bottom:150px;z-index:45;width:280px;padding:10px 12px;border-radius:12px;border:1px solid rgba(127,127,127,.3);background:hsl(var(--background,0 0% 100%)/.96);color:inherit;font:12px/1.45 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.18);transition:opacity .4s,transform .4s}
    #clay-progress[hidden]{display:block;opacity:0;transform:translateY(8px);pointer-events:none}
    #clay-progress div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #clay-progress div:first-child{font-weight:600}
    #clay-progress .bar{height:3px;border-radius:2px;background:rgba(127,127,127,.2);margin:4px 0 6px;overflow:hidden}
    #clay-progress .bar i{display:block;height:100%;background:#d97757;transition:width .4s}
    @media (max-width:900px){#clay-progress{display:none}}
    @media (prefers-reduced-motion:reduce){#clay-progress,#clay-progress .bar i{transition:none}}`;
  document.head.append(style);

  const root = document.createElement('div');
  root.id = 'clay-controls';
  root.innerHTML = `<button type="button" class="cc-bypass" aria-pressed="false"></button>
    <label class="cc-effort"><span>Effort</span><input type="range" min="0" max="4" step="1"><output></output></label>
    <span class="cc-quota" role="status" hidden></span>`;
  const toggle = root.querySelector('.cc-bypass');
  const effort = root.querySelector('.cc-effort');
  const slider = effort.querySelector('input');
  const output = effort.querySelector('output');
  const quotaBadge = root.querySelector('.cc-quota');
  const badge = document.createElement('div');
  badge.id = 'clay-bypass-badge';
  badge.textContent = '⚠ Bypass on — tools run without asking';
  badge.hidden = true;
  document.body.append(badge);

  function render() {
    const id = current();
    const on = bypass.get(chatKey()) === true;
    toggle.setAttribute('aria-pressed', String(on));
    toggle.textContent = on ? '⚠ Bypass on' : 'Ask before tools';
    toggle.title = on ? 'Tools run without asking in this chat. Click to ask again.' : 'Allow all tool actions in this chat without asking';
    badge.hidden = !on;
    const fam = family(id);
    effort.hidden = !reasoning(id);
    effort.dataset.family = fam;
    effort.title = fam === 'gpt' ? 'Reasoning effort for GPT / Codex' : 'Thinking effort for Claude';
    const levels = LEVELS[fam];
    const value = levelOf(id) || DEFAULT[fam];
    slider.value = String(Math.max(0, levels.findIndex(([v]) => v === value)));
    output.textContent = levels[slider.value][1];
    const until = limited[id];
    quotaBadge.hidden = !until;
    if (until) quotaBadge.textContent = `GPT limit reached · resets ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${fallback.replace(/^claude-opus-(\d+)-(\d+)$/, 'Opus $1.$2')} answers instead`;
  }

  toggle.onclick = () => {
    const key = chatKey();
    if (bypass.get(key)) bypass.delete(key);
    else if (confirm('Turn on Bypass for this chat?\n\nEvery tool action (editing files, running commands) will run without asking until you turn it off or start a new chat.')) bypass.set(key, true);
    render();
  };
  slider.oninput = () => {
    const id = current();
    localStorage.setItem(effortKey(id), LEVELS[family(id)][slider.value][0]);
    render();
  };

  async function refreshQuota() {
    try {
      const response = await fetch('/api/quota', { headers, signal: AbortSignal.timeout(8000) });
      if (!response.ok) return;
      ({ limited, fallback } = await response.json());
      window.clayLimited = limited;
      window.dispatchEvent(new Event('clay-quota'));
      render();
    } catch {}
  }

  // Progress panel
  const progress = progressState();
  const panel = document.createElement('div');
  panel.id = 'clay-progress';
  panel.setAttribute('role', 'status');
  panel.setAttribute('aria-live', 'polite');
  panel.hidden = true;
  document.body.append(panel);
  let tick, hide;
  function paint() {
    const lines = progress.lines(Date.now());
    const total = progress.s.todos.length;
    const done = progress.s.todos.filter(t => t.status === 'completed').length;
    panel.replaceChildren();
    lines.forEach((line, i) => {
      const row = document.createElement('div');
      row.textContent = line;
      panel.append(row);
      if (i === 0 && total) {
        const bar = document.createElement('div');
        bar.className = 'bar';
        const fill = document.createElement('i');
        fill.style.width = Math.round((done / total) * 100) + '%';
        bar.append(fill);
        panel.append(bar);
      }
    });
  }
  window.addEventListener('clay-send', e => {
    progress.start(Date.now(), e.detail?.options?.sessionId || e.detail?.sessionId || null);
    clearTimeout(hide); clearInterval(tick);
    panel.hidden = false;
    paint();
    tick = setInterval(paint, 1000);
  });
  window.addEventListener('clay-ws', e => {
    const event = e.detail;
    if (event?.kind === 'session_created' && event.newSessionId && bypass.get('new')) {
      bypass.delete('new');
      bypass.set(event.newSessionId, true);
    }
    if (event?.kind === 'text' && NOTICE.test(event.content || '') && /switched this chat/.test(event.content)) {
      window.claySetModel?.(fallback);
      refreshQuota();
    }
    if (progress.event(event, Date.now())) {
      paint();
      if (!progress.s.running) {
        clearInterval(tick);
        hide = setTimeout(() => { panel.hidden = true; }, 6000);
        refreshQuota();
      }
    }
  });

  function mount() {
    if (location.pathname !== path) {
      if (location.pathname === '/') bypass.delete('new'); // every new chat starts with Bypass off
      path = location.pathname;
      render();
    }
    const box = document.querySelector('.clay-composer');
    if (!box) return root.remove();
    if (root.parentElement !== box) {
      render();
      const picker = box.querySelector('#clay-model-switch');
      picker ? picker.after(root) : box.prepend(root);
    }
  }
  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('storage', e => { if (e.key === 'claude-model') render(); });
  window.addEventListener('focus', refreshQuota);
  setInterval(refreshQuota, 30000);
  refreshQuota();
  mount();
  return { render, refreshQuota, bypass };
}
