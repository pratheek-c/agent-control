/**
 * Shared types used by the main process, preload bridge and renderer.
 * Kept dependency-free so it can be imported from every context.
 */

export type AgentSource = 'builtin' | 'custom';

/** Package managers Agent Control can drive when installing an agent. */
export type PackageManager = 'npm' | 'bun' | 'pnpm' | 'pip' | 'pipx' | 'brew';

export type InstallManager = PackageManager | 'url';

export interface AgentInstallSpec {
  /** Package name handed to the package manager. */
  package?: string;
  /** Fallback download page for agents that cannot be installed from a CLI. */
  url?: string;
  /** Human readable command shown in the UI. */
  hint?: string;
  /** Which package manager installs this agent. Defaults to the user preference. */
  manager?: InstallManager;
}

export interface AgentDefinition {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /** Short glyph shown on the card, e.g. "OC". */
  glyph: string;
  /** Brand accent used by the UI. */
  color: string;
  /** Executable looked up on PATH. */
  command: string;
  /** Arguments that put the executable into ACP mode. */
  args: string[];
  homepage?: string;
  install?: AgentInstallSpec;
  source: AgentSource;
  env?: Record<string, string>;
}

export interface DetectedAgent extends AgentDefinition {
  detected: boolean;
  executablePath?: string;
  version?: string;
  /** Result of the most recent ACP handshake, if one was performed. */
  probe?: AgentProbe;
  lastCheckedAt: number;
}

export interface AgentProbe {
  ok: boolean;
  agentInfo?: AgentInfo;
  protocolVersion?: number;
  capabilities?: AgentCapabilities;
  error?: string;
  latencyMs?: number;
  checkedAt: number;
}

export interface AgentInfo {
  name?: string;
  title?: string;
  version?: string;
}

export interface AgentCapabilities {
  loadSession?: boolean;
  sessionCapabilities?: {
    resume?: Record<string, unknown> | null;
    list?: Record<string, unknown> | null;
    close?: Record<string, unknown> | null;
    delete?: Record<string, unknown> | null;
    fork?: Record<string, unknown> | null;
  };
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  mcpCapabilities?: { http?: boolean; sse?: boolean };
}

/* ------------------------------------------------------------------ */
/* Projects & chats                                                    */
/* ------------------------------------------------------------------ */

export interface ProjectRecord {
  id: string;
  agentId: string;
  name: string;
  path: string;
  createdAt: number;
  lastOpenedAt: number;
  /** Set by the main process when the folder no longer exists. */
  missing?: boolean;
  pinned?: boolean;
  archived?: boolean;
}

export type ChatStatus =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'thinking'
  | 'error'
  | 'closed';

export interface ChatSummary {
  id: string;
  projectId: string;
  agentId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  status: ChatStatus;
  hasSession: boolean;
  preview?: string;
  pinned?: boolean;
  archived?: boolean;
}

export interface PermissionRule {
  id: string;
  /** Agent this rule applies to; empty = any agent. */
  agentId?: string;
  /** Project folder this rule applies to; empty = any project. */
  projectPath?: string;
  /** Tool kind to match (e.g. `edit`, `execute`); empty = any kind. */
  kind?: string;
  /** Case-insensitive substring of the tool title; empty = any title. */
  titleIncludes?: string;
}

export interface PromptSnippet {
  id: string;
  name: string;
  text: string;
}

export interface AgentOverride {
  args?: string[];
  env: Record<string, string>;
}

export interface SearchHit {
  chatId: string;
  itemId: string;
  title: string;
  agentId: string;
  projectPath?: string;
  snippet: string;
  at: number;
}

export interface GitInfo {
  isRepo: boolean;
  branch?: string;
  dirtyCount: number;
  files: string[];
}

export interface ProjectFileRef {
  path: string;
  name: string;
}

export interface UsageRow {
  id: string;
  name: string;
  chats: number;
  userMessages: number;
  agentMessages: number;
  toolCalls: number;
  estTokens: number;
}

export interface UsageStats {
  totalChats: number;
  totalUserMessages: number;
  totalAgentMessages: number;
  totalToolCalls: number;
  estTokens: number;
  byAgent: UsageRow[];
  byProject: UsageRow[];
}

export interface StoredChatFlags {
  pinned?: boolean;
  archived?: boolean;
}

/* ------------------------------------------------------------------ */
/* Transcript                                                          */
/* ------------------------------------------------------------------ */

