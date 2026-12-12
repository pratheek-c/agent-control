import assert from 'node:assert/strict';
import test from 'node:test';

import { cleanTranscript } from '../.test-build/main/transcribe.js';
import { safeAttachmentName } from '../.test-build/main/acp/manager.js';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_PROMPT,
} from '../.test-build/shared/limits.js';

test('transcription strips speaker-diarization tokens', () => {
  assert.equal(
    cleanTranscript(
      '<|speaker:0|> ഇനിയ്ക്ക് ഈ app review ചെയ്യണം. <|speaker:1|> എന്തൊക്കെ bugs?',
    ),
    'ഇനിയ്ക്ക് ഈ app review ചെയ്യണം. എന്തൊക്കെ bugs?',
  );
});

test('transcription strips timestamp-only lines', () => {
  assert.equal(
    cleanTranscript('[00:01:02] hello\n[00:01:05] world'),
    'hello world',
  );
});

test('attachment names are sanitized', () => {
  assert.equal(safeAttachmentName('a<b>c.png'), 'a_b_c.png');
  assert.equal(safeAttachmentName('a|b*.txt'), 'a_b_.txt');
  assert.equal(safeAttachmentName('bad\u0001name.txt'), 'bad_name.txt');
});

test('attachment limits are positive and shared', () => {
  assert.ok(MAX_ATTACHMENT_BYTES >= 10 * 1024 * 1024);
  assert.ok(MAX_ATTACHMENTS_PER_PROMPT >= 10);
});
