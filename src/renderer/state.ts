import type {
  AppSnapshot,
  PromptAttachmentInput,
  AvailableCommand,
  ChatRecord,
  ChatStatus,
  ConfigOption,
  DetectedAgent,
  InstallState,
  ProjectRecord,
  SessionModeState,
  SessionUsage,
} from '../shared/types';

export type ViewState =
  | { name: 'agents' }
  | { name: 'settings' }
  | {
      name: 'agent';
      agentId: string;
      projectId?: string;
      chatId?: string;
    };

export interface PermissionPrompt {
  requestId: string;
  toolCall: {
    toolCallId: string;
    title?: string;
    kind?: string;
    content?: unknown;
    locations?: unknown;
    rawInput?: unknown;
  };
  options: Array<{ optionId: string; name: string; kind: string }>;
}

export interface ChatUiState {
  record: ChatRecord;
  status: ChatStatus;
  configOptions: ConfigOption[];
  commands: AvailableCommand[];
  modes?: SessionModeState;
  usage?: SessionUsage;
  permission: PermissionPrompt | null;
  logs: string[];
  sessionId?: string;
  resumed: boolean;
  replayed: boolean;
  error?: string;
}

export interface AttachmentDraft {
  id: string;
  file: File;
  /** Data URL for the inline thumbnail (CSP-safe) and for sending. */
  previewUrl?: string;
  /** Pre-read data URL so sending does not need a second FileReader pass. */
  dataUrl?: string;
}

export interface UiState {
  snapshot: AppSnapshot | null;
  view: ViewState;
  chat: ChatUiState | null;
  drafts: Record<string, string>;
  /** Files staged in the composer, keyed by chat id. Not persisted. */
  attachmentDrafts: Record<string, AttachmentDraft[]>;
  /** Prompts queued while the agent is working (steering). */
  queuedPrompts: Record<string, QueuedPrompt[]>;
  /** chat ids currently draining their steering queue. */
  flushingQueues: Set<string>;
  agentFilter: string;
  showUnavailable: boolean;
  /** Which inline popup is open next to the composer. */
  activePopup: 'commands' | 'model' | 'mode' | null;
  /** Current filter text inside the inline popup. */
  popupQuery: string;
  loadingChat: boolean;
  /** Open chat tabs (chat ids, in order). */
  openTabs: string[];
  /** Chats with activity while not open. */
  unreadChats: Set<string>;
  /** Pending permission prompts for chats that are not open. */
  pendingPermissions: Map<string, PermissionPrompt>;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  focusMode: boolean;
  showArchived: boolean;
  sidebarQuery: string;
  /** How many transcript items to render from the end (long chats). */
  transcriptWindow: number;
  pendingHighlight: string;
  promptHistoryIndex: number | null;
  terminalOpen: boolean;
  gitByPath: Record<
    string,
    { branch?: string; dirtyCount: number; isRepo: boolean }
  >;
  startersByPath: Record<string, string[]>;
  agentFilterMode: 'all' | 'installed' | 'available' | 'custom' | 'favorites';
  agentSort: 'name' | 'installed' | 'recent';
}

export interface QueuedPrompt {
  id: string;
  text: string;
  attachments: PromptAttachmentInput[];
}

export const state: UiState = {
  snapshot: null,
  view: { name: 'agents' },
  chat: null,
  drafts: {},
  attachmentDrafts: {},
  queuedPrompts: {},
  flushingQueues: new Set(),
  agentFilter: '',
  showUnavailable: true,
  activePopup: null,
  popupQuery: '',
  loadingChat: false,
  openTabs: [],
  unreadChats: new Set(),
  pendingPermissions: new Map(),
  sidebarCollapsed: false,
  sidebarWidth: 300,
  focusMode: false,
  showArchived: false,
  sidebarQuery: '',
  transcriptWindow: 120,
  pendingHighlight: '',
  promptHistoryIndex: null,
  terminalOpen: false,
  gitByPath: {},
  startersByPath: {},
  agentFilterMode: 'all',
  agentSort: 'name',
};

export function touchTab(chatId: string): void {
  state.openTabs = [chatId, ...state.openTabs.filter((id) => id !== chatId)];
  state.unreadChats.delete(chatId);
}

export function currentAgent(): DetectedAgent | undefined {
  const view = state.view;
  if (view.name !== 'agent') return undefined;
  return state.snapshot?.agents.find((agent) => agent.id === view.agentId);
}

export function currentProject(): ProjectRecord | undefined {
  const view = state.view;
  if (view.name !== 'agent' || !view.projectId) return undefined;
  return state.snapshot?.projects.find(
    (project) => project.id === view.projectId,
  );
}

export function agentProjects(agentId: string): ProjectRecord[] {
  return (state.snapshot?.projects ?? [])
    .filter((project) => project.agentId === agentId)
    .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
}

export function projectChats(projectId: string) {
  return (state.snapshot?.chats ?? [])
    .filter((chat) => chat.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function agentChats(agentId: string) {
  return (state.snapshot?.chats ?? [])
    .filter((chat) => chat.agentId === agentId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function chatOf(id: string) {
  return state.snapshot?.chats.find((chat) => chat.id === id);
}

export function installStateOf(agentId: string): InstallState | undefined {
  return state.snapshot?.installs.find((item) => item.agentId === agentId);
}

export function isInstalling(agentId: string): boolean {
  return installStateOf(agentId)?.status === 'running';
}

export function navigate(view: ViewState): void {
  state.view = view;
}
