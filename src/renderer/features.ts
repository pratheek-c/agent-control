/* Palette, global search, export and transcript highlighting.
   Extracted from renderer.ts so the entry point stays focused on wiring. */
import type { ChatRecord } from '../shared/types';
import {
  closeModal,
  escapeAttr,
  escapeHtml,
  formatRelative,
  icons,
  openModal,
  toast,
} from './format';
import { state } from './state';

const api = window.agentControl;

export function downloadText(
  filename: string,
  text: string,
  mime = 'text/markdown',
): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function chatToMarkdown(record: ChatRecord): string {
  const lines = [`# ${record.title}`, ''];
  for (const item of record.transcript) {
    if (item.kind === 'user') {
      lines.push(
        `## You (${new Date(item.at).toLocaleString()})`,
        '',
        item.text,
        '',
      );
      for (const att of item.attachments ?? [])
        lines.push(`- Attachment: \`${att.path}\``);
      if ((item.attachments ?? []).length) lines.push('');
    } else if (item.kind === 'agent') {
      lines.push('## Agent', '', item.text, '');
    } else if (item.kind === 'thought') {
      lines.push(
        '<details><summary>Thinking</summary>',
        '',
        item.text,
        '',
        '</details>',
        '',
      );
    } else if (item.kind === 'tool') {
      lines.push(`### Tool: ${item.title} (${item.status ?? 'done'})`, '');
      if (item.content) lines.push('```', item.content, '```', '');
      for (const loc of item.locations ?? [])
        lines.push('- ' + loc.path + (loc.line ? ':' + loc.line : ''));
      if ((item.locations ?? []).length) lines.push('');
    } else if (item.kind === 'plan') {
      lines.push('### Plan', '');
      for (const e of item.entries)
        lines.push(`- [${e.status === 'completed' ? 'x' : ' '}] ${e.content}`);
      lines.push('');
    } else if (item.kind === 'notice' || item.kind === 'system') {
      lines.push(`> ${item.text}`, '');
    }
  }
  return lines.join('\n');
}

export async function exportChat(
  chatId: string,
  format: 'md' | 'json',
): Promise<void> {
  const record =
    state.chat?.record.id === chatId
      ? state.chat.record
      : await api.getChat(chatId);
  if (!record) {
    toast('Chat not found', 'error');
    return;
  }
  const safe = record.title.replace(/[^a-z0-9]+/gi, '-').slice(0, 60) || 'chat';
  if (format === 'json')
    downloadText(
      `${safe}.json`,
      JSON.stringify(record, null, 2),
      'application/json',
    );
  else downloadText(`${safe}.md`, chatToMarkdown(record));
  toast('Chat exported', 'success');
}

export function clearHighlights(): void {
  document.querySelectorAll('mark.search-hit').forEach((mark) => {
    mark.replaceWith(document.createTextNode(mark.textContent ?? ''));
  });
}

export function highlightInTranscript(query: string): number {
  clearHighlights();
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const root = document.querySelector('[data-role="transcript"]');
  if (!root) return 0;
  let count = 0;
  let first: HTMLElement | null = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest('textarea, script, style'))
        return NodeFilter.FILTER_REJECT;
      return node.nodeValue && node.nodeValue.toLowerCase().includes(needle)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const node of nodes) {
    const text = node.nodeValue ?? '';
    const frag = document.createDocumentFragment();
    let idx = 0;
    const lower = text.toLowerCase();
    let at = lower.indexOf(needle);
    while (at >= 0) {
      frag.append(document.createTextNode(text.slice(idx, at)));
      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = text.slice(at, at + needle.length);
      frag.append(mark);
      if (!first) first = mark;
      count += 1;
      idx = at + needle.length;
      at = lower.indexOf(needle, idx);
    }
    frag.append(document.createTextNode(text.slice(idx)));
    node.parentNode?.replaceChild(frag, node);
  }
  first?.scrollIntoView({ block: 'center' });
  return count;
}

interface PaletteDeps {
  openChatById: (chatId: string, highlight?: string) => Promise<void>;
  openAgent: (agentId: string) => void;
  openSettings: () => void;
  openAgents: () => void;
  newChatHere: () => void;
  rescan: () => void;
}

interface PaletteItem {
  label: string;
  hint: string;
  run: () => void;
}

