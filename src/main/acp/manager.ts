import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_PROMPT,
} from '../../shared/limits';
import type {
  AgentSessionList,
  AttachmentRef,
  AvailableCommand,
  ChatEvent,
  ChatRecord,
  ChatStatus,
  ConfigOption,
  DetectedAgent,
  PlanEntry,
  PromptAttachmentInput,
  PromptContentBlock,
  SessionUsage,
  ToolItem,
  TranscriptItem,
} from '../../shared/types';
import { Store } from '../store';
import {
  AcpConnection,
  type AcpSessionResult,
  type PermissionResponse,
} from './connection';

type Dict = Record<string, unknown>;

interface AgentConnectionEntry {
  agent: DetectedAgent;
  connection: AcpConnection;
  chats: Set<string>;
  idleTimer?: NodeJS.Timeout;
}

interface ChatRuntime {
  chatId: string;
  agentId: string;
  sessionId: string;
  connection: AcpConnection;
  status: ChatStatus;
  replaying: boolean;
  suppressReplay: boolean;
  streaming: {
    agent?: string;
    thought?: string;
    user?: string;
  };
  permissions: Map<string, (response: PermissionResponse) => void>;
}

export interface OpenChatOutcome {
  chat: ChatRecord;
  resumed: boolean;
  replayed: boolean;
}

function runGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      args,
      { cwd, timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        resolvePromise(error ? '' : String(stdout ?? ''));
      },
    );
  });
}

/** Best-effort pre-prompt snapshot: `git diff` patch + status list on disk. */
export async function writeCheckpointPatch(
  projectPath: string,
): Promise<string | null> {
  if (!existsSync(join(projectPath, '.git'))) return null;
  const [diff, status] = await Promise.all([
    runGit(['diff', 'HEAD'], projectPath),
    runGit(['status', '--porcelain'], projectPath),
  ]);
  if (!diff.trim() && !status.trim()) return null;
  const dir = join(projectPath, '.agent-control', 'checkpoints');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(dir, `${stamp}.patch`);
  writeFileSync(
    file,
    `# Agent Control checkpoint ${new Date().toISOString()}\n# Status:\n${status}\n\n${diff}\n`,
    'utf8',
  );
  return file;
}

const IDLE_DISPOSE_MS = 10 * 60 * 1000;
const TEXT_FILE_MAX_BYTES = 256 * 1024;
const TEXT_FILE_EXTENSIONS =
  /\.(txt|md|markdown|json|jsonc|ya?ml|toml|xml|html?|css|csv|tsv|js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|c|h|cpp|hpp|cs|php|sh|ps1|bat|sql|log|ini|env|vue|svelte)$/i;

function isTextLike(name: string, mimeType: string): boolean {
  return (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    TEXT_FILE_EXTENSIONS.test(name)
  );
}

const ILLEGAL_FILENAME_CHARS = new RegExp('[<>:"/\\\\|?*]', 'g');
const CONTROL_CHARS = new RegExp(
  `[${Array.from({ length: 32 }, (_, i) => `\\u${i.toString(16).padStart(4, '0')}`).join('')}]`,
  'g',
);

export function safeAttachmentName(name: string): string {
  const clean = basename(name || 'attachment')
    .replace(ILLEGAL_FILENAME_CHARS, '_')
    .replace(CONTROL_CHARS, '_')
    .trim();
  return clean && clean !== '.' && clean !== '..'
    ? clean.slice(0, 180)
    : 'attachment';
}

function cleanTitle(text: string): string {
  const value = text.replace(/\s+/g, ' ').trim();
  if (!value) return 'New chat';
  return value.length > 64 ? `${value.slice(0, 63)}…` : value;
}

function contentText(content: unknown): string {
  if (!content) return '';
  if (Array.isArray(content)) {
    return content.map(contentText).filter(Boolean).join('\n');
  }
  if (typeof content === 'string') return content;
  if (typeof content !== 'object') return '';
  const block = content as Dict;
  if (typeof block.text === 'string') return block.text;
  if (block.type === 'resource_link') {
    const name = typeof block.name === 'string' ? block.name : 'link';
    const uri = typeof block.uri === 'string' ? block.uri : '';
    return `[${name}](${uri})`;
  }
  if (
    block.type === 'resource' &&
    block.resource &&
    typeof block.resource === 'object'
  ) {
    const resource = block.resource as Dict;
    if (typeof resource.text === 'string') return resource.text;
    if (typeof resource.uri === 'string') return `[resource ${resource.uri}]`;
  }
  if (block.type === 'image') return '[image]';
  if (block.type === 'audio') return '[audio]';
  return '';
}

function toolContentText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return '';
  const parts: string[] = [];
  for (const entry of blocks) {
    if (!entry || typeof entry !== 'object') continue;
    const block = entry as Dict;
    if (block.type === 'content') {
      const text = contentText(block.content);
      if (text) parts.push(text);
    } else if (block.type === 'diff') {
      const path = typeof block.path === 'string' ? block.path : 'file';
      const oldText = typeof block.oldText === 'string' ? block.oldText : '';
      const newText = typeof block.newText === 'string' ? block.newText : '';
      const diff: string[] = [`${path}`];
      for (const line of oldText.split('\n')) if (line) diff.push(`- ${line}`);
      for (const line of newText.split('\n')) if (line) diff.push(`+ ${line}`);
      parts.push(diff.join('\n'));
    }
  }
  return parts.join('\n');
}

