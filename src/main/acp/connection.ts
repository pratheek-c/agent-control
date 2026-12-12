import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type {
  AgentCapabilities,
  AgentDefinition,
  AgentInfo,
  AgentSessionList,
  ConfigOption,
  PromptContentBlock,
  SessionModeState,
} from '../../shared/types';
import { launch } from '../agents/launcher';
import { attachLineReader, JsonRpcPeer } from './jsonrpc';
import { TerminalManager, type TerminalExitStatus } from './terminals';

export interface AcpInitializeResult {
  protocolVersion?: number;
  agentCapabilities?: AgentCapabilities;
  agentInfo?: AgentInfo;
  authMethods?: Array<{ id: string; name: string; description?: string }>;
}

export interface AcpSessionResult {
  sessionId: string;
  configOptions?: ConfigOption[];
  modes?: SessionModeState;
  _meta?: unknown;
}

export interface AcpPromptResult {
  stopReason?: string;
  usage?: unknown;
  _meta?: unknown;
}

export interface SessionContext {
  sessionId: string;
  chatId: string;
  cwd: string;
  roots: string[];
}

export interface PermissionResponse {
  outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };
}

interface ConnectionCallbacks {
  onLog: (line: string) => void;
  onSessionUpdate: (sessionId: string, update: Record<string, unknown>) => void;
  onPermission: (
    sessionId: string,
    params: Record<string, unknown>,
    respond: (response: PermissionResponse) => void,
  ) => void;
  onTerminalOutput: (terminalId: string, chunk: string) => void;
  onExit: (info: {
    code: number | null;
    signal: NodeJS.Signals | null;
  }) => void;
}

const CLIENT_INFO = {
  name: 'agent-control',
  title: 'Agent Control',
  version: '1.0.0',
};

export class AcpConnection {
  private child: ChildProcess | null = null;
  private peer: JsonRpcPeer | null = null;
  private sessions = new Map<string, SessionContext>();
  private orphanUpdates = new Map<string, Array<Record<string, unknown>>>();
  private terminals: TerminalManager;
  private disposed = false;
  private started = false;

  initResult: AcpInitializeResult | null = null;

  constructor(
    readonly agent: AgentDefinition,
    readonly executable: string,
    private readonly callbacks: ConnectionCallbacks,
  ) {
    this.terminals = new TerminalManager({
      onOutput: (terminalId, chunk) =>
        this.callbacks.onTerminalOutput(terminalId, chunk),
      onLog: (line) => this.callbacks.onLog(line),
    });
  }

  get isAlive(): boolean {
    return this.started && !this.disposed && this.child !== null;
  }

