import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { FALLBACK, classify, createQuota, effortFor, isGpt, notice, retrySeconds, watch } from './assets/quota.mjs';
import { progressState, toolLabel } from './assets/controls.js';

const GATEWAY = 'All credentials for model gpt-6.3-astra are cooling down via provider codex (last error: usage_limit_reached: The usage limit has been reached) (retry after 1h21m24s)';

test('classifies exhausted GPT usage and parses the reset time', () => {
  assert.equal(retrySeconds(GATEWAY), 4884);
  assert.equal(retrySeconds('x', '90'), 90);
  assert.equal(retrySeconds('resets in 3m'), 180);
  assert.deepEqual(classify(GATEWAY, null, 1000), { resetsAt: 1000 + 4884000 });
  assert.ok(classify('API Error: 429 {"error":{"type":"insufficient_quota"}}'));
  assert.equal(classify('rate limited, slow down'), null);
  assert.equal(classify(undefined), null);
  assert.ok(isGpt('gpt-6.3-astra') && isGpt('codex-auto-review') && !isGpt('claude-opus-5-5'));
  assert.match(notice('gpt-6.3-astra', Date.now() + 60000), /usage limit exhausted.*no GPT credits.*switched this chat to Claude Opus 5\.5/);
  assert.equal(FALLBACK, 'claude-opus-5-5');
});

test('effort levels follow each provider', () => {
  assert.equal(effortFor('claude-opus-5-5', 'max'), 'max');
  assert.equal(effortFor('claude-opus-5-5', 'minimal'), undefined);
  assert.equal(effortFor('gpt-6.3-astra', 'minimal'), 'minimal');
  assert.equal(effortFor('gpt-6.3-astra', 'max'), undefined);
  assert.equal(effortFor('gpt-6.3-astra', '"; rm'), undefined);
});

test('free probe records limited models and clears them when credits return', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clay-quota-'));
  let status = 429, calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return { ok: status === 200, status, headers: new Headers({ 'retry-after': '600' }), text: async () => JSON.stringify({ error: { message: GATEWAY } }) };
  };
  let now = 1_000_000;
  const quota = createQuota({ file: path.join(dir, 'quota.json'), base: 'http://gw', key: 'k', fetch, now: () => now });
  assert.equal(await quota.probe('claude-opus-5-5'), null, 'Claude models are never probed');
  assert.equal(calls.length, 0);
  const hit = await quota.probe('gpt-6.3-astra');
  assert.equal(hit.resetsAt, now + 600000);
  assert.equal(calls[0].url, 'http://gw/v1/messages/count_tokens');
  assert.deepEqual(await quota.list(), { 'gpt-6.3-astra': now + 600000 });
  const reloaded = createQuota({ file: path.join(dir, 'quota.json'), now: () => now });
  assert.deepEqual(await reloaded.list(), { 'gpt-6.3-astra': now + 600000 });
  status = 200;
  assert.equal(await quota.probe('gpt-6.3-astra'), null);
  assert.deepEqual(await quota.list(), {});
  status = 500;
  assert.equal(await quota.probe('gpt-6.3-astra'), null, 'other failures are not quota');
  now += 1;
  await quota.record('gpt-6.2-sol', now + 10);
  now += 20;
  assert.deepEqual(await quota.list(), {}, 'expired entries clear themselves');
  await fs.rm(dir, { recursive: true, force: true });
});

function sink() {
  const sent = [];
  return { sent, writer: { ws: {}, send(event) { sent.push(event); } } };
}

test('quota error before any output is held for the Opus retry', () => {
  const { sent, writer } = sink();
  const w = watch(writer, { hold: true });
  w.writer.send({ kind: 'session_created', newSessionId: 's1', sessionId: 's1' });
  w.writer.send({ kind: 'text', role: 'assistant', content: 'API Error: 429 ' + GATEWAY, sessionId: 's1' });
  w.writer.send({ kind: 'complete', sessionId: 's1' });
  assert.deepEqual(sent.map(e => e.kind), ['session_created']);
  assert.ok(w.state.hit && !w.state.started);
  assert.equal(w.state.sessionId, 's1');
});

test('quota error after tool use passes through and is never retried', () => {
  const { sent, writer } = sink();
  const w = watch(writer, { hold: true });
  w.writer.send({ kind: 'tool_use', toolName: 'Edit', sessionId: 's1' });
  w.writer.send({ kind: 'error', content: GATEWAY, sessionId: 's1' });
  w.writer.send({ kind: 'complete', sessionId: 's1' });
  assert.deepEqual(sent.map(e => e.kind), ['tool_use', 'error', 'complete']);
  assert.equal(w.state.hit, null);
  assert.ok(w.state.late && w.state.started);
});

test('assistant prose about quotas is not mistaken for a provider error', () => {
  const { sent, writer } = sink();
  const w = watch(writer, { hold: true });
  w.writer.send({ kind: 'text', role: 'assistant', content: 'Your service exceeded your current quota yesterday.', sessionId: 's1' });
  assert.equal(sent.length, 1);
  assert.equal(w.state.hit, null);
});

test('the switch notice is shown once, ahead of the first event', () => {
  const { sent, writer } = sink();
  const w = watch(writer, { hold: false, announce: sid => ({ kind: 'text', role: 'assistant', content: 'notice', sessionId: sid }) });
  w.writer.send({ kind: 'stream_delta', content: 'Hi', sessionId: 's1' });
  w.writer.send({ kind: 'stream_delta', content: '!', sessionId: 's1' });
  assert.deepEqual(sent.map(e => e.content), ['notice', 'Hi', '!']);
});

test('progress panel shows chunks, the current action and recent steps in at most five lines', () => {
  const p = progressState();
  p.start(0, 's1');
  p.event({ kind: 'tool_use', toolName: 'TodoWrite', sessionId: 's1', toolInput: { todos: [
    { content: 'Read code', activeForm: 'Reading code', status: 'completed' },
    { content: 'Write quota', activeForm: 'Writing quota', status: 'in_progress' },
    { content: 'Test', activeForm: 'Testing', status: 'pending' }] } }, 1000);
  p.event({ kind: 'tool_use', toolName: 'Edit', toolInput: { file_path: 'C:\\x\\desktop.mjs' }, sessionId: 's1' }, 2000);
  assert.equal(p.event({ kind: 'tool_use', toolName: 'Bash', sessionId: 'other' }, 2500), false, 'other chats are ignored');
  const lines = p.lines(65000);
  assert.deepEqual(lines, ['Working · 1:05', 'Chunk 2/3: Writing quota', 'Now: Edit · desktop.mjs', '✓ Read code']);
  p.event({ kind: 'complete', sessionId: 's1' }, 70000);
  assert.equal(p.lines(99999)[0], 'Done · 1:10');
  assert.ok(p.lines(0).length <= 5);
  assert.equal(toolLabel('Bash', { command: 'npm test' }), 'Bash · npm test');
});
