import { BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import type {
  AgentSessionList,
  AppSnapshot,
  ChatEvent,
  CustomAgentInput,
  DetectedAgent,
  InstallEvent,
  InstallState,
  OpenChatResult,
  SettingsPatch,
} from '../shared/types';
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

  constructor(userDataDir: string) {
    this.store = new Store(userDataDir);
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
    return this.snapshot();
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
