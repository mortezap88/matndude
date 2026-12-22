/**
 * Pure audio resampling, PCM16 encoding, and transcript merging helpers for Live STT.
 * Shared between client hook and Node unit tests (no browser globals required).
 */

export const TARGET_SAMPLE_RATE = 16000;

/**
 * Downsamples mono Float32 PCM samples from inputSampleRate to targetSampleRate (default 16 kHz)
 * using simple averaging per output bucket to avoid aliasing artifacts.
 */
export function downsampleFloat32(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = TARGET_SAMPLE_RATE,
): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (
    !Number.isFinite(inputSampleRate) ||
    inputSampleRate <= 0 ||
    Math.abs(inputSampleRate - targetSampleRate) < 1
  ) {
    return input;
  }

  if (inputSampleRate < targetSampleRate) {
    // Linear interpolation upsampling (rare, e.g., 8 kHz mic).
    const ratio = inputSampleRate / targetSampleRate;
    const outLength = Math.max(1, Math.round(input.length / ratio));
    const output = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = input[idx] ?? 0;
      const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
      output[i] = a + (b - a) * frac;
    }
    return output;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLength) {
    const nextOffsetBuffer = Math.min(
      input.length,
      Math.round((offsetResult + 1) * ratio),
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count++;
    }
    output[offsetResult] = count > 0 ? accum / count : input[Math.min(offsetBuffer, input.length - 1)];
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return output;
}

/**
 * Converts mono Float32 samples [-1, 1] into little-endian 16-bit signed PCM bytes.
 */
export function float32ToPcm16Bytes(samples: Float32Array): Uint8Array {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(i * 2, int16, true);
  }
  return new Uint8Array(buffer);
}

/**
 * Encodes a Uint8Array to base64 in both browser and Node environments.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Combines base text, finalized dictated text, and live interim text cleanly without
 * duplicating spaces or leaving awkward leading/trailing whitespace.
 */
export function mergeTranscript(
  baseText: string,
  committedText: string,
  interimText: string,
  separator: ' ' | '\n\n' = ' ',
): string {
  const spokenParts = [committedText.trim(), interimText.trim()].filter(Boolean);
  const spoken = spokenParts.join(' ');
  if (!spoken) return baseText;
  if (!baseText.trim()) return spoken;

  if (separator === '\n\n') {
    const trimmedRight = baseText.replace(/\s+$/, '');
    return `${trimmedRight}\n\n${spoken}`;
  }

  const endsWithWhitespace = /\s$/.test(baseText);
  return endsWithWhitespace ? `${baseText}${spoken}` : `${baseText} ${spoken}`;
}
