import { execFile } from 'node:child_process';
import { BrowserWindow, Notification, safeStorage, shell } from 'electron';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AgentSessionList,
  AppSnapshot,
  ChatEvent,
  CustomAgentInput,
  DetectedAgent,
  InstallEvent,
  InstallState,
  OpenChatResult,
  GitInfo,
  ProjectFileRef,
  SettingsPatch,
  UsageStats,
} from '../shared/types';
import { latestVersionCommandFor } from './agents/installer';
import pkg from '../../package.json';
import { detectAgents, probeAcp } from './agents/detect';
import { AgentInstaller, detectInstallers } from './agents/installer';
import { transcribeAudio } from './transcribe';
import { AgentManager } from './acp/manager';
import { Store } from './store';

export class AgentControlApp {
  readonly store: Store;
  readonly manager: AgentManager;
  readonly installer: AgentInstaller;
  private agents: DetectedAgent[] = [];
  private scanning = false;
  private snapshotTimer: NodeJS.Timeout | null = null;
  private lastScan = 0;
  private thinkingChats = new Set<string>();
  readonly userDataDir: string;

  constructor(userDataDir: string) {
    this.userDataDir = userDataDir;
    this.store = new Store(userDataDir);
    try {
      if (safeStorage.isEncryptionAvailable()) {
        this.store.setSecretProtector(
          (plain) => safeStorage.encryptString(plain).toString('base64'),
          (stored) => safeStorage.decryptString(Buffer.from(stored, 'base64')),
        );
      }
    } catch {
      /* OS keystore unavailable; keys stay in the local store file */
    }
    this.manager = new AgentManager(
      this.store,
      (event) => this.emitChatEvent(event),
      () => this.agents,
      () => this.scheduleSnapshot(),
    );
    this.installer = new AgentInstaller(
      (event) => this.emitInstallEvent(event),
      (state) => void this.handleInstallFinished(state),
    );
    this.store.onChange(() => this.scheduleSnapshot());
  }

  async init(): Promise<void> {
    await this.scan();
  }

  /* ---------------------------------------------------------------- */
  /* Agents                                                            */
  /* ---------------------------------------------------------------- */

