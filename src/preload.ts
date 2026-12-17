import { contextBridge, ipcRenderer } from 'electron';
import type {
  AgentControlApi,
  AppSnapshot,
  ChatEvent,
  CustomAgentInput,
  InstallEvent,
  SettingsPatch,
} from './shared/types';

const api: AgentControlApi = {
  getSnapshot: () => ipcRenderer.invoke('app:snapshot'),

  rescanAgents: () => ipcRenderer.invoke('agents:rescan'),
  testAgent: (agentId: string) => ipcRenderer.invoke('agents:test', agentId),
  addCustomAgent: (input: CustomAgentInput) =>
    ipcRenderer.invoke('agents:add', input),
  removeCustomAgent: (agentId: string) =>
    ipcRenderer.invoke('agents:remove', agentId),
  installAgent: (agentId: string) =>
    ipcRenderer.invoke('agents:install', agentId),
  cancelInstall: (agentId: string) =>
    ipcRenderer.invoke('agents:install-cancel', agentId),

  pickFolder: () => ipcRenderer.invoke('project:pick-folder'),
  revealFolder: (path: string) => ipcRenderer.invoke('project:reveal', path),
  createProject: (input) => ipcRenderer.invoke('project:create', input),
  renameProject: (projectId: string, name: string) =>
    ipcRenderer.invoke('project:rename', { projectId, name }),
  deleteProject: (projectId: string) =>
    ipcRenderer.invoke('project:delete', projectId),

  createChat: (input) => ipcRenderer.invoke('chat:create', input),
  getChat: (chatId: string) => ipcRenderer.invoke('chat:get', chatId),
  renameChat: (chatId: string, title: string) =>
    ipcRenderer.invoke('chat:rename', { chatId, title }),
  deleteChat: (chatId: string) => ipcRenderer.invoke('chat:delete', chatId),
  openChat: (chatId: string) => ipcRenderer.invoke('chat:open', chatId),
  listAgentSessions: (input) => ipcRenderer.invoke('sessions:list', input),
  resumeAgentSession: (input) => ipcRenderer.invoke('sessions:resume', input),
  closeChat: (chatId: string) => ipcRenderer.invoke('chat:close', chatId),
  sendPrompt: (chatId: string, text: string, attachments, resources) =>
    ipcRenderer.invoke('chat:prompt', { chatId, text, attachments, resources }),
  setQueuedPrompts: (chatId: string, prompts) =>
    ipcRenderer.invoke('chat:queue', { chatId, prompts }),
  cancelPrompt: (chatId: string) => ipcRenderer.invoke('chat:cancel', chatId),
  respondPermission: (input) => ipcRenderer.invoke('chat:permission', input),
  setConfigOption: (input) => ipcRenderer.invoke('chat:config', input),
  setAutoApprove: (agentId: string, enabled: boolean) =>
    ipcRenderer.invoke('settings:auto-approve', { agentId, enabled }),
  updateSettings: (patch: SettingsPatch) =>
    ipcRenderer.invoke('settings:update', patch),
  searchChats: (query: string) => ipcRenderer.invoke('chats:search', query),
  listProjectFiles: (input) => ipcRenderer.invoke('project:files', input),
  gitInfo: (path: string) => ipcRenderer.invoke('project:git', path),
  starterPrompts: (path: string) =>
    ipcRenderer.invoke('project:starters', path),
  usageStats: () => ipcRenderer.invoke('stats:usage'),
  diagnostics: () => ipcRenderer.invoke('app:diagnostics'),
  checkForUpdates: () => ipcRenderer.invoke('app:update-check'),
  checkAgentVersion: (agentId: string) =>
    ipcRenderer.invoke('agents:version', agentId),
  updateAgent: (agentId: string) =>
    ipcRenderer.invoke('agents:update', agentId),
  uninstallAgent: (agentId: string) =>
    ipcRenderer.invoke('agents:uninstall', agentId),
  forkChat: (chatId: string) => ipcRenderer.invoke('chat:fork', chatId),
  truncateChatFrom: (chatId: string, itemId: string) =>
    ipcRenderer.invoke('chat:truncate', { chatId, itemId }),
  setChatFlags: (chatId, flags) =>
    ipcRenderer.invoke('chat:flags', { chatId, flags }),
  setProjectFlags: (projectId, flags) =>
    ipcRenderer.invoke('project:flags', { projectId, flags }),
  clearTranscripts: () => ipcRenderer.invoke('data:clear-transcripts'),
  storageStats: () => ipcRenderer.invoke('data:storage'),
  openFile: (path: string) => ipcRenderer.invoke('file:open', path),

  transcribeAudio: (input: { audio: ArrayBuffer; mimeType: string }) =>
    ipcRenderer.invoke('voice:transcribe', input),

  onInstallEvent: (listener: (event: InstallEvent) => void) => {
    const handler = (_event: unknown, value: InstallEvent) => listener(value);
    ipcRenderer.on('install:event', handler);
    return () => ipcRenderer.removeListener('install:event', handler);
  },

  onChatEvent: (listener: (event: ChatEvent) => void) => {
    const handler = (_event: unknown, value: ChatEvent) => listener(value);
    ipcRenderer.on('chat:event', handler);
    return () => ipcRenderer.removeListener('chat:event', handler);
  },

  onSnapshot: (listener: (snapshot: AppSnapshot) => void) => {
    const handler = (_event: unknown, value: AppSnapshot) => listener(value);
    ipcRenderer.on('app:snapshot', handler);
    return () => ipcRenderer.removeListener('app:snapshot', handler);
  },
};

contextBridge.exposeInMainWorld('agentControl', api);
