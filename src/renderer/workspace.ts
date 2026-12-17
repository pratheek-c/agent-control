import type {
  ChatSummary,
  DetectedAgent,
  ProjectRecord,
} from '../shared/types';
import { renderAttachmentDrafts, renderQueuedPrompts } from './drafts';
import { agentMark } from './marks';
import { renderChatPanel } from './chat';
import {
  escapeAttr,
  escapeHtml,
  formatRelative,
  icons,
  shortPath,
  statusLabel,
  truncate,
} from './format';
import {
  agentChats,
  agentProjects,
  currentAgent,
  currentProject,
  projectChats,
  state,
} from './state';
import { syncVoiceUi } from './voice';

function projectItem(project: ProjectRecord, active: boolean): string {
  const chats = projectChats(project.id);
  return `<div class="project-item ${active ? 'active' : ''}" data-action="select-project" data-project="${escapeAttr(project.id)}">
    <span class="project-icon">${icons.folder}</span>
    <span class="project-copy">
      <span class="project-name">${escapeHtml(project.name)}${project.missing ? ' <span class="chip chip-warn">missing</span>' : ''}</span>
      <span class="project-path">${escapeHtml(shortPath(project.path, 30))}</span>
    </span>
    <span class="project-count">${chats.length}</span>
    <span class="row-actions">
      <button class="icon-btn tiny" data-action="rename-project" data-project="${escapeAttr(project.id)}" title="Rename project">${icons.edit}</button>
      <button class="icon-btn tiny danger" data-action="delete-project" data-project="${escapeAttr(project.id)}" title="Delete project">${icons.trash}</button>
    </span>
  </div>`;
}

function chatItem(chat: ChatSummary, active: boolean): string {
  const status = chat.status;
  const unread = state.unreadChats.has(chat.id);
  const pending = state.pendingPermissions.has(chat.id);
  return `<div class="chat-item ${active ? 'active' : ''} ${unread ? 'unread' : ''}" data-action="open-chat" data-chat="${escapeAttr(chat.id)}">
    <span class="chat-dot ${status === 'thinking' ? 'busy' : status === 'error' ? 'error' : status === 'ready' ? 'ready' : ''}"></span>
    <span class="chat-copy">
      <span class="chat-title">${chat.pinned ? `${icons.pin} ` : ''}${escapeHtml(truncate(chat.title, 42))}</span>
      <span class="chat-time">${formatRelative(chat.updatedAt)}${status === 'thinking' ? ' · working' : ''}${pending ? ' · permission needed' : unread ? ' · new' : ''}</span>
    </span>
    ${pending ? `<span class="chat-badge" title="Permission needed">!</span>` : unread ? `<span class="chat-badge dot-only" aria-label="Unread"></span>` : ''}
    <button class="icon-btn tiny danger row-actions" data-action="delete-chat" data-chat="${escapeAttr(chat.id)}" title="Delete chat" aria-label="Delete chat">${icons.trash}</button>
  </div>`;
}

function dateGroupLabel(ts: number): string {
  const now = new Date();
  const d = new Date(ts);
  const startOf = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return 'This week';
  return 'Earlier';
}