  async scan(): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    this.scheduleSnapshot(true);
    try {
      const previous = new Map(this.agents.map((agent) => [agent.id, agent]));
      const detected = await detectAgents(this.store.customAgents);
      this.agents = detected.map((agent) => {
        const old = previous.get(agent.id);
        const probe =
          old?.probe && old.executablePath === agent.executablePath
            ? old.probe
            : undefined;
        return probe ? { ...agent, probe } : agent;
      });
      this.lastScan = Date.now();
    } catch (error) {
      console.error('[scan] failed', error);
    } finally {
      this.scanning = false;
      this.scheduleSnapshot(true);
    }
  }

  async rescanIfStale(maxAgeMs = 30000): Promise<void> {
    if (Date.now() - this.lastScan < maxAgeMs) return;
    await this.scan();
  }

  async testAgent(agentId: string): Promise<DetectedAgent> {
    const index = this.agents.findIndex((agent) => agent.id === agentId);
    if (index < 0) throw new Error('Agent not found');
    const agent = this.agents[index];
    if (!agent.detected || !agent.executablePath) {
      throw new Error(`${agent.name} is not installed`);
    }
    const probe = await probeAcp(agent, agent.executablePath);
    const updated: DetectedAgent = {
      ...agent,
      probe,
      version: probe.agentInfo?.version ?? agent.version,
    };
    this.agents[index] = updated;
    this.scheduleSnapshot(true);
    return updated;
  }

  async addCustomAgent(input: CustomAgentInput): Promise<void> {
    this.store.addCustomAgent(input);
    await this.scan();
  }

  async removeCustomAgent(agentId: string): Promise<void> {
    this.store.removeCustomAgent(agentId);
    await this.scan();
  }

  /* ---------------------------------------------------------------- */
  /* Installation                                                      */
  /* ---------------------------------------------------------------- */

  installAgent(agentId: string): InstallState {
    const agent = this.findAgent(agentId);
    if (!agent) throw new Error('Agent not found');
    if (agent.detected) throw new Error(`${agent.name} is already installed`);
    return this.installer.install(agent, this.store.settings.packageManager);
  }

  cancelInstall(agentId: string): void {
    this.installer.cancel(agentId);
  }

  private async handleInstallFinished(state: InstallState): Promise<void> {
    if (state.status !== 'succeeded') {
      this.scheduleSnapshot(true);
      return;
    }
    // Give the shim a moment to land on disk, then refresh detection.
    await new Promise((resolve) => setTimeout(resolve, 600));
    await this.scan();
    this.scheduleSnapshot(true);
  }

  /* ---------------------------------------------------------------- */
  /* Settings & transcription                                          */
  /* ---------------------------------------------------------------- */

  updateSettings(patch: SettingsPatch): AppSnapshot {
    this.store.updateSettings(patch);
    if (patch.agentOverrides) {
      for (const agentId of Object.keys(patch.agentOverrides)) {
        this.manager.restartAgent(agentId);
      }
    }
    return this.snapshot();
  }

  searchChats(query: string) {
    return this.store.searchChats(query);
  }

  listProjectFiles(input: {
    projectId?: string;
    path?: string;
    query?: string;
  }): ProjectFileRef[] {
    const root =
      input.path ??
      (input.projectId
        ? this.store.findProject(input.projectId)?.path
        : undefined);
    if (!root || !existsSync(root)) return [];
    const needle = (input.query ?? '').toLowerCase();
    const skip = new Set([
      'node_modules',
      '.git',
      'dist',
      'out',
      '.agent-control',
      'target',
      '.next',
      '__pycache__',
      '.webpack',
      '.test-build',
    ]);
    const results: ProjectFileRef[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 6 || results.length >= 3000) return;
      let entries: string[] = [];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of entries) {
        if (skip.has(name)) continue;
        const abs = join(dir, name);
        let isDir = false;
        try {
          isDir = statSync(abs).isDirectory();
        } catch {
          continue;
        }
        if (isDir) {
          walk(abs, depth + 1);
          continue;
        }
        const rel = abs
          .slice(root.length)
          .replace(/^[\\/]/, '')
          .split('\\')
          .join('/');
        if (!needle || rel.toLowerCase().includes(needle))
          results.push({ path: rel, name });
      }
    };
    walk(root, 0);
    results.sort((a, b) => a.path.localeCompare(b.path));
    return results.slice(0, needle ? 40 : 300);
  }

  async gitInfo(path: string): Promise<GitInfo> {
    const run = (args: string[]) =>
      new Promise<string>((res) => {
        execFile('git', args, { cwd: path, timeout: 8000 }, (err, stdout) =>
          res(err ? '' : String(stdout ?? '')),
        );
      });
    const [branchRaw, statusRaw] = await Promise.all([
      run(['rev-parse', '--abbrev-ref', 'HEAD']),
      run(['status', '--porcelain']),
    ]);
    const files = statusRaw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const branch = branchRaw.trim();
    return {
      isRepo: Boolean(branch),
      branch: branch || undefined,
      dirtyCount: files.length,
      files: files.slice(0, 50),
    };
  }

  starterPrompts(path: string): string[] {
    const has = (name: string) => existsSync(join(path, name));
    const prompts: string[] = [
      'Summarize this codebase: architecture, key entry points, and how to run/test it.',
      'Find the riskiest or most fragile part of this project and explain why.',
    ];
    if (has('package.json'))
      prompts.push(
        'Run the test suite and fix any failures.',
        'Review package.json scripts and dependencies for outdated or unused packages.',
      );
    if (has('pyproject.toml') || has('requirements.txt'))
      prompts.push('Set up a dev environment and run the tests.');
    if (has('Cargo.toml')) prompts.push('Run cargo check and fix warnings.');
    if (has('go.mod')) prompts.push('Run go vet ./... and fix issues.');
    if (has('README.md'))
      prompts.push(
        'Check the README against the actual code and fix anything stale.',
      );
    if (has('.git')) prompts.push('Review the current git diff for bugs.');
    return prompts;
  }

  usageStats(): UsageStats {
    const byAgent = new Map<string, UsageStats['byAgent'][number]>();
    const byProject = new Map<string, UsageStats['byProject'][number]>();
    let totalUser = 0,
      totalAgent = 0,
      totalTools = 0,
      estTokens = 0;
    const row = (
      map: Map<string, UsageStats['byAgent'][number]>,
      id: string,
      name: string,
    ) => {
      let r = map.get(id);
      if (!r) {
        r = {
          id,
          name,
          chats: 0,
          userMessages: 0,
          agentMessages: 0,
          toolCalls: 0,
          estTokens: 0,
        };
        map.set(id, r);
      }
      return r;
    };
    for (const chat of this.store.chats) {
      const agentName = this.findAgent(chat.agentId)?.name ?? chat.agentId;
      const projectName =
        this.store.findProject(chat.projectId)?.name ?? chat.projectId;
      const a = row(byAgent, chat.agentId, agentName);
      a.chats += 1;
      const p = row(byProject, chat.projectId, projectName);
      p.chats += 1;
      for (const item of chat.transcript) {
        const text =
          'text' in item && typeof item.text === 'string'
            ? item.text
            : item.kind === 'tool'
              ? `${item.title} ${item.content ?? ''}`
              : '';
        const tokens = Math.ceil(text.length / 4);
        estTokens += tokens;
        a.estTokens += tokens;
        p.estTokens += tokens;
        if (item.kind === 'user') {
          totalUser++;
          a.userMessages++;
          p.userMessages++;
        } else if (item.kind === 'agent') {
          totalAgent++;
          a.agentMessages++;
          p.agentMessages++;
        } else if (item.kind === 'tool') {
          totalTools++;
          a.toolCalls++;
          p.toolCalls++;
        }
      }
    }
    return {
      totalChats: this.store.chats.length,
      totalUserMessages: totalUser,
      totalAgentMessages: totalAgent,
      totalToolCalls: totalTools,
      estTokens,
      byAgent: [...byAgent.values()].sort((x, y) => y.estTokens - x.estTokens),
      byProject: [...byProject.values()].sort(
        (x, y) => y.estTokens - x.estTokens,
      ),
    };
  }

  diagnostics(): Record<string, unknown> {
    return {
      app: 'agent-control',
      version: (pkg as { version: string }).version,
      platform: process.platform,
      electron: process.versions.electron,
      agents: this.agents.map((a) => ({
        id: a.id,
        name: a.name,
        detected: a.detected,
        version: a.version,
        command: a.command,
        source: a.source,
      })),
      installers: detectInstallers(),
      settings: this.store.publicSettings(),
      storage: this.store.storageStats(),
      exportedAt: new Date().toISOString(),
    };
  }

  async checkForUpdates(): Promise<{
    current: string;
    latest?: string;
    updateAvailable: boolean;
    url?: string;
    notes?: string;
    error?: string;
  }> {
    const current = (pkg as { version: string }).version;
    try {
      const res = await fetch(
        'https://api.github.com/repos/pratheek-c/agent-control/releases/latest',
        {
          headers: {
            'User-Agent': 'agent-control',
            Accept: 'application/vnd.github+json',
          },
        },
      );
      if (!res.ok)
        return {
          current,
          updateAvailable: false,
          error: `GitHub returned ${res.status} (no published release yet?)`,
        };
      const data = (await res.json()) as {
        tag_name?: string;
        html_url?: string;
        body?: string;
      };
      const latest = (data.tag_name ?? '').replace(/^v/, '');
      const cmp = (a: string, b: string) => {
        const pa = a.split('.').map(Number),
          pb = b.split('.').map(Number);
        for (let i = 0; i < 3; i++) {
          if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
        }
        return 0;
      };
      return {
        current,
        latest: latest || undefined,
        updateAvailable: Boolean(latest && cmp(latest, current) > 0),
        url: data.html_url,
        notes: data.body?.slice(0, 2000),
      };
    } catch (error) {
      return {
        current,
        updateAvailable: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async checkAgentVersion(agentId: string): Promise<{
    current?: string;
    latest?: string;
    outdated: boolean;
    error?: string;
  }> {
    const agent = this.findAgent(agentId);
    if (!agent) return { outdated: false, error: 'Agent not found' };
    const cmd = latestVersionCommandFor(
      agent.install,
      this.store.settings.packageManager,
    );
    if (!cmd)
      return {
        current: agent.version,
        outdated: false,
        error: 'No version registry available for this agent',
      };
    const latest = await new Promise<string>((res) => {
      execFile(cmd.command, cmd.args, { timeout: 20000 }, (err, stdout) =>
        res(
          err
            ? ''
            : String(stdout ?? '')
                .trim()
                .split('\n')[0],
        ),
      );
    });
    if (!latest)
      return {
        current: agent.version,
        outdated: false,
        error: 'Could not query the package registry',
      };
    const norm = (v?: string) => v?.replace(/^v/, '');
    return {
      current: agent.version,
      latest,
      outdated: Boolean(agent.version && norm(agent.version) !== norm(latest)),
    };
  }

  updateAgent(agentId: string) {
    const agent = this.findAgent(agentId);
    if (!agent) throw new Error('Agent not found');
    return this.installer.update(agent, this.store.settings.packageManager);
  }

  uninstallAgent(agentId: string) {
    const agent = this.findAgent(agentId);
    if (!agent) throw new Error('Agent not found');
    return this.installer.uninstall(agent, this.store.settings.packageManager);
  }

  forkChat(chatId: string) {
    return this.store.forkChat(chatId);
  }
  truncateChatFrom(chatId: string, itemId: string) {
    return this.store.truncateChatFrom(chatId, itemId);
  }
  clearTranscripts(): AppSnapshot {
    this.store.clearTranscripts();
    return this.snapshot();
  }
  storageStats() {
    return this.store.storageStats();
  }
  async openFile(path: string): Promise<void> {
    await shell.openPath(path);
  }

  transcribe(audio: ArrayBuffer, mimeType: string): Promise<{ text: string }> {
    return transcribeAudio(
      this.store.settings.transcription,
      Buffer.from(audio),
      mimeType,
    ).then((text) => ({ text }));
  }

  listAgentSessions(
    agentId: string,
    cwd?: string,
    cursor?: string,
  ): Promise<AgentSessionList> {
    return this.manager.listSessions(agentId, cwd, cursor);
  }

  async resumeAgentSession(
    chatId: string,
    sessionId: string,
    title?: string,
  ): Promise<OpenChatResult> {
    const outcome = await this.manager.attachSession(chatId, sessionId, title);
    const project = this.store.findProject(outcome.chat.projectId);
    const agent = this.findAgent(outcome.chat.agentId);
    if (!project) throw new Error('Project not found');
    if (!agent) throw new Error('Agent not found');
    return { chat: outcome.chat, project, agent };
  }

  getAgents(): DetectedAgent[] {
    return this.agents;
  }

  findAgent(agentId: string): DetectedAgent | undefined {
    return this.agents.find((agent) => agent.id === agentId);
  }

  /* ---------------------------------------------------------------- */
  /* Snapshot & events                                                 */
  /* ---------------------------------------------------------------- */

  snapshot(): AppSnapshot {
    return {
      agents: this.agents,
      projects: this.store.projects.map((project) => ({
        ...project,
        missing: !existsSync(project.path),
      })),
      chats: this.store.summarizeChats((chatId) =>
        this.manager.statusOf(chatId),
      ),
      settings: this.store.publicSettings(),
      installs: this.installer.list(),
      installers: detectInstallers(),
      scanning: this.scanning,
    };
  }

  scheduleSnapshot(immediate = false): void {
    if (immediate) {
      if (this.snapshotTimer) {
        clearTimeout(this.snapshotTimer);
        this.snapshotTimer = null;
      }
      this.broadcastSnapshot();
      return;
    }
    if (this.snapshotTimer) return;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.broadcastSnapshot();
    }, 500);
  }

  private broadcastSnapshot(): void {
    const snapshot = this.snapshot();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('app:snapshot', snapshot);
      }
    }
  }

  emitChatEvent(event: ChatEvent): void {
    this.broadcast('chat:event', event);
    try {
      if (event.type === 'status') {
        if (event.status === 'thinking') this.thinkingChats.add(event.chatId);
        else if (
          event.status === 'ready' &&
          this.thinkingChats.has(event.chatId)
        ) {
          this.thinkingChats.delete(event.chatId);
          this.notify('Agent finished', 'A chat turn completed.');
        }
      } else if (event.type === 'permission') {
        this.notify(
          'Permission needed',
          'An agent is waiting for your approval.',
        );
      }
    } catch {
      /* notifications are best-effort */
    }
  }

  private notify(title: string, body: string): void {
    if (!this.store.settings.notifications) return;
    const windows = BrowserWindow.getAllWindows();
    if (windows.some((w) => w.isFocused())) return;
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body });
    n.on('click', () => {
      const w = BrowserWindow.getAllWindows()[0];
      if (w) {
        if (w.isMinimized()) w.restore();
        w.focus();
      }
    });
    n.show();
  }

  emitInstallEvent(event: InstallEvent): void {
    this.broadcast('install:event', event);
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(channel, payload);
      }
    }
  }

  dispose(): void {
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.installer.shutdown();
    this.manager.shutdown();
    this.store.saveNow();
  }
}
