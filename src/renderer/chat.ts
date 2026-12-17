import type {
  ChatEvent,
  ChatStatus,
  ConfigOption,
  PlanEntry,
  ToolItem,
  TranscriptItem,
} from '../shared/types';
import { agentMark } from './marks';
import {
  escapeAttr,
  escapeHtml,
  formatTokens,
  formatTime,
  icons,
  looksLikeDiff,
  renderDiffLines,
  renderMarkdown,
  statusLabel,
  toast,
} from './format';
import { currentAgent, currentProject, state } from './state';

/* ------------------------------------------------------------------ */
/* HTML builders                                                      */
/* ------------------------------------------------------------------ */

export function chatStatusClass(status: ChatStatus): string {
  switch (status) {
    case 'ready':
      return 'st-ready';
    case 'thinking':
    case 'starting':
      return 'st-busy';
    case 'error':
      return 'st-error';
    case 'closed':
      return 'st-closed';
    default:
      return 'st-idle';
  }
}

function toolIcon(kind?: string): string {
  switch (kind) {
    case 'read':
      return icons.file;
    case 'edit':
      return icons.edit;
    case 'delete':
      return icons.trash;
    case 'move':
      return icons.back;
    case 'search':
      return icons.search;
    case 'execute':
      return icons.terminal;
    case 'think':
      return icons.brain;
    case 'fetch':
      return icons.external;
    default:
      return icons.zap;
  }
}

function toolStatusLabel(status?: string): string {
  switch (status) {
    case 'in_progress':
      return 'Running';
    case 'completed':
      return 'Done';
    case 'failed':
      return 'Failed';
    case 'pending':
      return 'Queued';
    default:
      return status ?? 'Tool';
  }
}

/** One-line summary of what a tool call is doing, for the collapsed card. */
function toolPreview(item: ToolItem): string {
  const input = item.rawInput;
  if (typeof input === 'string' && input.trim()) return input.trim();
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    for (const key of [
      'command',
      'cmd',
      'description',
      'query',
      'pattern',
      'path',
      'file_path',
      'filename',
      'url',
      'prompt',
    ]) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }

  const fromContent =
    (item.content ?? '')
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';
  if (fromContent) return fromContent;

  if (input && typeof input === 'object') {
    try {
      return JSON.stringify(input);
    } catch {
      return '';
    }
  }
  return '';
}

function renderPlan(entries: PlanEntry[]): string {
  return `<div class="plan-card" data-item="plan">
    <div class="plan-head">${icons.layers} Plan</div>
    <ul class="plan-list">
      ${entries
        .map(
          (entry) => `<li class="plan-${escapeAttr(entry.status ?? 'pending')}">
            <span class="plan-check">${entry.status === 'completed' ? icons.check : ''}</span>
            <span>${escapeHtml(entry.content)}</span>
          </li>`,
        )
        .join('')}
    </ul>
  </div>`;
}