export class AgentManager {
  private connections = new Map<string, AgentConnectionEntry>();
  private runtimes = new Map<string, ChatRuntime>();
  private opening = new Map<string, Promise<OpenChatOutcome>>();
  private sessionToChat = new Map<string, string>();
  private terminalOwner = new Map<string, { chatId: string; itemId: string }>();
  private authNoticed = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly emit: (event: ChatEvent) => void,
    private readonly agentsProvider: () => DetectedAgent[],
    private readonly onActivity: () => void,
  ) {}

  statusOf(chatId: string): ChatStatus {
    return this.runtimes.get(chatId)?.status ?? 'idle';
  }

  /* ---------------------------------------------------------------- */
  /* Connection management                                             */
  /* ---------------------------------------------------------------- */

  private findAgent(agentId: string): DetectedAgent {
    const agent = this.agentsProvider().find(
      (candidate) => candidate.id === agentId,
    );
    if (!agent) throw new Error('Agent not found. Rescan installed agents.');
    if (!agent.detected || !agent.executablePath) {
      throw new Error(
        `${agent.name} is not installed. Install it first, then rescan agents.`,
      );
    }
    return agent;
  }

  private async ensureConnection(agent: DetectedAgent): Promise<AcpConnection> {
    const existing = this.connections.get(agent.id);
    if (existing) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer);
        existing.idleTimer = undefined;
      }
      if (existing.connection.isAlive) return existing.connection;
      existing.connection.dispose();
      this.connections.delete(agent.id);
    }

    const override = this.store.settings.agentOverrides[agent.id];
    const effectiveAgent =
      override &&
      (override.args?.length || Object.keys(override.env ?? {}).length)
        ? {
            ...agent,
            args: override.args?.length ? override.args : agent.args,
            env: { ...agent.env, ...override.env },
          }
        : agent;
    const connection = new AcpConnection(
      effectiveAgent,
      agent.executablePath!,
      {
        onLog: (line) => {
          const chatIds = this.chatsForAgent(agent.id);
          const looksAuth =
            /\b(auth|login|unauthorized|401|403|not logged in|sign in)\b/i.test(
              line,
            );
          for (const chatId of chatIds) {
            this.emit({ type: 'log', chatId, line });
            if (looksAuth && !this.authNoticed.has(chatId)) {
              this.authNoticed.add(chatId);
              const item: TranscriptItem = {
                id: `notice:${randomUUID()}`,
                kind: 'notice',
                text: `${agent.name} may need authentication. Run its login command (e.g. \`${agent.command} auth login\` or \`${agent.command} login\`) in a terminal, then resend. Details are in the session log.`,
                at: Date.now(),
              };
              this.store.updateChat(chatId, (record) => {
                record.transcript.push(item);
              });
              this.emit({ type: 'item', chatId, item });
            }
          }
          console.log(`[${agent.id}] ${line}`);
        },
        onSessionUpdate: (sessionId, update) =>
          this.handleSessionUpdate(sessionId, update),
        onPermission: (sessionId, params, respond) =>
          this.handlePermissionRequest(sessionId, params, respond),
        onTerminalOutput: (terminalId, chunk) =>
          this.handleTerminalOutput(terminalId, chunk),
        onExit: (info) => this.handleConnectionExit(agent.id, info),
      },
    );

    this.connections.set(agent.id, { agent, connection, chats: new Set() });

    try {
      await connection.start();
    } catch (error) {
      connection.dispose();
      this.connections.delete(agent.id);
      throw new Error(
        `Failed to start ${agent.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    this.onActivity();
    return connection;
  }

  private chatsForAgent(agentId: string): string[] {
    const result: string[] = [];
    for (const [chatId, runtime] of this.runtimes) {
      if (runtime.agentId === agentId) result.push(chatId);
    }
    return result;
  }

  private handleConnectionExit(
    agentId: string,
    info: { code: number | null; signal: NodeJS.Signals | null },
  ): void {
    const entry = this.connections.get(agentId);
    if (entry) {
      this.connections.delete(agentId);
    }
    const chats = this.chatsForAgent(agentId);
    for (const chatId of chats) {
      const runtime = this.runtimes.get(chatId);
      if (!runtime) continue;
      for (const respond of runtime.permissions.values()) {
        respond({ outcome: { outcome: 'cancelled' } });
      }
      runtime.permissions.clear();
      this.runtimes.delete(chatId);
      this.sessionToChat.delete(runtime.sessionId);
      this.setStatus(
        chatId,
        'error',
        `Agent process exited (${info.code ?? info.signal ?? 'unknown'})`,
      );
      this.emit({
        type: 'error',
        chatId,
        message: `The agent process exited unexpectedly (code ${info.code ?? 'null'}). Send a message to reconnect.`,
      });
    }
    this.onActivity();
  }

  private async connectionFor(agentId: string): Promise<AcpConnection> {
    const entry = this.connections.get(agentId);
    if (entry?.connection.isAlive) return entry.connection;
    const agent = this.findAgent(agentId);
    return this.ensureConnection(agent);
  }

  /* ---------------------------------------------------------------- */
  /* Opening chats and sessions                                        */
  /* ---------------------------------------------------------------- */

  async openChat(chatId: string): Promise<OpenChatOutcome> {
    const inFlight = this.opening.get(chatId);
    if (inFlight) return inFlight;

    const promise = this.doOpenChat(chatId).finally(() => {
      this.opening.delete(chatId);
    });
    this.opening.set(chatId, promise);
    return promise;
  }

  /** Lists the agent's remembered sessions for a project folder. */
  async listSessions(
    agentId: string,
    cwd?: string,
    cursor?: string,
  ): Promise<AgentSessionList> {
    const agent = this.findAgent(agentId);
    const connection = await this.connectionFor(agent.id);
    const capabilities = connection.initResult?.agentCapabilities;
    if (!capabilities?.sessionCapabilities?.list) {
      throw new Error(
        `${agent.name} does not expose a session list. Start a fresh chat instead.`,
      );
    }
    return connection.listSessions(cwd ?? process.cwd(), cursor);
  }

  /**
   * Binds an existing agent session to a chat and replays its history. Used by
   * the "Resume session" picker (ACP `session/list` + `session/load`).
   */
  async attachSession(
    chatId: string,
    sessionId: string,
    title?: string,
  ): Promise<OpenChatOutcome> {
    const chat = this.store.findChat(chatId);
    if (!chat) throw new Error('Chat not found');

    const existing = this.runtimes.get(chatId);
    if (existing) {
      this.sessionToChat.delete(existing.sessionId);
      if (existing.sessionId !== sessionId) {
        existing.connection.unregisterSession(existing.sessionId);
      }
      this.runtimes.delete(chatId);
    }

    this.store.updateChat(chatId, (record) => {
      record.acpSessionId = sessionId;
      record.transcript = [];
      if (title?.trim()) record.title = cleanTitle(title);
    });
    this.emit({ type: 'transcript', chatId, transcript: [] });

    return this.doOpenChat(chatId);
  }

  private async doOpenChat(chatId: string): Promise<OpenChatOutcome> {
    const chat = this.store.findChat(chatId);
    if (!chat) throw new Error('Chat not found');
    const project = this.store.findProject(chat.projectId);
    if (!project) throw new Error('Project not found');
    const agent = this.findAgent(chat.agentId);

    const existing = this.runtimes.get(chatId);
    if (
      existing &&
      existing.connection.isAlive &&
      existing.status !== 'closed'
    ) {
      this.finishStreaming(chatId);
      this.emit({
        type: 'session',
        chatId,
        sessionId: existing.sessionId,
        resumed: true,
        configOptions: chat.configOptions,
        commands: chat.availableCommands,
        modes: chat.modes,
        usage: chat.usage,
      });
      this.emit({ type: 'transcript', chatId, transcript: chat.transcript });
      this.setStatus(chatId, existing.status);
      return { chat, resumed: true, replayed: false };
    }
    if (existing) {
      this.sessionToChat.delete(existing.sessionId);
      existing.connection.unregisterSession(existing.sessionId);
      this.runtimes.delete(chatId);
    }

    this.setStatus(chatId, 'starting');

    let connection: AcpConnection;
    try {
      connection = await this.connectionFor(agent.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(chatId, 'error', message);
      this.emit({ type: 'error', chatId, message });
      throw error;
    }

    const capabilities = connection.initResult?.agentCapabilities;
    let result: AcpSessionResult | undefined;
    let resumed = false;
    let replayed = false;

    const previousSessionId = chat.acpSessionId;
    const context = {
      chatId,
      cwd: project.path,
      roots: [project.path],
    };

    if (previousSessionId) {
      // Map the existing session to this chat before attempting to reconnect so
      // that any session/update notifications reach the transcript.
      const previousRuntime = this.ensureRuntime(
        chat,
        connection,
        previousSessionId,
      );

      if (capabilities?.sessionCapabilities?.resume && connection.isAlive) {
        try {
          result = await connection.resumeSession({
            ...context,
            sessionId: previousSessionId,
          });
          resumed = true;
        } catch (error) {
          console.warn('[acp] resume failed', error);
        }
      }

      if (!result && capabilities?.loadSession) {
        const backup = chat.transcript.slice();
        const runtime = previousRuntime;
        // Keep the local transcript when it already has history: replaying the
        // agent's messages would replace richer local tool details.
        const hasLocalHistory = chat.transcript.length > 0;
        runtime.replaying = true;
        runtime.suppressReplay = hasLocalHistory;
        if (!hasLocalHistory) {
          chat.transcript = [];
          this.emit({ type: 'transcript', chatId, transcript: [] });
        }
        try {
          result = await connection.loadSession({
            ...context,
            sessionId: previousSessionId,
          });
          replayed = !hasLocalHistory;
        } catch (error) {
          console.warn('[acp] load failed, starting a new session', error);
          chat.transcript = backup;
          this.emit({ type: 'transcript', chatId, transcript: backup });
        } finally {
          runtime.replaying = false;
          runtime.suppressReplay = false;
        }
      }
    }

    if (!result) {
      result = await connection.newSession(context);
      chat.acpSessionId = result.sessionId;
    }

    const runtime = this.ensureRuntime(chat, connection, result.sessionId);
    runtime.replaying = false;
    runtime.status = 'ready';
    this.finishStreaming(chatId);
    connection.flushPendingUpdates(result.sessionId);

    if (result.configOptions) chat.configOptions = result.configOptions;
    if (result.modes) chat.modes = result.modes;

    this.store.updateChat(chatId, (record) => {
      record.acpSessionId = record.acpSessionId ?? result?.sessionId;
    });

    const entry = this.connections.get(agent.id);
    entry?.chats.add(chatId);

    this.emit({
      type: 'session',
      chatId,
      sessionId: result.sessionId,
      resumed,
      replayed,
      configOptions: chat.configOptions,
      commands: chat.availableCommands,
      modes: chat.modes,
      usage: chat.usage,
    });
    this.emit({
      type: 'transcript',
      chatId,
      transcript: chat.transcript,
    });
    this.setStatus(chatId, 'ready');
    this.store.touchProject(project.id);
    this.onActivity();

    return { chat, resumed, replayed };
  }

  private ensureRuntime(
    chat: ChatRecord,
    connection: AcpConnection,
    sessionId: string,
  ): ChatRuntime {
    const existing = this.runtimes.get(chat.id);
    if (existing) {
      if (existing.sessionId !== sessionId) {
        this.sessionToChat.delete(existing.sessionId);
        this.sessionToChat.set(sessionId, chat.id);
      }
      existing.sessionId = sessionId;
      existing.connection = connection;
      return existing;
    }

    const runtime: ChatRuntime = {
      chatId: chat.id,
      agentId: chat.agentId,
      sessionId,
      connection,
      status: 'starting',
      replaying: false,
      suppressReplay: false,
      streaming: {},
      permissions: new Map(),
    };
    this.runtimes.set(chat.id, runtime);
    this.sessionToChat.set(sessionId, chat.id);
    return runtime;
  }

  /* ---------------------------------------------------------------- */
  /* Prompts                                                           */
  /* ---------------------------------------------------------------- */

  async sendPrompt(
    chatId: string,
    rawText: string,
    attachments: PromptAttachmentInput[] = [],
    resources: string[] = [],
  ): Promise<void> {
    const text = rawText.trim();
    if (!text && attachments.length === 0 && resources.length === 0) return;
    if (attachments.length > MAX_ATTACHMENTS_PER_PROMPT) {
      throw new Error(
        `Attach at most ${MAX_ATTACHMENTS_PER_PROMPT} files to one message.`,
      );
    }
    for (const attachment of attachments) {
      const bytes = Math.ceil((attachment.data.length * 3) / 4);
      if (bytes > MAX_ATTACHMENT_BYTES) {
        throw new Error(
          `“${attachment.name}” is too large (${Math.round(bytes / 1048576)} MB). The limit is ${MAX_ATTACHMENT_BYTES / 1048576} MB per file.`,
        );
      }
    }

    let chat = this.store.findChat(chatId);
    if (!chat) throw new Error('Chat not found');

    const runtime = this.runtimes.get(chatId);
    if (
      !runtime ||
      runtime.status === 'closed' ||
      !runtime.connection.isAlive
    ) {
      await this.openChat(chatId);
      chat = this.store.findChat(chatId);
      if (!chat) throw new Error('Chat not found');
    }

    let active = this.runtimes.get(chatId);
    if (!active) throw new Error('Session is not ready');
    if (active.status === 'starting') {
      // A session is being created; wait for it before sending the prompt.
      await this.openChat(chatId);
      return this.sendPrompt(chatId, rawText, attachments, resources);
    }
    if (active.status === 'thinking') {
      throw new Error(
        'The agent is still working. Cancel the current turn first.',
      );
    }

    // Materialize pasted/attached files into the project so every agent can
    // reach them on disk, then express them in the form the agent supports:
    // native image/audio blocks when advertised, embedded text resources
    // for small text files, otherwise a resource_link to the saved file.
    const project = this.store.findProject(chat.projectId);
    if (!project) throw new Error('Project not found');
    await writeCheckpointPatch(project.path).catch(() => undefined);
    const caps = active.connection.promptCapabilities;
    const promptBlocks: PromptContentBlock[] = [];
    const attachmentRefs: AttachmentRef[] = [];
    const attachDir = join(project.path, '.agent-control', 'attachments');
    for (const attachment of attachments) {
      const buffer = Buffer.from(attachment.data, 'base64');
      const name = safeAttachmentName(attachment.name);
      const storedName = `${randomUUID().slice(0, 8)}-${name}`;
      const absPath = join(attachDir, storedName);
      mkdirSync(attachDir, { recursive: true });
      writeFileSync(absPath, buffer);
      const relPath = relative(project.path, absPath).split('\\').join('/');
      const uri = pathToFileURL(absPath).href;
      const mimeType = attachment.mimeType || 'application/octet-stream';
      attachmentRefs.push({
        name,
        mimeType,
        size: buffer.length,
        path: relPath,
        ...(attachment.previewDataUrl
          ? { previewDataUrl: attachment.previewDataUrl }
          : {}),
      });
      if (mimeType.startsWith('image/') && caps?.image) {
        promptBlocks.push({
          type: 'image',
          data: buffer.toString('base64'),
          mimeType,
        });
      } else if (mimeType.startsWith('audio/') && caps?.audio) {
        promptBlocks.push({
          type: 'audio',
          data: buffer.toString('base64'),
          mimeType,
        });
      } else if (
        caps?.embeddedContext &&
        buffer.length <= TEXT_FILE_MAX_BYTES &&
        isTextLike(name, mimeType)
      ) {
        promptBlocks.push({
          type: 'resource',
          resource: { uri, mimeType, text: buffer.toString('utf8') },
        });
      } else {
        promptBlocks.push({
          type: 'resource_link',
          uri,
          name,
          mimeType,
          size: buffer.length,
        });
      }
    }
    // @file mentions: project-relative paths embedded as resources.
    for (const rel of resources.slice(0, 20)) {
      const abs = resolve(join(project.path, rel));
      const relCheck = relative(project.path, abs);
      if (relCheck.startsWith('..') || relCheck.startsWith('/')) continue;
      let size = 0;
      try {
        size = statSync(abs).size;
      } catch {
        continue;
      }
      const name = basename(abs);
      const uri = pathToFileURL(abs).href;
      attachmentRefs.push({
        name,
        mimeType: 'text/plain',
        size,
        path: rel.split('\\').join('/'),
      });
      if (caps?.embeddedContext && size <= TEXT_FILE_MAX_BYTES) {
        try {
          promptBlocks.push({
            type: 'resource',
            resource: {
              uri,
              mimeType: 'text/plain',
              text: readFileSync(abs, 'utf8'),
            },
          });
          continue;
        } catch {
          /* fall through to resource_link */
        }
      }
      promptBlocks.push({ type: 'resource_link', uri, name, size });
    }
    if (attachmentRefs.length > 0) {
      const listing = attachmentRefs
        .map((ref) => `- ${ref.name} (${ref.path})`)
        .join('\n');
      const intro = text
        ? `${text}\n\nAttached files (in this project):\n${listing}`
        : `Attached files (in this project):\n${listing}`;
      promptBlocks.unshift({ type: 'text', text: intro });
    } else if (text) {
      promptBlocks.unshift({ type: 'text', text });
    }

    const userItem: TranscriptItem = {
      id: `user:${randomUUID()}`,
      kind: 'user',
      text,
      at: Date.now(),
      ...(attachmentRefs.length ? { attachments: attachmentRefs } : {}),
    };

    const shouldRetitle = chat.title === 'New chat' || chat.title.trim() === '';
    const nextTitle = shouldRetitle
      ? cleanTitle(text || attachmentRefs[0]?.name || 'New chat')
      : chat.title;

    this.store.updateChat(chatId, (record) => {
      record.transcript.push(userItem);
      if (shouldRetitle) record.title = nextTitle;
    });
    this.emit({ type: 'item', chatId, item: userItem });
    if (shouldRetitle) this.emit({ type: 'title', chatId, title: nextTitle });

    active.streaming = {};
    this.setStatus(chatId, 'thinking');

    try {
      await active.connection.prompt(active.sessionId, promptBlocks);
      this.finishStreaming(chatId);
      this.setStatus(chatId, 'ready');
    } catch (error) {
      this.finishStreaming(chatId);
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(chatId, 'ready', message);
      const item: TranscriptItem = {
        id: `system:${randomUUID()}`,
        kind: 'system',
        text: `Agent error: ${message}`,
        at: Date.now(),
      };
      this.store.updateChat(chatId, (record) => {
        record.transcript.push(item);
      });
      this.emit({ type: 'item', chatId, item });
      this.emit({ type: 'error', chatId, message });
    }
  }

  async cancel(chatId: string): Promise<void> {
    const runtime = this.runtimes.get(chatId);
    if (!runtime) return;
    runtime.connection.cancel(runtime.sessionId);
  }

  private finishStreaming(chatId: string): void {
    const runtime = this.runtimes.get(chatId);
    const chat = this.store.findChat(chatId);
    if (!runtime || !chat) return;
    const ids = new Set(
      [
        runtime.streaming.agent,
        runtime.streaming.thought,
        runtime.streaming.user,
      ].filter((id): id is string => Boolean(id)),
    );
    // Replayed sessions can emit many one-chunk messages, so close every
    // text item that still looks like it is streaming.
    for (const entry of chat.transcript) {
      if (entry.kind !== 'tool' && entry.kind !== 'plan' && entry.streaming) {
        ids.add(entry.id);
      }
    }
    runtime.streaming = {};
    for (const id of ids) {
      const item = chat.transcript.find((entry) => entry.id === id);
      if (!item || item.kind === 'tool' || item.kind === 'plan') continue;
      item.streaming = false;
      this.emit({ type: 'item', chatId, item });
    }
  }

  /* ---------------------------------------------------------------- */
  /* Session updates from the agent                                    */
  /* ---------------------------------------------------------------- */

  private handleSessionUpdate(sessionId: string, update: Dict): void {
    const chatId = this.sessionToChat.get(sessionId);
    if (!chatId) return;
    const chat = this.store.findChat(chatId);
    const runtime = this.runtimes.get(chatId);
    if (!chat || !runtime) return;
    // Replaying into an existing local transcript would overwrite richer data.
    if (runtime.replaying && runtime.suppressReplay) return;

    const kind =
      typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
    const messageId =
      typeof update.messageId === 'string' ? update.messageId : undefined;

    switch (kind) {
      case 'user_message_chunk': {
        if (!runtime.replaying) return;
        const text = contentText(update.content);
        if (!text) return;
        this.appendChunk(chatId, 'user', text, messageId);
        return;
      }
      case 'agent_message_chunk': {
        const text = contentText(update.content);
        if (!text) return;
        this.appendChunk(chatId, 'agent', text, messageId);
        return;
      }
      case 'agent_thought_chunk': {
        const text = contentText(update.content);
        if (!text) return;
        this.appendChunk(chatId, 'thought', text, messageId);
        return;
      }
      case 'tool_call':
      case 'tool_call_update': {
        runtime.streaming.agent = undefined;
        runtime.streaming.thought = undefined;
        this.upsertToolCall(chatId, update);
        return;
      }
      case 'plan': {
        const entries = Array.isArray(update.entries)
          ? (update.entries as PlanEntry[])
          : [];
        const item: TranscriptItem = {
          id: 'plan',
          kind: 'plan',
          entries,
          at: Date.now(),
        };
        this.store.updateChat(chatId, (record) => {
          const index = record.transcript.findIndex(
            (entry) => entry.id === 'plan',
          );
          if (index >= 0) record.transcript[index] = item;
          else record.transcript.push(item);
        });
        this.emit({ type: 'item', chatId, item });
        this.onActivity();
        return;
      }
      case 'available_commands_update': {
        const commands = Array.isArray(update.availableCommands)
          ? (update.availableCommands as AvailableCommand[])
          : [];
        this.store.updateChat(chatId, (record) => {
          record.availableCommands = commands;
        });
        this.emit({ type: 'commands', chatId, commands });
        this.onActivity();
        return;
      }
      case 'current_mode_update': {
        const currentModeId = String(update.currentModeId ?? '');
        this.store.updateChat(chatId, (record) => {
          if (record.modes) {
            record.modes.currentModeId = currentModeId;
          } else {
            record.modes = { currentModeId, availableModes: [] };
          }
        });
        const modes = this.store.findChat(chatId)?.modes;
        if (modes) this.emit({ type: 'modes', chatId, modes });
        this.onActivity();
        return;
      }
      case 'config_option_update': {
        const configOptions = Array.isArray(update.configOptions)
          ? (update.configOptions as ConfigOption[])
          : [];
        this.store.updateChat(chatId, (record) => {
          record.configOptions = configOptions;
        });
        this.emit({ type: 'config', chatId, configOptions });
        this.onActivity();
        return;
      }
      case 'session_info_update': {
        const title =
          typeof update.title === 'string' ? update.title.trim() : '';
        if (!title) return;
        const display = title.length > 120 ? `${title.slice(0, 119)}…` : title;
        this.store.updateChat(chatId, (record) => {
          record.title = display;
        });
        this.emit({ type: 'title', chatId, title: display });
        this.onActivity();
        return;
      }
      case 'usage_update': {
        const usage: SessionUsage = {
          used: typeof update.used === 'number' ? update.used : undefined,
          size: typeof update.size === 'number' ? update.size : undefined,
          cost:
            update.cost && typeof update.cost === 'object'
              ? (update.cost as SessionUsage['cost'])
              : null,
        };
        this.store.updateChat(chatId, (record) => {
          record.usage = usage;
        });
        this.emit({ type: 'usage', chatId, usage });
        return;
      }
      case 'notice': {
        const text =
          contentText(update.content) ||
          (typeof update.message === 'string' ? update.message : '');
        if (!text) return;
        const item: TranscriptItem = {
          id: `notice:${randomUUID()}`,
          kind: 'notice',
          text,
          at: Date.now(),
        };
        this.store.updateChat(chatId, (record) => {
          record.transcript.push(item);
        });
        this.emit({ type: 'item', chatId, item });
        this.onActivity();
        return;
      }
      default:
        return;
    }
  }

  private appendChunk(
    chatId: string,
    kind: 'user' | 'agent' | 'thought',
    text: string,
    messageId?: string,
  ): void {
    const chat = this.store.findChat(chatId);
    const runtime = this.runtimes.get(chatId);
    if (!chat || !runtime) return;
    if (runtime.replaying && runtime.suppressReplay) return;

    const streamKey = kind === 'thought' ? 'thought' : kind;
    let itemId = messageId
      ? `${kind}:${messageId}`
      : runtime.streaming[streamKey];

    let item = itemId
      ? chat.transcript.find((entry) => entry.id === itemId)
      : undefined;

    if (!item || item.kind === 'tool' || item.kind === 'plan') {
      itemId = itemId ?? `${kind}:${randomUUID()}`;
      const created: TranscriptItem = {
        id: itemId,
        kind,
        text: '',
        at: Date.now(),
        messageId,
        // Replayed history is settled; live chunks stream.
        streaming: !runtime.replaying,
      };
      chat.transcript.push(created);
      item = created;
      this.emit({ type: 'item', chatId, item: created });
    }

    item.text += text;
    item.streaming = !runtime.replaying;
    if (!runtime.replaying) runtime.streaming[streamKey] = item.id;

    this.store.updateChat(chatId, () => {}, false);
    this.emit({
      type: 'append',
      chatId,
      itemId: item.id,
      field: 'text',
      text,
    });
    this.onActivity();
  }

  private upsertToolCall(chatId: string, update: Dict): void {
    const toolCallId = String(update.toolCallId ?? '');
    if (!toolCallId) return;
    const chat = this.store.findChat(chatId);
    if (!chat) return;

    const existing = chat.transcript.find(
      (entry): entry is ToolItem =>
        entry.kind === 'tool' && entry.toolCallId === toolCallId,
    );

    const contentBlocks = Array.isArray(update.content)
      ? (update.content as Dict[])
      : undefined;
    const contentTextValue = contentBlocks
      ? toolContentText(contentBlocks)
      : '';

    if (contentBlocks) {
      for (const block of contentBlocks) {
        if (block.type === 'terminal' && typeof block.terminalId === 'string') {
          this.terminalOwner.set(block.terminalId, {
            chatId,
            itemId: `tool:${toolCallId}`,
          });
        }
      }
    }

    let item: ToolItem;
    if (!existing) {
      item = {
        id: `tool:${toolCallId}`,
        kind: 'tool',
        toolCallId,
        title: typeof update.title === 'string' ? update.title : 'Tool call',
        toolKind: typeof update.kind === 'string' ? update.kind : undefined,
        status: typeof update.status === 'string' ? update.status : 'pending',
        content: contentTextValue,
        at: Date.now(),
      };
      if (Array.isArray(update.locations)) {
        item.locations = update.locations as ToolItem['locations'];
      }
      if (update.rawInput !== undefined) item.rawInput = update.rawInput;
      if (update.rawOutput !== undefined) item.rawOutput = update.rawOutput;
      this.store.updateChat(chatId, (record) => {
        record.transcript.push(item);
      });
    } else {
      item = existing;
      if (typeof update.title === 'string') item.title = update.title;
      if (typeof update.kind === 'string') item.toolKind = update.kind;
      if (typeof update.status === 'string') item.status = update.status;
      if (Array.isArray(update.locations)) {
        item.locations = update.locations as ToolItem['locations'];
      }
      if (update.rawInput !== undefined) item.rawInput = update.rawInput;
      if (update.rawOutput !== undefined) item.rawOutput = update.rawOutput;
      if (contentTextValue) {
        const previous = item.content ?? '';
        if (!previous) item.content = contentTextValue;
        else if (contentTextValue.startsWith(previous))
          item.content = contentTextValue;
        else if (!previous.endsWith(contentTextValue)) {
          item.content =
            previous + (previous.endsWith('\n') ? '' : '\n') + contentTextValue;
        }
      }
      this.store.updateChat(chatId, () => {}, false);
    }

    this.emit({ type: 'item', chatId, item });
    this.onActivity();
  }

  private handleTerminalOutput(terminalId: string, chunk: string): void {
    const owner = this.terminalOwner.get(terminalId);
    if (!owner) return;
    const chat = this.store.findChat(owner.chatId);
    if (!chat) return;
    const item = chat.transcript.find(
      (entry): entry is ToolItem =>
        entry.kind === 'tool' && entry.id === owner.itemId,
    );
    if (!item) return;
    item.content = (item.content ?? '') + chunk;
    this.store.updateChat(owner.chatId, () => {}, false);
    this.emit({
      type: 'append',
      chatId: owner.chatId,
      itemId: item.id,
      field: 'content',
      text: chunk,
    });
  }

  /* ---------------------------------------------------------------- */
  /* Permissions                                                       */
  /* ---------------------------------------------------------------- */

  private handlePermissionRequest(
    sessionId: string,
    params: Dict,
    respond: (response: PermissionResponse) => void,
  ): void {
    const chatId = this.sessionToChat.get(sessionId);
    if (!chatId) {
      respond({ outcome: { outcome: 'cancelled' } });
      return;
    }
    const chat = this.store.findChat(chatId);
    const runtime = this.runtimes.get(chatId);
    if (!chat || !runtime) {
      respond({ outcome: { outcome: 'cancelled' } });
      return;
    }

    const options = Array.isArray(params.options)
      ? (params.options as Array<{
          optionId: string;
          name: string;
          kind: string;
        }>)
      : [];
    const toolCall = (
      params.toolCall && typeof params.toolCall === 'object'
        ? params.toolCall
        : {}
    ) as Dict;

    const projectForRule = this.store.findProject(chat.projectId);
    const ruleAllowed = this.store.permissionAllowedByRule({
      agentId: chat.agentId,
      projectPath: projectForRule?.path,
      kind: typeof toolCall.kind === 'string' ? toolCall.kind : undefined,
      title: typeof toolCall.title === 'string' ? toolCall.title : undefined,
    });
    if (ruleAllowed || this.store.settings.autoApprove[chat.agentId]) {
      const preferred =
        options.find((option) => option.kind === 'allow_always') ??
        options.find((option) => option.kind === 'allow_once');
      if (preferred) {
        respond({
          outcome: { outcome: 'selected', optionId: preferred.optionId },
        });
        return;
      }
    }

    const requestId = `perm:${randomUUID()}`;
    runtime.permissions.set(requestId, respond);
    this.emit({
      type: 'permission',
      chatId,
      requestId,
      toolCall: {
        toolCallId: String(toolCall.toolCallId ?? ''),
        title: typeof toolCall.title === 'string' ? toolCall.title : undefined,
        kind: typeof toolCall.kind === 'string' ? toolCall.kind : undefined,
        content: toolCall.content,
        locations: toolCall.locations,
        rawInput: toolCall.rawInput,
      },
      options: options.map((option) => ({
        optionId: option.optionId,
        name: option.name,
        kind: option.kind,
      })),
    });
    this.setStatus(chatId, 'thinking');
  }

  async respondPermission(
    chatId: string,
    requestId: string,
    optionId: string | null,
  ): Promise<void> {
    const runtime = this.runtimes.get(chatId);
    const respond = runtime?.permissions.get(requestId);
    if (!runtime || !respond) return;
    runtime.permissions.delete(requestId);
    respond(
      optionId
        ? { outcome: { outcome: 'selected', optionId } }
        : { outcome: { outcome: 'cancelled' } },
    );
    this.emit({ type: 'permission_resolved', chatId, requestId });
  }

  /* ---------------------------------------------------------------- */
  /* Config                                                            */
  /* ---------------------------------------------------------------- */

  async setConfigOption(
    chatId: string,
    configId: string,
    value: string | boolean,
  ): Promise<void> {
    const runtime = this.runtimes.get(chatId);
    if (!runtime) throw new Error('Open the chat before changing settings');
    const chat = this.store.findChat(chatId);
    if (!chat) throw new Error('Chat not found');

    if (
      configId === 'mode' &&
      !chat.configOptions?.some((option) => option.id === 'mode')
    ) {
      if (typeof value === 'string' && chat.modes) {
        await runtime.connection.setMode(runtime.sessionId, value);
      }
      return;
    }

    const configOptions = await runtime.connection.setConfigOption(
      runtime.sessionId,
      configId,
      value,
    );
    if (configOptions) {
      this.store.updateChat(chatId, (record) => {
        record.configOptions = configOptions;
      });
      this.emit({ type: 'config', chatId, configOptions });
    }
    this.onActivity();
  }

  /* ---------------------------------------------------------------- */
  /* Closing                                                           */
  /* ---------------------------------------------------------------- */

  closeChat(chatId: string): void {
    const runtime = this.runtimes.get(chatId);
    if (!runtime) return;
    for (const respond of runtime.permissions.values()) {
      respond({ outcome: { outcome: 'cancelled' } });
    }
    runtime.permissions.clear();
    if (runtime.status === 'thinking') {
      runtime.connection.cancel(runtime.sessionId);
    }
    this.sessionToChat.delete(runtime.sessionId);
    runtime.connection.unregisterSession(runtime.sessionId);
    this.runtimes.delete(chatId);
    this.setStatus(chatId, 'closed');
    this.scheduleIdleDispose(runtime.agentId);
  }

  private scheduleIdleDispose(agentId: string): void {
    const entry = this.connections.get(agentId);
    if (!entry) return;
    if (this.chatsForAgent(agentId).length > 0) return;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      const current = this.connections.get(agentId);
      if (!current) return;
      if (this.chatsForAgent(agentId).length > 0) return;
      current.connection.dispose();
      this.connections.delete(agentId);
      this.onActivity();
    }, IDLE_DISPOSE_MS);
  }

  private setStatus(chatId: string, status: ChatStatus, detail?: string): void {
    const runtime = this.runtimes.get(chatId);
    if (runtime) runtime.status = status;
    this.emit({ type: 'status', chatId, status, detail });
    this.onActivity();
  }

  /** Dispose a live connection so new launch overrides take effect. */
  restartAgent(agentId: string): void {
    const entry = this.connections.get(agentId);
    if (!entry) return;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.connection.dispose();
    this.connections.delete(agentId);
    for (const chatId of this.chatsForAgent(agentId)) {
      this.authNoticed.delete(chatId);
    }
  }

  shutdown(): void {
    for (const runtime of this.runtimes.values()) {
      for (const respond of runtime.permissions.values()) {
        respond({ outcome: { outcome: 'cancelled' } });
      }
    }
    this.runtimes.clear();
    this.sessionToChat.clear();
    for (const entry of this.connections.values()) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      entry.connection.dispose();
    }
    this.connections.clear();
    this.terminalOwner.clear();
  }
}
