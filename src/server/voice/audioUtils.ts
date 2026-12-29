import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_VOICE_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export type DetectedAudioFormat = 'mp3' | 'wav' | 'ogg' | 'flac' | 'webm' | 'm4a' | 'unknown';

export function stripAudioMimeParameters(mimeType: string | undefined): string {
  return (mimeType ?? '').toLowerCase().split(';')[0].trim();
}

export function isFfmpegNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? (error as { code?: unknown }).code : undefined;
  if (code === 'ENOENT') return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /spawn\s+ffmpeg\s+ENOENT/i.test(msg);
}

/**
 * Wraps raw signed 16-bit little-endian linear PCM bytes (e.g., Vachana TTS 48 kHz mono output)
 * in a genuine 44-byte RIFF/WAVE header so browsers can play it natively when FFmpeg is unavailable.
 */
export function wrapPcm16InWavBuffer(
  pcmBuffer: Buffer,
  sampleRate = 48_000,
  channels = 1,
): Buffer {
  if (!Buffer.isBuffer(pcmBuffer) || pcmBuffer.length === 0) {
    throw new Error('Raw PCM audio buffer is empty.');
  }
  const bitsPerSample = 16;
  const safeChannels = Math.max(1, Math.min(2, Math.floor(channels)));
  const safeRate = Math.max(8_000, Math.floor(sampleRate));
  const blockAlign = safeChannels * (bitsPerSample / 8);
  const byteRate = safeRate * blockAlign;
  const dataLength = pcmBuffer.length - (pcmBuffer.length % blockAlign);

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataLength, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // linear PCM
  header.writeUInt16LE(safeChannels, 22);
  header.writeUInt32LE(safeRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataLength, 40);

  return Buffer.concat([header, pcmBuffer.subarray(0, dataLength)]);
}

const ALLOWED_AUDIO_EXTENSIONS = new Set(['.webm', '.wav', '.mp3', '.ogg', '.m4a', '.mp4', '.flac']);
const ALLOWED_AUDIO_MIME_PREFIXES = ['audio/', 'video/webm', 'application/octet-stream'];

/**
 * Strictly validates MP3 magic bytes:
 * - ID3v2 tag header ("ID3" = 0x49 0x44 0x33), OR
 * - Valid MPEG-1/2 Layer III frame sync header (0xFF followed by 0xE0 sync mask, Layer III bits 01, valid bitrate != 0xF).
 * Never accepts WAV, PCM, OGG, JSON, or arbitrary bytes as MP3.
 */
export function isValidMp3Buffer(buffer: Buffer): boolean {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;

  // Reject explicit non-MP3 containers immediately
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' ||
    buffer.subarray(0, 4).toString('ascii') === 'OggS' ||
    buffer.subarray(0, 4).toString('ascii') === 'fLaC' ||
    buffer[0] === 0x7b // '{' JSON
  ) {
    return false;
  }

  // ID3v2 header
  if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) {
    return buffer.length >= 10;
  }

  // Raw MPEG Audio Layer III frame header (common sync bytes: 0xFF 0xFB, 0xFF 0xF3, 0xFF 0xF2, 0xFF 0xFA)
  const b0 = buffer[0];
  const b1 = buffer[1];
  const b2 = buffer[2];
  const isSync = b0 === 0xff && (b1 & 0xe0) === 0xe0;
  const versionBits = (b1 & 0x18) >> 3; // 01 is reserved
  const layerBits = (b1 & 0x06) >> 1; // 01 is Layer III (MP3)
  const bitrateIndex = (b2 & 0xf0) >> 4; // 0x0f is invalid
  const sampleRateIndex = (b2 & 0x0c) >> 2; // 0x03 is reserved

  return (
    isSync &&
    versionBits !== 0x01 &&
    layerBits === 0x01 &&
    bitrateIndex !== 0x0f &&
    sampleRateIndex !== 0x03
  );
}

export function detectAudioFormat(buffer: Buffer): DetectedAudioFormat {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return 'unknown';

  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return 'wav';
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'OggS') {
    return 'ogg';
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'fLaC') {
    return 'flac';
  }
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return 'webm';
  }
  if (buffer.length >= 8 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    return 'm4a';
  }
  if (isValidMp3Buffer(buffer)) {
    return 'mp3';
  }
  return 'unknown';
}

/**
 * Transcodes unsupported STT input formats (e.g., WebM from older clients or direct API uploads)
 * into 16 kHz mono 16-bit PCM WAV using FFmpeg when available on the host.
 */
export async function transcodeAudioToWav(
  inputBuffer: Buffer,
  inputExt = 'webm',
): Promise<Buffer> {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('Audio payload is empty.');
  }

  const token = crypto.randomBytes(10).toString('hex');
  const tmpDir = os.tmpdir();
  const safeExt = inputExt.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webm';
  const inputPath = path.join(tmpDir, `agriguide_stt_in_${token}.${safeExt}`);
  const outputPath = path.join(tmpDir, `agriguide_stt_out_${token}.wav`);

  try {
    await fs.writeFile(inputPath, inputBuffer);
    await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        inputPath,
        '-vn',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-f',
        'wav',
        outputPath,
      ],
      { timeout: 25_000 },
    );
    return await fs.readFile(outputPath);
  } finally {
    await fs.rm(inputPath, { force: true }).catch(() => {});
    await fs.rm(outputPath, { force: true }).catch(() => {});
  }
}

