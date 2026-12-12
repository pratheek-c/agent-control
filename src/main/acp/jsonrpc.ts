import type { ChildProcess } from 'node:child_process';

export interface RpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
  method: string;
}

interface PeerOptions {
  send: (message: unknown) => void;
  onRequest: (
    method: string,
    params: Record<string, unknown>,
    id: number | string,
  ) => void;
  onNotification: (method: string, params: Record<string, unknown>) => void;
  onProtocolError?: (message: string) => void;
}

/**
 * Newline-delimited JSON-RPC 2.0 peer, as used by ACP over stdio.
 */
export class JsonRpcPeer {
  private nextId = 1;
  private pending = new Map<number | string, PendingRequest>();
  private disposed = false;

  constructor(private readonly options: PeerOptions) {}

  request<T>(method: string, params?: unknown, timeoutMs = 0): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new Error('Connection is closed'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const pending: PendingRequest = {
        resolve: resolve as (value: unknown) => void,
        reject,
        method,
      };
      if (timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.pending.set(id, pending);
      try {
        this.options.send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.disposed) return;
    try {
      this.options.send({ jsonrpc: '2.0', method, params });
    } catch {
      /* process is gone */
    }
  }

  respond(id: number | string, result: unknown): void {
    if (this.disposed) return;
    try {
      this.options.send({ jsonrpc: '2.0', id, result });
    } catch {
      /* process is gone */
    }
  }

  respondError(
    id: number | string,
    code: number,
    message: string,
    data?: unknown,
  ): void {
    if (this.disposed) return;
    try {
      this.options.send({ jsonrpc: '2.0', id, error: { code, message, data } });
    } catch {
      /* process is gone */
    }
  }

  handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      this.options.onProtocolError?.(
        `Malformed JSON from agent: ${trimmed.slice(0, 160)}`,
      );
      return;
    }
    if (Array.isArray(message)) {
      for (const entry of message) this.handleMessage(entry);
      return;
    }
    this.handleMessage(message);
  }

  private handleMessage(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    const message = value as Record<string, unknown>;

    const hasId = message.id !== undefined && message.id !== null;
    const method =
      typeof message.method === 'string' ? message.method : undefined;

    if (method) {
      const params =
        message.params && typeof message.params === 'object'
          ? (message.params as Record<string, unknown>)
          : {};
      if (hasId) {
        this.options.onRequest(method, params, message.id as number | string);
      } else {
        this.options.onNotification(method, params);
      }
      return;
    }

    if (!hasId) return;
    const id = message.id as number | string;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (pending.timer) clearTimeout(pending.timer);

    if (message.error) {
      const error = message.error as RpcErrorShape;
      pending.reject(
        new Error(error.message || `Request ${pending.method} failed`),
      );
      return;
    }
    pending.resolve(message.result);
  }

  dispose(reason = 'Connection closed'): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      this.pending.delete(id);
    }
  }
}

/** Read newline-delimited JSON from a child process stream. */
export function attachLineReader(
  child: ChildProcess,
  onLine: (line: string) => void,
  onError: (error: Error) => void,
): void {
  let buffer = '';
  const maxBuffer = 16 * 1024 * 1024;

  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '');
      buffer = buffer.slice(index + 1);
      if (line.trim()) onLine(line);
    }
    if (buffer.length > maxBuffer) {
      buffer = '';
      onError(new Error('Agent produced an oversized JSON-RPC message'));
    }
  });
}
