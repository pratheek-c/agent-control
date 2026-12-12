import './index.css';

import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_PROMPT,
} from './shared/limits';
import type {
  AgentSessionSummary,
  AppSnapshot,
  ChatEvent,
  CustomAgentInput,
  InstallEvent,
  PromptAttachmentInput,
  SettingsPatch,
  ThemePreference,
} from './shared/types';
import {
  agentSetupModalHtml,
  probeModalHtml,
  refreshAgentsView,
  renderAgentsView,
} from './renderer/agents';
import {
  applyChatEvent,
  modelOption,
  refreshCommandsDom,
} from './renderer/chat';
import { renderAttachmentDrafts, renderQueuedPrompts } from './renderer/drafts';
import {
  closeModal,
  copyText,
  escapeAttr,
  escapeHtml,
  formatRelative,
  icons,
  openModal,
  shortPath,
  toast,
} from './renderer/format';
import { agentMark } from './renderer/marks';
import { patchFromSetting, renderSettingsView } from './renderer/settings';
import {
  type AttachmentDraft,
  agentProjects,
  currentAgent,
  currentProject,
  navigate,
  state,
} from './renderer/state';
import { toggleVoice, syncVoiceUi } from './renderer/voice';
import {
  refreshMainPane,
  refreshSidebar,
  renderWorkspace,
  resizeComposer,
} from './renderer/workspace';

const api = window.agentControl;

/* ------------------------------------------------------------------ */
/* Theme & rail                                                       */
/* ------------------------------------------------------------------ */

function resolveTheme(preference: ThemePreference): 'light' | 'dark' {
  if (preference === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }
  return preference;
}

function applyTheme(preference: ThemePreference): void {
  const resolved = resolveTheme(preference);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePreference = preference;
  root.style.colorScheme = resolved;
}

function currentThemePreference(): ThemePreference {
  return state.snapshot?.settings.theme ?? 'system';
}

