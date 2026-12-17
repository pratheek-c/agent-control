import type { ChildProcess } from 'node:child_process';
import type {
  AgentDefinition,
  AgentInstallSpec,
  InstallEvent,
  InstallState,
  InstallerInfo,
  PackageManager,
  PreferredPackageManager,
} from '../../shared/types';
import { findExecutable } from './detect';
import { launch, terminateProcessTree } from './launcher';

interface ManagerDefinition {
  id: PackageManager;
  label: string;
  executable: string;
  /** Arguments that install a package globally for the current user. */
  args: (pkg: string) => string[];
  uninstallArgs: (pkg: string) => string[];
  updateArgs: (pkg: string) => string[];
  /** Arguments that print the latest published version, if supported. */
  viewArgs?: (pkg: string) => string[];
}

const MANAGERS: ManagerDefinition[] = [
  {
    id: 'npm',
    label: 'npm',
    executable: 'npm',
    args: (pkg) => ['install', '-g', pkg],
    uninstallArgs: (pkg) => ['uninstall', '-g', pkg],
    updateArgs: (pkg) => ['install', '-g', `${pkg}@latest`],
    viewArgs: (pkg) => ['view', pkg, 'version'],
  },
  {
    id: 'bun',
    label: 'Bun',
    executable: 'bun',
    args: (pkg) => ['install', '-g', pkg],
    uninstallArgs: (pkg) => ['uninstall', '-g', pkg],
    updateArgs: (pkg) => ['install', '-g', `${pkg}@latest`],
  },
  {
    id: 'pnpm',
    label: 'pnpm',
    executable: 'pnpm',
    args: (pkg) => ['add', '-g', pkg],
    uninstallArgs: (pkg) => ['remove', '-g', pkg],
    updateArgs: (pkg) => ['add', '-g', `${pkg}@latest`],
    viewArgs: (pkg) => ['view', pkg, 'version'],
  },
  {
    id: 'pip',
    label: 'pip',
    executable: 'pip',
    args: (pkg) => ['install', '--user', '--upgrade', pkg],
    uninstallArgs: (pkg) => ['uninstall', '--user', '-y', pkg],
    updateArgs: (pkg) => ['install', '--user', '--upgrade', pkg],
  },
  {
    id: 'pipx',
    label: 'pipx',
    executable: 'pipx',
    args: (pkg) => ['install', pkg],
    uninstallArgs: (pkg) => ['uninstall', pkg],
    updateArgs: (pkg) => ['reinstall', pkg],
  },
  {
    id: 'brew',
    label: 'Homebrew',
    executable: 'brew',
    args: (pkg) => ['install', pkg],
    uninstallArgs: (pkg) => ['uninstall', pkg],
    updateArgs: (pkg) => ['upgrade', pkg],
  },
];

/** Build a command for install/update/uninstall of a package. */
export function packageCommandFor(
  manager: PackageManager,
  pkg: string,
  mode: 'install' | 'update' | 'uninstall',
): { command: string; args: string[]; display: string } | null {
  const definition = managerDefinition(manager);
  if (!definition) return null;
  const resolved = findExecutable(definition.executable);
  if (!resolved) return null;
  const args =
    mode === 'uninstall'
      ? definition.uninstallArgs(pkg)
      : mode === 'update'
        ? definition.updateArgs(pkg)
        : definition.args(pkg);
  return {
    command: resolved.path,
    args,
    display: `${definition.executable} ${args.join(' ')}`,
  };
}

/** Latest published version via the preferred JS manager, or null. */
export function latestVersionCommandFor(
  spec: { package?: string; manager?: PackageManager | 'url' } | undefined,
  preference: PreferredPackageManager,
): { command: string; args: string[] } | null {
  if (
    !spec?.package ||
    spec.manager === 'pip' ||
    spec.manager === 'pipx' ||
    spec.manager === 'brew'
  )
    return null;
  const order: PackageManager[] =
    preference !== 'auto'
      ? [preference, 'npm', 'pnpm', 'bun']
      : ['npm', 'pnpm', 'bun'];
  for (const id of order) {
    const definition = managerDefinition(id);
    if (!definition?.viewArgs) continue;
    const resolved = findExecutable(definition.executable);
    if (!resolved) continue;
    return { command: resolved.path, args: definition.viewArgs(spec.package) };
  }
  return null;
}

const MAX_LOG_LINES = 600;
const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

let cachedInstallers: { at: number; list: InstallerInfo[] } | null = null;

