import type {
  PreferredPackageManager,
  SettingsPatch,
  ThemePreference,
} from '../shared/types';
import { escapeAttr, escapeHtml, icons } from './format';
import { state } from './state';
import { voiceModelsFor } from './voice';

const THEMES: Array<{
  id: ThemePreference;
  label: string;
  icon: string;
}> = [
  { id: 'system', label: 'System', icon: icons.monitor },
  { id: 'light', label: 'Light', icon: icons.sun },
  { id: 'dark', label: 'Dark', icon: icons.moon },
];

const MANAGERS: Array<{ id: PreferredPackageManager; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'npm', label: 'npm' },
  { id: 'bun', label: 'Bun' },
  { id: 'pnpm', label: 'pnpm' },
];

export function themeOptions(): string {
  const current = state.snapshot?.settings.theme ?? 'system';
  return THEMES.map(
    (
      theme,
    ) => `<button class="seg ${current === theme.id ? 'active' : ''}" data-action="set-theme" data-theme="${theme.id}">
      ${theme.icon}<span>${theme.label}</span>
    </button>`,
  ).join('');
}

function managerOptions(): string {
  const current = state.snapshot?.settings.packageManager ?? 'auto';
  return MANAGERS.map(
    (
      manager,
    ) => `<button class="seg ${current === manager.id ? 'active' : ''}" data-action="set-manager" data-manager="${manager.id}">
      <span>${escapeHtml(manager.label)}</span>
    </button>`,
  ).join('');
}

function installerChips(): string {
  const installers = state.snapshot?.installers ?? [];
  if (installers.length === 0) return '';
  return `<div class="chip-row">${installers
    .map(
      (installer) =>
        `<span class="chip ${installer.available ? 'chip-ok' : ''}">${
          installer.available ? icons.check : ''
        }${escapeHtml(installer.label)}${installer.available ? '' : ' not found'}</span>`,
    )
    .join('')}</div>`;
}

function voiceStatus(): string {
  const settings = state.snapshot?.settings.transcription;
  if (!settings) return '';
  const ready =
    settings.provider === 'local'
      ? Boolean(settings.command.trim())
      : settings.hasApiKey;
  return `<span class="status-pill ${ready ? 'online' : ''}"><i></i>${
    ready ? 'Voice ready' : 'Not configured'
  }</span>`;
}

function providerField(): string {
  const settings = state.snapshot?.settings.transcription;
  const provider = settings?.provider ?? 'openai';
  return `<label class="field">
    <span class="field-label">Provider</span>
    <select data-setting="transcription.provider">
      <option value="openai" ${provider === 'openai' ? 'selected' : ''}>OpenAI (hosted)</option>
      <option value="groq" ${provider === 'groq' ? 'selected' : ''}>Groq (hosted, fast)</option>
      <option value="local" ${provider === 'local' ? 'selected' : ''}>Local whisper CLI</option>
    </select>
  </label>`;
}

function modelField(): string {
  const settings = state.snapshot?.settings.transcription;
  const provider = settings?.provider ?? 'openai';
  const models = voiceModelsFor(provider);
  return `<label class="field">
    <span class="field-label">Model</span>
    <input name="model" data-setting="transcription.model" value="${escapeAttr(
      settings?.model ?? '',
    )}" placeholder="${escapeAttr(models[0] ?? 'base')}" spellcheck="false" list="voice-models">
    <datalist id="voice-models">${models
      .map((model) => `<option value="${escapeAttr(model)}"></option>`)
      .join('')}</datalist>
  </label>`;
}

function localFields(): string {
  const settings = state.snapshot?.settings.transcription;
  return `
    ${modelField()}
    <label class="field">
      <span class="field-label">Command</span>
      <input name="command" data-setting="transcription.command" value="${escapeAttr(
        settings?.command ?? '',
      )}" placeholder="whisper-cli -m ~/models/ggml-base.bin -f {{audio}} -nt" spellcheck="false">
      <span class="field-hint">Runs on this machine. Use <code>{{audio}}</code> for the recorded clip path and <code>{{output}}</code> for a temp folder. If no text is printed, the <code>.txt</code> next to the clip is read.</span>
    </label>`;
}