function paletteItems(deps: PaletteDeps): PaletteItem[] {
  const snap = state.snapshot;
  const items: PaletteItem[] = [];
  const agentName = (id: string) =>
    snap?.agents.find((a) => a.id === id)?.name ?? id;
  for (const agent of snap?.agents ?? []) {
    if (agent.detected)
      items.push({
        label: agent.name,
        hint: 'Open agent',
        run: () => deps.openAgent(agent.id),
      });
  }
  for (const project of snap?.projects ?? []) {
    items.push({
      label: project.name,
      hint: `${agentName(project.agentId)} project · ${project.path}`,
      run: () => deps.openAgent(project.agentId),
    });
  }
  for (const chat of snap?.chats ?? []) {
    items.push({
      label: chat.title,
      hint: `Chat · ${agentName(chat.agentId)}`,
      run: () => void deps.openChatById(chat.id),
    });
  }
  items.push(
    {
      label: 'New chat (current project)',
      hint: 'Action',
      run: () => deps.newChatHere(),
    },
    {
      label: 'Search all transcripts…',
      hint: 'Ctrl+Shift+F',
      run: () => openGlobalSearch(deps),
    },
    { label: 'Find in this chat…', hint: 'Ctrl+F', run: () => openFindBar() },
    {
      label: 'Export this chat (Markdown)',
      hint: 'Action',
      run: () => {
        if (state.chat) void exportChat(state.chat.record.id, 'md');
      },
    },
    {
      label: 'Export this chat (JSON)',
      hint: 'Action',
      run: () => {
        if (state.chat) void exportChat(state.chat.record.id, 'json');
      },
    },
    {
      label: 'Toggle terminal / session log',
      hint: 'Action',
      run: () => {
        state.terminalOpen = !state.terminalOpen;
        document
          .querySelector('[data-role="terminal-panel"]')
          ?.classList.toggle('hidden', !state.terminalOpen);
      },
    },
    { label: 'Keyboard shortcuts', hint: 'Action', run: () => showShortcuts() },
    { label: 'Rescan agents', hint: 'Action', run: () => deps.rescan() },
    { label: 'Settings', hint: 'Action', run: () => deps.openSettings() },
    { label: 'All agents', hint: 'Action', run: () => deps.openAgents() },
  );
  return items;
}

export function openCommandPalette(deps: PaletteDeps): void {
  const modal = openModal(
    `<div class="modal-head"><h2>Go to…</h2><button class="icon-btn" data-action="modal-close" aria-label="Close">${icons.close}</button></div><label class="field"><span class="field-label">Search agents, projects, chats, actions</span><input data-role="palette-input" placeholder="Type to filter…" autocomplete="off"></label><div class="palette-list" data-role="palette-list" role="listbox"></div>`,
  );
  const input = modal.querySelector<HTMLInputElement>(
    '[data-role="palette-input"]',
  )!;
  const list = modal.querySelector<HTMLElement>('[data-role="palette-list"]')!;
  let current = paletteItems(deps);
  let selected = 0;
  const render = () => {
    current = paletteItems(deps)
      .filter(
        (i) =>
          i.label.toLowerCase().includes(input.value.toLowerCase()) ||
          i.hint.toLowerCase().includes(input.value.toLowerCase()),
      )
      .slice(0, 30);
    selected = Math.min(selected, Math.max(0, current.length - 1));
    list.innerHTML = current.length
      ? current
          .map(
            (item, i) =>
              `<button type="button" class="palette-item ${i === selected ? 'active' : ''}" data-index="${i}" role="option"><span>${escapeHtml(item.label)}</span><span class="muted">${escapeHtml(item.hint)}</span></button>`,
          )
          .join('')
      : '<p class="muted">No matches.</p>';
    list.querySelectorAll('button').forEach((btn) =>
      btn.addEventListener('click', () => {
        const it = current[Number((btn as HTMLElement).dataset.index)];
        closeModal();
        it?.run();
      }),
    );
  };
  input.addEventListener('input', () => {
    selected = 0;
    render();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      selected = Math.min(selected + 1, current.length - 1);
      render();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      selected = Math.max(selected - 1, 0);
      render();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const it = current[selected];
      closeModal();
      it?.run();
    }
  });
  render();
  setTimeout(() => input.focus(), 40);
}

