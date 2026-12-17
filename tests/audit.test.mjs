import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  highlightCode,
  looksLikeDiff,
  renderDiffLines,
  renderMarkdown,
} from '../.test-build/renderer/format.js';
import { Store } from '../.test-build/main/store.js';
import { writeCheckpointPatch } from '../.test-build/main/acp/manager.js';

test('highlightCode escapes markup and wraps keywords/strings', () => {
  const payload = 'const x = "<' + 'script>alert(1)</' + 'script>"; // note';
  const html = highlightCode(payload);
  assert.ok(!html.includes('<' + 'script>'), 'raw script tag must be escaped');
  assert.ok(html.includes('tok-k'));
  assert.ok(html.includes('tok-s'));
  assert.ok(html.includes('tok-c'));
});

test('looksLikeDiff and renderDiffLines classify lines', () => {
  const diff = 'src/a.ts\n- old line\n+ new line\n@@ -1 +1 @@';
  assert.equal(looksLikeDiff(diff), true);
  assert.equal(looksLikeDiff('just some prose\nmore prose'), false);
  const html = renderDiffLines(diff);
  assert.match(html, /diff-add/);
  assert.match(html, /diff-del/);
  assert.match(html, /diff-hunk/);
});

test('markdown renders task lists and copyable code blocks', () => {
  const html = renderMarkdown(
    '- [x] done\n- [ ] todo\n\n```ts\nconst a = 1;\n```',
  );
  assert.match(html, /type="checkbox" disabled checked/);
  assert.match(html, /code-copy/);
  assert.match(html, /tok-k/);
});

test('store: search, fork, truncate, scoped permission rules, settings defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ac-store-'));
  try {
    const store = new Store(dir);
    assert.equal(store.settings.density, 'comfortable');
    assert.equal(store.settings.notifications, true);
    const project = store.createProject('fake', dir);
    const chat = store.createChat(project.id, 'First');
    store.updateChat(chat.id, (c) => {
      c.transcript.push({
        id: 'u1',
        kind: 'user',
        text: 'please find the needle',
        at: 1,
      });
      c.transcript.push({
        id: 'a1',
        kind: 'agent',
        text: 'the needle is here',
        at: 2,
      });
    });
    const hits = store.searchChats('needle');
    assert.equal(hits.length, 2);
    assert.equal(hits[0].chatId, chat.id);
    const fork = store.forkChat(chat.id);
    assert.notEqual(fork.id, chat.id);
    assert.equal(fork.acpSessionId, undefined);
    assert.equal(fork.transcript.length, 2);
    store.truncateChatFrom(chat.id, 'a1');
    assert.equal(store.findChat(chat.id).transcript.length, 1);
    store.updateSettings({
      permissionRules: [
        {
          id: 'r1',
          agentId: 'fake',
          kind: 'execute',
          titleIncludes: 'npm test',
        },
      ],
    });
    assert.equal(
      store.permissionAllowedByRule({
        agentId: 'fake',
        kind: 'execute',
        title: 'Run npm test now',
      }),
      true,
    );
    assert.equal(
      store.permissionAllowedByRule({
        agentId: 'fake',
        kind: 'edit',
        title: 'npm test',
      }),
      false,
    );
    store.setChatFlags(chat.id, { pinned: true });
    assert.equal(store.findChat(chat.id).pinned, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writeCheckpointPatch returns null outside a git repo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ac-ckpt-'));
  try {
    assert.equal(await writeCheckpointPatch(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
