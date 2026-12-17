/* Small, dependency-free helpers for the renderer. */

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

export function escapeAttr(value: string): string {
  return escapeHtml(value);
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

export function formatRelative(timestamp: number): string {
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 604_800_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

export function shortPath(path: string, max = 46): string {
  if (path.length <= max) return path;
  const parts = path.split(/[\\/]/);
  const tail = parts.slice(-2).join('/');
  return `…/${tail}`;
}

export function truncate(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

export function formatTokens(value?: number): string {
  if (!value && value !== 0) return '';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'starting':
      return 'Connecting';
    case 'ready':
      return 'Ready';
    case 'thinking':
      return 'Working';
    case 'error':
      return 'Error';
    case 'closed':
      return 'Disconnected';
    default:
      return 'Idle';
  }
}

/* ------------------------------------------------------------------ */
/* Markdown                                                           */
/* ------------------------------------------------------------------ */

const CODE_KEYWORDS =
  /^(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|import|from|export|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|void|delete|yield|static|get|set|public|private|protected|interface|type|enum|namespace|def|print|lambda|with|as|pass|raise|None|True|False|fn|pub|struct|impl|mut|match|use|mod|go|func|package|var|chan|select|defer|map|range|nil|true|false|null|undefined|this|super|package|echo|then|fi|done|local|readonly)$/;

/** Dependency-free syntax highlighter: escapes everything, wraps tokens. */
export function highlightCode(code: string): string {
  const clean = code.replace(/\n$/, '');
  const pattern =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d[\w.]*\b|[A-Za-z_$][\w$]*)/g;
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(clean)) !== null) {
    out += escapeHtml(clean.slice(last, match.index));
    const token = match[0];
    const first = token[0];
    if (first === '/' || first === '#') {
      out += `<span class="tok-c">${escapeHtml(token)}</span>`;
    } else if (first === '"' || first === "'" || first === '`') {
      out += `<span class="tok-s">${escapeHtml(token)}</span>`;
    } else if (/^\d/.test(token)) {
      out += `<span class="tok-n">${escapeHtml(token)}</span>`;
    } else if (CODE_KEYWORDS.test(token)) {
      out += `<span class="tok-k">${escapeHtml(token)}</span>`;
    } else {
      out += escapeHtml(token);
    }
    last = match.index + token.length;
    if (token.length === 0) pattern.lastIndex += 1;
  }
  out += escapeHtml(clean.slice(last));
  return out;
}

/** Render unified-diff-looking text with add/del/file line classes. */
export function renderDiffLines(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      let cls = 'diff-line';
      if (line.startsWith('+') && !line.startsWith('+++')) cls += ' diff-add';
      else if (line.startsWith('-') && !line.startsWith('---'))
        cls += ' diff-del';
      else if (
        line.startsWith('@@') ||
        line.startsWith('---') ||
        line.startsWith('+++')
      )
        cls += ' diff-hunk';
      else if (
        /^\S.*\.(ts|tsx|js|jsx|py|go|rs|md|json|css|html?)$/.test(
          line.trim(),
        ) &&
        !line.startsWith(' ') &&
        !line.startsWith('+') &&
        !line.startsWith('-')
      )
        cls += ' diff-file';
      return `<span class="${cls}">${escapeHtml(line) || ' '}</span>`;
    })
    .join('');
}

export function looksLikeDiff(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim());
  if (lines.length < 2) return false;
  const marked = lines.filter(
    (l) => /^[+-]/.test(l) || l.startsWith('@@'),
  ).length;
  return marked >= 2 && marked >= Math.floor(lines.length * 0.4);
}

function renderCodeBlock(language: string, code: string): string {
  const lang = language.trim().slice(0, 24);
  const label = lang
    ? `<span class="code-lang">${escapeHtml(lang)}</span>`
    : '';
  return `<div class="code-block">${label}<button type="button" class="code-copy" data-action="copy-code" aria-label="Copy code">${icons.copy}</button><pre><code>${highlightCode(code)}</code></pre></div>`;
}