/** Which package managers exist on this machine (cached for a minute). */
export function detectInstallers(force = false): InstallerInfo[] {
  if (!force && cachedInstallers && Date.now() - cachedInstallers.at < 60_000) {
    return cachedInstallers.list;
  }
  const list = MANAGERS.map((manager) => ({
    id: manager.id,
    label: manager.label,
    available: Boolean(findExecutable(manager.executable)),
  }));
  cachedInstallers = { at: Date.now(), list };
  return list;
}

function managerDefinition(id: PackageManager): ManagerDefinition | undefined {
  return MANAGERS.find((manager) => manager.id === id);
}

/**
 * Pick the package manager used for an install: the agent's own preference
 * first, then the user's preferred manager, then anything available.
 */
export function resolveManager(
  spec: AgentInstallSpec | undefined,
  preference: PreferredPackageManager,
): PackageManager | null {
  if (!spec?.package) return null;
  if (spec.manager === 'url') return null;

  const available = new Set(
    detectInstallers()
      .filter((info) => info.available)
      .map((info) => info.id),
  );
  if (available.size === 0) return null;

  if (spec.manager && available.has(spec.manager)) {
    return spec.manager;
  }

  if (preference !== 'auto' && available.has(preference)) {
    // Cross-language managers rarely work for the "other" ecosystem, so only
    // honour the preference when it matches the package's own manager.
    const own = spec.manager ?? null;
    if (!own || own === preference) return preference;
  }

  if (spec.manager) {
    return spec.manager;
  }

  const fallbackOrder: PackageManager[] = [
    'npm',
    'bun',
    'pnpm',
    'pip',
    'pipx',
    'brew',
  ];
  for (const candidate of fallbackOrder) {
    if (available.has(candidate)) return candidate;
  }
  return null;
}

export function installCommandFor(
  manager: PackageManager,
  pkg: string,
): { command: string; args: string[]; display: string } | null {
  const definition = managerDefinition(manager);
  if (!definition) return null;
  const resolved = findExecutable(definition.executable);
  if (!resolved) return null;
  const args = definition.args(pkg);
  return {
    command: resolved.path,
    args,
    display: `${definition.executable} ${args.join(' ')}`,
  };
}

/**
 * Runs package-manager installs for ACP agents, streaming output so the
 * renderer can show a live log while it happens.
 */
export class AgentInstaller {
  private states = new Map<string, InstallState>();
  private children = new Map<string, ChildProcess>();

  constructor(
    private readonly emit: (event: InstallEvent) => void,
    private readonly onFinished: (state: InstallState) => void,
  ) {}

  list(): InstallState[] {
    return [...this.states.values()];
  }

  stateOf(agentId: string): InstallState | undefined {
    return this.states.get(agentId);
  }

  isRunning(agentId: string): boolean {
    return this.states.get(agentId)?.status === 'running';
  }

  cancel(agentId: string): void {
    const child = this.children.get(agentId);
    const state = this.states.get(agentId);
    if (!child || !state) return;
    try {
      terminateProcessTree(child);
    } catch {
      /* ignore */
    }
    this.children.delete(agentId);
    this.finish(state, 'cancelled', 'Installation cancelled');
  }

  /**
   * Starts installing `agent`. Resolves with the initial (running) state; the
   * outcome arrives through install events and the next snapshot.
   */
  install(
    agent: AgentDefinition,
    preference: PreferredPackageManager,
  ): InstallState {
    const spec = agent.install;
    if (!spec?.package) {
      throw new Error(`${agent.name} cannot be installed automatically`);
    }

    const existing = this.states.get(agent.id);
    if (existing?.status === 'running') return existing;

    const manager = resolveManager(spec, preference);
    if (!manager) {
      throw new Error(
        `No package manager available for ${spec.package}. Install npm, bun or pip first.`,
      );
    }

    const prepared = installCommandFor(manager, spec.package);
    if (!prepared) {
      throw new Error(`Could not run ${manager}. Is it on your PATH?`);
    }

    const state: InstallState = {
      agentId: agent.id,
      status: 'running',
      manager,
      command: prepared.display,
      logs: [`$ ${prepared.display}`],
      startedAt: Date.now(),
    };
    this.states.set(agent.id, state);
    this.emit({ type: 'state', state: cloneState(state) });

    let child: ChildProcess;
    try {
      child = launch({
        command: prepared.command,
        args: prepared.args,
        env: { ...process.env, NO_COLOR: '1', CI: '1' },
      });
    } catch (error) {
      this.finish(
        state,
        'failed',
        error instanceof Error ? error.message : String(error),
      );
      return cloneState(state);
    }

    this.children.set(agent.id, child);

    const handleData = (data: Buffer): void => {
      const text = data.toString();
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(ANSI_PATTERN, '').trimEnd();
        if (!line.trim()) continue;
        state.logs.push(line);
        if (state.logs.length > MAX_LOG_LINES) state.logs.shift();
        this.emit({ type: 'log', agentId: agent.id, line });
      }
    };

