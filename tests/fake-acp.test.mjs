import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { AgentManager } from '../.test-build/main/acp/manager.js';
import { Store } from '../.test-build/main/store.js';

const here = dirname(fileURLToPath(import.meta.url));
const fakeAgentPath = join(here, 'fixtures', 'fake-acp-agent.mjs');

test('full ACP loop: open chat, send prompt, stream reply, persist transcript', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ac-fake-'));
  const projectDir = mkdtempSync(join(tmpdir(), 'ac-proj-'));
  const store = new Store(dir);
  const events = [];
  const agent = {
    id: 'fake',
    name: 'Fake ACP',
    vendor: 'Test',
    description: 'fake',
    glyph: 'FA',
    color: '#888888',
    command: process.execPath,
    args: [fakeAgentPath],
    source: 'custom',
    detected: true,
    executablePath: process.execPath,
    lastCheckedAt: Date.now(),
  };
  const manager = new AgentManager(
    store,
    (event) => events.push(event),
    () => [agent],
    () => undefined,
  );
  try {
    const project = store.createProject('fake', projectDir);
    const chat = store.createChat(project.id, 'Fake chat');
    await manager.sendPrompt(chat.id, 'hello fake agent');
    const saved = store.findChat(chat.id);
    const kinds = saved.transcript.map((item) => item.kind);
    assert.ok(kinds.includes('user'));
    const reply = saved.transcript.find((item) => item.kind === 'agent');
    assert.ok(reply, 'expected a persisted agent reply');
    assert.match(reply.text, /hello from the fake agent/);
    assert.ok(events.some((e) => e.type === 'item'));
    assert.ok(events.some((e) => e.type === 'status' && e.status === 'ready'));
    manager.shutdown();
  } finally {
    manager.shutdown();
    rmSync(dir, { recursive: true, force: true });
    rmSync(projectDir, { recursive: true, force: true });
  }
});