function sidebarBodyHtml(): string {
  const agent = currentAgent();
  if (!agent) return '';
  const projects = agentProjects(agent.id);
  const project = currentProject();
  const q = state.sidebarQuery.trim().toLowerCase();
  const visibleProjects = (
    state.showArchived ? projects : projects.filter((p) => !p.archived)
  )
    .filter(
      (p) =>
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.path.toLowerCase().includes(q),
    )
    .sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false));
  const allChats = project ? projectChats(project.id) : [];
  const chats = (
    state.showArchived ? allChats : allChats.filter((c) => !c.archived)
  )
    .filter(
      (c) =>
        !q ||
        c.title.toLowerCase().includes(q) ||
        (c.preview ?? '').toLowerCase().includes(q),
    )
    .sort(
      (a, b) =>
        Number(b.pinned ?? false) - Number(a.pinned ?? false) ||
        b.updatedAt - a.updatedAt,
    );
  const activeChatId =
    state.view.name === 'agent' ? state.view.chatId : undefined;

  let lastGroup = '';
  const chatRows = chats
    .map((chat) => {
      const g = chat.pinned ? 'Pinned' : dateGroupLabel(chat.updatedAt);
      const head =
        g !== lastGroup ? `<div class="chat-group-label">${g}</div>` : '';
      lastGroup = g;
      return head + chatItem(chat, chat.id === activeChatId);
    })
    .join('');
  return `<div class="sidebar-section">
      <div class="sidebar-search">${icons.search}<input data-role="sidebar-search" placeholder="Filter projects & chats…" value="${escapeAttr(state.sidebarQuery)}" aria-label="Filter projects and chats"></div>
      <div class="section-head">
        <span>Projects</span>
        <button class="text-btn" data-action="toggle-archived" title="${state.showArchived ? 'Hide archived' : 'Show archived'}">${state.showArchived ? 'Hide archived' : 'Archived'}</button>
        <button class="text-btn" data-action="new-project">${icons.plus} Folder</button>
      </div>
      <div class="project-list">
        ${visibleProjects.map((item) => projectItem(item, project?.id === item.id)).join('')}
        ${visibleProjects.length === 0 ? '<p class="sidebar-hint">No projects match. Pick a folder to give the agent a workspace.</p>' : ''}
      </div>
    </div>
    ${
      project
        ? `<div class="sidebar-section grow">
            <div class="section-head">
              <span>Chats</span>
              <button class="text-btn" data-action="new-chat" data-project="${escapeAttr(project.id)}">${icons.plus} New</button>
            </div>
            <div class="chat-list">
              ${chatRows}
              ${chats.length === 0 ? '<p class="sidebar-hint">No chats yet in this project.</p>' : ''}
            </div>
          </div>`
        : ''
    }`;
}

function sidebarHtml(agent: DetectedAgent): string {
  const command = [agent.command, ...agent.args].join(' ');
  return `<aside class="sidebar ${state.sidebarCollapsed ? 'collapsed' : ''}" style="width:${state.sidebarWidth}px">
    <div class="sidebar-resizer" data-role="sidebar-resizer" title="Drag to resize" aria-hidden="true"></div>
    <button class="icon-btn tiny sidebar-collapse-btn" data-action="toggle-sidebar" title="Toggle sidebar" aria-label="Toggle sidebar">${state.sidebarCollapsed ? icons.chevron : icons.back}</button>
    <div class="sidebar-top">
      <button class="icon-btn" data-action="back-agents" title="All agents">${icons.back}</button>
      ${agentMark(agent, 'sm')}
      <div class="sidebar-agent">
        <strong>${escapeHtml(agent.name)}</strong>
        <span>${escapeHtml(agent.vendor)}${agent.version ? ` · v${escapeHtml(agent.version)}` : ''}</span>
      </div>
      <button class="icon-btn" data-action="test-agent" data-agent="${escapeAttr(agent.id)}" title="Test ACP handshake">${icons.zap}</button>
    </div>
    <div class="sidebar-body" id="sidebar-body">${sidebarBodyHtml()}</div>
    <div class="sidebar-foot">
      <code title="${escapeAttr(command)}">${escapeHtml(truncate(command, 34))}</code>
      <button class="icon-btn tiny" data-action="copy-text" data-text="${escapeAttr(command)}" title="Copy launch command">${icons.copy}</button>
    </div>
  </aside>`;
}

function projectCard(project: ProjectRecord): string {
  const chats = projectChats(project.id);
  const last = chats[0];
  return `<article class="project-card" data-action="select-project" data-project="${escapeAttr(project.id)}">
    <div class="project-card-top">
      <span class="project-card-icon">${icons.folder}</span>
      <span class="muted">${chats.length} chat${chats.length === 1 ? '' : 's'}</span>
    </div>
    <h3>${escapeHtml(project.name)}</h3>
    <code class="project-card-path">${escapeHtml(shortPath(project.path, 42))}</code>
    <div class="project-card-foot">
      <span>${last ? `Last chat ${formatRelative(last.updatedAt)}` : 'No chats yet'}</span>
      <span class="agent-open">Open ${icons.chevron}</span>
    </div>
  </article>`;
}