export interface ToolLocation {
  path: string;
  line?: number | null;
}

export interface PlanEntry {
  content: string;
  status?: string;
  priority?: string;
}

export interface TranscriptItemBase {
  id: string;
  at: number;
}

export interface TextItem extends TranscriptItemBase {
  kind: 'user' | 'agent' | 'thought' | 'notice' | 'system';
  text: string;
  messageId?: string;
  streaming?: boolean;
  /** Files the user attached to this (user) message, once handed to the agent. */
  attachments?: AttachmentRef[];
}

/** A file handed to an agent with a prompt. Persisted on the transcript item. */
export interface AttachmentRef {
  name: string;
  mimeType: string;
  size: number;
  /** Path relative to the project folder (e.g. `.agent-control/attachments/x.png`). */
  path: string;
  /** Small data-URL thumbnail for images, so history survives restarts. */
  previewDataUrl?: string;
}

/** Renderer -> main payload for one attached/pasted file (base64, no prefix). */
export interface PromptAttachmentInput {
  name: string;
  mimeType: string;
  /** Base64-encoded file bytes, without a `data:` prefix. */
  data: string;
  previewDataUrl?: string;
}

/** One ACP `session/prompt` content block. */
export type PromptContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | {
      type: 'resource_link';
      uri: string;
      name?: string;
      mimeType?: string;
      size?: number;
    }
  | {
      type: 'resource';
      resource: {
        uri: string;
        mimeType?: string;
        text?: string;
        blob?: string;
      };
    };

