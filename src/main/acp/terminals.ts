import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { launch } from '../agents/launcher';

export interface TerminalExitStatus {
  exitCode: number | null;
  signal: string | null;
}

export interface CreateTerminalParams {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Array<{ name: string; value: string }>;
  outputByteLimit?: number;
}

interface TerminalRecord {
  id: string;
  sessionId: string;
  child: ChildProcess;
  buffer: string;
  truncated: boolean;
  limit: number;
  exited: boolean;
  exitStatus?: TerminalExitStatus;
  exitPromise: Promise<TerminalExitStatus>;
  resolveExit: (status: TerminalExitStatus) => void;
}

interface TerminalManagerOptions {
  onOutput: (terminalId: string, chunk: string) => void;
  onLog: (line: string) => void;
}

/**
 * Implements the `terminal/*` client methods from ACP.
 */
export class TerminalManager {
  private terminals = new Map<string, TerminalRecord>();

  constructor(private readonly options: TerminalManagerOptions) {}

  create(
    sessionId: string,
    params: CreateTerminalParams,
  ): { terminalId: string } {
    const id = `term_${randomUUID().slice(0, 8)}`;
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const variable of params.env ?? []) {
      env[variable.name] = variable.value;
    }

    const child = launch({
      command: params.command,
      args: params.args ?? [],
      cwd: params.cwd,
      env,
    });

    let resolveExit!: (status: TerminalExitStatus) => void;
    const exitPromise = new Promise<TerminalExitStatus>((resolve) => {
      resolveExit = resolve;
    });

    const record: TerminalRecord = {
      id,
      sessionId,
      child,
      buffer: '',
      truncated: false,
      limit: Math.max(
        4096,
        Math.min(params.outputByteLimit ?? 1024 * 1024, 8 * 1024 * 1024),
      ),
      exited: false,
      exitPromise,
      resolveExit,
    };

    const handleExit = (
      exitCode: number | null,
      signal: NodeJS.Signals | null,
    ) => {
      if (record.exited) return;
      record.exited = true;
      record.exitStatus = { exitCode, signal: signal ?? null };
      record.resolveExit(record.exitStatus);
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.append(record, chunk));
    child.stderr?.on('data', (chunk: string) => this.append(record, chunk));
    child.on('error', (error) => {
      this.options.onLog(`terminal ${id} error: ${error.message}`);
      handleExit(null, null);
    });
    child.on('close', (code, signal) => handleExit(code, signal));

    this.terminals.set(id, record);
    return { terminalId: id };
  }

  private append(record: TerminalRecord, chunk: string): void {
    record.buffer += chunk;
    if (record.buffer.length > record.limit) {
      record.buffer = record.buffer.slice(record.buffer.length - record.limit);
      record.truncated = true;
    }
    this.options.onOutput(record.id, chunk);
  }

  output(terminalId: string): {
    output: string;
    truncated: boolean;
    exitStatus?: TerminalExitStatus;
  } {
    const record = this.terminals.get(terminalId);
    if (!record) {
      throw new Error(`Unknown terminal: ${terminalId}`);
    }
    return {
      output: record.buffer,
      truncated: record.truncated,
      ...(record.exited && record.exitStatus
        ? { exitStatus: record.exitStatus }
        : {}),
    };
  }

  async waitForExit(terminalId: string): Promise<TerminalExitStatus> {
    const record = this.terminals.get(terminalId);
    if (!record) throw new Error(`Unknown terminal: ${terminalId}`);
    return record.exitPromise;
  }

  kill(terminalId: string): void {
    const record = this.terminals.get(terminalId);
    if (!record) return;
    this.killTree(record.child);
  }

  release(terminalId: string): void {
    const record = this.terminals.get(terminalId);
    if (!record) return;
    if (!record.exited) this.killTree(record.child);
    this.terminals.delete(terminalId);
  }

  disposeAll(): void {
    for (const record of this.terminals.values()) {
      this.killTree(record.child);
    }
    this.terminals.clear();
  }

  private killTree(child: ChildProcess): void {
    if (!child.pid) return;
    if (process.platform === 'win32') {
      try {
        const killer = spawn(
          'taskkill',
          ['/pid', String(child.pid), '/T', '/F'],
          {
            stdio: 'ignore',
            windowsHide: true,
          },
        );
        killer.on('error', () => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
        });
      } catch {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }
      return;
    }
    try {
      child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
}