function paneLanding(agent: DetectedAgent): string {
  const projects = agentProjects(agent.id);
  const chats = agentChats(agent.id);
  return `<div class="pane-scroll">
    <header class="page-head">
      <div class="page-eyebrow">${icons.bot} Agent workspace</div>
      <h1>${escapeHtml(agent.name)}</h1>
      <p>${escapeHtml(agent.description)}</p>
      <div class="hero-stats">
        <div class="stat"><strong>${projects.length}</strong><span>projects</span></div>
        <div class="stat"><strong>${chats.length}</strong><span>chats</span></div>
        <div class="stat"><strong>${agent.version ? `v${escapeHtml(agent.version)}` : 'ACP'}</strong><span>${agent.version ? 'installed version' : 'agent'}</span></div>
      </div>
      <div class="pane-actions">
        <button class="btn accent" data-action="new-project">${icons.folder} Choose project folder</button>
        <button class="btn ghost" data-action="test-agent" data-agent="${escapeAttr(agent.id)}">${icons.zap} Test connection</button>
      </div>
    </header>
    <div class="pane-section-head">
      <h3>Projects</h3>
      <span class="muted">${projects.length} total</span>
    </div>
    ${
      projects.length
        ? `<div class="project-grid">${projects.map(projectCard).join('')}</div>`
        : `<div class="empty-card">
            <div class="empty-icon">${icons.folder}</div>
            <h3>No project folders yet</h3>
            <p>Every conversation needs a workspace. Pick a folder and ${escapeHtml(agent.name)} will read, edit and run code there.</p>
            <button class="btn accent" data-action="new-project">${icons.folder} Choose a folder</button>
          </div>`
    }
  </div>`;
}

function chatCard(chat: ChatSummary): string {
  return `<article class="chat-card" data-action="open-chat" data-chat="${escapeAttr(chat.id)}">
    <div class="chat-card-top">
      <span class="chat-dot ${chat.status === 'thinking' ? 'busy' : chat.status === 'error' ? 'error' : chat.hasSession ? 'ready' : ''}"></span>
      <span class="chat-card-title">${escapeHtml(truncate(chat.title, 64))}</span>
      <button class="icon-btn tiny danger" data-action="delete-chat" data-chat="${escapeAttr(chat.id)}" title="Delete chat">${icons.trash}</button>
    </div>
    <p class="chat-card-preview">${escapeHtml(chat.preview ? truncate(chat.preview, 130) : 'No messages yet')}</p>
    <div class="chat-card-foot">
      <span>${formatRelative(chat.updatedAt)}</span>
      <span class="chat-card-status">${statusLabel(chat.status)}</span>
    </div>
  </article>`;
}

function paneOverview(agent: DetectedAgent, project: ProjectRecord): string {
  const chats = projectChats(project.id);
  const last = chats[0]?.updatedAt ?? project.lastOpenedAt;
  return `<div class="pane-scroll">
    <header class="overview-head">
      <div class="overview-title">
        <div class="crumbs"><span>Projects</span><span class="sep">/</span><span class="current">${escapeHtml(project.name)}</span></div>
        <h1>${escapeHtml(project.name)}</h1>
        <div class="path-line">
          ${icons.folder}
          <code>${escapeHtml(project.path)}</code>
          <button class="icon-btn tiny" data-action="copy-text" data-text="${escapeAttr(project.path)}" title="Copy path">${icons.copy}</button>
          <button class="icon-btn tiny" data-action="reveal" data-path="${escapeAttr(project.path)}" title="Open folder">${icons.external}</button>
          <button class="icon-btn tiny" data-action="rename-project" data-project="${escapeAttr(project.id)}" title="Rename project">${icons.edit}</button>
        </div>
      </div>
      <div class="overview-actions">
        <button class="btn ghost" data-action="delete-project" data-project="${escapeAttr(project.id)}">Delete</button>
        <button class="btn accent" data-action="new-chat" data-project="${escapeAttr(project.id)}">${icons.plus} New chat</button>
      </div>
    </header>
    <div class="metric-row">
      <div class="metric"><strong>${chats.length}</strong><span>chats</span></div>
      <div class="metric"><strong>${formatRelative(last)}</strong><span>last activity</span></div>
      <div class="metric"><strong style="color:${escapeAttr(agent.color)}">${escapeHtml(agent.name)}</strong><span>ACP agent</span></div>
    </div>
    <div class="pane-section-head">
      <h3>Chats</h3>
      <button class="text-btn" data-action="new-chat" data-project="${escapeAttr(project.id)}">${icons.plus} New chat</button>
    </div>
    ${
      chats.length
        ? `<div class="chat-grid">${chats.map(chatCard).join('')}</div>`
        : `<div class="empty-card">
            <div class="empty-icon">${icons.chat}</div>
            <h3>No conversations yet</h3>
            <p>Start a chat to give ${escapeHtml(agent.name)} a task in this folder. Sessions are stored per chat and can be resumed later.</p>
            <button class="btn accent" data-action="new-chat" data-project="${escapeAttr(project.id)}">${icons.plus} Start a chat</button>
          </div>`
    }
  </div>`;
}