export function renderItem(
  item: TranscriptItem,
  opts?: { isLastUser?: boolean },
): string {
  if (item.kind === 'plan') return renderPlan(item.entries);

  if (item.kind === 'tool') {
    const projectPath = currentProject()?.path ?? '';
    const locations = (item.locations ?? [])
      .map((location) => {
        const abs = /^([a-zA-Z]:[\\/]|[\\/])/.test(location.path)
          ? location.path
          : projectPath
            ? `${projectPath}/${location.path}`
            : location.path;
        return `<button type="button" class="tool-location" data-action="open-location" data-path="${escapeAttr(abs)}" title="Open file">${icons.file}${escapeHtml(location.path)}${location.line ? `:${location.line}` : ''}</button>`;
      })
      .join('');
    const hasBody = Boolean(locations || item.content);
    const open = item.status === 'in_progress' || item.status === 'failed';
    const preview = toolPreview(item);
    return `<details class="tool-card tool-${escapeAttr(item.status ?? 'pending')}" data-item="${escapeAttr(item.id)}" ${open ? 'open' : ''}>
      <summary class="tool-head">
        <span class="tool-icon">${toolIcon(item.toolKind)}</span>
        <span class="tool-title">${escapeHtml(item.title || 'Tool call')}</span>
        ${preview ? `<code class="tool-preview" title="${escapeAttr(preview)}">${escapeHtml(preview)}</code>` : ''}
        <span class="tool-status">${escapeHtml(toolStatusLabel(item.status))}</span>
        ${hasBody ? `<span class="tool-chevron">${icons.chevron}</span>` : ''}
      </summary>
      ${locations ? `<div class="tool-locations">${locations}</div>` : ''}
      ${
        item.content
          ? looksLikeDiff(item.content)
            ? `<pre class="tool-output diff-output${item.content.length > 2400 ? ' truncated' : ''}">${renderDiffLines(item.content)}</pre>${item.content.length > 2400 ? `<button type="button" class="btn tiny" data-action="toggle-output">Show full output</button>` : ''}`
            : `<pre class="tool-output${item.content.length > 2400 ? ' truncated' : ''}">${escapeHtml(item.content)}</pre>${item.content.length > 2400 ? `<button type="button" class="btn tiny" data-action="toggle-output">Show full output</button>` : ''}`
          : ''
      }
      ${
        item.rawInput !== undefined || item.rawOutput !== undefined
          ? `<details class="tool-raw"><summary>Raw JSON</summary><pre class="tool-output">${escapeHtml(JSON.stringify({ input: item.rawInput, output: item.rawOutput }, null, 2))}</pre></details>`
          : ''
      }
    </details>`;
  }

  if (item.kind === 'thought') {
    return `<details class="thought" data-item="${escapeAttr(item.id)}">
      <summary>${icons.brain} Thinking</summary>
      <div class="md-body">${renderMarkdown(item.text)}</div>
    </details>`;
  }

  if (item.kind === 'notice') {
    return `<div class="notice" data-item="${escapeAttr(item.id)}">${icons.alert}<span>${escapeHtml(item.text)}</span></div>`;
  }

  if (item.kind === 'system') {
    return `<div class="system-line" data-item="${escapeAttr(item.id)}">${escapeHtml(item.text)}</div>`;
  }

  const agent = currentAgent();
  const isUser = item.kind === 'user';
  const stamp = `${formatTime(item.at)}${item.streaming ? ' · writing' : ''}`;

  if (isUser) {
    const attachments = (item.attachments ?? [])
      .map((file) => {
        const thumb = file.previewDataUrl
          ? `<img src="${escapeAttr(file.previewDataUrl)}" alt="${escapeAttr(file.name)}">`
          : icons.file;
        return `<a class="turn-attachment" href="${escapeAttr(file.path)}" title="${escapeAttr(file.path)}">${thumb}<span>${escapeHtml(file.name)}</span></a>`;
      })
      .join('');
    return `<div class="turn turn-user${item.streaming ? ' streaming' : ''}" data-item="${escapeAttr(item.id)}">
      <div class="turn-content">
        ${item.text ? `<div class="md-body">${renderMarkdown(item.text)}</div>` : ''}
        ${attachments ? `<div class="turn-attachments">${attachments}</div>` : ''}
        <div class="turn-meta">${stamp}
          <button type="button" class="icon-btn tiny" data-action="copy-item" data-item="${escapeAttr(item.id)}" title="Copy message" aria-label="Copy message">${icons.copy}</button>
          ${opts?.isLastUser ? `<button type="button" class="icon-btn tiny" data-action="edit-message" data-item="${escapeAttr(item.id)}" title="Edit and resend" aria-label="Edit and resend">${icons.edit}</button><button type="button" class="icon-btn tiny" data-action="retry-message" data-item="${escapeAttr(item.id)}" title="Retry from here" aria-label="Retry">${icons.refresh}</button>` : ''}
        </div>
      </div>
    </div>`;
  }

  return `<div class="turn turn-agent${item.streaming ? ' streaming' : ''}" data-item="${escapeAttr(item.id)}">
    <div class="avatar" style="--accent:${escapeAttr(agent?.color ?? '#c96442')}">${escapeHtml(agent?.glyph ?? 'A')}</div>
    <div class="turn-content">
      <div class="turn-role"><strong>${escapeHtml(agent?.name ?? 'Agent')}</strong><span class="turn-meta">${stamp} <button type="button" class="icon-btn tiny" data-action="copy-item" data-item="${escapeAttr(item.id)}" title="Copy message" aria-label="Copy message">${icons.copy}</button></span></div>
      <div class="md-body">${renderMarkdown(item.text)}</div>
    </div>
  </div>`;
}

/** Tool calls with no command/output are unhelpful as full cards. */
function hasToolDetail(item: ToolItem): boolean {
  if ((item.content ?? '').trim()) return true;
  if (item.locations && item.locations.length > 0) return true;
  if (
    item.rawInput &&
    (typeof item.rawInput !== 'object' || Object.keys(item.rawInput).length > 0)
  ) {
    return true;
  }
  const title = (item.title ?? '').trim();
  return (
    Boolean(title) &&
    !/^(bash|sh|shell|terminal|execute|exec|tool|tool call|command)$/i.test(
      title,
    )
  );
}

export function renderTranscript(items: TranscriptItem[]): string {
  const parts: string[] = [];
  let hiddenTools = 0;
  const windowSize = state.transcriptWindow || items.length;
  const start = Math.max(0, items.length - windowSize);
  if (start > 0) {
    parts.push(
      `<div class="system-line"><button type="button" class="btn tiny" data-action="show-earlier">Show ${start} earlier message${start === 1 ? '' : 's'}</button></div>`,
    );
  }
  const lastUserId = [...items].reverse().find((i) => i.kind === 'user')?.id;
  for (const item of items.slice(start)) {
    if (item.kind === 'tool' && !hasToolDetail(item)) {
      hiddenTools += 1;
      continue;
    }
    parts.push(renderItem(item, { isLastUser: item.id === lastUserId }));
  }

  if (hiddenTools > 0) {
    const label =
      hiddenTools === 1 ? '1 tool call' : `${hiddenTools} tool calls`;
    parts.push(
      `<div class="system-line tool-history-note">${icons.terminal}<span>${label} from an earlier session, without command details</span></div>`,
    );
  }

  return parts.join('');
}

function flattenOptions(option: ConfigOption): string {
  const options = option.options ?? [];
  const current = String(option.currentValue);
  let html = '';
  for (const entry of options) {
    if ('group' in entry) {
      html += `<optgroup label="${escapeAttr(entry.name)}">${entry.options
        .map(
          (child) =>
            `<option value="${escapeAttr(child.value)}" ${
              current === child.value ? 'selected' : ''
            }>${escapeHtml(child.name)}</option>`,
        )
        .join('')}</optgroup>`;
    } else {
      html += `<option value="${escapeAttr(entry.value)}" ${
        current === entry.value ? 'selected' : ''
      }>${escapeHtml(entry.name)}</option>`;
    }
  }
  return html;
}