function cloudFields(): string {
  const settings = state.snapshot?.settings.transcription;
  const hasKey = settings?.hasApiKey ?? false;
  return `
    <label class="field">
      <span class="field-label">API key ${hasKey ? `<span class="field-badge">${icons.check} saved</span>` : ''}</span>
      <input name="apiKey" type="password" data-setting="transcription.apiKey" placeholder="${
        hasKey ? '•••••••••••• (leave blank to keep)' : 'sk-…'
      }" autocomplete="off" spellcheck="false">
      <span class="field-hint">Stored locally in your app data folder. Only used to call the transcription endpoint.</span>
    </label>
    ${modelField()}
    <div class="form-row">
      <label class="field">
        <span class="field-label">Language</span>
        <input name="language" data-setting="transcription.language" value="${escapeAttr(
          settings?.language ?? 'auto',
        )}" placeholder="auto" spellcheck="false">
        <span class="field-hint">ISO code like <code>en</code>, or <code>auto</code>.</span>
      </label>
      <label class="field">
        <span class="field-label">Endpoint <span class="optional">optional</span></span>
        <input name="baseUrl" data-setting="transcription.baseUrl" value="${escapeAttr(
          settings?.baseUrl ?? '',
        )}" placeholder="https://api.openai.com/v1/audio/transcriptions" spellcheck="false">
      </label>
    </div>`;
}

