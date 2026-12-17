// Minimal ACP agent over stdio used by the integration test.
// Speaks newline-delimited JSON-RPC: answers initialize/session/new and,
// on session/prompt, streams one agent message then completes the turn.
import { createInterface } from 'node:readline';

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const notify = (method, params) => send({ jsonrpc: '2.0', method, params });

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.method === undefined) return; // response to our requests: ignore
  const { id, method, params } = msg;
  const reply = (result) => {
    if (id !== undefined && id !== null) send({ jsonrpc: '2.0', id, result });
  };
  if (method === 'initialize') {
    reply({
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { text: true, image: false },
        sessionCapabilities: { resume: true, list: true },
      },
      agentInfo: { name: 'Fake ACP', version: '0.0.1' },
    });
  } else if (
    method === 'session/new' ||
    method === 'session/load' ||
    method === 'session/resume'
  ) {
    reply({ sessionId: 'fake-session-1' });
  } else if (method === 'session/list') {
    reply({ sessions: [] });
  } else if (method === 'session/prompt') {
    const sessionId = params?.sessionId ?? 'fake-session-1';
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'fake-msg-1',
        content: { type: 'text', text: 'hello from the fake agent' },
      },
    });
    reply({ stopReason: 'end_turn' });
  } else if (method === 'session/cancel') {
    reply({});
  } else {
    reply({});
  }
});