    child.stdout?.on('data', handleData);
    child.stderr?.on('data', handleData);

    child.on('error', (error) => {
      this.children.delete(agent.id);
      this.finish(state, 'failed', error.message);
    });

    child.on('close', (code) => {
      if (state.status !== 'running') return;
      this.children.delete(agent.id);
      if (code === 0) {
        this.finish(state, 'succeeded');
      } else {
        this.finish(state, 'failed', `Installer exited with code ${code}`);
      }
    });

    return cloneState(state);
  }

  update(
    agent: AgentDefinition,
    preference: PreferredPackageManager,
  ): InstallState {
    return this.runPackageAction(agent, preference, 'update');
  }

  uninstall(
    agent: AgentDefinition,
    preference: PreferredPackageManager,
  ): InstallState {
    return this.runPackageAction(agent, preference, 'uninstall');
  }

  private runPackageAction(
    agent: AgentDefinition,
    preference: PreferredPackageManager,
    mode: 'update' | 'uninstall',
  ): InstallState {
    const spec = agent.install;
    if (!spec?.package) {
      throw new Error(`${agent.name} has no package spec to ${mode}`);
    }
    const existing = this.states.get(agent.id);
    if (existing?.status === 'running') return existing;
    const manager = resolveManager(spec, preference);
    if (!manager) {
      throw new Error(`No package manager available for ${spec.package}`);
    }
    const prepared = packageCommandFor(manager, spec.package, mode);
    if (!prepared) {
      throw new Error(`Could not run ${manager}. Is it on your PATH?`);
    }
    const state: InstallState = {
      agentId: agent.id,
      status: 'running',
      manager,
      command: prepared.display,
      logs: [`$ ${prepared.display}`],
      startedAt: Date.now(),
    };
    this.states.set(agent.id, state);
    this.emit({ type: 'state', state: cloneState(state) });
    let child: ChildProcess;
    try {
      child = launch({
        command: prepared.command,
        args: prepared.args,
        env: { ...process.env, NO_COLOR: '1', CI: '1' },
      });
    } catch (error) {
      this.finish(
        state,
        'failed',
        error instanceof Error ? error.message : String(error),
      );
      return cloneState(state);
    }
    this.children.set(agent.id, child);
    const handleData = (data: Buffer): void => {
      for (const raw of data.toString().split(/\r?\n/)) {
        const line = raw.replace(ANSI_PATTERN, '').trimEnd();
        if (!line.trim()) continue;
        state.logs.push(line);
        if (state.logs.length > MAX_LOG_LINES) state.logs.shift();
        this.emit({ type: 'log', agentId: agent.id, line });
      }
    };
    child.stdout?.on('data', handleData);
    child.stderr?.on('data', handleData);
    child.on('error', (error) => {
      this.children.delete(agent.id);
      this.finish(state, 'failed', error.message);
    });
    child.on('close', (code) => {
      if (state.status !== 'running') return;
      this.children.delete(agent.id);
      if (code === 0) this.finish(state, 'succeeded');
      else
        this.finish(
          state,
          'failed',
          `Package manager exited with code ${code}`,
        );
    });
    return cloneState(state);
  }

  shutdown(): void {
    for (const [agentId, child] of this.children) {
      try {
        terminateProcessTree(child);
      } catch {
        /* ignore */
      }
      const state = this.states.get(agentId);
      if (state) state.status = 'cancelled';
    }
    this.children.clear();
  }

  private finish(
    state: InstallState,
    status: InstallState['status'],
    error?: string,
  ): void {
    state.status = status;
    state.finishedAt = Date.now();
    if (error) {
      state.error = error;
      state.logs.push(error);
    }
    this.emit({ type: 'state', state: cloneState(state) });
    this.onFinished(cloneState(state));
  }
}

function cloneState(state: InstallState): InstallState {
  return { ...state, logs: [...state.logs] };
}
