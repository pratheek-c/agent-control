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

    <p class="footnote">Installs run the package manager on your machine and stream their output into the setup dialog. Nothing is installed silently.</p>
  </section>`;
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