export interface Mp3ConversionOptions {
  inputFormatHint?: 'wav' | 'ogg' | 'flac' | 'webm' | 'm4a' | 'pcm';
  sampleRate?: number;
  channels?: number;
}

export interface ValidatedMp3Result {
  mp3Buffer: Buffer;
  transcoded: boolean;
  detectedInputFormat: DetectedAudioFormat | 'pcm';
}

/**
 * Guarantees genuine, magic-byte-validated MP3 output.
 * If the upstream buffer is already valid MP3, returns it untouched.
 * Otherwise invokes FFmpeg (`execFile`, zero shell interpolation) to transcode
 * WAV/OGG/FLAC/WebM/raw linear PCM into genuine MP3 and re-validates magic bytes.
 */
export async function ensureValidMp3Audio(
  inputBuffer: Buffer,
  options: Mp3ConversionOptions = {},
): Promise<ValidatedMp3Result> {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('Upstream audio payload is empty.');
  }

  if (isValidMp3Buffer(inputBuffer)) {
    return {
      mp3Buffer: inputBuffer,
      transcoded: false,
      detectedInputFormat: 'mp3',
    };
  }

  const detected = detectAudioFormat(inputBuffer);
  const effectiveInput = detected !== 'unknown' ? detected : options.inputFormatHint ?? 'unknown';
  if (effectiveInput === 'unknown') {
    throw new Error(
      'Upstream audio is neither valid MP3 nor a recognized convertible audio container (WAV/OGG/FLAC/PCM).',
    );
  }

  const token = crypto.randomBytes(10).toString('hex');
  const tmpDir = os.tmpdir();
  const inExt = effectiveInput === 'pcm' ? 'pcm' : effectiveInput;
  const inputPath = path.join(tmpDir, `agriguide_in_${token}.${inExt}`);
  const outputPath = path.join(tmpDir, `agriguide_out_${token}.mp3`);

  try {
    await fs.writeFile(inputPath, inputBuffer);

    const args: string[] = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (effectiveInput === 'pcm') {
      const sampleRate = String(options.sampleRate ?? Number(process.env['VACHANA_AUDIO_SAMPLE_RATE'] ?? 48000));
      const channels = String(options.channels ?? Number(process.env['VACHANA_AUDIO_CHANNELS'] ?? 1));
      args.push('-f', 's16le', '-ar', sampleRate, '-ac', channels);
    }
    args.push('-i', inputPath, '-vn', '-ar', '22050', '-ac', '1', '-b:a', '128k', '-f', 'mp3', outputPath);

    await execFileAsync('ffmpeg', args, { timeout: 25_000 });
    const mp3Buffer = await fs.readFile(outputPath);

    if (!isValidMp3Buffer(mp3Buffer)) {
      throw new Error('FFmpeg transcoding completed but output failed MP3 magic-byte validation.');
    }

    return {
      mp3Buffer,
      transcoded: true,
      detectedInputFormat: effectiveInput,
    };
  } finally {
    await fs.rm(inputPath, { force: true }).catch(() => {});
    await fs.rm(outputPath, { force: true }).catch(() => {});
  }
}

/**
 * Cleans advisory markdown and citation brackets (`[S1]`) into natural speech text
 * while preserving full English & Telugu Unicode characters.
 */
export function sanitizeTextForSpeech(rawText: string, maxChars = 1200): string {
  const cleaned = rawText
    .replace(/\[S\d+(?:,\s*S\d+)*\]/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[*_`#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= maxChars) return cleaned;

  const sliced = cleaned.slice(0, maxChars);
  const lastBreak = Math.max(
    sliced.lastIndexOf('. '),
    sliced.lastIndexOf('? '),
    sliced.lastIndexOf('! '),
    sliced.lastIndexOf('। '),
    sliced.lastIndexOf(' '),
  );
  return (lastBreak > Math.floor(maxChars * 0.6) ? sliced.slice(0, lastBreak + 1) : sliced).trim();
}

export function validateUploadedAudioFile(file: {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}): { ok: true } | { ok: false; error: string } {
  if (!file.buffer || file.buffer.length === 0 || file.size === 0) {
    return { ok: false, error: 'Uploaded audio file is empty.' };
  }
  if (file.size > MAX_VOICE_UPLOAD_BYTES || file.buffer.length > MAX_VOICE_UPLOAD_BYTES) {
    return { ok: false, error: 'Audio recording exceeds the maximum size limit of 10 MB.' };
  }

  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();
  const mimeAllowed = ALLOWED_AUDIO_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix));
  const extAllowed = !ext || ALLOWED_AUDIO_EXTENSIONS.has(ext);

  if (!mimeAllowed && !ALLOWED_AUDIO_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: 'Unsupported audio format. Please record or upload WebM, WAV, MP3, OGG, or M4A audio.',
    };
  }
  if (!extAllowed) {
    return {
      ok: false,
      error: 'Unsupported audio file extension.',
    };
  }

  return { ok: true };
}