  async start(): Promise<AcpInitializeResult> {
    if (this.initResult) return this.initResult;

    const child = launch({
      command: this.executable,
      args: this.agent.args,
      cwd: homedir(),
      env: { ...process.env, ...this.agent.env },
    });
    this.child = child;

    this.peer = new JsonRpcPeer({
      send: (message) => {
        if (!child.stdin || child.stdin.destroyed) {
          throw new Error('Agent stdin is closed');
        }
        child.stdin.write(JSON.stringify(message) + '\n');
      },
      onRequest: (method, params, id) => this.handleRequest(method, params, id),
      onNotification: (method, params) =>
        this.handleNotification(method, params),
      onProtocolError: (message) => this.callbacks.onLog(message),
    });

    attachLineReader(
      child,
      (line) => this.peer?.handleLine(line),
      (error) => this.callbacks.onLog(error.message),
    );

    let stderrBuffer = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderrBuffer += chunk;
      let index: number;
      while ((index = stderrBuffer.indexOf('\n')) >= 0) {
        const line = stderrBuffer.slice(0, index).trimEnd();
        stderrBuffer = stderrBuffer.slice(index + 1);
        if (line.trim()) this.callbacks.onLog(line.slice(0, 500));
      }
      if (stderrBuffer.length > 4000) stderrBuffer = '';
    });

    child.on('error', (error) => {
      this.callbacks.onLog(`Process error: ${error.message}`);
    });

    child.on('close', (code, signal) => {
      this.disposed = true;
      this.started = false;
      this.peer?.dispose(`Agent exited (code ${code ?? 'null'})`);
      this.terminals.disposeAll();
      this.callbacks.onExit({ code, signal });
    });

    this.started = true;

    const result = await this.peer.request<AcpInitializeResult>(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
          plan: {},
          session: { configOptions: { boolean: {} } },
        },
        clientInfo: CLIENT_INFO,
      },
      30000,
    );

    this.initResult = result;
    return result;
  }

  /* ---------------------------------------------------------------- */
  /* Sessions                                                          */
  /* ---------------------------------------------------------------- */

  registerSession(context: SessionContext): void {
    this.sessions.set(context.sessionId, context);
  }

  /**
   * Deliver session updates that arrived before the manager wired the session
   * to a chat (agents often emit available_commands right after session/new).
   */
  flushPendingUpdates(sessionId: string): void {
    if (!this.sessions.has(sessionId)) return;
    const queued = this.orphanUpdates.get(sessionId);
    if (!queued) return;
    this.orphanUpdates.delete(sessionId);
    for (const update of queued) {
      this.callbacks.onSessionUpdate(sessionId, update);
    }
  }

  unregisterSession(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.orphanUpdates.delete(sessionId);
  }

  sessionContext(sessionId: string): SessionContext | undefined {
    return this.sessions.get(sessionId);
  }

  async newSession(
    context: Omit<SessionContext, 'sessionId'>,
  ): Promise<AcpSessionResult> {
    const peer = this.requirePeer();
    const result = await peer.request<AcpSessionResult>(
      'session/new',
      { cwd: context.cwd, mcpServers: [] },
      60000,
    );
    if (!result?.sessionId)
      throw new Error('Agent did not return a session id');
    this.registerSession({ ...context, sessionId: result.sessionId });
    return result;
  }

  async loadSession(context: SessionContext): Promise<AcpSessionResult> {
    const peer = this.requirePeer();
    this.registerSession(context);
    const result = await peer.request<AcpSessionResult>(
      'session/load',
      { sessionId: context.sessionId, cwd: context.cwd, mcpServers: [] },
      120000,
    );
    const payload = result ?? {};
    return { ...payload, sessionId: context.sessionId };
  }

  async resumeSession(context: SessionContext): Promise<AcpSessionResult> {
    const peer = this.requirePeer();
    this.registerSession(context);
    const result = await peer.request<AcpSessionResult>(
      'session/resume',
      { sessionId: context.sessionId, cwd: context.cwd, mcpServers: [] },
      60000,
    );
    const payload = result ?? {};
    return {
      ...payload,
      sessionId: context.sessionId,
      configOptions: result?.configOptions,
    };
  }

  /**
   * Lists sessions the agent remembers for a folder (ACP `session/list`).
   * Only available when the agent advertises `sessionCapabilities.list`.
   */
  async listSessions(cwd: string, cursor?: string): Promise<AgentSessionList> {
    const peer = this.requirePeer();
    const result = await peer.request<{
      sessions?: Array<{
        sessionId?: string;
        cwd?: string;
        title?: string;
        updatedAt?: number | string;
      }>;
      nextCursor?: string | null;
    }>('session/list', { cwd, ...(cursor ? { cursor } : {}) }, 30000);

    const sessions = (result?.sessions ?? [])
      .filter((entry) => typeof entry?.sessionId === 'string')
      .map((entry) => {
        const updatedAt =
          typeof entry.updatedAt === 'number'
            ? entry.updatedAt
            : typeof entry.updatedAt === 'string'
              ? Date.parse(entry.updatedAt) || undefined
              : undefined;
        return {
          sessionId: entry.sessionId as string,
          cwd: typeof entry.cwd === 'string' ? entry.cwd : cwd,
          title: typeof entry.title === 'string' ? entry.title : undefined,
          updatedAt,
        };
      });

    return { sessions, nextCursor: result?.nextCursor ?? null };
  }

  /** Prompt capabilities the agent advertised in `initialize` (one-shot reads). */
  get promptCapabilities(): AgentCapabilities['promptCapabilities'] {
    return this.initResult?.agentCapabilities?.promptCapabilities;
  }

  async prompt(
    sessionId: string,
    prompt: PromptContentBlock[],
  ): Promise<AcpPromptResult> {
    const peer = this.requirePeer();
    return peer.request<AcpPromptResult>(
      'session/prompt',
      { sessionId, prompt },
      0,
    );
  }

  cancel(sessionId: string): void {
    this.peer?.notify('session/cancel', { sessionId });
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean,
  ): Promise<ConfigOption[] | undefined> {
    const peer = this.requirePeer();
    const params: Record<string, unknown> = { sessionId, configId, value };
    if (typeof value === 'boolean') params.type = 'boolean';
    const result = await peer.request<{ configOptions?: ConfigOption[] }>(
      'session/set_config_option',
      params,
      30000,
    );
    return result?.configOptions;
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    const peer = this.requirePeer();
    await peer.request('session/set_mode', { sessionId, modeId }, 30000);
  }

  /* ---------------------------------------------------------------- */
  /* Incoming requests                                                 */
  /* ---------------------------------------------------------------- */

  private handleNotification(
    method: string,
    params: Record<string, unknown>,
  ): void {
    if (method === 'session/update') {
      const sessionId =
        typeof params.sessionId === 'string' ? params.sessionId : '';
      const update =
        params.update && typeof params.update === 'object'
          ? (params.update as Record<string, unknown>)
          : null;
      if (!sessionId || !update) return;
      if (!this.sessions.has(sessionId)) {
        const queue = this.orphanUpdates.get(sessionId) ?? [];
        queue.push(update);
        if (queue.length > 200) queue.shift();
        this.orphanUpdates.set(sessionId, queue);
        return;
      }
      this.callbacks.onSessionUpdate(sessionId, update);
      return;
    }
    this.callbacks.onLog(`Unhandled notification: ${method}`);
  }

  private handleRequest(
    method: string,
    params: Record<string, unknown>,
    id: number | string,
  ): void {
    const peer = this.peer;
    if (!peer) return;

    try {
      switch (method) {
        case 'session/request_permission': {
          const sessionId = String(params.sessionId ?? '');
          if (!this.sessions.has(sessionId)) {
            peer.respond(id, { outcome: { outcome: 'cancelled' } });
            return;
          }
          let answered = false;
          this.callbacks.onPermission(sessionId, params, (response) => {
            if (answered) return;
            answered = true;
            peer.respond(id, response);
          });
          return;
        }

        case 'fs/read_text_file': {
          const context = this.sessions.get(String(params.sessionId ?? ''));
          if (!context) {
            peer.respondError(id, -32602, 'Unknown session');
            return;
          }
          const target = this.resolveInRoots(
            context,
            String(params.path ?? ''),
          );
          let content = readFileSync(target, 'utf8');
          const line =
            typeof params.line === 'number' ? params.line : undefined;
          const limit =
            typeof params.limit === 'number' ? params.limit : undefined;
          if (line !== undefined || limit !== undefined) {
            const lines = content.split(/\r?\n/);
            const start = Math.max(0, (line ?? 1) - 1);
            const end = limit !== undefined ? start + limit : lines.length;
            content = lines.slice(start, end).join('\n');
          }
          peer.respond(id, { content });
          return;
        }

        case 'fs/write_text_file': {
          const context = this.sessions.get(String(params.sessionId ?? ''));
          if (!context) {
            peer.respondError(id, -32602, 'Unknown session');
            return;
          }
          const target = this.resolveInRoots(
            context,
            String(params.path ?? ''),
          );
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, String(params.content ?? ''), 'utf8');
          peer.respond(id, {});
          return;
        }

        case 'terminal/create': {
          const context = this.sessions.get(String(params.sessionId ?? ''));
          if (!context) {
            peer.respondError(id, -32602, 'Unknown session');
            return;
          }
          const cwd = params.cwd
            ? this.resolveInRoots(context, String(params.cwd))
            : context.cwd;
          const result = this.terminals.create(String(params.sessionId), {
            command: String(params.command ?? ''),
            args: Array.isArray(params.args) ? params.args.map(String) : [],
            cwd,
            env: Array.isArray(params.env)
              ? (params.env as Array<{ name: string; value: string }>)
              : [],
            outputByteLimit:
              typeof params.outputByteLimit === 'number'
                ? params.outputByteLimit
                : undefined,
          });
          peer.respond(id, result);
          return;
        }

        case 'terminal/output': {
          const result = this.terminals.output(String(params.terminalId ?? ''));
          peer.respond(id, result);
          return;
        }

        case 'terminal/wait_for_exit': {
          void this.terminals
            .waitForExit(String(params.terminalId ?? ''))
            .then((status: TerminalExitStatus) => peer.respond(id, status))
            .catch((error: Error) =>
              peer.respondError(id, -32000, error.message),
            );
          return;
        }

        case 'terminal/kill': {
          this.terminals.kill(String(params.terminalId ?? ''));
          peer.respond(id, {});
          return;
        }

        case 'terminal/release': {
          this.terminals.release(String(params.terminalId ?? ''));
          peer.respond(id, {});
          return;
        }

        case 'elicitation/create': {
          peer.respond(id, { action: 'decline' });
          return;
        }

        default: {
          peer.respondError(
            id,
            -32601,
            `Method not supported by client: ${method}`,
          );
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.callbacks.onLog(`${method} failed: ${message}`);
      peer.respondError(id, -32000, message);
    }
  }

  private resolveInRoots(context: SessionContext, requested: string): string {
    const target = isAbsolute(requested)
      ? resolve(requested)
      : resolve(context.cwd, requested);
    const inside = context.roots.some((root) => {
      const rel = relative(resolve(root), target);
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    });
    if (!inside) {
      throw new Error(`Path is outside the session workspace: ${requested}`);
    }
    return target;
  }

  private requirePeer(): JsonRpcPeer {
    if (!this.peer || this.disposed)
      throw new Error('Agent connection is not running');
    return this.peer;
  }

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                         */
  /* ---------------------------------------------------------------- */

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sessions.clear();
    this.orphanUpdates.clear();
    this.terminals.disposeAll();
    this.peer?.dispose('Connection closed by client');
    this.peer = null;

    const child = this.child;
    this.child = null;
    if (!child) return;

    if (process.platform === 'win32' && child.pid) {
      try {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
    } else {
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
  }
}
