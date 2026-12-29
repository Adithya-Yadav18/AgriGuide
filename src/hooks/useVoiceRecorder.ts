import { useCallback, useEffect, useRef, useState } from 'react';

export function formatDurationSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function stripMimeCodec(mimeType: string | undefined): string {
  return (mimeType ?? '').toLowerCase().split(';')[0].trim();
}

export function resolveAudioFileName(mimeType: string | undefined): string {
  const base = stripMimeCodec(mimeType);
  if (base === 'audio/wav' || base === 'audio/x-wav' || base === 'audio/wave') return 'recording.wav';
  if (base === 'audio/ogg') return 'recording.ogg';
  if (base === 'audio/mpeg' || base === 'audio/mp3') return 'recording.mp3';
  if (base === 'audio/flac') return 'recording.flac';
  if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a') return 'recording.m4a';
  if (base === 'audio/aac') return 'recording.aac';
  return 'recording.webm';
}

export function resampleLinear(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number,
): Float32Array {
  if (!samples.length || sourceRate <= 0 || targetRate <= 0 || sourceRate === targetRate) {
    return samples;
  }
  const ratio = sourceRate / targetRate;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const result = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const pos = i * ratio;
    const left = Math.floor(pos);
    const right = Math.min(samples.length - 1, left + 1);
    const frac = pos - left;
    result[i] = samples[left] * (1 - frac) + samples[right] * frac;
  }
  return result;
}

export function encodePcm16WavBytes(samples: Float32Array, sampleRate = 16_000): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // linear PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return buffer;
}

function mixAudioBufferToMono(decoded: AudioBuffer): Float32Array {
  const length = decoded.length;
  const channels = decoded.numberOfChannels;
  if (channels <= 1) {
    return decoded.getChannelData(0);
  }
  const mixed = new Float32Array(length);
  for (let c = 0; c < channels; c += 1) {
    const ch = decoded.getChannelData(c);
    for (let i = 0; i < length; i += 1) {
      mixed[i] += ch[i];
    }
  }
  const scale = 1 / channels;
  for (let i = 0; i < length; i += 1) {
    mixed[i] *= scale;
  }
  return mixed;
}

/**
 * Converts browser-recorded audio (especially Chromium/Brave `audio/webm;codecs=opus`,
 * which Vachana AI STT rejects with HTTP 400 UNSUPPORTED_AUDIO_FORMAT) into a compact
 * 16 kHz mono 16-bit PCM WAV Blob directly in the browser (zero FFmpeg dependency).
 */
async function normalizeRecordingForStt(blob: Blob): Promise<Blob> {
  const baseMime = stripMimeCodec(blob.type);
  if (baseMime === 'audio/wav' || baseMime === 'audio/x-wav') {
    return new Blob([blob], { type: 'audio/wav' });
  }
  if (baseMime === 'audio/mpeg' || baseMime === 'audio/mp3' || baseMime === 'audio/flac') {
    return new Blob([blob], { type: baseMime === 'audio/mp3' ? 'audio/mpeg' : baseMime });
  }

  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;

  if (!AudioCtx) {
    return baseMime ? new Blob([blob], { type: baseMime }) : blob;
  }

  const ctx = new AudioCtx();
  try {
    const rawBytes = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(rawBytes.slice(0));
    const mono = mixAudioBufferToMono(decoded);
    const resampled = resampleLinear(mono, decoded.sampleRate, 16_000);
    const wavBytes = encodePcm16WavBytes(resampled, 16_000);
    return new Blob([wavBytes], { type: 'audio/wav' });
  } catch {
    return baseMime ? new Blob([blob], { type: baseMime }) : blob;
  } finally {
    await ctx.close().catch(() => {});
  }
}

interface UseVoiceRecorderResult {
  isSupported: boolean;
  isRecording: boolean;
  durationSeconds: number;
  error: string | null;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<Blob | null>;
  clearError: () => void;
}

export function useVoiceRecorder(): UseVoiceRecorderResult {
  const [isRecording, setIsRecording] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const stopResolverRef = useRef<((blob: Blob | null) => void) | null>(null);

  const isSupported =
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  const cleanupMedia = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      cleanupMedia();
    };
  }, [cleanupMedia]);

  const startRecording = useCallback(async () => {
    setError(null);
    if (!isSupported) {
      setError('Audio recording is not supported in this browser. Please type your question.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      // Prefer formats natively accepted by Vachana STT when available, otherwise record
      // webm/opus and transcode to 16 kHz mono WAV client-side on stop.
      const preferredTypes = [
        'audio/ogg;codecs=opus',
        'audio/ogg',
        'audio/mp4',
        'audio/webm;codecs=opus',
        'audio/webm',
      ];
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const rawBlob =
          chunksRef.current.length > 0
            ? new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
            : null;
        cleanupMedia();
        setIsRecording(false);
        const resolver = stopResolverRef.current;
        stopResolverRef.current = null;
        if (!resolver) return;
        if (!rawBlob) {
          resolver(null);
          return;
        }
        void normalizeRecordingForStt(rawBlob).then(resolver, () => resolver(rawBlob));
      };

      recorder.start(250);
      setDurationSeconds(0);
      setIsRecording(true);
      timerRef.current = window.setInterval(() => {
        setDurationSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      cleanupMedia();
      setIsRecording(false);
      setError(
        err instanceof Error
          ? `Microphone permission denied or unavailable: ${err.message}`
          : 'Unable to access microphone. You can continue typing your question.',
      );
    }
  }, [cleanupMedia, isSupported]);

  const stopRecording = useCallback((): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const recorder = mediaRecorderRef.current;
      if (!recorder || recorder.state === 'inactive') {
        cleanupMedia();
        setIsRecording(false);
        resolve(null);
        return;
      }
      stopResolverRef.current = resolve;
      recorder.stop();
    });
  }, [cleanupMedia]);

  const clearError = useCallback(() => setError(null), []);

  return {
    isSupported,
    isRecording,
    durationSeconds,
    error,
    startRecording,
    stopRecording,
    clearError,
  };
}