export function renderControls(): string {
  const chat = state.chat;
  if (!chat) return '';
  const options = chat.configOptions ?? [];
  const hasModeOption = options.some(
    (option) => option.id === 'mode' || option.category === 'mode',
  );

  const model = modelOption();
  const controls = options
    .filter((option) => option.id !== model?.id)
    .map((option) => {
      if (option.type === 'boolean') {
        return `<label class="control-toggle" title="${escapeAttr(option.description ?? option.name)}">
        <input type="checkbox" data-config="${escapeAttr(option.id)}" ${option.currentValue ? 'checked' : ''}>
        <span>${escapeHtml(option.name)}</span>
      </label>`;
      }
      return `<label class="control" title="${escapeAttr(option.description ?? option.name)}">
      <span>${escapeHtml(option.name)}</span>
      <select data-config="${escapeAttr(option.id)}">${flattenOptions(option)}</select>
    </label>`;
    });

  if (!hasModeOption && chat.modes && chat.modes.availableModes.length > 0) {
    controls.push(
      `<label class="control"><span>Mode</span><select data-mode="1">${chat.modes.availableModes
        .map(
          (mode) =>
            `<option value="${escapeAttr(mode.id)}" ${
              mode.id === chat.modes?.currentModeId ? 'selected' : ''
            }>${escapeHtml(mode.name)}</option>`,
        )
        .join('')}</select></label>`,
    );
  }

  return controls.join('');
}

/** Find the config option that represents the agent's model (if any). */
export function modelOption(): ConfigOption | undefined {
  const options = state.chat?.configOptions ?? [];
  return (
    options.find(
      (option) =>
        /^model(_id|_name)?$/i.test(option.id) || /model/i.test(option.name),
    ) ?? options.find((option) => (option.options?.length ?? 0) > 2)
  );
}

export interface ModelChoice {
  value: string;
  name: string;
}

/** Flatten grouped/select options into a plain list for the model search popup. */
export function modelChoices(option: ConfigOption): ModelChoice[] {
  const choices: ModelChoice[] = [];
  for (const entry of option.options ?? []) {
    if ('group' in entry) {
      for (const child of entry.options) {
        choices.push({ value: child.value, name: child.name });
      }
    } else {
      choices.push({ value: entry.value, name: entry.name });
    }
  }
  return choices;
}

function renderUsage(): string {
  const chat = state.chat;
  const usage = chat?.usage;
  if (!chat || !usage) return '';
  const used = usage.used ?? 0;
  const size = usage.size ?? 0;
  const percent = size > 0 ? Math.min(100, Math.round((used / size) * 100)) : 0;
  const cost = usage.cost
    ? `${usage.cost.amount.toFixed(2)} ${usage.cost.currency}`
    : '';
  return `<div class="usage-inner">
    ${
      size
        ? `<span class="usage-label">${formatTokens(used)} / ${formatTokens(size)} tokens</span>
    <div class="usage-bar"><i style="width:${percent}%"></i></div>`
        : ''
    }
    ${cost ? `<span class="usage-cost">${escapeHtml(cost)}</span>` : ''}
  </div>`;
}

function renderCommands(): string {
  const commands = state.chat?.commands ?? [];
  return `<button class="composer-pill tools-pill ${state.activePopup === 'commands' ? 'open' : ''}" data-action="toggle-commands" title="Tools and commands">${icons.sliders}<span>Tools</span>${commands.length ? `<em>${commands.length}</em>` : ''}</button>`;
}

/** Mode pill in the composer, mirroring the reference's “Normal” control. */
function modeChoices(): Array<{ id: string; name: string }> {
  const chat = state.chat;
  if (!chat) return [];
  if (chat.modes?.availableModes.length) return chat.modes.availableModes;
  const option = chat.configOptions?.find(
    (entry) => entry.id === 'mode' || entry.category === 'mode',
  );
  if (!option) return [];
  const choices: Array<{ id: string; name: string }> = [];
  for (const entry of option.options ?? []) {
    if ('group' in entry) {
      for (const child of entry.options) {
        choices.push({ id: child.value, name: child.name });
      }
    } else {
      choices.push({ id: entry.value, name: entry.name });
    }
  }
  return choices;
}

function currentModeId(): string {
  const chat = state.chat;
  if (!chat) return '';
  if (chat.modes?.currentModeId) return chat.modes.currentModeId;
  const option = chat.configOptions?.find(
    (entry) => entry.id === 'mode' || entry.category === 'mode',
  );
  return option ? String(option.currentValue) : '';
}

function renderModePill(): string {
  if (!state.chat) return '';
  const current = currentModeId();
  const label =
    modeChoices().find((entry) => entry.id === current)?.name ?? 'Normal';
  return `<button class="composer-pill mode-pill ${state.activePopup === 'mode' ? 'open' : ''}" data-action="toggle-mode" title="Switch mode">${icons.spark}<span>${escapeHtml(label)}</span>${icons.chevronDown}</button>`;
}

