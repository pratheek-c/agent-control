/**
 * Microphone capture + transcription for the composer.
 *
 * Recording happens in the renderer; the audio buffer is handed to the main
 * process which calls the configured model. Results come back through a DOM
 * event so this module stays free of routing/chat imports.
 */
import { formatDuration, toast } from './format';
import { state } from './state';

export type VoiceTarget = 'composer' | 'test';

interface VoiceRuntime {
  recording: boolean;
  transcribing: boolean;
  target: VoiceTarget;
  seconds: number;
  error?: string;
}

export const voiceState: VoiceRuntime = {
  recording: false,
  transcribing: false,
  target: 'composer',
  seconds: 0,
};

let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let ticker: number | null = null;
let startedAt = 0;

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

function isConfigured(): boolean {
  const settings = state.snapshot?.settings.transcription;
  if (!settings) return false;
  if (settings.provider === 'local') return Boolean(settings.command.trim());
  return settings.hasApiKey;
}

function supportedMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type));
}

function emitTranscript(text: string, target: VoiceTarget): void {
  document.dispatchEvent(
    new CustomEvent('agent-control:transcript', {
      detail: { text, target },
    }),
  );
}

function setStatusDom(): void {
  for (const button of document.querySelectorAll<HTMLElement>(
    '[data-action="toggle-voice"]',
  )) {
    button.classList.toggle('recording', voiceState.recording);
    button.classList.toggle('transcribing', voiceState.transcribing);
    button.setAttribute(
      'aria-label',
      voiceState.recording ? 'Stop recording' : 'Dictate with your voice',
    );
  }
  for (const status of document.querySelectorAll<HTMLElement>(
    '[data-role="voice-status"]',
  )) {
    if (voiceState.transcribing) {
      status.textContent = 'Transcribing…';
      status.hidden = false;
    } else if (voiceState.recording) {
      status.textContent = `● ${formatDuration(voiceState.seconds)}`;
      status.hidden = false;
    } else {
      status.textContent = '';
      status.hidden = true;
    }
  }
}

function stopTicker(): void {
  if (ticker !== null) {
    window.clearInterval(ticker);
    ticker = null;
  }
}

function teardownStream(): void {
  for (const track of stream?.getTracks() ?? []) track.stop();
  stream = null;
}

export function isVoiceBusy(): boolean {
  return voiceState.recording || voiceState.transcribing;
}

/** Re-apply recording classes after the chat/settings DOM is replaced. */
export function syncVoiceUi(): void {
  setStatusDom();
}

export async function toggleVoice(
  target: VoiceTarget = 'composer',
): Promise<void> {
  if (voiceState.recording) {
    stopRecording();
    return;
  }
  if (voiceState.transcribing) return;

  if (!isConfigured()) {
    toast('Set up a transcription model to use voice input', 'error');
    document.dispatchEvent(new CustomEvent('agent-control:open-settings'));
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    toast('This build cannot access the microphone', 'error');
    return;
  }

  const mimeType = supportedMimeType();
  if (!mimeType) {
    toast('No supported audio recorder found in this browser', 'error');
    return;
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (error) {
    toast(
      `Microphone unavailable: ${
        error instanceof Error ? error.message : String(error)
      }`,
      'error',
    );
    return;
  }

  chunks = [];
  recorder = new MediaRecorder(stream, { mimeType });
  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });
  recorder.addEventListener('stop', () => {
    const blob = new Blob(chunks, { type: mimeType });
    chunks = [];
    teardownStream();
    // Anything shorter than ~350ms is almost certainly an accidental click.
    if (blob.size < 1200) {
      toast('Clip too short — hold the mic button while you speak', 'info');
      return;
    }
    void transcribe(blob, target);
  });

  voiceState.recording = true;
  voiceState.target = target;
  voiceState.seconds = 0;
  voiceState.error = undefined;
  startedAt = Date.now();
  stopTicker();
  ticker = window.setInterval(() => {
    voiceState.seconds = (Date.now() - startedAt) / 1000;
    setStatusDom();
  }, 250);

  recorder.start(250);
  setStatusDom();
}

export function stopRecording(): void {
  if (!voiceState.recording) return;
  voiceState.recording = false;
  stopTicker();
  setStatusDom();
  try {
    recorder?.stop();
  } catch {
    teardownStream();
  }
  recorder = null;
}

async function transcribe(blob: Blob, target: VoiceTarget): Promise<void> {
  voiceState.transcribing = true;
  setStatusDom();
  try {
    const audio = await blob.arrayBuffer();
    const result = await window.agentControl.transcribeAudio({
      audio,
      mimeType: blob.type || 'audio/webm',
    });
    const text = result.text.trim();
    if (!text) {
      toast('No speech detected in that clip', 'info');
      return;
    }
    emitTranscript(text, target);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    voiceState.error = message;
    toast(message, 'error');
  } finally {
    voiceState.transcribing = false;
    setStatusDom();
  }
}

/** Model suggestions per provider, mirrored in Settings. */
export const VOICE_MODELS: Record<string, string[]> = {
  openai: ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe', 'whisper-1'],
  groq: [
    'whisper-large-v3-turbo',
    'whisper-large-v3',
    'distil-whisper-large-v3-en',
  ],
  local: ['base', 'small', 'medium', 'large-v3'],
};

export function voiceModelsFor(provider: string): string[] {
  return VOICE_MODELS[provider] ?? [];
}