export function renderSettingsView(): void {
  const root = document.getElementById('view');
  if (!root) return;
  const settings = state.snapshot?.settings;
  const provider = settings?.transcription.provider ?? 'openai';
  const autoSend = settings?.voiceAutoSend ?? false;

  root.innerHTML = `<section class="settings-view">
    <header class="page-head">
      <div class="page-eyebrow">${icons.settings} Preferences</div>
      <h1>Settings</h1>
      <p>Appearance, automatic agent installation and the speech model that turns your voice into agent prompts.</p>
    </header>

    <div class="settings-card">
      <div class="settings-card-head">
        <div>
          <h2>Appearance</h2>
          <p class="settings-desc">Follow the system or pin a theme.</p>
        </div>
        <div class="seg-group">${themeOptions()}</div>
      </div>
    </div>

    <div class="settings-card">
      <div class="settings-card-head">
        <div>
          <h2>Voice input</h2>
          <p class="settings-desc">Record a clip in the chat composer and it is transcribed into the prompt box.</p>
        </div>
        ${voiceStatus()}
      </div>
      <div class="settings-body">
        <div class="form-row">
          ${providerField()}
          ${
            provider === 'local'
              ? ''
              : `<div class="field"><span class="field-label">Auto-send</span>
            <label class="switch"><input type="checkbox" data-setting="voiceAutoSend" ${autoSend ? 'checked' : ''}><span class="switch-track"></span><span class="switch-label">Send as soon as it transcribes</span></label>
          </div>`
          }
        </div>
        ${provider === 'local' ? localFields() : cloudFields()}
        <div class="voice-test">
          <button class="btn mic-test" data-action="toggle-voice" data-target="test">${icons.mic}<span>Record a test clip</span></button>
          <span class="voice-status" data-role="voice-status" hidden></span>
          <span class="voice-test-out" data-role="voice-test">Nothing recorded yet.</span>
        </div>
      </div>
    </div>

    <div class="settings-card">
      <div class="settings-card-head">
        <div>
          <h2>Agent installation</h2>
          <p class="settings-desc">Missing agents install with one click from the Agents page or their setup dialog.</p>
        </div>
      </div>
      <div class="settings-body">
        <div class="field">
          <span class="field-label">Preferred package manager</span>
          <div class="seg-group">${managerOptions()}</div>
          <span class="field-hint">Language-specific packages always use their own manager (pip for Python agents).</span>
        </div>
        <div class="field">
          <span class="field-label">Detected on this machine</span>
          ${installerChips()}
        </div>
      </div>
    </div>

    <div class="settings-card" data-card="appearance-more">
      <div class="settings-card-head"><div><h2>Display &amp; notifications</h2><p class="settings-desc">Density, text size, transparency and desktop notifications for finished turns and permission requests.</p></div></div>
      <div class="settings-body">
        <div class="form-row">
          <label class="field"><span class="field-label">Density</span><select data-setting="density"><option value="comfortable" ${settings?.density !== 'compact' ? 'selected' : ''}>Comfortable</option><option value="compact" ${settings?.density === 'compact' ? 'selected' : ''}>Compact</option></select></label>
          <label class="field"><span class="field-label">Font scale: <span data-role="font-scale-value">${settings?.fontScale ?? 1}</span></span><input type="range" min="0.8" max="1.4" step="0.05" data-setting="fontScale" value="${settings?.fontScale ?? 1}" aria-label="Font scale"></label>
        </div>
        <label class="switch"><input type="checkbox" data-setting="reduceTransparency" ${settings?.reduceTransparency ? 'checked' : ''}><span class="switch-track"></span><span class="switch-label">Reduce transparency (faster on low-end GPUs)</span></label>
        <label class="switch"><input type="checkbox" data-setting="notifications" ${settings?.notifications !== false ? 'checked' : ''}><span class="switch-track"></span><span class="switch-label">Notify when a turn finishes or permission is needed</span></label>
      </div>
    </div>

    <div class="settings-card" data-card="usage">
      <div class="settings-card-head"><div><h2>Usage</h2><p class="settings-desc">Activity across all chats. Token counts are estimates (text length ÷ 4).</p></div><button class="btn ghost" data-action="refresh-usage">${icons.refresh} Refresh</button></div>
      <div class="settings-body" data-role="usage-stats"><p class="muted">Loading usage…</p></div>
    </div>

    <div class="settings-card" data-card="snippets">
      <div class="settings-card-head"><div><h2>Prompt snippets</h2><p class="settings-desc">Reusable prompt templates, inserted from the Tools popup in the composer.</p></div></div>
      <div class="settings-body">
        ${(settings?.promptSnippets ?? []).map((s) => `<div class="copy-line"><code>${escapeHtml(s.name)}</code><span class="muted">${escapeHtml(s.text.slice(0, 70))}</span><button class="icon-btn tiny danger" data-action="delete-snippet" data-id="${escapeAttr(s.id)}" aria-label="Delete snippet">${icons.trash}</button></div>`).join('') || '<p class="muted">No snippets yet.</p>'}
        <form data-role="snippet-form" class="form-row"><label class="field"><span class="field-label">Name</span><input name="name" required placeholder="review" spellcheck="false"></label><label class="field"><span class="field-label">Text</span><input name="text" required placeholder="Review this code for bugs…" spellcheck="false"></label><button type="submit" class="btn accent">${icons.plus} Add snippet</button></form>
      </div>
    </div>

    <div class="settings-card" data-card="rules">
      <div class="settings-card-head"><div><h2>Permission rules</h2><p class="settings-desc">Scoped auto-approvals saved from permission cards. The per-agent auto-approve switch still applies on top of these.</p></div></div>
      <div class="settings-body">
        ${(settings?.permissionRules ?? []).map((r) => `<div class="copy-line"><code>${escapeHtml([r.kind, r.titleIncludes].filter(Boolean).join(' · ') || 'any tool')}</code><span class="muted">${escapeHtml(r.projectPath ?? 'all projects')}</span><button class="icon-btn tiny danger" data-action="delete-rule" data-id="${escapeAttr(r.id)}" aria-label="Delete rule">${icons.trash}</button></div>`).join('') || '<p class="muted">No scoped rules yet. Use “Always allow … in this project” on a permission card.</p>'}
      </div>
    </div>

    <div class="settings-card" data-card="data">
      <div class="settings-card-head"><div><h2>Data &amp; updates</h2><p class="settings-desc">App data lives in one local store file (with a rolling backup). API keys are encrypted with your OS keystore when available.</p></div></div>
      <div class="settings-body">
        <p class="muted" data-role="storage-stats">Loading storage…</p>
        <div class="install-row">
          <button class="btn ghost" data-action="export-diagnostics">${icons.download} Diagnostics bundle</button>
          <button class="btn ghost" data-action="export-settings">${icons.download} Settings JSON</button>
          <button class="btn ghost" data-action="check-updates">${icons.refresh} Check for updates</button>
          <span class="muted" data-role="update-result"></span>
        </div>
        <div class="install-row"><button class="btn danger" data-action="clear-transcripts">Clear all transcripts</button><span class="field-hint">Keeps projects and settings; chat histories become empty blank.</span></div>
      </div>
    </div>

    <p class="footnote">Installs run the package manager on your machine and stream their output into the setup dialog. Nothing is installed silently.</p>
  </section>`;
  void fillSettingsExtras();
}