/** The model chip shown in the chat toolbar; clicking opens the model popup. */
function renderModelChip(): string {
  const option = modelOption();
  if (!option) return '';
  return `<button class="model-chip ${state.activePopup === 'model' ? 'open' : ''}" data-action="toggle-model" title="Search models">${icons.spark}<span>${escapeHtml(
    String(option.currentValue || 'Model'),
  )}</span><span class="model-chevron">${icons.chevronDown}</span></button>`;
}

/** Quick actions shown in the floating menu, inspired by the reference design. */
const QUICK_ACTIONS: Array<{ icon: string; label: string; prompt: string }> = [
  {
    icon: icons.image,
    label: 'Create an image',
    prompt: 'Create an image of ',
  },
  {
    icon: icons.search,
    label: 'Search the web',
    prompt: 'Search the web for ',
  },
  { icon: icons.code, label: 'Write code', prompt: 'Write code that ' },
  {
    icon: icons.spark,
    label: 'Run deep research',
    prompt: 'Run deep research on ',
  },
  { icon: icons.brain, label: 'Think longer', prompt: 'Think longer about ' },
];

/** A separate, searchable popup anchored above the composer. */
export function renderInlinePopup(): string {
  if (!state.chat || !state.activePopup) return '';
  const chat = state.chat;
  const query = state.popupQuery.trim().toLowerCase();

  if (state.activePopup === 'model') {
    const option = modelOption();
    if (!option) return '';
    let recents: string[] = [];
    try {
      recents = JSON.parse(
        localStorage.getItem('ac-model-recents') ?? '[]',
      ) as string[];
    } catch {
      recents = [];
    }
    const choices = modelChoices(option)
      .filter(
        (choice) =>
          !query ||
          choice.name.toLowerCase().includes(query) ||
          choice.value.toLowerCase().includes(query),
      )
      .sort((a, b) => recents.indexOf(b.value) - recents.indexOf(a.value));
    return `<div class="inline-popup" data-role="inline-popup">
      <div class="inline-popup-head">${icons.spark}<strong>Model</strong><span class="inline-popup-hint">Search and switch</span></div>
      <div class="inline-popup-search"><input data-role="popup-search" placeholder="Search models…" value="${escapeAttr(state.popupQuery)}" spellcheck="false"></div>
      <div class="inline-popup-list">${
        choices.length
          ? choices
              .map(
                (choice) =>
                  `<button class="inline-option ${choice.value === option.currentValue ? 'selected' : ''}" data-action="select-model" data-value="${escapeAttr(choice.value)}"><span>${escapeHtml(choice.name)}</span>${choice.value === option.currentValue ? icons.check : ''}</button>`,
              )
              .join('')
          : '<div class="inline-popup-empty">No matching models</div>'
      }</div>
    </div>`;
  }

  if (state.activePopup === 'mode') {
    const modes = modeChoices().filter(
      (mode) => !query || mode.name.toLowerCase().includes(query),
    );
    const selected = currentModeId();
    return `<div class="inline-popup" data-role="inline-popup">
      <div class="inline-popup-head">${icons.spark}<strong>Mode</strong><span class="inline-popup-hint">Choose how the agent works</span></div>
      <div class="inline-popup-search"><input data-role="popup-search" placeholder="Search modes…" value="${escapeAttr(state.popupQuery)}" spellcheck="false"></div>
      <div class="inline-popup-list">${
        modes.length
          ? modes
              .map(
                (mode) =>
                  `<button class="inline-option ${mode.id === selected ? 'selected' : ''}" data-action="select-mode" data-value="${escapeAttr(mode.id)}"><span>${escapeHtml(mode.name)}</span>${mode.id === selected ? icons.check : ''}</button>`,
              )
              .join('')
          : '<div class="inline-popup-empty">No modes available</div>'
      }</div>
    </div>`;
  }

  const actions = QUICK_ACTIONS.filter(
    (action) => !query || action.label.toLowerCase().includes(query),
  );
  const commands = (chat.commands ?? []).filter(
    (command) =>
      !query ||
      command.name.toLowerCase().includes(query) ||
      (command.description ?? '').toLowerCase().includes(query),
  );
  const snippets = (state.snapshot?.settings.promptSnippets ?? []).filter(
    (s) =>
      !query ||
      s.name.toLowerCase().includes(query) ||
      s.text.toLowerCase().includes(query),
  );
  const rows = [
    ...snippets.map(
      (snippet) =>
        `<button class="inline-option" data-action="insert-snippet" data-index="${snippets.indexOf(snippet)}"><span class="inline-option-icon">${icons.file}</span><span class="inline-option-name">${escapeHtml(snippet.name)}</span><small>${escapeHtml(snippet.text.slice(0, 60))}</small></button>`,
    ),
    ...actions.map(
      (action) =>
        `<button class="inline-option" data-action="insert-command" data-command="${escapeAttr(action.prompt)}"><span class="inline-option-icon">${action.icon}</span><span>${escapeHtml(action.label)}</span></button>`,
    ),
    ...commands.map(
      (command) =>
        `<button class="inline-option" data-action="insert-command" data-command="${escapeAttr(`/${command.name} `)}"><span class="inline-option-icon">${icons.terminal}</span><span class="inline-option-name">/${escapeHtml(command.name)}</span>${command.description ? `<small>${escapeHtml(command.description)}</small>` : ''}</button>`,
    ),
  ];
  return `<div class="inline-popup" data-role="inline-popup">
    <div class="inline-popup-head">${icons.sliders}<strong>Tools</strong><span class="inline-popup-hint">Type <code>/</code> to filter</span></div>
    <div class="inline-popup-search"><input data-role="popup-search" placeholder="Search tools and commands…" value="${escapeAttr(state.popupQuery)}" spellcheck="false"></div>
    <div class="inline-popup-list">${rows.length ? rows.join('') : '<div class="inline-popup-empty">No matching tools</div>'}</div>
  </div>`;
}