function paneChat(): string {
  if (!state.chat) {
    return `<div class="pane-loading"><span class="spinner"></span>Opening chat…</div>`;
  }
  return renderChatPanel();
}

function mainPaneHtml(agent: DetectedAgent): string {
  const project = currentProject();
  if (!project) return paneLanding(agent);
  if (state.view.name === 'agent' && state.view.chatId) return paneChat();
  return paneOverview(agent, project);
}

export function renderWorkspace(): void {
  const root = document.getElementById('view');
  if (!root) return;
  const agent = currentAgent();
  if (!agent) {
    root.innerHTML = `<div class="pane-empty">
      <h2>Agent not found</h2>
      <p class="muted">It may have been removed or is no longer installed.</p>
      <button class="btn" data-action="back-agents">${icons.back} Back to agents</button>
    </div>`;
    return;
  }

  root.innerHTML = `<section class="workspace ${state.focusMode ? 'focus-mode' : ''}">
    ${state.focusMode ? '' : sidebarHtml(agent)}
    <div class="main-column">
      ${tabsHtml()}
      <main class="main-pane" id="main-pane">${mainPaneHtml(agent)}</main>
    </div>
  </section>`;

  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      '[data-role="input"]',
    );
    if (input) {
      renderAttachmentDrafts();
      renderQueuedPrompts();
      resizeComposer(input);
      input.focus();
      const transcript = document.querySelector<HTMLElement>(
        '[data-role="transcript"]',
      );
      if (transcript) transcript.scrollTop = transcript.scrollHeight;
    }
    syncVoiceUi();
  });
}

export function tabsHtml(): string {
  if (!state.openTabs.length) return '';
  const titleOf = (id: string) =>
    state.snapshot?.chats.find((c) => c.id === id)?.title ?? 'Chat';
  const activeId = state.view.name === 'agent' ? state.view.chatId : undefined;
  return `<div class="chat-tabs" data-role="tabs" role="tablist">${state.openTabs.map((id) => `<span class="chat-tab ${id === activeId ? 'active' : ''}" role="tab" aria-selected="${id === activeId}"><button type="button" class="chat-tab-title" data-action="open-chat" data-chat="${escapeAttr(id)}">${state.unreadChats.has(id) ? '● ' : ''}${escapeHtml(truncate(titleOf(id), 28))}</button><button type="button" class="icon-btn tiny" data-action="close-tab" data-chat="${escapeAttr(id)}" aria-label="Close tab">${icons.close}</button></span>`).join('')}</div>`;
}

export function refreshSidebar(): void {
  const body = document.getElementById('sidebar-body');
  if (body) body.innerHTML = sidebarBodyHtml();
  const tabs = document.querySelector('[data-role="tabs"]');
  if (tabs) tabs.outerHTML = tabsHtml();
}

export function refreshMainPane(): void {
  const pane = document.getElementById('main-pane');
  if (!pane) return;
  const agent = currentAgent();
  if (!agent) return;
  pane.innerHTML = mainPaneHtml(agent);
  renderAttachmentDrafts();
  renderQueuedPrompts();
  syncVoiceUi();
}

export function resizeComposer(input: HTMLTextAreaElement): void {
  input.style.height = 'auto';
  const max = 220;
  input.style.height = `${Math.min(input.scrollHeight + 2, max)}px`;
}

export { agentChats };