async function fillSettingsExtras(): Promise<void> {
  const api = window.agentControl;
  try {
    const stats = await api.usageStats();
    const slot = document.querySelector('[data-role="usage-stats"]');
    if (slot) {
      const rows = (list: typeof stats.byAgent) =>
        list.length
          ? list
              .slice(0, 8)
              .map(
                (r) =>
                  `<div class="copy-line"><code>${escapeHtml(r.name)}</code><span class="muted">${r.chats} chats · ${r.userMessages + r.agentMessages} msgs · ${r.toolCalls} tools · ~${r.estTokens.toLocaleString()} tok</span></div>`,
              )
              .join('')
          : '<p class="muted">No chats yet.</p>';
      slot.innerHTML = `<p><strong>${stats.totalChats}</strong> chats · <strong>${stats.totalUserMessages}</strong> prompts · <strong>${stats.totalAgentMessages}</strong> replies · <strong>${stats.totalToolCalls}</strong> tool calls · ~<strong>${stats.estTokens.toLocaleString()}</strong> tokens</p><div class="field"><span class="field-label">By agent</span>${rows(stats.byAgent)}</div><div class="field"><span class="field-label">By project</span>${rows(stats.byProject)}</div>`;
    }
  } catch {
    /* ignore */
  }
  try {
    const storage = await api.storageStats();
    const slot = document.querySelector('[data-role="storage-stats"]');
    if (slot)
      slot.textContent = `Store: ${(storage.fileBytes / 1024).toFixed(1)} KB · ${storage.chats} chats · ${storage.projects} projects · ${storage.transcriptItems} transcript items.`;
  } catch {
    /* ignore */
  }
}

/** Map a settings input to a partial settings patch. */
export function patchFromSetting(
  element: HTMLInputElement | HTMLSelectElement,
): SettingsPatch | null {
  const path = element.dataset.setting;
  if (!path) return null;
  const value =
    element instanceof HTMLInputElement && element.type === 'checkbox'
      ? element.checked
      : element.value;
  if (path === 'voiceAutoSend') {
    return { voiceAutoSend: Boolean(value) };
  }
  if (path === 'density')
    return { density: String(value) as 'comfortable' | 'compact' };
  if (path === 'fontScale') return { fontScale: Number(value) };
  if (path === 'reduceTransparency')
    return { reduceTransparency: Boolean(value) };
  if (path === 'notifications') return { notifications: Boolean(value) };
  if (path === 'theme') {
    return { theme: String(value) as ThemePreference };
  }
  if (path === 'packageManager') {
    return { packageManager: String(value) as PreferredPackageManager };
  }
  if (path.startsWith('transcription.')) {
    const key = path.slice('transcription.'.length);
    if (
      key === 'provider' ||
      key === 'model' ||
      key === 'language' ||
      key === 'baseUrl' ||
      key === 'apiKey' ||
      key === 'command'
    ) {
      return { transcription: { [key]: String(value) } };
    }
  }
  return null;
}