function inlineMarkdown(text: string): string {
  let output = text;
  output = output.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  output = output.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  output = output.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  output = output.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  output = output.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>',
  );
  output = output.replace(
    /(^|[\s(])(https?:\/\/[^\s<)]+)/g,
    '$1<a href="$2" target="_blank" rel="noreferrer">$2</a>',
  );
  return output;
}

/**
 * Converts a subset of Markdown to HTML. Input is escaped before any markup
 * is produced, so agent output cannot inject HTML.
 */
function splitTableRow(line: string): string[] {
  let value = line.trim();
  if (value.startsWith('|')) value = value.slice(1);
  if (value.endsWith('|')) value = value.slice(0, -1);
  return value.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

function tableAlignment(cell: string): string {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return '';
}

function renderTable(lines: string[]): string {
  const header = splitTableRow(lines[0]);
  const alignment = splitTableRow(lines[1] ?? '').map(tableAlignment);
  const body = lines.slice(2).map(splitTableRow);
  const cell = (tag: 'th' | 'td', text: string, index: number): string => {
    const align = alignment[index];
    const style = align ? ` style="text-align:${align}"` : '';
    return `<${tag}${style}>${inlineMarkdown(escapeHtml(text))}</${tag}>`;
  };
  const head = header.map((text, index) => cell('th', text, index)).join('');
  const rows = body
    .map(
      (row) =>
        `<tr>${row.map((text, index) => cell('td', text, index)).join('')}</tr>`,
    )
    .join('');
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead>${
    rows ? `<tbody>${rows}</tbody>` : ''
  }</table></div>`;
}

/**
 * Pulls GitHub-style pipe tables out of the source so the line-based parser
 * does not render them as paragraphs. Tables survive code-block extraction.
 */
function extractTables(source: string): { source: string; tables: string[] } {
  const tables: string[] = [];
  const lines = source.split('\n');
  const out: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const next = lines[index + 1];
    if (next !== undefined && line.includes('|') && isTableSeparator(next)) {
      const block = [line, next];
      let cursor = index + 2;
      while (
        cursor < lines.length &&
        lines[cursor].trim() !== '' &&
        lines[cursor].includes('|')
      ) {
        block.push(lines[cursor]);
        cursor += 1;
      }
      const tableIndex = tables.push(renderTable(block)) - 1;
      out.push(`\uE000T${tableIndex}\uE000`);
      index = cursor - 1;
      continue;
    }
    out.push(line);
  }

  return { source: out.join('\n'), tables };
}

export function renderMarkdown(input: string): string {
  if (!input) return '';
  const codeBlocks: string[] = [];
  const store = (language: string, code: string): string => {
    const index = codeBlocks.push(renderCodeBlock(language, code)) - 1;
    return `\uE000B${index}\uE000`;
  };

  let source = input.replace(/\r\n/g, '\n');
  source = source.replace(
    /```([^\n`]*)\n([\s\S]*?)```/g,
    (_match, language: string, code: string) => store(language, code),
  );
  source = source.replace(
    /```([^\n`]*)\n([\s\S]*)$/,
    (_match, language: string, code: string) => store(language, code),
  );

  const tableExtraction = extractTables(source);
  source = escapeHtml(tableExtraction.source);

  const parts: string[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    parts.push(`<p>${paragraph.map(inlineMarkdown).join('<br>')}</p>`);
    paragraph = [];
  };

  const flushList = (): void => {
    if (!list) return;
    const tag = list.ordered ? 'ol' : 'ul';
    parts.push(
      `<${tag}>${list.items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join('')}</${tag}>`,
    );
    list = null;
  };

  for (const rawLine of source.split('\n')) {
    const line = rawLine.replace(/\s+$/, '');
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    if (/^\uE000[BT]\d+\uE000$/.test(trimmed)) {
      flushParagraph();
      flushList();
      parts.push(trimmed);
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      flushList();
      const level = Math.min(heading[1].length + 1, 5);
      parts.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      flushParagraph();
      flushList();
      parts.push('<hr>');
      continue;
    }

    if (trimmed.startsWith('&gt; ')) {
      flushParagraph();
      flushList();
      parts.push(
        `<blockquote>${inlineMarkdown(trimmed.slice(5))}</blockquote>`,
      );
      continue;
    }

    const taskMatch = /^(?:[-*+])\s+\[([ xX])\]\s+(.*)$/.exec(trimmed);
    if (taskMatch) {
      flushParagraph();
      if (!list) list = { ordered: false, items: [] };
      const checked = taskMatch[1].toLowerCase() === 'x' ? 'checked' : '';
      list.items.push(
        `<input type="checkbox" disabled ${checked}> ${inlineMarkdown(taskMatch[2])}`,
      );
      continue;
    }

    const listMatch = /^(?:([-*+])|(\d+)\.)\s+(.*)$/.exec(trimmed);
    if (listMatch) {
      flushParagraph();
      const ordered = Boolean(listMatch[2]);
      if (list && list.ordered !== ordered) flushList();
      if (!list) list = { ordered, items: [] };
      list.items.push(listMatch[3]);
      continue;
    }

    flushList();
    paragraph.push(trimmed);
  }

  flushParagraph();
  flushList();

  return parts
    .join('')
    .replace(
      /\uE000([BT])(\d+)\uE000/g,
      (_match, kind: string, index: string) => {
        if (kind === 'B') return codeBlocks[Number(index)] ?? '';
        return tableExtraction.tables[Number(index)] ?? '';
      },
    );
}

