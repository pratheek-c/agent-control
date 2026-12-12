import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import type {
  AgentDefinition,
  AppSettings,
  ChatRecord,
  ChatSummary,
  CustomAgentInput,
  ProjectRecord,
  PublicAppSettings,
  SettingsPatch,
  TranscriptionProvider,
  ThemePreference,
  PreferredPackageManager,
  QueuedPromptInput,
} from '../shared/types';

interface StoreData {
  version: number;
  customAgents: AgentDefinition[];
  projects: ProjectRecord[];
  chats: ChatRecord[];
  settings: AppSettings;
}

const EMPTY: StoreData = {
  version: 1,
  customAgents: [],
  projects: [],
  chats: [],
  settings: {
    autoApprove: {},
    theme: 'system',
    packageManager: 'auto',
    voiceAutoSend: false,
    transcription: {
      provider: 'openai',
      model: 'gpt-4o-mini-transcribe',
      language: 'auto',
      baseUrl: '',
      apiKey: '',
      command: '',
    },
  },
};

const THEMES: ThemePreference[] = ['system', 'light', 'dark'];
const PROVIDERS: TranscriptionProvider[] = ['openai', 'groq', 'local'];
const MANAGERS: PreferredPackageManager[] = ['auto', 'npm', 'bun', 'pnpm'];

function sanitizeSettings(value: unknown): AppSettings {
  const defaults = structuredClone(EMPTY.settings);
  if (!value || typeof value !== 'object') return defaults;
  const input = value as Partial<AppSettings>;
  const transcription: Partial<AppSettings['transcription']> =
    input.transcription && typeof input.transcription === 'object'
      ? input.transcription
      : {};
  const provider = PROVIDERS.includes(
    transcription.provider as TranscriptionProvider,
  )
    ? (transcription.provider as TranscriptionProvider)
    : defaults.transcription.provider;

  return {
    autoApprove:
      input.autoApprove && typeof input.autoApprove === 'object'
        ? { ...input.autoApprove }
        : {},
    theme: THEMES.includes(input.theme as ThemePreference)
      ? (input.theme as ThemePreference)
      : defaults.theme,
    packageManager: MANAGERS.includes(
      input.packageManager as PreferredPackageManager,
    )
      ? (input.packageManager as PreferredPackageManager)
      : defaults.packageManager,
    voiceAutoSend: Boolean(input.voiceAutoSend),
    transcription: {
      provider,
      model:
        typeof transcription.model === 'string'
          ? transcription.model
          : defaults.transcription.model,
      language:
        typeof transcription.language === 'string'
          ? transcription.language
          : defaults.transcription.language,
      baseUrl:
        typeof transcription.baseUrl === 'string' ? transcription.baseUrl : '',
      apiKey:
        typeof transcription.apiKey === 'string' ? transcription.apiKey : '',
      command:
        typeof transcription.command === 'string' ? transcription.command : '',
    },
  };
}