function renderRail(): void {
  const rail = document.getElementById('rail');
  if (!rail) return;
  const view = state.view.name;
  const agentsActive = view === 'agents' || view === 'agent';
  const settingsActive = view === 'settings';
  const resolved = resolveTheme(currentThemePreference());
  const themeIcon = resolved === 'dark' ? icons.sun : icons.moon;
  const scanning = state.snapshot?.scanning;

  rail.innerHTML = `
    <div class="rail-mark" title="Agent Control">${icons.logo}</div>
    <nav class="rail-nav" aria-label="Primary">
      <button class="rail-btn ${agentsActive ? 'active' : ''}" data-action="open-agents" title="Agents" aria-label="Agents">${icons.layers}</button>
      <button class="rail-btn ${settingsActive ? 'active' : ''}" data-action="open-settings" title="Settings" aria-label="Settings">${icons.settings}</button>
    </nav>
    <div class="rail-foot">
      <button class="rail-btn" data-action="toggle-theme" title="Switch light / dark" aria-label="Switch theme">${themeIcon}</button>
      <button class="rail-btn ${scanning ? 'spinning' : ''}" data-action="rescan" title="Rescan installed agents" aria-label="Rescan installed agents">${icons.refresh}</button>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                          */
/* ------------------------------------------------------------------ */

function renderRoute(): void {
  applyTheme(currentThemePreference());
  renderRail();

  if (state.view.name === 'agents') {
    document.title = 'Agents · Agent Control';
    renderAgentsView();
    return;
  }
  if (state.view.name === 'settings') {
    document.title = 'Settings · Agent Control';
    renderSettingsView();
    syncVoiceUi();
    return;
  }
  const agent = currentAgent();
  document.title = agent ? `${agent.name} · Agent Control` : 'Agent Control';
  renderWorkspace();
}

function focusComposer(): void {
  const input = document.querySelector<HTMLTextAreaElement>(
    '[data-role="input"]',
  );
  if (!input) return;
  resizeComposer(input);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/* ------------------------------------------------------------------ */
/* Snapshot                                                           */
/* ------------------------------------------------------------------ */

function handleSnapshot(snapshot: AppSnapshot): void {
  state.snapshot = snapshot;
  applyTheme(snapshot.settings.theme);

  const view = state.view;
  if (view.name === 'agents') {
    renderRail();
    if (!document.querySelector('.agents-view')) renderRoute();
    else refreshAgentsView();
    return;
  }
  if (view.name === 'settings') {
    renderRail();
    return;
  }

  const agent = snapshot.agents.find(
    (candidate) => candidate.id === view.agentId,
  );
  if (!agent) {
    navigate({ name: 'agents' });
    state.chat = null;
    renderRoute();
    return;
  }

  refreshSidebar();

  if (
    view.projectId &&
    !snapshot.projects.some((project) => project.id === view.projectId)
  ) {
    view.projectId = undefined;
    view.chatId = undefined;
    state.chat = null;
    refreshSidebar();
    refreshMainPane();
    return;
  }

  if (view.chatId) {
    const summary = snapshot.chats.find((chat) => chat.id === view.chatId);
    if (!summary) {
      view.chatId = undefined;
      state.chat = null;
      refreshSidebar();
      refreshMainPane();
      return;
    }
    if (state.chat && summary.title !== state.chat.record.title) {
      state.chat.record.title = summary.title;
      const title = document.querySelector('[data-role="chat-title"]');
      if (title) title.textContent = summary.title;
    }
  }
}

function handleChatEvent(event: ChatEvent): void {
  if (!state.chat || event.chatId !== state.chat.record.id) return;
  const previousStatus = state.chat.status;
  applyChatEvent(event);
  if (
    previousStatus === 'thinking' &&
    (state.chat.status === 'ready' || state.chat.status === 'closed')
  ) {
    void flushSteeringQueue(state.chat.record.id);
  }
}

/* ------------------------------------------------------------------ */
/* Chat lifecycle                                                     */
/* ------------------------------------------------------------------ */

async function loadChat(chatId: string): Promise<void> {
  const record = await api.getChat(chatId);
  if (!record) {
    toast('Chat not found', 'error');
    return;
  }

  state.activePopup = null;
  state.popupQuery = '';
  state.chat = {
    record,
    status: 'starting',
    configOptions: record.configOptions ?? [],
    commands: record.availableCommands ?? [],
    modes: record.modes,
    usage: record.usage,
    permission: null,
    logs: [],
    resumed: false,
    replayed: false,
  };
  state.queuedPrompts[chatId] = record.queuedPrompts ?? [];

  refreshSidebar();
  refreshMainPane();

  try {
    const result = await api.openChat(chatId);
    if (!state.chat || state.chat.record.id !== chatId) return;
    state.chat.record = result.chat;
    state.chat.sessionId = result.chat.acpSessionId;
    refreshMainPane();
    const transcript = document.querySelector<HTMLElement>(
      '[data-role="transcript"]',
    );
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
    if (!state.chat.permission) focusComposer();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!state.chat || state.chat.record.id !== chatId) return;
    state.chat.status = 'error';
    state.chat.error = message;
    refreshMainPane();
    toast(message, 'error');
  }
}

async function openChatById(chatId: string): Promise<void> {
  if (state.view.name !== 'agent') return;
  const summary = state.snapshot?.chats.find((chat) => chat.id === chatId);
  if (summary) state.view.projectId = summary.projectId;
  state.view.chatId = chatId;
  await loadChat(chatId);
}

async function createChat(projectId: string): Promise<void> {
  if (state.view.name !== 'agent') return;
  try {
    const chat = await api.createChat({ projectId });
    state.snapshot = await api.getSnapshot();
    state.view.projectId = projectId;
    state.view.chatId = chat.id;
    refreshSidebar();
    await loadChat(chat.id);
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Actions                                                            */
/* ------------------------------------------------------------------ */

async function rescan(): Promise<void> {
  closeModal();
  if (state.snapshot) state.snapshot.scanning = true;
  if (state.view.name === 'agents') refreshAgentsView();
  renderRail();
  try {
    state.snapshot = await api.rescanAgents();
    refreshAgentsView();
    renderRail();
    if (state.view.name === 'agent') refreshSidebar();
    const detected = state.snapshot.agents.filter(
      (agent) => agent.detected,
    ).length;
    toast(
      `Scan complete · ${detected} agent${detected === 1 ? '' : 's'} detected`,
      'success',
    );
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

function openAgent(agentId: string): void {
  closeModal();
  const agent = state.snapshot?.agents.find(
    (candidate) => candidate.id === agentId,
  );
  if (!agent) return;
  if (!agent.detected) {
    showAgentSetup(agentId);
    return;
  }
  const projects = agentProjects(agentId);
  navigate({
    name: 'agent',
    agentId,
    projectId: projects[0]?.id,
  });
  state.chat = null;
  renderRoute();
}

function showAgentSetup(agentId: string): void {
  const agent = state.snapshot?.agents.find(
    (candidate) => candidate.id === agentId,
  );
  if (!agent) return;
  const modal = openModal(agentSetupModalHtml(agent));
  modal.dataset.agentModal = agent.id;
  const log = modal.querySelector<HTMLElement>('[data-role="install-log"]');
  if (log) log.scrollTop = log.scrollHeight;
}

function handleInstallEvent(event: InstallEvent): void {
  if (!state.snapshot) return;
  if (event.type === 'log') {
    const current = state.snapshot.installs.find(
      (item) => item.agentId === event.agentId,
    );
    if (!current) return;
    current.logs = [...current.logs, event.line].slice(-400);
    refreshInstallUi(event.agentId);
    return;
  }

  const next = event.state;
  const installs = state.snapshot.installs
    .filter((item) => item.agentId !== next.agentId)
    .concat(next);
  state.snapshot.installs = installs;

  if (next.status === 'succeeded') {
    toast('Installed. Rescanning for the new agent…', 'success');
  } else if (next.status === 'failed') {
    toast(next.error ?? 'Installation failed', 'error');
  }
  refreshInstallUi(next.agentId);
}

/** Re-render the setup dialog + agent list while an install is running. */
function refreshInstallUi(agentId: string): void {
  const agent = state.snapshot?.agents.find(
    (candidate) => candidate.id === agentId,
  );
  if (!agent) return;
  const modal = document.querySelector<HTMLElement>(
    `[data-agent-modal="${CSS.escape(agentId)}"]`,
  );
  if (modal) {
    const scroll = modal.scrollTop;
    modal.innerHTML = agentSetupModalHtml(agent);
    modal.scrollTop = scroll;
    const log = modal.querySelector<HTMLElement>('[data-role="install-log"]');
    if (log) log.scrollTop = log.scrollHeight;
  }
  if (state.view.name === 'agents') refreshAgentsView();
}

async function testAgent(agentId: string, background = false): Promise<void> {
  const agent = state.snapshot?.agents.find(
    (candidate) => candidate.id === agentId,
  );
  if (!agent) return;

  if (!background) {
    openModal(probeModalHtml({ ...agent, probe: undefined }));
  }

  try {
    const updated = await api.testAgent(agentId);
    if (state.snapshot) {
      const index = state.snapshot.agents.findIndex(
        (candidate) => candidate.id === agentId,
      );
      if (index >= 0) state.snapshot.agents[index] = updated;
    }
    if (state.view.name === 'agents') refreshAgentsView();
    if (!background) openModal(probeModalHtml(updated));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    toast(message, 'error');
    if (!background) closeModal();
  }
}

async function installAgentAction(agentId: string): Promise<void> {
  if (!state.snapshot) return;
  const agent = state.snapshot.agents.find(
    (candidate) => candidate.id === agentId,
  );
  if (!agent) return;
  if (agent.detected) {
    toast(`${agent.name} is already installed`, 'info');
    return;
  }
  try {
    const next = await api.installAgent(agentId);
    state.snapshot.installs = state.snapshot.installs
      .filter((item) => item.agentId !== agentId)
      .concat(next);
    showAgentSetup(agentId);
    if (state.view.name === 'agents') refreshAgentsView();
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

async function cancelInstallAction(agentId: string): Promise<void> {
  try {
    await api.cancelInstall(agentId);
    toast('Installation cancelled', 'info');
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

async function saveSettings(
  patch: SettingsPatch,
  rerender = false,
): Promise<boolean> {
  try {
    state.snapshot = await api.updateSettings(patch);
    applyTheme(state.snapshot.settings.theme);
    renderRail();
    if (rerender && state.view.name === 'settings') {
      renderSettingsView();
      syncVoiceUi();
    }
    return true;
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
    return false;
  }
}

async function setTheme(theme: ThemePreference): Promise<void> {
  await saveSettings({ theme }, state.view.name === 'settings');
}

async function toggleTheme(): Promise<void> {
  const resolved = resolveTheme(currentThemePreference());
  await setTheme(resolved === 'dark' ? 'light' : 'dark');
}

function insertTranscript(text: string): void {
  const input = document.querySelector<HTMLTextAreaElement>(
    '[data-role="input"]',
  );
  if (!input || !state.chat) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  const prefix = before && !/\s$/.test(before) ? ' ' : '';
  const next = before + prefix + text + after;
  const caret = start + prefix.length + text.length;
  input.value = next;
  input.focus();
  input.setSelectionRange(caret, caret);
  state.drafts[state.chat.record.id] = next;
  resizeComposer(input);
}

function openSettings(): void {
  closeModal();
  navigate({ name: 'settings' });
  renderRoute();
}

async function chooseProject(): Promise<void> {
  if (state.view.name !== 'agent') return;
  const folder = await api.pickFolder();
  if (!folder) return;
  try {
    const project = await api.createProject({
      agentId: state.view.agentId,
      path: folder,
    });
    state.snapshot = await api.getSnapshot();
    state.view.projectId = project.id;
    state.view.chatId = undefined;
    state.chat = null;
    refreshSidebar();
    refreshMainPane();
    toast(`Project “${project.name}” added`, 'success');
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

function selectProject(projectId: string | undefined): void {
  if (state.view.name !== 'agent') return;
  state.view.projectId = projectId;
  state.view.chatId = undefined;
  state.chat = null;
  refreshSidebar();
  refreshMainPane();
}

function confirmThen(
  title: string,
  message: string,
  label: string,
  action: () => Promise<void> | void,
): void {
  const modal = openModal(`
    <div class="modal-head">
      <h2>${escapeHtml(title)}</h2>
      <button class="icon-btn modal-close" data-close>${icons.close}</button>
    </div>
    <p class="modal-sub">${escapeHtml(message)}</p>
    <div class="modal-actions">
      <span class="spacer"></span>
      <button class="btn" data-close>Cancel</button>
      <button class="btn danger" data-confirm>${escapeHtml(label)}</button>
    </div>`);
  modal.querySelector('[data-confirm]')?.addEventListener('click', async () => {
    closeModal();
    try {
      await action();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  });
}

function deleteProject(projectId: string): void {
  const project = state.snapshot?.projects.find(
    (candidate) => candidate.id === projectId,
  );
  if (!project) return;
  confirmThen(
    'Delete project?',
    `This removes “${project.name}” and all of its chats from Agent Control. The folder on disk is left untouched.`,
    'Delete project',
    async () => {
      state.snapshot = await api.deleteProject(projectId);
      if (state.view.name === 'agent' && state.view.projectId === projectId) {
        state.view.projectId = undefined;
        state.view.chatId = undefined;
        state.chat = null;
      }
      refreshSidebar();
      refreshMainPane();
      toast('Project deleted', 'success');
    },
  );
}

function renameProject(projectId: string): void {
  const project = state.snapshot?.projects.find(
    (candidate) => candidate.id === projectId,
  );
  if (!project) return;
  const modal = openModal(`
    <div class="modal-head">
      <h2>Rename project</h2>
      <button class="icon-btn modal-close" data-close>${icons.close}</button>
    </div>
    <form class="modal-form" data-form>
      <label class="field"><span class="field-label">Project name</span>
        <input name="name" value="${escapeAttr(project.name)}" required maxlength="80">
      </label>
      <div class="modal-actions">
        <span class="spacer"></span>
        <button type="button" class="btn" data-close>Cancel</button>
        <button type="submit" class="btn accent">Save</button>
      </div>
    </form>`);
  const form = modal.querySelector('form');
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = new FormData(form).get('name');
    if (typeof value !== 'string' || !value.trim()) return;
    state.snapshot = await api.renameProject(projectId, value.trim());
    closeModal();
    refreshSidebar();
    refreshMainPane();
  });
}

function deleteChat(chatId: string): void {
  const summary = state.snapshot?.chats.find((chat) => chat.id === chatId);
  if (!summary) return;
  confirmThen(
    'Delete chat?',
    'The transcript and ACP session reference will be removed. This cannot be undone.',
    'Delete chat',
    async () => {
      state.snapshot = await api.deleteChat(chatId);
      if (state.view.name === 'agent' && state.view.chatId === chatId) {
        state.view.chatId = undefined;
        state.chat = null;
      }
      refreshSidebar();
      refreshMainPane();
    },
  );
}

async function closeChat(): Promise<void> {
  if (!state.chat) return;
  const chatId = state.chat.record.id;
  await api.closeChat(chatId);
  applyChatEvent({ type: 'status', chatId, status: 'closed' });
}

async function attachmentsFromDrafts(
  drafts: AttachmentDraft[],
): Promise<PromptAttachmentInput[]> {
  const files: PromptAttachmentInput[] = [];
  for (const draft of drafts) {
    try {
      const { data, previewDataUrl } = await fileToAttachment(draft);
      files.push({
        name: draft.file.name || 'pasted-image.png',
        mimeType: draft.file.type || 'application/octet-stream',
        data,
        ...(previewDataUrl ? { previewDataUrl } : {}),
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  }
  return files;
}

async function sendPrompt(): Promise<void> {
  const chat = state.chat;
  if (!chat) return;
  const input = document.querySelector<HTMLTextAreaElement>(
    '[data-role="input"]',
  );
  const text = (input?.value ?? state.drafts[chat.record.id] ?? '').trim();
  const drafts = state.attachmentDrafts[chat.record.id] ?? [];
  if (!text && drafts.length === 0) return;

  const willQueue = chat.status === 'thinking' || chat.status === 'starting';
  if (
    willQueue &&
    (state.queuedPrompts[chat.record.id]?.length ?? 0) >= MAX_QUEUED_PROMPTS
  ) {
    toast(`You can queue at most ${MAX_QUEUED_PROMPTS} messages`, 'error');
    return;
  }

  // `/resume` is a native agent command, not a prompt: open the session picker.
  if (/^\/resume(\s|$)/i.test(text)) {
    state.drafts[chat.record.id] = '';
    if (input) {
      input.value = '';
      resizeComposer(input);
    }
    closePopups();
    void browseSessions();
    return;
  }

  // Clear immediately — the prompt request can run for minutes, and the
  // composer must not keep showing text that has already been sent.
  state.drafts[chat.record.id] = '';
  state.attachmentDrafts[chat.record.id] = [];
  renderAttachmentDrafts();
  if (input) {
    input.value = '';
    resizeComposer(input);
  }
  closePopups();

  const files = await attachmentsFromDrafts(drafts);
  if (!text && files.length === 0) return;

  // Steering: while the agent is working, queue the message and send it after
  // the current turn finishes.
  if (willQueue) {
    const queue = state.queuedPrompts[chat.record.id] ?? [];
    queue.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      text,
      attachments: files,
    });
    state.queuedPrompts[chat.record.id] = queue;
    renderQueuedPrompts();
    persistQueue(chat.record.id);
    toast('Steering queued — will send after this turn', 'info');
    return;
  }

  const delivered = await deliverPrompt(chat.record.id, text, files);
  if (!delivered) {
    state.drafts[chat.record.id] = text;
    state.attachmentDrafts[chat.record.id] = drafts;
    renderAttachmentDrafts();
    if (input) {
      input.value = text;
      resizeComposer(input);
    }
  }
}

async function deliverPrompt(
  chatId: string,
  text: string,
  files: PromptAttachmentInput[],
): Promise<boolean> {
  try {
    await api.sendPrompt(chatId, text, files);
    return true;
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
    return false;
  }
}

async function flushSteeringQueue(chatId: string): Promise<void> {
  if (state.flushingQueues.has(chatId)) return;
  state.flushingQueues.add(chatId);
  try {
    let queue = state.queuedPrompts[chatId] ?? [];
    while (queue.length > 0 && state.chat?.record.id === chatId) {
      const next = queue[0];
      const delivered = await deliverPrompt(
        chatId,
        next.text,
        next.attachments,
      );
      queue = state.queuedPrompts[chatId] ?? [];
      if (queue[0]?.id !== next.id) break;
      queue.shift();
      state.queuedPrompts[chatId] = queue;
      renderQueuedPrompts();
      persistQueue(chatId);
      if (!delivered) break;
      // Wait for this steered turn to finish before sending the next one.
      await new Promise<void>((resolve) => {
        const check = window.setInterval(() => {
          if (
            state.chat?.record.id !== chatId ||
            state.chat.status !== 'thinking'
          ) {
            clearInterval(check);
            resolve();
          }
        }, 120);
      });
    }
  } finally {
    state.flushingQueues.delete(chatId);
  }
}

function removeQueuedPrompt(id: string): void {
  const chat = state.chat;
  if (!chat) return;
  state.queuedPrompts[chat.record.id] = (
    state.queuedPrompts[chat.record.id] ?? []
  ).filter((item) => item.id !== id);
  renderQueuedPrompts();
  persistQueue(chat.record.id);
}

function persistQueue(chatId: string): void {
  void api
    .setQueuedPrompts(chatId, state.queuedPrompts[chatId] ?? [])
    .catch((error: unknown) =>
      toast(error instanceof Error ? error.message : String(error), 'error'),
    );
}

async function selectMode(value: string): Promise<void> {
  const chat = state.chat;
  if (!chat) return;
  closePopups();
  try {
    await api.setConfigOption({
      chatId: chat.record.id,
      configId: 'mode',
      value,
    });
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

async function insertCommand(command: string): Promise<void> {
  const input = document.querySelector<HTMLTextAreaElement>(
    '[data-role="input"]',
  );
  if (!input || !state.chat) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.value = input.value.slice(0, start) + command + input.value.slice(end);
  input.focus();
  input.setSelectionRange(start + command.length, start + command.length);
  state.drafts[state.chat.record.id] = input.value;
  resizeComposer(input);
}

function closePopups(): void {
  if (!state.activePopup) return;
  state.activePopup = null;
  state.popupQuery = '';
  refreshCommandsDom();
}

function openPopup(kind: 'commands' | 'model' | 'mode', query = ''): void {
  if (state.activePopup === kind && kind !== 'commands') {
    closePopups();
    return;
  }
  state.activePopup = kind;
  state.popupQuery = query;
  refreshCommandsDom();
  const search = document.querySelector<HTMLInputElement>(
    '[data-role="popup-search"]',
  );
  if (search) {
    search.focus();
    search.setSelectionRange(search.value.length, search.value.length);
  }
}

async function selectModel(value: string): Promise<void> {
  const chat = state.chat;
  const option = modelOption();
  if (!chat || !option) return;
  closePopups();
  try {
    await api.setConfigOption({
      chatId: chat.record.id,
      configId: option.id,
      value,
    });
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Attachments                                                         */
/* ------------------------------------------------------------------ */

const MAX_QUEUED_PROMPTS = 20;

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function fileToAttachment(draft: AttachmentDraft): Promise<{
  data: string;
  previewDataUrl?: string;
}> {
  const file = draft.file;
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(
      `“${file.name}” is ${formatBytes(file.size)}; the limit is ${
        MAX_ATTACHMENT_BYTES / 1048576
      } MB.`,
    );
  }
  const dataUrl = draft.dataUrl ?? (await readAsDataUrl(file));
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error(`Could not encode ${file.name}`);
  const mimeType =
    file.type ||
    dataUrl.slice(5, dataUrl.indexOf(';')) ||
    'application/octet-stream';
  const previewDataUrl = mimeType.startsWith('image/') ? dataUrl : undefined;
  return {
    data: dataUrl.slice(comma + 1),
    ...(previewDataUrl ? { previewDataUrl } : {}),
  };
}

async function stageFiles(files: File[]): Promise<void> {
  const chat = state.chat;
  if (!chat || files.length === 0) return;
  const drafts = state.attachmentDrafts[chat.record.id] ?? [];
  for (const file of files) {
    if (drafts.length >= MAX_ATTACHMENTS_PER_PROMPT) {
      toast(
        `You can attach at most ${MAX_ATTACHMENTS_PER_PROMPT} files`,
        'error',
      );
      break;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      toast(
        `“${file.name}” is too large (${
          MAX_ATTACHMENT_BYTES / 1048576
        } MB limit)`,
        'error',
      );
      continue;
    }
    if (
      drafts.some(
        (draft) =>
          draft.file.name === file.name && draft.file.size === file.size,
      )
    ) {
      continue;
    }
    // Use a data URL, not a blob URL: the renderer CSP only allows data:
    // images and blob previews were silently blocked.
    const dataUrl = file.type.startsWith('image/')
      ? await readAsDataUrl(file)
      : undefined;
    drafts.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file,
      ...(dataUrl ? { dataUrl, previewUrl: dataUrl } : {}),
    });
  }
  state.attachmentDrafts[chat.record.id] = drafts;
  renderAttachmentDrafts();
  focusComposer();
}

function removeAttachment(id: string): void {
  const chat = state.chat;
  if (!chat) return;
  const drafts = state.attachmentDrafts[chat.record.id] ?? [];
  const index = drafts.findIndex((draft) => draft.id === id);
  if (index < 0) return;
  drafts.splice(index, 1);
  state.attachmentDrafts[chat.record.id] = drafts;
  renderAttachmentDrafts();
}

function pickFiles(): void {
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.addEventListener('change', () => {
    if (picker.files) stageFiles(Array.from(picker.files));
  });
  picker.click();
}

function sessionRow(
  session: AgentSessionSummary,
  currentSessionId: string | undefined,
): string {
  const current = session.sessionId === currentSessionId;
  const title =
    session.title?.trim() || `Session ${session.sessionId.slice(0, 8)}`;
  const updated = session.updatedAt
    ? formatRelative(session.updatedAt)
    : 'unknown time';
  const meta = `${updated} · ${shortPath(session.cwd, 48)}`;
  if (current) {
    return `<div class="session-row current">
      <span class="session-row-icon">${icons.history}</span>
      <span class="session-row-copy">
        <span class="session-row-title">${escapeHtml(title)}</span>
        <span class="session-row-meta">${escapeHtml(meta)}</span>
      </span>
      <span class="session-row-tag">Current</span>
    </div>`;
  }
  return `<button class="session-row" data-action="resume-session" data-session="${escapeAttr(session.sessionId)}" data-title="${escapeAttr(session.title ?? '')}">
    <span class="session-row-icon">${icons.history}</span>
    <span class="session-row-copy">
      <span class="session-row-title">${escapeHtml(title)}</span>
      <span class="session-row-meta">${escapeHtml(meta)}</span>
    </span>
    <span class="session-row-go">Resume ${icons.chevron}</span>
  </button>`;
}

async function browseSessions(): Promise<void> {
  const chat = state.chat;
  if (!chat) return;
  const agent = currentAgent();
  const project = currentProject();
  const modal = openModal(`
    <div class="modal-head">
      ${agentMark(agent)}
      <div>
        <h2>Resume a session</h2>
        <div class="muted">${escapeHtml(agent?.name ?? 'Agent')} · ${escapeHtml(project?.name ?? '')}</div>
      </div>
      <button class="icon-btn modal-close" data-close aria-label="Close">${icons.close}</button>
    </div>
    <p class="modal-sub">Sessions ${escapeHtml(agent?.name ?? 'the agent')} remembers for this folder. Resuming replays the transcript into this chat.</p>
    <div class="session-list" data-role="session-list">
      <div class="loading-block"><span class="spinner"></span>Reading sessions…</div>
    </div>
    <div class="modal-actions">
      <span class="muted">Tip: type <code>/resume</code> in the composer.</span>
      <span class="spacer"></span>
      <button class="btn" data-close>Close</button>
    </div>`);

  const list = modal.querySelector<HTMLElement>('[data-role="session-list"]');
  if (!list) return;

  try {
    const result = await api.listAgentSessions({ chatId: chat.record.id });
    if (!result.sessions.length) {
      list.innerHTML = `<div class="session-empty">${icons.history}<strong>No earlier sessions</strong><span>Sessions appear here once ${escapeHtml(agent?.name ?? 'the agent')} has run in this folder.</span></div>`;
      return;
    }
    list.innerHTML = result.sessions
      .map((session) => sessionRow(session, chat.sessionId))
      .join('');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    list.innerHTML = `<div class="modal-note">${icons.alert}<span>${escapeHtml(message)}</span></div>`;
  }
}

async function resumeSession(
  chatId: string,
  sessionId: string,
  title: string,
): Promise<void> {
  const list = document.querySelector<HTMLElement>(
    '[data-role="session-list"]',
  );
  const label = title.trim() || 'session';
  if (list) {
    list.innerHTML = `<div class="loading-block"><span class="spinner"></span>Restoring “${escapeHtml(
      label.length > 60 ? `${label.slice(0, 59)}…` : label,
    )}”…<span class="muted">the agent is replaying its history</span></div>`;
  }
  try {
    await api.resumeAgentSession({
      chatId,
      sessionId,
      title: title || undefined,
    });
    state.snapshot = await api.getSnapshot();
    await loadChat(chatId);
    refreshSidebar();
    closeModal();
    toast('Session resumed', 'success');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (list) {
      list.innerHTML = `<div class="modal-note">${icons.alert}<span>${escapeHtml(message)}</span></div>`;
    }
    toast(message, 'error');
  }
}

function showLogs(): void {
  if (!state.chat) return;
  const lines = state.chat.logs;
  const modal = openModal(`
    <div class="modal-head">
      <h2>Session log</h2>
      <button class="icon-btn modal-close" data-close>${icons.close}</button>
    </div>
    <p class="modal-sub">Recent stderr and protocol messages from the agent process. Useful when an agent misbehaves.</p>
    <pre class="log-view">${lines.length ? escapeHtml(lines.slice(-200).join('\n')) : 'No log output yet.'}</pre>
    <div class="modal-actions">
      <span class="spacer"></span>
      <button class="btn" data-close>Close</button>
    </div>`);
  const log = modal.querySelector('.log-view');
  if (log) log.scrollTop = log.scrollHeight;
}

function showAddAgent(): void {
  const modal = openModal(`
    <div class="modal-head">
      <h2>Add a custom agent</h2>
      <button class="icon-btn modal-close" data-close>${icons.close}</button>
    </div>
    <p class="modal-sub">Point Agent Control at any executable that speaks ACP over stdio. The command is resolved on your PATH.</p>
    <form class="modal-form" data-form>
      <div class="form-row">
        <label class="field"><span class="field-label">Display name</span>
          <input name="name" placeholder="My agent" required maxlength="60">
        </label>
        <label class="field narrow"><span class="field-label">Glyph</span>
          <input name="glyph" placeholder="MA" maxlength="3">
        </label>
      </div>
      <label class="field"><span class="field-label">Command</span>
        <input name="command" placeholder="my-agent" required spellcheck="false">
      </label>
      <label class="field"><span class="field-label">Arguments</span>
        <input name="args" placeholder="acp --stdio" spellcheck="false">
      </label>
      <label class="field"><span class="field-label">Description <span class="optional">optional</span></span>
        <input name="description" placeholder="What does this agent do?">
      </label>
      <div class="modal-actions">
        <span class="spacer"></span>
        <button type="button" class="btn" data-close>Cancel</button>
        <button type="submit" class="btn accent">${icons.plus} Add agent</button>
      </div>
    </form>`);

  const form = modal.querySelector('form');
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const command = String(data.get('command') ?? '').trim();
    if (!name || !command) return;
    const args = splitArgs(String(data.get('args') ?? ''));
    const input: CustomAgentInput = {
      name,
      command,
      args,
      glyph: String(data.get('glyph') ?? '').trim() || undefined,
      description: String(data.get('description') ?? '').trim() || undefined,
    };
    try {
      state.snapshot = await api.addCustomAgent(input);
      closeModal();
      if (state.view.name === 'agents') refreshAgentsView();
      else refreshSidebar();
      toast(`${name} added to the catalog`, 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  });
}

function removeCustomAgent(agentId: string): void {
  confirmThen(
    'Remove custom agent?',
    'This only removes the agent from Agent Control. Projects and chats stay in place.',
    'Remove agent',
    async () => {
      state.snapshot = await api.removeCustomAgent(agentId);
      closeModal();
      if (state.view.name === 'agent' && state.view.agentId === agentId) {
        navigate({ name: 'agents' });
        state.chat = null;
        renderRoute();
      } else {
        refreshAgentsView();
      }
    },
  );
}

function splitArgs(value: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (const character of value) {
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (/\s/.test(character)) {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += character;
    }
  }
  if (current) args.push(current);
  return args;
}

/* ------------------------------------------------------------------ */
/* Event wiring                                                       */
/* ------------------------------------------------------------------ */

function handleAction(action: string, element: HTMLElement): void {
  const dataset = element.dataset;
  switch (action) {
    case 'open-agent':
      openAgent(dataset.agent ?? '');
      return;
    case 'open-agents':
      closeModal();
      navigate({ name: 'agents' });
      state.chat = null;
      renderRoute();
      return;
    case 'open-settings':
      openSettings();
      return;
    case 'toggle-theme':
      void toggleTheme();
      return;
    case 'set-theme':
      void setTheme((dataset.theme ?? 'system') as ThemePreference);
      return;
    case 'set-manager':
      void saveSettings(
        {
          packageManager: (dataset.manager ??
            'auto') as SettingsPatch['packageManager'],
        },
        state.view.name === 'settings',
      );
      return;
    case 'agent-install':
      void installAgentAction(dataset.agent ?? '');
      return;
    case 'cancel-install':
      void cancelInstallAction(dataset.agent ?? '');
      return;
    case 'toggle-voice':
      void toggleVoice(dataset.target === 'test' ? 'test' : 'composer');
      return;
    case 'back-agents':
      navigate({ name: 'agents' });
      state.chat = null;
      renderRoute();
      return;
    case 'rescan':
      void rescan();
      return;
    case 'add-agent':
      showAddAgent();
      return;
    case 'agent-setup':
      showAgentSetup(dataset.agent ?? '');
      return;
    case 'test-agent':
      void testAgent(dataset.agent ?? '');
      return;
    case 'toggle-unavailable':
      state.showUnavailable = !state.showUnavailable;
      refreshAgentsView();
      return;
    case 'select-project':
      selectProject(dataset.project || undefined);
      return;
    case 'new-project':
      void chooseProject();
      return;
    case 'rename-project':
      renameProject(dataset.project ?? '');
      return;
    case 'delete-project':
      deleteProject(dataset.project ?? '');
      return;
    case 'new-chat':
      if (dataset.project) void createChat(dataset.project);
      return;
    case 'open-chat':
      void openChatById(dataset.chat ?? '');
      return;
    case 'delete-chat':
      deleteChat(dataset.chat ?? '');
      return;
    case 'close-chat':
      void closeChat();
      return;
    case 'send-prompt':
      void sendPrompt();
      return;
    case 'cancel-prompt':
      if (state.chat) void api.cancelPrompt(state.chat.record.id);
      return;
    case 'permission-option':
      void respondPermission(dataset.option ?? '');
      return;
    case 'insert-command':
      void insertCommand(dataset.command ?? '');
      closePopups();
      return;
    case 'toggle-commands':
      openPopup('commands');
      return;
    case 'toggle-model':
      openPopup('model');
      return;
    case 'toggle-mode':
      openPopup('mode');
      return;
    case 'select-model':
      void selectModel(dataset.value ?? '');
      return;
    case 'select-mode':
      void selectMode(dataset.value ?? '');
      return;
    case 'attach-files':
      pickFiles();
      return;
    case 'remove-attachment':
      removeAttachment(dataset.id ?? '');
      return;
    case 'remove-queued':
      removeQueuedPrompt(dataset.id ?? '');
      return;
    case 'browse-sessions':
      void browseSessions();
      return;
    case 'resume-session':
      if (state.chat) {
        void resumeSession(
          state.chat.record.id,
          dataset.session ?? '',
          dataset.title ?? '',
        );
      }
      return;
    case 'suggest-prompt': {
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-role="input"]',
      );
      if (input && state.chat) {
        input.value = dataset.text ?? '';
        state.drafts[state.chat.record.id] = input.value;
        resizeComposer(input);
        input.focus();
      }
      return;
    }
    case 'show-logs':
      showLogs();
      return;
    case 'reveal':
      if (dataset.path) void api.revealFolder(dataset.path);
      return;
    case 'copy-text':
      if (dataset.text) void copyText(dataset.text);
      return;
    case 'remove-custom-agent':
      removeCustomAgent(dataset.agent ?? '');
      return;
    case 'modal-close':
      closeModal();
      return;
    case 'copy-command':
      return;
    default:
      return;
  }
}

async function respondPermission(optionId: string): Promise<void> {
  const chat = state.chat;
  const permission = chat?.permission;
  if (!chat || !permission) return;
  const requestId = permission.requestId;
  chat.permission = null;
  document.querySelector('[data-role="permission-slot"]')!.innerHTML = '';
  try {
    await api.respondPermission({
      chatId: chat.record.id,
      requestId,
      optionId: optionId || null,
    });
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
}

function wireEvents(): void {
  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    if (target.closest('[data-close]')) {
      closeModal();
      return;
    }

    const actionElement = target.closest<HTMLElement>('[data-action]');
    if (!actionElement) return;
    // Let real links behave normally.
    const action = actionElement.dataset.action ?? '';
    if (!action) return;
    event.preventDefault();
    handleAction(action, actionElement);
  });

  // Close the Tools/model/mode popup when clicking anywhere outside it.
  document.addEventListener('click', (event) => {
    if (!state.activePopup) return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest('[data-role="popup-slot"]') ||
      target.closest(
        '[data-action="toggle-commands"], [data-action="toggle-model"], [data-action="toggle-mode"]',
      )
    )
      return;
    closePopups();
  });

  document.addEventListener('change', (event) => {
    const target = event.target as HTMLInputElement | HTMLSelectElement | null;
    if (!target || !state.chat) return;

    if (target.matches('[data-role="auto-approve"]')) {
      void api.setAutoApprove(
        state.chat.record.agentId,
        (target as HTMLInputElement).checked,
      );
      return;
    }

    if (target.matches('[data-setting]')) {
      const patch = patchFromSetting(
        target as HTMLInputElement | HTMLSelectElement,
      );
      if (!patch) return;
      const providerChanged =
        target.dataset.setting === 'transcription.provider';
      const keyOrCommandChanged =
        target.dataset.setting === 'transcription.apiKey' ||
        target.dataset.setting === 'transcription.command';
      void saveSettings(patch, providerChanged).then((saved) => {
        if (saved && keyOrCommandChanged && state.view.name === 'settings') {
          renderSettingsView();
          syncVoiceUi();
        }
      });
      return;
    }

    if (target.matches('select[data-config]')) {
      const value = target.value;
      void api
        .setConfigOption({
          chatId: state.chat.record.id,
          configId: target.dataset.config ?? '',
          value,
        })
        .catch((error: unknown) =>
          toast(
            error instanceof Error ? error.message : String(error),
            'error',
          ),
        );
      return;
    }

    if (target.matches('select[data-mode]')) {
      void api
        .setConfigOption({
          chatId: state.chat.record.id,
          configId: 'mode',
          value: target.value,
        })
        .catch((error: unknown) =>
          toast(
            error instanceof Error ? error.message : String(error),
            'error',
          ),
        );
      return;
    }

    if (target.matches('input[data-config]')) {
      const checked = (target as HTMLInputElement).checked;
      void api
        .setConfigOption({
          chatId: state.chat.record.id,
          configId: target.dataset.config ?? '',
          value: checked,
        })
        .catch((error: unknown) =>
          toast(
            error instanceof Error ? error.message : String(error),
            'error',
          ),
        );
    }
  });

  document.addEventListener('input', (event) => {
    const target = event.target as
      | HTMLTextAreaElement
      | HTMLInputElement
      | null;
    if (!target) return;

    if (target.id === 'agent-search') {
      state.agentFilter = target.value;
      refreshAgentsView();
      return;
    }

    if (target.matches('[data-role="popup-search"]')) {
      state.popupQuery = target.value;
      refreshCommandsDom();
      const again = document.querySelector<HTMLInputElement>(
        '[data-role="popup-search"]',
      );
      if (again) {
        again.focus();
        again.setSelectionRange(again.value.length, again.value.length);
      }
      return;
    }

    if (target.matches('[data-role="input"]') && state.chat) {
      state.drafts[state.chat.record.id] = target.value;
      resizeComposer(target as HTMLTextAreaElement);
      if (target.value.startsWith('/') && !target.value.includes(' ')) {
        state.popupQuery = target.value.slice(1);
        if (state.activePopup !== 'commands')
          openPopup('commands', target.value.slice(1));
        else {
          refreshCommandsDom();
          const search = document.querySelector<HTMLInputElement>(
            '[data-role="popup-search"]',
          );
          if (search) {
            search.focus();
            search.setSelectionRange(search.value.length, search.value.length);
          }
        }
      } else if (state.activePopup === 'commands') {
        closePopups();
      }
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (state.activePopup) {
        closePopups();
        return;
      }
      closeModal();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.matches('[data-role="popup-search"]')) {
      if (event.key === 'Enter') {
        event.preventDefault();
        const first = document.querySelector<HTMLElement>(
          '[data-role="inline-popup"] .inline-option',
        );
        if (first) first.click();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const options = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-role="inline-popup"] .inline-option',
          ),
        );
        if (!options.length) return;
        const current = options.indexOf(document.activeElement as HTMLElement);
        const next =
          event.key === 'ArrowDown'
            ? (current + 1) % options.length
            : (current - 1 + options.length) % options.length;
        options[next].focus();
      }
      return;
    }
    if (
      target.matches('[data-role="input"]') &&
      event.key === 'Enter' &&
      !event.shiftKey
    ) {
      event.preventDefault();
      void sendPrompt();
    }
  });

  document.addEventListener('paste', (event) => {
    if (!state.chat) return;
    const input = event.target as HTMLElement | null;
    // Never steal pastes from search fields or other text inputs.
    if (
      input?.matches(
        'input:not([data-role="popup-search"]), [contenteditable="true"]',
      )
    )
      return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    stageFiles(files);
  });

  document.addEventListener('dragover', (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    if (!document.querySelector('[data-role="input"]')) return;
    event.preventDefault();
  });

  document.addEventListener('drop', (event) => {
    if (!document.querySelector('[data-role="input"]')) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    stageFiles(files);
  });

  api.onSnapshot(handleSnapshot);
  api.onChatEvent(handleChatEvent);
  api.onInstallEvent(handleInstallEvent);

  document.addEventListener('agent-control:open-settings', openSettings);
  document.addEventListener('agent-control:transcript', (event) => {
    const detail = (
      event as CustomEvent<{ text: string; target: 'composer' | 'test' }>
    ).detail;
    if (!detail?.text) return;
    // Strip diarization/model tokens as a safety net in case a provider
    // returns them despite the main-process cleanup.
    const text = detail.text
      .replace(/<\|[^>]*?\|>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return;
    if (detail.target === 'test') {
      const out = document.querySelector<HTMLElement>(
        '[data-role="voice-test"]',
      );
      if (out) out.textContent = text;
      return;
    }
    insertTranscript(text);
    if (state.snapshot?.settings.voiceAutoSend && state.chat) {
      void sendPrompt();
    }
  });

  window
    .matchMedia('(prefers-color-scheme: dark)')
    .addEventListener('change', () => {
      if (currentThemePreference() === 'system') {
        applyTheme('system');
        renderRail();
      }
    });
}

async function init(): Promise<void> {
  wireEvents();

  // Render a skeleton immediately so the window is not blank while scanning.
  state.snapshot = {
    agents: [],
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
        command: '',
        hasApiKey: false,
      },
    },
    installs: [],
    installers: [],
    scanning: true,
  };
  renderRoute();

  try {
    state.snapshot = await api.getSnapshot();
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), 'error');
  }
  renderRoute();
}

void init();