export interface ToolItem extends TranscriptItemBase {
  kind: 'tool';
  toolCallId: string;
  title: string;
  toolKind?: string;
  status?: string;
  content?: string;
  locations?: ToolLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

export interface PlanItem extends TranscriptItemBase {
  kind: 'plan';
  entries: PlanEntry[];
}

export type TranscriptItem = TextItem | ToolItem | PlanItem;

/* ------------------------------------------------------------------ */
/* Session configuration                                               */
/* ------------------------------------------------------------------ */

export interface ConfigSelectOption {
  value: string;
  name: string;
  description?: string;
}

export interface ConfigSelectGroup {
  group: string;
  name: string;
  options: ConfigSelectOption[];
}

export interface ConfigOption {
  id: string;
  name: string;
  description?: string;
  category?: string;
  type?: 'select' | 'boolean';
  currentValue: string | boolean;
  options?: Array<ConfigSelectOption | ConfigSelectGroup>;
}

export interface AvailableCommand {
  name: string;
  description?: string;
  input?: { hint?: string } | null;
}

export interface SessionUsage {
  used?: number;
  size?: number;
  cost?: { amount: number; currency: string } | null;
}

export interface SessionModeState {
  currentModeId: string;
  availableModes: Array<{ id: string; name: string; description?: string }>;
}

/* ------------------------------------------------------------------ */
/* Persisted chat                                                      */
/* ------------------------------------------------------------------ */

export interface ChatRecord {
  id: string;
  projectId: string;
  agentId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  acpSessionId?: string;
  transcript: TranscriptItem[];
  pinned?: boolean;
  archived?: boolean;
  /** Steering messages waiting for the current turn to finish. */
  queuedPrompts?: QueuedPromptInput[];
  configOptions?: ConfigOption[];
  availableCommands?: AvailableCommand[];
  modes?: SessionModeState;
  usage?: SessionUsage;
}

/** A steering message persisted with the chat so restarts do not lose it. */
export interface QueuedPromptInput {
  id: string;
  text: string;
  attachments: PromptAttachmentInput[];
}

export interface CustomAgentInput {
  id?: string;
  name: string;
  vendor?: string;
  description?: string;
  command: string;
  args?: string[];
  glyph?: string;
  color?: string;
}

/* ------------------------------------------------------------------ */
/* Settings, installation & voice                                      */
/* ------------------------------------------------------------------ */

export type ThemePreference = 'system' | 'light' | 'dark';

export type TranscriptionProvider = 'openai' | 'groq' | 'local';

export interface TranscriptionSettings {
  provider: TranscriptionProvider;
  /** Model passed to the provider (or to the local CLI). */
  model: string;
  /** BCP-47 language hint, or 'auto'. */
  language: string;
  /** Override for OpenAI-compatible endpoints. */
  baseUrl: string;
  /** Provider API key. Never leaves the main process. */
  apiKey: string;
  /** Local command template; use {{audio}} for the recorded file path. */
  command: string;
}

export interface PublicTranscriptionSettings extends Omit<
  TranscriptionSettings,
  'apiKey'
> {
  hasApiKey: boolean;
}

export type PreferredPackageManager = 'auto' | 'npm' | 'bun' | 'pnpm';

export type UiDensity = 'comfortable' | 'compact';

export interface AppSettings {
  /** Persisted per-agent permission preference: agentId -> true. */
  autoApprove: Record<string, boolean>;
  theme: ThemePreference;
  packageManager: PreferredPackageManager;
  voiceAutoSend: boolean;
  transcription: TranscriptionSettings;
  density: UiDensity;
  fontScale: number;
  reduceTransparency: boolean;
  notifications: boolean;
  permissionRules: PermissionRule[];
  promptSnippets: PromptSnippet[];
  favoriteAgents: string[];
  /** Per-agent launch overrides (extra args + env vars). */
  agentOverrides: Record<string, AgentOverride>;
}

/** Settings safe to hand to the renderer (API key redacted). */
export interface PublicAppSettings extends Omit<AppSettings, 'transcription'> {
  transcription: PublicTranscriptionSettings;
}

export interface SettingsPatch {
  theme?: ThemePreference;
  packageManager?: PreferredPackageManager;
  voiceAutoSend?: boolean;
  transcription?: Partial<TranscriptionSettings>;
  density?: UiDensity;
  fontScale?: number;
  reduceTransparency?: boolean;
  notifications?: boolean;
  permissionRules?: PermissionRule[];
  promptSnippets?: PromptSnippet[];
  favoriteAgents?: string[];
  agentOverrides?: Record<string, AgentOverride>;
}

export type InstallStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface InstallState {
  agentId: string;
  status: InstallStatus;
  manager?: PackageManager;
  command?: string;
  logs: string[];
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

export type InstallEvent =
  | { type: 'log'; agentId: string; line: string }
  | { type: 'state'; state: InstallState };

export interface InstallerInfo {
  id: PackageManager;
  label: string;
  available: boolean;
}

/* ------------------------------------------------------------------ */
/* Agent sessions (session/list)                                       */
/* ------------------------------------------------------------------ */

export interface AgentSessionSummary {
  sessionId: string;
  cwd: string;
  title?: string;
  updatedAt?: number;
}

export interface AgentSessionList {
  sessions: AgentSessionSummary[];
  nextCursor?: string | null;
}

/* ------------------------------------------------------------------ */
/* Snapshot & events                                                   */
/* ------------------------------------------------------------------ */

export interface AppSnapshot {
  agents: DetectedAgent[];
  projects: ProjectRecord[];
  chats: ChatSummary[];
  settings: PublicAppSettings;
  installs: InstallState[];
  installers: InstallerInfo[];
  scanning: boolean;
}

export type ChatEvent =
  | { type: 'status'; chatId: string; status: ChatStatus; detail?: string }
  | {
      type: 'session';
      chatId: string;
      sessionId: string;
      resumed?: boolean;
      replayed?: boolean;
      configOptions?: ConfigOption[];
      commands?: AvailableCommand[];
      modes?: SessionModeState;
      usage?: SessionUsage;
    }
  | { type: 'item'; chatId: string; item: TranscriptItem }
  | {
      type: 'append';
      chatId: string;
      itemId: string;
      field: 'text' | 'content';
      text: string;
    }
  | { type: 'transcript'; chatId: string; transcript: TranscriptItem[] }
  | { type: 'commands'; chatId: string; commands: AvailableCommand[] }
  | { type: 'config'; chatId: string; configOptions: ConfigOption[] }
  | { type: 'modes'; chatId: string; modes: SessionModeState }
  | { type: 'usage'; chatId: string; usage: SessionUsage }
  | { type: 'title'; chatId: string; title: string }
  | {
      type: 'permission';
      chatId: string;
      requestId: string;
      toolCall: {
        toolCallId: string;
        title?: string;
        kind?: string;
        content?: unknown;
        locations?: unknown;
        rawInput?: unknown;
      };
      options: Array<{
        optionId: string;
        name: string;
        kind: string;
      }>;
    }
  | { type: 'permission_resolved'; chatId: string; requestId: string }
  | { type: 'error'; chatId: string; message: string }
  | { type: 'log'; chatId: string; line: string };

export interface OpenChatResult {
  chat: ChatRecord;
  project: ProjectRecord;
  agent: DetectedAgent;
}

export interface AgentControlApi {
  getSnapshot(): Promise<AppSnapshot>;
  rescanAgents(): Promise<AppSnapshot>;
  testAgent(agentId: string): Promise<DetectedAgent>;
  addCustomAgent(input: CustomAgentInput): Promise<AppSnapshot>;
  removeCustomAgent(agentId: string): Promise<AppSnapshot>;

  pickFolder(): Promise<string | null>;
  revealFolder(path: string): Promise<void>;
  createProject(input: {
    agentId: string;
    path: string;
    name?: string;
  }): Promise<ProjectRecord>;
  renameProject(projectId: string, name: string): Promise<AppSnapshot>;
  deleteProject(projectId: string): Promise<AppSnapshot>;

  createChat(input: { projectId: string; title?: string }): Promise<ChatRecord>;
  getChat(chatId: string): Promise<ChatRecord | null>;
  renameChat(chatId: string, title: string): Promise<AppSnapshot>;
  deleteChat(chatId: string): Promise<AppSnapshot>;
  openChat(chatId: string): Promise<OpenChatResult>;
  closeChat(chatId: string): Promise<void>;
  sendPrompt(
    chatId: string,
    text: string,
    attachments?: PromptAttachmentInput[],
    resources?: string[],
  ): Promise<void>;
  /** Persist the steering queue for a chat. */
  setQueuedPrompts(chatId: string, prompts: QueuedPromptInput[]): Promise<void>;
  cancelPrompt(chatId: string): Promise<void>;
  respondPermission(input: {
    chatId: string;
    requestId: string;
    optionId: string | null;
  }): Promise<void>;
  setConfigOption(input: {
    chatId: string;
    configId: string;
    value: string | boolean;
  }): Promise<void>;
  setAutoApprove(agentId: string, enabled: boolean): Promise<AppSnapshot>;

  /** Install an agent through the detected package manager, streaming logs. */
  installAgent(agentId: string): Promise<InstallState>;
  cancelInstall(agentId: string): Promise<void>;
  updateSettings(patch: SettingsPatch): Promise<AppSnapshot>;

  /** List past ACP sessions the agent remembers for a project folder. */
  listAgentSessions(input: {
    agentId?: string;
    chatId?: string;
    cwd?: string;
    cursor?: string;
  }): Promise<AgentSessionList>;
  /** Attach an existing agent session to a chat and replay its history. */
  resumeAgentSession(input: {
    chatId: string;
    sessionId: string;
    title?: string;
  }): Promise<OpenChatResult>;

  searchChats(query: string): Promise<SearchHit[]>;
  listProjectFiles(input: {
    projectId?: string;
    path?: string;
    query?: string;
  }): Promise<ProjectFileRef[]>;
  gitInfo(path: string): Promise<GitInfo>;
  starterPrompts(path: string): Promise<string[]>;
  usageStats(): Promise<UsageStats>;
  diagnostics(): Promise<Record<string, unknown>>;
  checkForUpdates(): Promise<{
    current: string;
    latest?: string;
    updateAvailable: boolean;
    url?: string;
    notes?: string;
    error?: string;
  }>;
  checkAgentVersion(agentId: string): Promise<{
    current?: string;
    latest?: string;
    outdated: boolean;
    error?: string;
  }>;
  updateAgent(agentId: string): Promise<InstallState>;
  uninstallAgent(agentId: string): Promise<InstallState>;
  forkChat(chatId: string): Promise<ChatRecord>;
  truncateChatFrom(chatId: string, itemId: string): Promise<ChatRecord>;
  setChatFlags(chatId: string, flags: StoredChatFlags): Promise<AppSnapshot>;
  setProjectFlags(
    projectId: string,
    flags: StoredChatFlags,
  ): Promise<AppSnapshot>;
  clearTranscripts(): Promise<AppSnapshot>;
  storageStats(): Promise<{
    fileBytes: number;
    chats: number;
    projects: number;
    transcriptItems: number;
  }>;
  openFile(path: string): Promise<void>;

  /** Transcribe recorded audio with the configured model. */
  transcribeAudio(input: {
    audio: ArrayBuffer;
    mimeType: string;
  }): Promise<{ text: string }>;

  onInstallEvent(listener: (event: InstallEvent) => void): () => void;
  onChatEvent(listener: (event: ChatEvent) => void): () => void;
  onSnapshot(listener: (snapshot: AppSnapshot) => void): () => void;
}
