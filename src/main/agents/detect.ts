import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { launch, terminateProcessTree } from './launcher';
import { BUILTIN_AGENTS } from './registry';
import type {
  AgentCapabilities,
  AgentDefinition,
  AgentInfo,
  AgentProbe,
  DetectedAgent,
} from '../../shared/types';

const isWindows = process.platform === 'win32';

function extraSearchDirs(): string[] {
  const home = homedir();
  const dirs = [
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.opencode', 'bin'),
    join(home, '.pi', 'agent', 'bin'),
  ];
  if (isWindows) {
    dirs.push(
      join(home, 'AppData', 'Roaming', 'npm'),
      join(home, 'AppData', 'Local', 'pnpm'),
      join(home, 'AppData', 'Local', 'Microsoft', 'WindowsApps'),
      join(home, 'scoop', 'shims'),
    );
  } else {
    dirs.push('/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin');
  }
  return dirs;
}

export function searchDirectories(): string[] {
  const fromEnv = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const all = [...fromEnv, ...extraSearchDirs()];
  return [...new Set(all)];
}

const windowsExtensions = (): string[] => {
  const fromEnv = (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
    .split(';')
    .filter(Boolean);
  return fromEnv.map((ext) => ext.toLowerCase());
};

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export interface ResolvedExecutable {
  path: string;
  /** True when the command was given as an explicit path. */
  explicit: boolean;
}

export function findExecutable(command: string): ResolvedExecutable | null {
  if (!command) return null;

  if (isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return isFile(command) ? { path: command, explicit: true } : null;
  }

  // On Windows a bare name like 'opencode' is usually the Unix shim; the
  // runnable command is opencode.cmd. Only probe real executable extensions.
  const extensions = isWindows ? windowsExtensions() : [''];

  for (const dir of searchDirectories()) {
    for (const ext of extensions) {
      const candidate = join(dir, command + ext);
      if (isFile(candidate)) {
        return { path: candidate, explicit: false };
      }
    }
  }

  return null;
}

/* ------------------------------------------------------------------ */
/* Version probing                                                     */
/* ------------------------------------------------------------------ */

interface VersionCacheEntry {
  version?: string;
  checkedAt: number;
}

const versionCache = new Map<string, VersionCacheEntry>();
const VERSION_TTL = 5 * 60 * 1000;

const semverPattern = /\bv?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)\b/;

function probeVersion(
  command: string,
  args: string[],
): Promise<string | undefined> {
  const key = `${command}\u0000${args.join(' ')}`;
  const cached = versionCache.get(key);
  if (cached && Date.now() - cached.checkedAt < VERSION_TTL) {
    return Promise.resolve(cached.version);
  }

  return new Promise((resolve) => {
    let settled = false;
    let output = '';

    const finish = (version?: string) => {
      if (settled) return;
      settled = true;
      versionCache.set(key, { version, checkedAt: Date.now() });
      resolve(version);
    };

    let child;
    try {
      child = launch({ command, args: [...args, '--version'] });
    } catch {
      finish();
      return;
    }

    const timer = setTimeout(() => {
      try {
        terminateProcessTree(child);
      } catch {
        /* ignore */
      }
      finish(extractVersion(output));
    }, 3500);

    child.stdout?.on('data', (data: Buffer) => {
      output += data.toString();
    });
    child.stderr?.on('data', (data: Buffer) => {
      output += data.toString();
    });
    child.on('error', () => {
      clearTimeout(timer);
      finish();
    });
    child.on('close', () => {
      clearTimeout(timer);
      finish(extractVersion(output));
    });
  });
}

function extractVersion(output: string): string | undefined {
  const match = semverPattern.exec(output);
  if (match) return match[1];
  const firstLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine ? firstLine.slice(0, 40) : undefined;
}

/* ------------------------------------------------------------------ */
/* ACP handshake probe                                                 */
/* ------------------------------------------------------------------ */