/** Re-render the composer pills, the toolbar model chip and the floating popup. */
export function refreshCommandsDom(): void {
  const slot = document.querySelector('[data-role="commands"]');
  if (slot) slot.innerHTML = renderCommands();
  const modeSlot = document.querySelector('[data-role="mode-pill"]');
  if (modeSlot) modeSlot.innerHTML = renderModePill();
  const toolbar = document.querySelector('[data-role="controls"]');
  if (toolbar) {
    const chip = toolbar.querySelector('.model-chip');
    const html = renderModelChip();
    if (chip) chip.outerHTML = html;
    else if (html) toolbar.insertAdjacentHTML('afterbegin', html);
  }
  const popupSlot = document.querySelector('[data-role="popup-slot"]');
  if (popupSlot) popupSlot.innerHTML = renderInlinePopup();
}

function renderPermission(): string {
  const chat = state.chat;
  const permission = chat?.permission;
  if (!chat || !permission) return '';
  const { toolCall, options } = permission;
  const raw = toolCall.rawInput ?? toolCall.content;
  let detail = '';
  if (raw !== undefined) {
    try {
      detail = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
    } catch {
      detail = String(raw);
    }
  }
  if (detail.length > 1400) detail = detail.slice(0, 1400) + '\n…';
  const diffPreview = looksLikeDiff(detail)
    ? `<pre class="permission-detail diff-output">${renderDiffLines(detail)}</pre>`
    : detail
      ? `<pre class="permission-detail">${escapeHtml(detail)}</pre>`
      : '';

  return `<div class="permission-card">
    <div class="permission-head">${icons.alert} Permission requested</div>
    <div class="permission-title">${escapeHtml(toolCall.title ?? 'The agent wants to run a tool')}</div>
    ${toolCall.kind ? `<div class="permission-kind">${escapeHtml(toolCall.kind)}</div>` : ''}
    ${diffPreview}
    <div class="permission-actions">
      ${options
        .map(
          (option) =>
            `<button class="btn ${option.kind.startsWith('allow') ? 'accent' : 'ghost'}" data-action="permission-option" data-option="${escapeAttr(option.optionId)}">${escapeHtml(option.name)}</button>`,
        )
        .join('')}
      <button class="btn ghost" data-action="permission-option" data-option="">Deny</button>
    </div>
    <label class="auto-approve"><input type="checkbox" data-role="auto-approve" ${state.snapshot?.settings.autoApprove[chat.record.agentId] ? 'checked' : ''}> Auto-approve tool calls for this agent</label>
    <label class="auto-approve"><input type="checkbox" data-role="rule-approve"> Always allow${toolCall.kind ? ` ${escapeHtml(toolCall.kind)}` : ''} like this in this project</label>
  </div>`;
}

function renderEmptyTranscript(): string {
  const agent = currentAgent();
  const project = currentProject();
  const suggestions = [
    ...(project ? (state.startersByPath[project.path] ?? []) : []),
    'Give me a tour of this codebase',
    'Find and fix the most important bug',
    'Add tests for the main module',
  ].slice(0, 5);
  return `<div class="chat-empty">
    <div class="chat-empty-mark">${agentMark(agent, 'lg')}</div>
    <h3>Start a conversation with ${escapeHtml(agent?.name ?? 'your agent')}</h3>
    <p>Working in <code>${escapeHtml(project?.path ?? '')}</code>. Type a prompt, dictate with the mic, or resume an earlier session.</p>
    <div class="suggestion-row">
      ${suggestions
        .map(
          (suggestion) =>
            `<button class="suggestion" data-action="suggest-prompt" data-text="${escapeAttr(suggestion)}">${escapeHtml(suggestion)}</button>`,
        )
        .join('')}
      <button class="suggestion" data-action="browse-sessions">${icons.history} Resume a session</button>
    </div>
  </div>`;
}

