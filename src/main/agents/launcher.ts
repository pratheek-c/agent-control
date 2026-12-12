import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from 'node:child_process';

export interface LaunchSpec {
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

function quoteWindows(arg: string): string {
  return '"' + arg.replace(/"/g, '\\"') + '"';
}

/**
 * Spawn a command in a way that works for native binaries as well as the
 * `.cmd` shims npm creates on Windows (which cannot be spawned directly).
 */
export function launch(spec: LaunchSpec): ChildProcess {
  const options: SpawnOptions = {
    cwd: spec.cwd,
    env: spec.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  };

  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(spec.command)) {
    const line = [spec.command, ...spec.args].map(quoteWindows).join(' ');
    return spawn(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', `"${line}"`],
      {
        ...options,
        windowsVerbatimArguments: true,
      },
    );
  }

  return spawn(spec.command, spec.args, options);
}

/** Kill a process and, on Windows, its whole tree (npm/pnpm .cmd shims). */
export function terminateProcessTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      return;
    } catch {
      /* fall through */
    }
  }
  try {
    child.kill();
  } catch {
    /* already gone */
  }
}

/** Build a shell command line for display / copy-to-clipboard. */
export function displayCommand(command: string, args: string[]): string {
  const parts = [command, ...args].map((part) =>
    /\s/.test(part) ? `"${part}"` : part,
  );
  return parts.join(' ');
}
