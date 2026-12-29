import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodePcm16WavBytes,
  resampleLinear,
  resolveAudioFileName,
  stripMimeCodec,
} from '../src/hooks/useVoiceRecorder.ts';
import {
  detectAudioFormat,
  isFfmpegNotFoundError,
  isValidMp3Buffer,
  stripAudioMimeParameters,
  wrapPcm16InWavBuffer,
} from '../src/server/voice/audioUtils.ts';
import { transcribeWithVachana, VachanaServiceError } from '../src/server/voice/vachanaService.ts';

test('stripMimeCodec and resolveAudioFileName strip codec parameters cleanly', () => {
  assert.equal(stripMimeCodec('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(stripAudioMimeParameters('audio/ogg; codecs=opus'), 'audio/ogg');
  assert.equal(resolveAudioFileName('audio/wav'), 'recording.wav');
  assert.equal(resolveAudioFileName('audio/ogg;codecs=opus'), 'recording.ogg');
  assert.equal(resolveAudioFileName('audio/mp4'), 'recording.m4a');
  assert.equal(resolveAudioFileName('audio/mpeg'), 'recording.mp3');
  assert.equal(resolveAudioFileName('audio/flac'), 'recording.flac');
  assert.equal(resolveAudioFileName('audio/webm;codecs=opus'), 'recording.webm');
});

test('resampleLinear downsamples 48kHz PCM to 16kHz cleanly', () => {
  const input = new Float32Array(4800).fill(0.5);
  const out = resampleLinear(input, 48_000, 16_000);
  assert.equal(out.length, 1600);
  assert.ok(Math.abs(out[0] - 0.5) < 1e-5);
});

test('encodePcm16WavBytes emits a valid 16kHz mono 16-bit PCM WAV detected by audioUtils', () => {
  const sr = 16_000;
  const samples = new Float32Array(sr);
  for (let i = 0; i < sr; i += 1) {
    samples[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
  }

  const ab = encodePcm16WavBytes(samples, sr);
  const buf = Buffer.from(ab);
  assert.equal(buf.length, 44 + sr * 2);
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(buf.readUInt16LE(20), 1); // PCM
  assert.equal(buf.readUInt16LE(22), 1); // mono
  assert.equal(buf.readUInt32LE(24), 16_000); // sample rate
  assert.equal(buf.readUInt16LE(34), 16); // bits per sample
  assert.equal(detectAudioFormat(buf), 'wav');
});

test('detectAudioFormat recognizes m4a/mp4 ftyp boxes and WebM headers', () => {
  const m4a = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
  assert.equal(detectAudioFormat(m4a), 'm4a');

  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00]);
  assert.equal(detectAudioFormat(webm), 'webm');
});

test('transcribeWithVachana surfaces clear HTTP 415 instead of sending unsupported WebM when FFmpeg is missing', async () => {
  const prevKey = process.env['VACHANA_API_KEY_ID'];
  process.env['VACHANA_API_KEY_ID'] = 'test-key-not-called';
  try {
    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00]);
    await assert.rejects(
      () =>
        transcribeWithVachana({
          audioBuffer: webm,
          fileName: 'recording.webm',
          mimeType: 'audio/webm;codecs=opus',
          language: 'auto',
        }),
      (err: unknown) =>
        err instanceof VachanaServiceError &&
        err.status === 415 &&
        err.message.includes('does not accept WebM'),
    );
  } finally {
    if (prevKey === undefined) {
      delete process.env['VACHANA_API_KEY_ID'];
    } else {
      process.env['VACHANA_API_KEY_ID'] = prevKey;
    }
  }
});

test('wrapPcm16InWavBuffer creates genuine playable WAV header without falsely passing MP3 check', () => {
  const pcm = Buffer.alloc(48_000 * 2); // 1s silence at 48kHz mono s16le
  const wav = wrapPcm16InWavBuffer(pcm, 48_000, 1);
  assert.equal(wav.length, 44 + pcm.length);
  assert.equal(detectAudioFormat(wav), 'wav');
  assert.equal(isValidMp3Buffer(wav), false);
  assert.equal(wav.readUInt32LE(24), 48_000);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt16LE(34), 16);
});

test('isFfmpegNotFoundError identifies ENOENT cleanly', () => {
  const enoent = Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
  assert.equal(isFfmpegNotFoundError(enoent), true);
  assert.equal(isFfmpegNotFoundError(new Error('Audio buffer is empty')), false);
});