export function renderChatPanel(): string {
  const chat = state.chat;
  const agent = currentAgent();
  const project = currentProject();
  if (!chat) return '<div class="pane-empty">Chat not loaded.</div>';

  const record = chat.record;
  const draft = state.drafts[record.id] ?? '';
  const banner =
    chat.status === 'starting'
      ? `<div class="session-banner">${icons.plug}<span>Starting the agent and opening an ACP session…</span></div>`
      : chat.status === 'closed'
        ? `<div class="session-banner">${icons.plug}<span>Session disconnected. Send a message to reconnect.</span></div>`
        : chat.error
          ? `<div class="session-banner error">${icons.alert}<span>${escapeHtml(chat.error)}</span></div>`
          : '';

  return `<div class="chat-panel" id="chat-panel" data-chat="${escapeAttr(record.id)}" data-status="${escapeAttr(chat.status)}">
    <header class="chat-head">
      <div class="chat-head-row">
        <div class="chat-heading">
          <h2 data-role="chat-title">${escapeHtml(record.title)}</h2>
          <span class="status-badge ${chatStatusClass(chat.status)}" data-role="chat-status">${statusLabel(chat.status)}</span>
        </div>
        <div class="chat-actions">
          <button class="icon-btn" data-action="toggle-focus-mode" title="Focus mode (hide sidebar)" aria-label="Toggle focus mode">${icons.expand}</button>
          <button class="icon-btn" data-action="rename-chat" title="Rename chat" aria-label="Rename chat">${icons.edit}</button>
          <button class="icon-btn ${record.pinned ? 'active' : ''}" data-action="toggle-pin-chat" title="Pin chat" aria-label="Pin chat">${icons.pin}</button>
          <button class="icon-btn" data-action="fork-chat" title="Fork chat" aria-label="Fork chat">${icons.copy}</button>
          <button class="icon-btn" data-action="export-chat" title="Export chat as Markdown" aria-label="Export chat">${icons.download}</button>
          <button class="icon-btn" data-action="compare-agent" title="Send last prompt to another agent" aria-label="Compare with another agent">${icons.split}</button>
          <button class="icon-btn" data-action="toggle-terminal" title="Terminal / session log" aria-label="Toggle terminal panel">${icons.terminal}</button>
          <button class="icon-btn" data-action="browse-sessions" title="Resume a past session" aria-label="Resume a past session">${icons.history}</button>
          <button class="icon-btn" data-action="show-logs" title="Session log" aria-label="Session log">${icons.terminal}</button>
          <button class="icon-btn" data-action="close-chat" title="Disconnect session" aria-label="Disconnect session">${icons.plug}</button>
          <button class="icon-btn danger" data-action="delete-chat" title="Delete chat" aria-label="Delete chat">${icons.trash}</button>
        </div>
      </div>
      <div class="chat-sub">
        <span class="chat-agent" style="--accent:${escapeAttr(agent?.color ?? '#c96442')}">
          <i class="agent-dot"></i>${escapeHtml(agent?.name ?? 'Agent')}
        </span>
        <span class="dot-sep">·</span>
        <span>${escapeHtml(project?.name ?? '')}</span>
        ${
          chat.sessionId
            ? `<span class="dot-sep">·</span><code class="session-id" title="ACP session id">${escapeHtml(chat.sessionId.slice(0, 12))}</code>`
            : ''
        }
        ${chat.replayed ? '<span class="chip chip-ok">history replayed</span>' : ''}
        ${chat.resumed ? '<span class="chip">session resumed</span>' : ''}
        ${record.pinned ? '<span class="chip">pinned</span>' : ''}
        <span data-role="git-chip"></span>
        <span data-role="plan-chip"></span>
        <button type="button" class="text-btn" data-action="toggle-all-details">Collapse thoughts &amp; tools</button>
      </div>
      <div class="chat-toolbar">
        <div class="controls" data-role="controls">${renderModelChip()}${renderControls()}</div>
        <div class="usage" data-role="usage">${renderUsage()}</div>
      </div>
    </header>
    ${banner ? `<div data-role="session-banner">${banner}</div>` : '<div data-role="session-banner"></div>'}
    <div class="transcript-wrap">
    <div class="transcript" data-role="transcript">${
      record.transcript.length
        ? renderTranscript(record.transcript)
        : renderEmptyTranscript()
    }</div>
    <button type="button" class="jump-latest hidden" data-action="jump-latest" aria-label="Jump to latest message">${icons.chevronDown} Latest</button>
    </div>
    <div class="terminal-panel ${state.terminalOpen ? '' : 'hidden'}" data-role="terminal-panel">
      <div class="terminal-panel-head"><strong>Terminal / session log</strong><span class="muted">agent stderr, protocol and terminal lines</span><button type="button" class="icon-btn tiny" data-action="copy-logs" aria-label="Copy log">${icons.copy}</button><button type="button" class="icon-btn tiny" data-action="toggle-terminal" aria-label="Close terminal panel">${icons.close}</button></div>
      <pre class="terminal-panel-body" data-role="terminal-body">${escapeHtml(chat.logs.length ? chat.logs.slice(-120).join('\n') : 'No log output yet. Agent terminal output and stderr appear here live.')}</pre>
    </div>
    <div class="composer-wrap">
      <div data-role="permission-slot">${renderPermission()}</div>
      <div class="queue-strip" data-role="queue-slot" hidden></div>
      <div data-role="popup-slot">${renderInlinePopup()}</div>
      <div class="composer">
        <div class="composer-main">
          <div class="attachment-strip" data-role="attachment-strip" hidden></div>
          <textarea data-role="input" rows="1" placeholder="Ask ${escapeHtml(agent?.name ?? 'the agent')} anything about this project…" spellcheck="false">${escapeHtml(draft)}</textarea>
        </div>
        <div class="composer-bar">
          <div class="composer-bar-left">
            <button class="composer-add" data-action="attach-files" title="Attach files" aria-label="Attach files">${icons.plus}</button>
            <span data-role="commands">${renderCommands()}</span>
            <span data-role="mode-pill">${renderModePill()}</span>
          </div>
          <div class="composer-bar-right">
            <span class="voice-status" data-role="voice-status" hidden></span>
            <button class="voice-pill mic-btn" data-action="toggle-voice" data-target="composer" title="Dictate with your voice (Ctrl+M)" aria-label="Dictate with your voice">${icons.wave}<span>Voice</span></button>
            <button class="send-btn" data-action="send-prompt" title="Send" aria-label="Send">${icons.arrowUp}</button>
            <button class="stop-btn" data-action="cancel-prompt" title="Stop" aria-label="Stop">${icons.stop}</button>
          </div>
        </div>
      </div>
      <p class="composer-hint">Enter to send · Shift+Enter for a new line · paste images or drop files</p>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Incremental DOM updates                                            */
/* ------------------------------------------------------------------ */

const textRefreshTimers = new Map<string, number>();

function transcriptEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-role="transcript"]');
}

function itemEl(id: string): HTMLElement | null {
  const container = transcriptEl();
  if (!container) return null;
  return container.querySelector<HTMLElement>(
    `[data-item="${CSS.escape(id)}"]`,
  );
}

function isNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < 120;
}

function scrollToBottom(force = false): void {
  const container = transcriptEl();
  if (!container) return;
  if (force || isNearBottom(container)) {
    container.scrollTop = container.scrollHeight;
  }
}

function findItem(id: string): TranscriptItem | undefined {
  return state.chat?.record.transcript.find((item) => item.id === id);
}

function scheduleTextRefresh(id: string): void {
  if (textRefreshTimers.has(id)) return;
  const timer = window.setTimeout(() => {
    textRefreshTimers.delete(id);
    const item = findItem(id);
    if (!item || item.kind === 'tool' || item.kind === 'plan') return;
    const node = itemEl(id);
    const body = node?.querySelector('.md-body');
    if (body) body.innerHTML = renderMarkdown(item.text);
    if (node) node.classList.toggle('streaming', Boolean(item.streaming));
  }, 60);
  textRefreshTimers.set(id, timer);
}

function updateStatusDom(): void {
  const chat = state.chat;
  if (!chat) return;
  const panel = document.getElementById('chat-panel');
  if (panel) panel.dataset.status = chat.status;
  const badge = document.querySelector('[data-role="chat-status"]');
  if (badge) {
    badge.textContent = statusLabel(chat.status);
    badge.className = `status-badge ${chatStatusClass(chat.status)}`;
  }
  const banner = document.querySelector('[data-role="session-banner"]');
  if (banner) {
    if (chat.status === 'starting') {
      banner.innerHTML = `<div class="session-banner">${icons.plug}<span>Starting the agent and opening an ACP session…</span></div>`;
    } else if (chat.status === 'closed') {
      banner.innerHTML = `<div class="session-banner">${icons.plug}<span>Session disconnected. Send a message to reconnect.</span></div>`;
    } else if (chat.error) {
      banner.innerHTML = `<div class="session-banner error">${icons.alert}<span>${escapeHtml(chat.error)}</span></div>`;
    } else {
      banner.innerHTML = '';
    }
  }
  // Keep sending available while working so messages can steer the agent.
  const sendButton = document.querySelector<HTMLButtonElement>(
    '[data-action="send-prompt"]',
  );
  if (sendButton) sendButton.disabled = false;
}

function updateControlsDom(): void {
  const controls = document.querySelector('[data-role="controls"]');
  if (controls) controls.innerHTML = renderControls();
  const usage = document.querySelector('[data-role="usage"]');
  if (usage) usage.innerHTML = renderUsage();
  const commands = document.querySelector('[data-role="commands"]');
  if (commands) commands.innerHTML = renderCommands();
}

function updatePermissionDom(): void {
  const slot = document.querySelector('[data-role="permission-slot"]');
  if (!slot) return;
  const html = renderPermission();
  slot.innerHTML = html;
  if (html) {
    slot
      .querySelector('.permission-card')
      ?.scrollIntoView({ block: 'nearest' });
  }
}

function upsertItem(item: TranscriptItem): void {
  const chat = state.chat;
  if (!chat) return;
  const container = transcriptEl();
  const nearBottom = container ? isNearBottom(container) : true;

  const index = chat.record.transcript.findIndex(
    (entry) => entry.id === item.id,
  );
  if (index >= 0) chat.record.transcript[index] = item;
  else chat.record.transcript.push(item);

  if (!container) return;
  const existing = itemEl(item.id);

  if (!existing) {
    container.querySelector('.chat-empty')?.remove();
    container.insertAdjacentHTML('beforeend', renderItem(item));
  } else if (item.kind === 'plan' || item.kind === 'tool') {
    existing.outerHTML = renderItem(item);
  } else if (item.kind === 'user' || item.kind === 'agent') {
    const body = existing.querySelector('.md-body');
    if (body) body.innerHTML = renderMarkdown(item.text);
    const meta = existing.querySelector('.turn-meta');
    if (meta)
      meta.textContent = `${formatTime(item.at)}${item.streaming ? ' · writing' : ''}`;
    existing.classList.toggle('streaming', Boolean(item.streaming));
  } else if (item.kind === 'thought') {
    const body = existing.querySelector('.md-body');
    if (body) body.innerHTML = renderMarkdown(item.text);
  } else {
    existing.outerHTML = renderItem(item);
  }

  if (nearBottom) scrollToBottom(true);
}

export function applyChatEvent(event: ChatEvent): void {
  const chat = state.chat;
  if (!chat) return;

  if (event.chatId !== chat.record.id) {
    return;
  }

  switch (event.type) {
    case 'status': {
      chat.status = event.status;
      chat.error = event.status === 'error' ? event.detail : undefined;
      updateStatusDom();
      return;
    }
    case 'session': {
      chat.sessionId = event.sessionId;
      chat.resumed = Boolean(event.resumed);
      chat.replayed = Boolean(event.replayed);
      if (event.configOptions) chat.configOptions = event.configOptions;
      if (event.commands) chat.commands = event.commands;
      if (event.modes) chat.modes = event.modes;
      if (event.usage) chat.usage = event.usage;
      updateControlsDom();
      const header = document.querySelector('.chat-sub');
      if (header && chat.sessionId) {
        let code = header.querySelector('.session-id');
        if (!code) {
          code = document.createElement('code');
          code.className = 'session-id';
          header.appendChild(code);
        }
        code.textContent = chat.sessionId.slice(0, 18);
      }
      return;
    }
    case 'transcript': {
      chat.record.transcript = event.transcript;
      const container = transcriptEl();
      if (container) {
        container.innerHTML = event.transcript.length
          ? renderTranscript(event.transcript)
          : renderEmptyTranscript();
        scrollToBottom(true);
      }
      return;
    }
    case 'item': {
      upsertItem(event.item);
      if (event.item.kind === 'plan') updatePlanChip();
      return;
    }
    case 'append': {
      const item = findItem(event.itemId);
      if (!item) return;
      const container = transcriptEl();
      const nearBottom = container ? isNearBottom(container) : false;
      if (
        event.field === 'text' &&
        (item.kind === 'user' ||
          item.kind === 'agent' ||
          item.kind === 'thought')
      ) {
        item.text += event.text;
        scheduleTextRefresh(item.id);
      } else if (event.field === 'content' && item.kind === 'tool') {
        item.content = (item.content ?? '') + event.text;
        const node = itemEl(item.id);
        let output = node?.querySelector<HTMLElement>('.tool-output');
        if (!output && node) {
          node.insertAdjacentHTML(
            'beforeend',
            '<pre class="tool-output"></pre>',
          );
          output = node.querySelector<HTMLElement>('.tool-output');
        }
        if (output) {
          const pinned =
            output.scrollHeight - output.scrollTop - output.clientHeight < 40;
          output.textContent = item.content ?? '';
          if (pinned) output.scrollTop = output.scrollHeight;
        }
      }
      if (nearBottom) scrollToBottom(true);
      return;
    }
    case 'commands': {
      chat.commands = event.commands;
      updateControlsDom();
      return;
    }
    case 'config': {
      chat.configOptions = event.configOptions;
      updateControlsDom();
      return;
    }
    case 'modes': {
      chat.modes = event.modes;
      updateControlsDom();
      return;
    }
    case 'usage': {
      chat.usage = event.usage;
      updateControlsDom();
      return;
    }
    case 'title': {
      chat.record.title = event.title;
      const title = document.querySelector('[data-role="chat-title"]');
      if (title) title.textContent = event.title;
      return;
    }
    case 'permission': {
      chat.permission = {
        requestId: event.requestId,
        toolCall: event.toolCall,
        options: event.options,
      };
      updatePermissionDom();
      return;
    }
    case 'permission_resolved': {
      if (chat.permission?.requestId === event.requestId) {
        chat.permission = null;
        updatePermissionDom();
      }
      return;
    }
    case 'error': {
      chat.error = event.message;
      toast(event.message, 'error');
      updateStatusDom();
      return;
    }
    case 'log': {
      chat.logs.push(event.line);
      if (chat.logs.length > 300) chat.logs.shift();
      const body = document.querySelector<HTMLElement>(
        '[data-role="terminal-body"]',
      );
      if (body) {
        body.textContent = chat.logs.slice(-120).join('\n');
        body.scrollTop = body.scrollHeight;
      }
      return;
    }
  }
}

export function updatePlanChip(): void {
  const slot = document.querySelector('[data-role="plan-chip"]');
  if (!slot || !state.chat) return;
  const plan = [...state.chat.record.transcript]
    .reverse()
    .find((i) => i.kind === 'plan');
  if (!plan || plan.kind !== 'plan' || plan.entries.length === 0) {
    slot.innerHTML = '';
    return;
  }
  const done = plan.entries.filter((e) => e.status === 'completed').length;
  slot.innerHTML = `<span class="chip" title="${escapeAttr(
    plan.entries
      .filter((e) => e.status !== 'completed')
      .map((e) => e.content)
      .join('; '),
  )}">${icons.layers} Plan ${done}/${plan.entries.length}</span>`;
}

export function updateGitChip(): void {
  const slot = document.querySelector('[data-role="git-chip"]');
  const project = currentProject();
  if (!slot || !project) return;
  const git = state.gitByPath[project.path];
  if (!git || !git.isRepo) {
    slot.innerHTML = '';
    return;
  }
  slot.innerHTML = `<span class="chip ${git.dirtyCount ? 'chip-warn' : 'chip-ok'}" title="${escapeAttr(String(git.dirtyCount))} changed file(s)">${icons.git} ${escapeHtml(git.branch ?? 'git')}${git.dirtyCount ? ` · ${git.dirtyCount} dirty` : ''}</span>`;
}

export function clearTransientUi(): void {
  for (const timer of textRefreshTimers.values()) clearTimeout(timer);
  textRefreshTimers.clear();
}

export function resetChatDom(): void {
  clearTransientUi();
}

export type { ToolItem };