export function probeAcp(
  definition: AgentDefinition,
  executable: string,
): Promise<AgentProbe> {
  const startedAt = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    let buffer = '';

    const finish = (probe: Omit<AgentProbe, 'checkedAt' | 'latencyMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        terminateProcessTree(child);
      } catch {
        /* ignore */
      }
      resolve({
        ...probe,
        latencyMs: Date.now() - startedAt,
        checkedAt: Date.now(),
      });
    };

    let child: ReturnType<typeof launch>;
    try {
      child = launch({
        command: executable,
        args: definition.args,
        env: { ...process.env, ...definition.env },
        cwd: process.cwd(),
      });
    } catch (error) {
      resolve({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        checkedAt: Date.now(),
      });
      return;
    }

    const timer = setTimeout(() => {
      finish({ ok: false, error: 'Timed out waiting for initialize response' });
    }, 20000);

    child.stdout?.on('data', (data: Buffer) => {
      buffer += data.toString();
      let index: number;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        try {
          const message = JSON.parse(line) as {
            id?: number;
            result?: {
              protocolVersion?: number;
              agentCapabilities?: AgentCapabilities;
              agentInfo?: AgentInfo;
            };
            error?: { message?: string };
          };
          if (message.id === 0) {
            if (message.error) {
              finish({
                ok: false,
                error: message.error.message ?? 'initialize failed',
              });
            } else {
              finish({
                ok: true,
                protocolVersion: message.result?.protocolVersion,
                capabilities: message.result?.agentCapabilities,
                agentInfo: message.result?.agentInfo,
              });
            }
          }
        } catch {
          /* ignore malformed line */
        }
      }
    });

    child.stderr?.on('data', (data: Buffer) => {
      const text = data.toString();
      if (!settled && /error/i.test(text)) {
        buffer += '';
      }
    });

    child.on('error', (error) => {
      finish({ ok: false, error: error.message });
    });

    child.on('close', (code) => {
      if (!settled) {
        finish({
          ok: false,
          error: `Agent exited with code ${code ?? 'null'}`,
        });
      }
    });

    try {
      child.stdin?.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 0,
          method: 'initialize',
          params: {
            protocolVersion: 1,
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: true },
              terminal: true,
            },
            clientInfo: {
              name: 'agent-control',
              title: 'Agent Control',
              version: '1.0.0',
            },
          },
        }) + '\n',
      );
    } catch {
      finish({ ok: false, error: 'Failed to write to agent process' });
    }
  });
}

/* ------------------------------------------------------------------ */
/* Scan                                                                */
/* ------------------------------------------------------------------ */

function titleize(value: string): string {
  return value
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

/**
 * Agents sometimes ship as plain `<name>-acp` binaries without being listed
 * anywhere. Find those on PATH so they show up without manual setup.
 */
function discoverAcpBinaries(known: Set<string>): AgentDefinition[] {
  const discovered = new Map<string, AgentDefinition>();
  const pattern = /^(.+-acp)(?:\.(?:exe|cmd|bat|com))?$/i;

  for (const directory of searchDirectories()) {
    let entries: string[];
    try {
      entries = readdirSync(directory);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const match = pattern.exec(entry);
      if (!match) continue;
      const base = match[1].toLowerCase();
      if (known.has(base) || discovered.has(base)) continue;
      if (!findExecutable(base)) continue;
      discovered.set(base, {
        id: `path-${base}`,
        name: titleize(base.replace(/-acp$/i, '')) + ' ACP',
        vendor: 'Discovered on PATH',
        description: `Auto-detected ACP agent (${base}) found on your PATH.`,
        glyph: base.replace(/-acp$/i, '').slice(0, 2).toUpperCase(),
        color: '#0891b2',
        command: base,
        args: [],
        source: 'builtin',
      });
    }
  }

  return [...discovered.values()];
}

export async function detectAgents(
  customAgents: AgentDefinition[],
): Promise<DetectedAgent[]> {
  const known = new Set(
    [...BUILTIN_AGENTS, ...customAgents].map((agent) =>
      agent.command.toLowerCase(),
    ),
  );
  const all = [
    ...BUILTIN_AGENTS,
    ...customAgents,
    ...discoverAcpBinaries(known),
  ];
  const now = Date.now();

  const results = await Promise.all(
    all.map(async (definition): Promise<DetectedAgent> => {
      const resolved = findExecutable(definition.command);
      if (!resolved) {
        return { ...definition, detected: false, lastCheckedAt: now };
      }
      const version = await probeVersion(resolved.path, definition.args);
      return {
        ...definition,
        detected: true,
        executablePath: resolved.path,
        version,
        lastCheckedAt: now,
      };
    }),
  );

  return results.sort((a, b) => {
    if (a.detected !== b.detected) return a.detected ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}