export function openGlobalSearch(
  deps: Pick<PaletteDeps, 'openChatById'>,
): void {
  const modal = openModal(
    `<div class="modal-head"><h2>Search transcripts</h2><button class="icon-btn" data-action="modal-close" aria-label="Close">${icons.close}</button></div><label class="field"><span class="field-label">Searches every chat message and tool output</span><input data-role="gsearch-input" placeholder="Type at least 2 characters…" autocomplete="off"></label><div class="palette-list" data-role="gsearch-list"><p class="muted">Results appear as you type.</p></div>`,
  );
  const input = modal.querySelector<HTMLInputElement>(
    '[data-role="gsearch-input"]',
  )!;
  const list = modal.querySelector<HTMLElement>('[data-role="gsearch-list"]')!;
  let timer: number | undefined;
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const q = input.value.trim();
      if (q.length < 2) {
        list.innerHTML = '<p class="muted">Type at least 2 characters.</p>';
        return;
      }
      list.innerHTML =
        '<div class="loading-block"><span class="spinner"></span>Searching…</div>';
      try {
        const hits = await api.searchChats(q);
        list.innerHTML = hits.length
          ? hits
              .slice(0, 40)
              .map(
                (hit) =>
                  `<button type="button" class="palette-item" data-chat="${escapeAttr(hit.chatId)}"><span><strong>${escapeHtml(hit.title)}</strong><br><span class="muted">${escapeHtml(hit.snippet)}</span></span><span class="muted">${formatRelative(hit.at)}</span></button>`,
              )
              .join('')
          : '<p class="muted">No matches found.</p>';
        list.querySelectorAll('button[data-chat]').forEach((btn) =>
          btn.addEventListener('click', async () => {
            const chatId = (btn as HTMLElement).dataset.chat ?? '';
            closeModal();
            await deps.openChatById(chatId, q);
          }),
        );
      } catch (error) {
        list.innerHTML = `<p class="muted">${escapeHtml(error instanceof Error ? error.message : String(error))}</p>`;
      }
    }, 250);
  });
  setTimeout(() => input.focus(), 40);
}

export function openFindBar(): void {
  if (!state.chat) {
    toast('Open a chat first');
    return;
  }
  let bar = document.querySelector<HTMLElement>('[data-role="find-bar"]');
  if (!bar) {
    const wrap = document.querySelector('.composer-wrap') ?? document.body;
    bar = document.createElement('div');
    bar.className = 'find-bar';
    bar.setAttribute('data-role', 'find-bar');
    bar.innerHTML = `<span class="field-label">Find</span><input data-role="find-input" placeholder="Search this chat…" aria-label="Find in chat"><span class="muted" data-role="find-count"></span><button type="button" class="btn tiny" data-action="find-next" aria-label="Next match">Next</button><button type="button" class="icon-btn" data-action="find-close" aria-label="Close find">${icons.close}</button>`;
    wrap.prepend(bar);
    const input = bar.querySelector<HTMLInputElement>(
      '[data-role="find-input"]',
    )!;
    input.addEventListener('input', () => {
      const n = highlightInTranscript(input.value);
      const count = bar!.querySelector('[data-role="find-count"]');
      if (count)
        count.textContent = input.value.trim()
          ? `${n} match${n === 1 ? '' : 'es'}`
          : '';
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        highlightInTranscript(input.value);
      }
      if (event.key === 'Escape') closeFindBar();
    });
  }
  bar.querySelector<HTMLInputElement>('[data-role="find-input"]')?.focus();
}

export function closeFindBar(): void {
  clearHighlights();
  document.querySelector('[data-role="find-bar"]')?.remove();
}

export function showShortcuts(): void {
  const rows: Array<[string, string]> = [
    ['Ctrl/⌘+K', 'Command palette'],
    ['Ctrl/⌘+Shift+F', 'Search all transcripts'],
    ['Ctrl/⌘+F', 'Find in this chat'],
    ['Ctrl/⌘+N', 'New chat in current project'],
    ['Ctrl/⌘+[ / ]', 'Previous / next open chat tab'],
    ['Ctrl/⌘+M', 'Toggle voice dictation'],
    ['Ctrl/⌘++', 'Zoom in'],
    ['Ctrl/⌘+-', 'Zoom out'],
    ['Ctrl/⌘+0', 'Reset zoom'],
    ['↑ / ↓ (empty composer)', 'Prompt history'],
    ['@', 'Mention a project file'],
    ['y / n', 'Approve / deny a pending permission'],
    ['Esc', 'Close dialog or popup'],
    ['Enter / Shift+Enter', 'Send / new line'],
  ];
  openModal(
    `<div class="modal-head"><h2>Keyboard shortcuts</h2><button class="icon-btn" data-action="modal-close" aria-label="Close">${icons.close}</button></div><div class="shortcut-list">${rows.map(([k, v]) => `<div><kbd>${escapeHtml(k)}</kbd><span>${escapeHtml(v)}</span></div>`).join('')}</div><div class="modal-actions"><span class="spacer"></span><button class="btn" data-close>Close</button></div>`,
  );
}