/* ------------------------------------------------------------------ */
/* Icons                                                              */
/* ------------------------------------------------------------------ */

const svg = (body: string, viewBox = '0 0 24 24'): string =>
  `<svg viewBox="${viewBox}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  folder: svg(
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  ),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>'),
  back: svg('<path d="M19 12H5M12 19l-7-7 7-7"/>'),
  refresh: svg('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>'),
  spark: svg(
    '<path d="M12 3l1.9 5.6L19 10l-5.1 1.4L12 17l-1.9-5.6L5 10l5.1-1.4z"/>',
  ),
  terminal: svg('<path d="M4 17l6-6-6-6"/><path d="M12 19h8"/>'),
  send: svg('<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/>'),
  stop: svg('<rect x="6" y="6" width="12" height="12" rx="2"/>'),
  trash: svg(
    '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/>',
  ),
  copy: svg(
    '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  ),
  check: svg('<path d="M20 6L9 17l-5-5"/>'),
  close: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
  chat: svg(
    '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  ),
  bot: svg(
    '<rect x="3" y="8" width="18" height="12" rx="3"/><path d="M8 4v4M16 4v4"/><circle cx="9" cy="14" r="1"/><circle cx="15" cy="14" r="1"/>',
  ),
  external: svg(
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14L21 3"/>',
  ),
  plug: svg(
    '<path d="M9 2v6M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0z"/><path d="M12 18v4"/>',
  ),
  chevron: svg('<path d="M9 18l6-6-6-6"/>'),
  file: svg(
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  ),
  paperclip: svg(
    '<path d="M21.4 11.6l-8.5 8.5a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  ),
  edit: svg(
    '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  ),
  alert: svg(
    '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  ),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  sliders: svg(
    '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
  ),
  zap: svg('<path d="M13 2L3 14h8l-1 8 10-12h-8z"/>'),
  layers: svg(
    '<path d="M12 2l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
  ),
  code: svg('<path d="M16 18l6-6-6-6"/><path d="M8 6l-6 6 6 6"/>'),
  brain: svg(
    '<path d="M9 3a3 3 0 0 0-3 3 3 3 0 0 0-1 5.8A3 3 0 0 0 7 17a3 3 0 0 0 5 2V3.5A2.5 2.5 0 0 0 9 3z"/><path d="M15 3a3 3 0 0 1 3 3 3 3 0 0 1 1 5.8A3 3 0 0 1 17 17a3 3 0 0 1-5 2"/>',
  ),
  dot: svg('<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>'),
  settings: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  ),
  download: svg(
    '<path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M4 21h16"/>',
  ),
  mic: svg(
    '<rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v4"/>',
  ),
  sun: svg(
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  ),
  moon: svg('<path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8z"/>'),
  monitor: svg(
    '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  ),
  key: svg(
    '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2"/><path d="M17 6l3 3"/><path d="M14.5 8.5l2 2"/>',
  ),
  wave: svg('<path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 11v2M21 12h1"/>'),
  link: svg(
    '<path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
  ),
  stopCircle: svg(
    '<circle cx="12" cy="12" r="9"/><rect x="9" y="9" width="6" height="6" rx="1"/>',
  ),
  arrowUp: svg('<path d="M12 20V5"/><path d="M6 11l6-6 6 6"/>'),
  image: svg(
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-5-5L5 21"/>',
  ),
  history: svg(
    '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 8v4l3 2"/>',
  ),
  search2: svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>'),
  pin: svg('<path d="M12 17v5"/><path d="M9 3h6l-1 7 3 3H7l3-3z"/>'),
  download2: svg(
    '<path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M4 21h16"/>',
  ),
  split: svg(
    '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  ),
  git: svg(
    '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 3-9 5"/>',
  ),
  expand: svg('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>'),
  collapse: svg('<path d="M21 3v6M3 21v-6M21 3l-7 7M3 21l7-7"/>'),
  chevronDown: svg('<path d="M6 9l6 6 6-6"/>'),
  /** App mark traced from the brand sheet: clay star inside a peach orbit. */
  logo: `<svg viewBox="0 0 96 80" fill="none" aria-hidden="true">
    <ellipse cx="48" cy="42" rx="40" ry="14" transform="rotate(-12 48 42)" stroke="#e6bd9f" stroke-width="4.5"/>
    <defs>
      <linearGradient id="ac-logo-star" x1="30" y1="10" x2="66" y2="70" gradientUnits="userSpaceOnUse">
        <stop stop-color="#d97a55"/>
        <stop offset="1" stop-color="#bd5836"/>
      </linearGradient>
    </defs>
    <path d="M48 10 Q50 32 68 40 Q50 48 48 70 Q46 48 28 40 Q46 32 48 10 Z" fill="url(#ac-logo-star)"/>
  </svg>`,
};

/* ------------------------------------------------------------------ */
/* Toast & modal                                                      */
/* ------------------------------------------------------------------ */

export function toast(
  message: string,
  tone: 'info' | 'error' | 'success' = 'info',
): void {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const element = document.createElement('div');
  element.className = `toast toast-${tone}`;
  element.setAttribute('role', 'status');
  element.setAttribute('aria-live', 'polite');
  element.textContent = message;
  root.appendChild(element);
  requestAnimationFrame(() => element.classList.add('visible'));
  setTimeout(
    () => {
      element.classList.remove('visible');
      setTimeout(() => element.remove(), 250);
    },
    tone === 'error' ? 6000 : 3500,
  );
}

let lastFocusedBeforeModal: HTMLElement | null = null;
let modalKeyHandler: ((event: KeyboardEvent) => void) | null = null;

export function openModal(content: string): HTMLElement {
  const root = document.getElementById('modal-root');
  if (!root) throw new Error('Modal root missing');
  lastFocusedBeforeModal =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  root.innerHTML = `<div class="modal-backdrop"><div class="modal" role="dialog" aria-modal="true" aria-label="Dialog" tabindex="-1">${content}</div></div>`;
  const backdrop = root.firstElementChild as HTMLElement;
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) closeModal();
  });
  // Simple focus trap: keep Tab cycling inside the dialog.
  if (modalKeyHandler)
    document.removeEventListener('keydown', modalKeyHandler, true);
  modalKeyHandler = (event: KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    const dialog = root.querySelector<HTMLElement>('.modal');
    if (!dialog) return;
    const focusable = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((el) => !el.hasAttribute('disabled'));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', modalKeyHandler, true);
  const firstField = root.querySelector<HTMLElement>('input, textarea, select');
  const dialog = root.querySelector<HTMLElement>('.modal');
  setTimeout(() => (firstField ?? dialog)?.focus(), 30);
  return root.querySelector('.modal') as HTMLElement;
}

export function closeModal(): void {
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
  if (modalKeyHandler) {
    document.removeEventListener('keydown', modalKeyHandler, true);
    modalKeyHandler = null;
  }
  lastFocusedBeforeModal?.focus?.();
  lastFocusedBeforeModal = null;
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard', 'success');
  } catch {
    toast('Could not copy', 'error');
  }
}
