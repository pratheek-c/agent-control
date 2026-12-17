import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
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
  PermissionRule,
  PromptSnippet,
  QueuedPromptInput,
  SearchHit,
  StoredChatFlags,
} from '../shared/types';

export const STORE_VERSION = 2;

interface StoreData {
  version: number;
  customAgents: AgentDefinition[];
  projects: ProjectRecord[];
  chats: ChatRecord[];
  settings: AppSettings;
}

const EMPTY: StoreData = {
  version: STORE_VERSION,
  customAgents: [],
  projects: [],
  chats: [],
  settings: {
    autoApprove: {},
    theme: 'system',
    packageManager: 'auto',
    voiceAutoSend: false,
    density: 'comfortable',
    fontScale: 1,
    reduceTransparency: false,
    notifications: true,
    permissionRules: [],
    promptSnippets: [],
    favoriteAgents: [],
    agentOverrides: {},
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

  const rules: PermissionRule[] = Array.isArray(
    (input as { permissionRules?: unknown }).permissionRules,
  )
    ? ((input as { permissionRules: unknown[] }).permissionRules.filter(
        (r): r is PermissionRule =>
          Boolean(
            r &&
            typeof r === 'object' &&
            typeof (r as PermissionRule).id === 'string',
          ),
      ) as PermissionRule[])
    : defaults.permissionRules;
  const snippets: PromptSnippet[] = Array.isArray(
    (input as { promptSnippets?: unknown }).promptSnippets,
  )
    ? ((input as { promptSnippets: unknown[] }).promptSnippets.filter(
        (s): s is PromptSnippet =>
          Boolean(
            s &&
            typeof s === 'object' &&
            typeof (s as PromptSnippet).id === 'string' &&
            typeof (s as PromptSnippet).text === 'string',
          ),
      ) as PromptSnippet[])
    : defaults.promptSnippets;
  return {
    density:
      (input as { density?: string }).density === 'compact'
        ? 'compact'
        : 'comfortable',
    fontScale: Math.min(
      1.4,
      Math.max(
        0.8,
        typeof (input as { fontScale?: unknown }).fontScale === 'number'
          ? (input as { fontScale: number }).fontScale
          : 1,
      ),
    ),
    reduceTransparency: Boolean(
      (input as { reduceTransparency?: unknown }).reduceTransparency,
    ),
    notifications:
      (input as { notifications?: unknown }).notifications !== false,
    permissionRules: rules,
    promptSnippets: snippets,
    favoriteAgents: Array.isArray(
      (input as { favoriteAgents?: unknown }).favoriteAgents,
    )
      ? ((input as { favoriteAgents: unknown[] }).favoriteAgents.filter(
          (v): v is string => typeof v === 'string',
        ) as string[])
      : [],
    agentOverrides:
      (input as { agentOverrides?: unknown }).agentOverrides &&
      typeof (input as { agentOverrides?: unknown }).agentOverrides === 'object'
        ? ((input as { agentOverrides: Record<string, unknown> })
            .agentOverrides as AppSettings['agentOverrides'])
        : {},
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
  /** Optional secret protector (Electron safeStorage), wired by the app. */
  private protectSecret: ((plain: string) => string) | null = null;
  private unprotectSecret: ((stored: string) => string) | null = null;
  setSecretProtector(
    protect: (plain: string) => string,
    unprotect: (stored: string) => string,
  ): void {
    this.protectSecret = protect;
    this.unprotectSecret = unprotect;
    // The file was loaded in the constructor before a protector existed;
    // decrypt any enc:v1 key now that we can.
    try {
      const raw = readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreData>;
      const stored = parsed.settings?.transcription?.apiKey ?? '';
      if (stored.startsWith('enc:v1:')) {
        this.data.settings.transcription.apiKey = unprotect(
          stored.slice('enc:v1:'.length),
        );
      }
    } catch {
      /* no encrypted key on disk yet */
    }
  }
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
      // v1 -> v2 migration: new settings sections get defaults via
      // sanitizeSettings below; pinned/archived default to undefined.
      this.data = {
        version: STORE_VERSION,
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
      const storedKey = this.data.settings.transcription.apiKey;
      if (storedKey.startsWith('enc:v1:') && this.unprotectSecret) {
        try {
          this.data.settings.transcription.apiKey = this.unprotectSecret(
            storedKey.slice('enc:v1:'.length),
          );
        } catch {
          this.data.settings.transcription.apiKey = '';
        }
      }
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
      // Rolling backup of the previous good file before overwrite.
      if (existsSync(this.file)) {
        try {
          copyFileSync(this.file, `${this.file}.bak`);
        } catch {
          /* ignore */
        }
      }
      const temp = `${this.file}.tmp`;
      const payload = structuredClone(this.data);
      const plainKey = payload.settings.transcription.apiKey;
      if (plainKey && !plainKey.startsWith('enc:v1:') && this.protectSecret) {
        try {
          payload.settings.transcription.apiKey = `enc:v1:${this.protectSecret(plainKey)}`;
        } catch {
          /* keep plaintext if the OS keystore is unavailable */
        }
      }
      writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf8');
      try {
        renameSync(temp, this.file);
      } catch {
        writeFileSync(this.file, JSON.stringify(payload, null, 2), 'utf8');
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
    if (patch.density === 'compact' || patch.density === 'comfortable') {
      this.data.settings.density = patch.density;
    }
    if (typeof patch.fontScale === 'number') {
      this.data.settings.fontScale = Math.min(
        1.4,
        Math.max(0.8, patch.fontScale),
      );
    }
    if (typeof patch.reduceTransparency === 'boolean') {
      this.data.settings.reduceTransparency = patch.reduceTransparency;
    }
    if (typeof patch.notifications === 'boolean') {
      this.data.settings.notifications = patch.notifications;
    }
    if (Array.isArray(patch.permissionRules)) {
      this.data.settings.permissionRules = patch.permissionRules.filter(
        (r) => r && typeof r.id === 'string',
      );
    }
    if (Array.isArray(patch.promptSnippets)) {
      this.data.settings.promptSnippets = patch.promptSnippets.filter(
        (s) => s && typeof s.id === 'string' && typeof s.text === 'string',
      );
    }
    if (Array.isArray(patch.favoriteAgents)) {
      this.data.settings.favoriteAgents = patch.favoriteAgents.filter(
        (v) => typeof v === 'string',
      );
    }
    if (patch.agentOverrides && typeof patch.agentOverrides === 'object') {
      this.data.settings.agentOverrides = patch.agentOverrides;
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
          pinned: chat.pinned,
          archived: chat.archived,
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

  /** True when a scoped permission rule should auto-approve this request. */
  permissionAllowedByRule(input: {
    agentId: string;
    projectPath?: string;
    kind?: string;
    title?: string;
  }): boolean {
    const title = (input.title ?? '').toLowerCase();
    return this.data.settings.permissionRules.some((rule) => {
      if (rule.agentId && rule.agentId !== input.agentId) return false;
      if (rule.projectPath && rule.projectPath !== input.projectPath)
        return false;
      if (rule.kind && rule.kind !== input.kind) return false;
      if (
        rule.titleIncludes &&
        !title.includes(rule.titleIncludes.toLowerCase())
      )
        return false;
      return true;
    });
  }

  setChatFlags(id: string, flags: StoredChatFlags): void {
    const chat = this.findChat(id);
    if (!chat) return;
    if (typeof flags.pinned === 'boolean') chat.pinned = flags.pinned;
    if (typeof flags.archived === 'boolean') chat.archived = flags.archived;
    this.changed();
  }

  setProjectFlags(id: string, flags: StoredChatFlags): void {
    const project = this.findProject(id);
    if (!project) return;
    if (typeof flags.pinned === 'boolean') project.pinned = flags.pinned;
    if (typeof flags.archived === 'boolean') project.archived = flags.archived;
    this.changed();
  }

  forkChat(id: string): ChatRecord {
    const source = this.findChat(id);
    if (!source) throw new Error('Chat not found');
    const fork: ChatRecord = {
      ...structuredClone(source),
      id: randomUUID(),
      title: `${source.title} (fork)`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      acpSessionId: undefined,
      queuedPrompts: undefined,
      pinned: false,
      archived: false,
    };
    this.data.chats.push(fork);
    this.changed();
    return fork;
  }

  /** Drop the item at `itemId` and everything after it (edit-and-resend). */
  truncateChatFrom(id: string, itemId: string): ChatRecord {
    const chat = this.findChat(id);
    if (!chat) throw new Error('Chat not found');
    const index = chat.transcript.findIndex((item) => item.id === itemId);
    if (index >= 0) chat.transcript = chat.transcript.slice(0, index);
    chat.queuedPrompts = undefined;
    this.changed();
    return this.findChat(id)!;
  }

  clearTranscripts(): void {
    for (const chat of this.data.chats) {
      chat.transcript = [];
      chat.acpSessionId = undefined;
      chat.queuedPrompts = undefined;
    }
    this.changed();
  }

  searchChats(query: string): SearchHit[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const hits: SearchHit[] = [];
    for (const chat of this.data.chats) {
      const project = this.findProject(chat.projectId);
      for (const item of chat.transcript) {
        const text =
          'text' in item && typeof item.text === 'string'
            ? item.text
            : item.kind === 'tool'
              ? `${item.title}\n${item.content ?? ''}`
              : '';
        const at = text.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const start = Math.max(0, at - 60);
        hits.push({
          chatId: chat.id,
          itemId: item.id,
          title: chat.title,
          agentId: chat.agentId,
          projectPath: project?.path,
          snippet: text
            .slice(start, at + needle.length + 80)
            .replace(/\s+/g, ' '),
          at: item.at,
        });
        if (hits.length >= 200) return hits;
      }
    }
    return hits.sort((a, b) => b.at - a.at);
  }

  storageStats(): {
    fileBytes: number;
    chats: number;
    projects: number;
    transcriptItems: number;
  } {
    let fileBytes = 0;
    try {
      fileBytes = statSync(this.file).size;
    } catch {
      fileBytes = 0;
    }
    return {
      fileBytes,
      chats: this.data.chats.length,
      projects: this.data.projects.length,
      transcriptItems: this.data.chats.reduce(
        (n, c) => n + c.transcript.length,
        0,
      ),
    };
  }
}