export class Store {
  private data: StoreData = structuredClone(EMPTY);
  private readonly file: string;
  private saveTimer: NodeJS.Timeout | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly directory: string) {
    this.file = join(directory, 'agent-control.json');
    this.load();
  }

  /* ---------------------------------------------------------------- */
  /* Persistence                                                       */
  /* ---------------------------------------------------------------- */

  private load(): void {
    try {
      mkdirSync(this.directory, { recursive: true });
    } catch {
      /* ignore */
    }
    if (!existsSync(this.file)) return;

    try {
      const raw = readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      this.data = {
        version: 1,
        customAgents: Array.isArray(parsed.customAgents)
          ? parsed.customAgents
          : [],
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        chats: Array.isArray(parsed.chats)
          ? parsed.chats.map((chat) => ({
              ...chat,
              transcript: Array.isArray(chat.transcript) ? chat.transcript : [],
              queuedPrompts: Array.isArray(chat.queuedPrompts)
                ? chat.queuedPrompts.filter((item): item is QueuedPromptInput =>
                    Boolean(
                      item &&
                      typeof item.id === 'string' &&
                      typeof item.text === 'string' &&
                      Array.isArray(item.attachments),
                    ),
                  )
                : undefined,
            }))
          : [],
        settings: sanitizeSettings(parsed.settings),
      };
    } catch (error) {
      console.error('[store] failed to read store, starting fresh', error);
      try {
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch {
        /* ignore */
      }
    }
  }

  saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      mkdirSync(this.directory, { recursive: true });
      const temp = `${this.file}.tmp`;
      writeFileSync(temp, JSON.stringify(this.data, null, 2), 'utf8');
      try {
        renameSync(temp, this.file);
      } catch {
        writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
        try {
          unlinkSync(temp);
        } catch {
          /* ignore */
        }
      }
    } catch (error) {
      console.error('[store] failed to save', error);
    }
  }

  saveSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 500);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.saveSoon();
    for (const listener of this.listeners) listener();
  }

  /* ---------------------------------------------------------------- */
  /* Read access                                                       */
  /* ---------------------------------------------------------------- */

  get customAgents(): AgentDefinition[] {
    return this.data.customAgents;
  }

  get projects(): ProjectRecord[] {
    return this.data.projects;
  }

  get chats(): ChatRecord[] {
    return this.data.chats;
  }

  get settings(): AppSettings {
    return this.data.settings;
  }

  /** Settings with secrets removed, safe to send to the renderer. */
  publicSettings(): PublicAppSettings {
    const { transcription, ...rest } = this.data.settings;
    return {
      ...rest,
      transcription: {
        provider: transcription.provider,
        model: transcription.model,
        language: transcription.language,
        baseUrl: transcription.baseUrl,
        command: transcription.command,
        hasApiKey: Boolean(transcription.apiKey.trim()),
      },
    };
  }

  updateSettings(patch: SettingsPatch): void {
    if (!patch || typeof patch !== 'object') return;
    if (patch.theme && THEMES.includes(patch.theme)) {
      this.data.settings.theme = patch.theme;
    }
    if (patch.packageManager && MANAGERS.includes(patch.packageManager)) {
      this.data.settings.packageManager = patch.packageManager;
    }
    if (typeof patch.voiceAutoSend === 'boolean') {
      this.data.settings.voiceAutoSend = patch.voiceAutoSend;
    }
    if (patch.transcription && typeof patch.transcription === 'object') {
      const target = this.data.settings.transcription;
      const source = patch.transcription;
      if (source.provider && PROVIDERS.includes(source.provider)) {
        target.provider = source.provider;
      }
      if (typeof source.model === 'string') target.model = source.model;
      if (typeof source.language === 'string')
        target.language = source.language;
      if (typeof source.baseUrl === 'string') target.baseUrl = source.baseUrl;
      if (typeof source.apiKey === 'string') target.apiKey = source.apiKey;
      if (typeof source.command === 'string') target.command = source.command;
    }
    this.changed();
  }

  findProject(id: string): ProjectRecord | undefined {
    return this.data.projects.find((project) => project.id === id);
  }

  findChat(id: string): ChatRecord | undefined {
    return this.data.chats.find((chat) => chat.id === id);
  }

  chatsForProject(projectId: string): ChatRecord[] {
    return this.data.chats
      .filter((chat) => chat.projectId === projectId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  summarizeChats(
    statusFor: (chatId: string) => ChatSummary['status'],
  ): ChatSummary[] {
    return this.data.chats
      .map((chat) => {
        const last = [...chat.transcript]
          .reverse()
          .find((item) => item.kind === 'agent' || item.kind === 'user');
        return {
          id: chat.id,
          projectId: chat.projectId,
          agentId: chat.agentId,
          title: chat.title,
          createdAt: chat.createdAt,
          updatedAt: chat.updatedAt,
          status: statusFor(chat.id),
          hasSession: Boolean(chat.acpSessionId),
          preview: last && 'text' in last ? last.text.slice(0, 120) : undefined,
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /* ---------------------------------------------------------------- */
  /* Projects                                                          */
  /* ---------------------------------------------------------------- */

  createProject(agentId: string, path: string, name?: string): ProjectRecord {
    const existing = this.data.projects.find(
      (project) => project.agentId === agentId && project.path === path,
    );
    if (existing) {
      existing.lastOpenedAt = Date.now();
      if (name) existing.name = name;
      this.changed();
      return existing;
    }

    const project: ProjectRecord = {
      id: randomUUID(),
      agentId,
      name: name?.trim() || basename(path) || path,
      path,
      createdAt: Date.now(),
      lastOpenedAt: Date.now(),
    };
    this.data.projects.push(project);
    this.changed();
    return project;
  }

  renameProject(id: string, name: string): void {
    const project = this.findProject(id);
    if (!project) return;
    project.name = name.trim() || project.name;
    this.changed();
  }

  deleteProject(id: string): string[] {
    const removedChats = this.data.chats
      .filter((chat) => chat.projectId === id)
      .map((chat) => chat.id);
    this.data.projects = this.data.projects.filter(
      (project) => project.id !== id,
    );
    this.data.chats = this.data.chats.filter((chat) => chat.projectId !== id);
    this.changed();
    return removedChats;
  }

  touchProject(id: string): void {
    const project = this.findProject(id);
    if (!project) return;
    project.lastOpenedAt = Date.now();
    this.changed();
  }

  /* ---------------------------------------------------------------- */
  /* Chats                                                             */
  /* ---------------------------------------------------------------- */

  createChat(projectId: string, title?: string): ChatRecord {
    const project = this.findProject(projectId);
    if (!project) throw new Error('Project not found');
    const chat: ChatRecord = {
      id: randomUUID(),
      projectId,
      agentId: project.agentId,
      title: title?.trim() || 'New chat',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      transcript: [],
    };
    this.data.chats.push(chat);
    this.changed();
    return chat;
  }

  updateChat(
    id: string,
    mutator: (chat: ChatRecord) => void,
    notify = true,
  ): ChatRecord | undefined {
    const chat = this.findChat(id);
    if (!chat) return undefined;
    mutator(chat);
    chat.updatedAt = Date.now();
    if (notify) this.changed();
    else this.saveSoon();
    return chat;
  }

  renameChat(id: string, title: string): void {
    const chat = this.findChat(id);
    if (!chat) return;
    chat.title = title.trim() || chat.title;
    chat.updatedAt = Date.now();
    this.changed();
  }

  deleteChat(id: string): void {
    this.data.chats = this.data.chats.filter((chat) => chat.id !== id);
    this.changed();
  }

  setQueuedPrompts(id: string, prompts: QueuedPromptInput[]): void {
    this.updateChat(id, (chat) => {
      chat.queuedPrompts = prompts.length > 0 ? prompts : undefined;
    });
  }

  /* ---------------------------------------------------------------- */
  /* Custom agents                                                     */
  /* ---------------------------------------------------------------- */

  addCustomAgent(input: CustomAgentInput): AgentDefinition {
    const existing = input.id
      ? this.data.customAgents.find((agent) => agent.id === input.id)
      : undefined;

    if (existing) {
      existing.name = input.name.trim();
      existing.vendor = input.vendor?.trim() || 'Custom';
      existing.description = input.description?.trim() || existing.description;
      existing.command = input.command.trim();
      existing.args = input.args ?? [];
      existing.glyph = input.glyph?.trim() || existing.glyph;
      existing.color = input.color || existing.color;
      this.changed();
      return existing;
    }

    const id =
      'custom-' +
      input.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') +
      '-' +
      Math.random().toString(36).slice(2, 6);

    const agent: AgentDefinition = {
      id,
      name: input.name.trim(),
      vendor: input.vendor?.trim() || 'Custom agent',
      description:
        input.description?.trim() || 'Custom ACP agent configured by you.',
      glyph:
        input.glyph?.trim() ||
        input.name
          .split(/\s+/)
          .map((word) => word[0])
          .join('')
          .slice(0, 2)
          .toUpperCase(),
      color: input.color || '#a78bfa',
      command: input.command.trim(),
      args: input.args ?? [],
      source: 'custom',
    };
    this.data.customAgents.push(agent);
    this.changed();
    return agent;
  }

  removeCustomAgent(id: string): void {
    this.data.customAgents = this.data.customAgents.filter(
      (agent) => agent.id !== id,
    );
    this.changed();
  }

  setAutoApprove(agentId: string, enabled: boolean): void {
    this.data.settings.autoApprove[agentId] = enabled;
    this.changed();
  }
}
