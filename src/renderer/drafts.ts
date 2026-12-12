/** Rendering of files staged in the chat composer (kept dependency-light so
 * both the workspace and the main renderer can call it without a cycle). */
import { escapeAttr, escapeHtml, icons } from './format';
import { state } from './state';

export function renderQueuedPrompts(): void {
  const slot = document.querySelector<HTMLElement>('[data-role="queue-slot"]');
  if (!slot || !state.chat) return;
  const queued = state.queuedPrompts[state.chat.record.id] ?? [];
  slot.hidden = queued.length === 0;
  slot.innerHTML = queued
    .map(
      (item) => `<div class="queued-prompt">
        <span class="queued-icon">${icons.zap}</span>
        <span class="queued-text" title="${escapeAttr(item.text || 'Attachments')}">${escapeHtml(
          item.text || `Attachments (${item.attachments.length})`,
        )}</span>
        <button class="queued-remove" data-action="remove-queued" data-id="${escapeAttr(item.id)}" title="Remove queued message" aria-label="Remove queued message">${icons.close}</button>
      </div>`,
    )
    .join('');
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function renderAttachmentDrafts(): void {
  const strip = document.querySelector<HTMLElement>(
    '[data-role="attachment-strip"]',
  );
  const input = document.querySelector<HTMLTextAreaElement>(
    '[data-role="input"]',
  );
  if (!strip || !input || !state.chat) return;
  const drafts = state.attachmentDrafts[state.chat.record.id] ?? [];
  strip.hidden = drafts.length === 0;
  strip.innerHTML = drafts
    .map(
      (
        draft,
      ) => `<div class="attachment-chip" data-attachment="${escapeAttr(draft.id)}">
        ${draft.previewUrl ? `<img src="${escapeAttr(draft.previewUrl)}" alt="">` : `<span class="attachment-icon">${icons.file}</span>`}
        <span class="attachment-name" title="${escapeAttr(draft.file.name)}">${escapeHtml(draft.file.name)}</span>
        <small>${formatBytes(draft.file.size)}</small>
        <button class="attachment-remove" data-action="remove-attachment" data-id="${escapeAttr(draft.id)}" title="Remove" aria-label="Remove ${escapeAttr(draft.file.name)}">${icons.close}</button>
      </div>`,
    )
    .join('');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight + 2, 220)}px`;
}
