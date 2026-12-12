import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TranscriptionSettings } from '../shared/types';
import { launch, terminateProcessTree } from './agents/launcher';

interface ProviderConfig {
  label: string;
  url: string;
  defaultModel: string;
  requiresKey: boolean;
}

const PROVIDERS: Record<
  Exclude<TranscriptionSettings['provider'], 'local'>,
  ProviderConfig
> = {
  openai: {
    label: 'OpenAI',
    url: 'https://api.openai.com/v1/audio/transcriptions',
    defaultModel: 'gpt-4o-mini-transcribe',
    requiresKey: true,
  },
  groq: {
    label: 'Groq',
    url: 'https://api.groq.com/openai/v1/audio/transcriptions',
    defaultModel: 'whisper-large-v3-turbo',
    requiresKey: true,
  },
};

export const TRANSCRIPTION_MODELS: Array<{
  provider: TranscriptionSettings['provider'];
  models: string[];
}> = [
  {
    provider: 'openai',
    models: ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'],
  },
  {
    provider: 'groq',
    models: [
      'whisper-large-v3-turbo',
      'whisper-large-v3',
      'distil-whisper-large-v3-en',
    ],
  },
  { provider: 'local', models: ['base', 'small', 'medium', 'large-v3'] },
];

export function hasTranscription(
  settings: TranscriptionSettings | undefined,
): boolean {
  if (!settings) return false;
  if (settings.provider === 'local') return Boolean(settings.command.trim());
  return Boolean(settings.apiKey.trim());
}

export function transcriptionHint(
  settings: TranscriptionSettings | undefined,
): string {
  if (!settings) return 'Voice input is not configured';
  if (settings.provider === 'local') {
    return 'Point at a local whisper CLI to transcribe offline';
  }
  return hasTranscription(settings)
    ? 'Recorded clips are sent to the provider you chose'
    : 'Add an API key to enable voice input';
}

function extensionFor(mimeType: string): string {
  if (mimeType.includes('ogg')) return '.ogg';
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return '.m4a';
  if (mimeType.includes('wav')) return '.wav';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return '.mp3';
  return '.webm';
}

/** Transcribes an audio clip with the configured provider. */
export async function transcribeAudio(
  settings: TranscriptionSettings,
  audio: Buffer,
  mimeType: string,
): Promise<string> {
  if (settings.provider === 'local') {
    return cleanTranscript(await transcribeLocal(settings, audio, mimeType));
  }

  const provider = PROVIDERS[settings.provider];
  if (!provider) throw new Error('Unknown transcription provider');
  if (!settings.apiKey.trim()) {
    throw new Error(`${provider.label} needs an API key. Add one in Settings.`);
  }

  const model = settings.model.trim() || provider.defaultModel;
  const baseUrl = settings.baseUrl.trim() || provider.url;
  const form = new FormData();
  const file = new Blob([new Uint8Array(audio)], {
    type: mimeType || 'audio/webm',
  });
  form.append('file', file, `clip${extensionFor(mimeType)}`);
  form.append('model', model);
  form.append('response_format', 'json');
  const language = settings.language.trim();
  if (language && language !== 'auto') form.append('language', language);

  let response: Response;
  try {
    response = await fetch(baseUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.apiKey.trim()}` },
      body: form,
    });
  } catch (error) {
    throw new Error(
      `Could not reach ${provider.label}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const raw = await response.text();
  if (!response.ok) {
    let message = raw.trim();
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: string } };
      message = parsed.error?.message ?? message;
    } catch {
      /* ignore */
    }
    throw new Error(
      `${provider.label} transcription failed (${response.status}): ${message.slice(0, 300)}`,
    );
  }

  try {
    const parsed = JSON.parse(raw) as { text?: string };
    return cleanTranscript(parsed.text ?? '');
  } catch {
    // Some OpenAI-compatible servers answer with plain text.
    return cleanTranscript(raw);
  }
}

async function transcribeLocal(
  settings: TranscriptionSettings,
  audio: Buffer,
  mimeType: string,
): Promise<string> {
  const template = settings.command.trim();
  if (!template) throw new Error('No local transcription command configured');

  const dir = mkdtempSync(join(tmpdir(), 'agent-control-voice-'));
  try {
    const file = join(dir, `clip${extensionFor(mimeType)}`);
    writeFileSync(file, audio);
    const outputDir = join(dir, 'out');
    mkdirSync(outputDir, { recursive: true });

    const tokens = splitCommand(template).map((token) =>
      token
        .replaceAll('{{audio}}', file)
        .replaceAll('{{output}}', outputDir)
        .replaceAll('{{model}}', settings.model.trim() || 'base'),
    );
    if (!template.includes('{{audio}}')) tokens.push(file);

    const [command, ...args] = tokens;
    if (!command) throw new Error('No local transcription command configured');

    const { stdout, stderr, code } = await runProcess(command, args);
    const printed = stdout.trim();
    if (printed) return cleanTranscript(printed);

    // whisper + whisper.cpp write a .txt next to the audio or into the output dir.
    for (const candidate of [
      file.replace(/\.[^.]+$/, '.txt'),
      join(
        outputDir,
        `${file
          .split(/[\\/]/)
          .pop()
          ?.replace(/\.[^.]+$/, '')}.txt`,
      ),
    ]) {
      try {
        const text = readFileSync(candidate, 'utf8').trim();
        if (text) return cleanTranscript(text);
      } catch {
        /* keep looking */
      }
    }

    if (code !== 0) {
      throw new Error(
        `Local transcription exited with code ${code}${
          stderr.trim() ? `: ${stderr.trim().slice(0, 300)}` : ''
        }`,
      );
    }
    throw new Error('The local transcription command produced no text');
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

export function cleanTranscript(value: string): string {
  return (
    value
      // Some models emit speaker-diarization tokens such as `<|speaker:0|>`.
      .replace(/<\|[^>]*?\|>/g, ' ')
      .split(/\r?\n/)
      .map((line) => line.replace(/^\[[\d:.\s>-]+\]\s*/, '').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function splitCommand(value: string): string[] {
  const parts: string[] = [];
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
        parts.push(current);
        current = '';
      }
    } else {
      current += character;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function runProcess(
  command: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = launch({ command, args, env: { ...process.env, NO_COLOR: '1' } });
    } catch (error) {
      reject(error);
      return;
    }

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        terminateProcessTree(child);
      } catch {
        /* ignore */
      }
      reject(new Error('Local transcription timed out after 120s'));
    }, 120_000);

    child.stdout?.on('data', (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
}
