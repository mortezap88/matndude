import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bytesToBase64,
  downsampleFloat32,
  float32ToPcm16Bytes,
  mergeTranscript,
} from '../src/utils/stt.ts';

describe('STT audio and transcript helpers', () => {
  it('passes through 16kHz audio unchanged', () => {
    const input = new Float32Array([0, 0.25, -0.5, 1]);
    const out = downsampleFloat32(input, 16000, 16000);
    assert.equal(out.length, input.length);
    assert.deepEqual(Array.from(out), Array.from(input));
  });

  it('downsamples 48kHz audio to 16kHz by averaging buckets', () => {
    const input = new Float32Array([0.3, 0.3, 0.3, -0.6, -0.6, -0.6]);
    const out = downsampleFloat32(input, 48000, 16000);
    assert.equal(out.length, 2);
    assert.ok(Math.abs(out[0] - 0.3) < 1e-6);
    assert.ok(Math.abs(out[1] + 0.6) < 1e-6);
  });

  it('clamps and encodes Float32 samples to little-endian PCM16 bytes', () => {
    const samples = new Float32Array([-2, 0, 1, 2]);
    const bytes = float32ToPcm16Bytes(samples);
    assert.equal(bytes.length, 8);
    const view = new DataView(bytes.buffer);
    assert.equal(view.getInt16(0, true), -32768);
    assert.equal(view.getInt16(2, true), 0);
    assert.equal(view.getInt16(4, true), 32767);
    assert.equal(view.getInt16(6, true), 32767);
    assert.ok(bytesToBase64(bytes).length > 0);
  });

  it('merges base, committed, and interim transcripts with space separator', () => {
    assert.equal(mergeTranscript('', 'hello', 'world', ' '), 'hello world');
    assert.equal(mergeTranscript('Existing note', 'added', 'now', ' '), 'Existing note added now');
    assert.equal(mergeTranscript('Existing note ', 'added', '', ' '), 'Existing note added');
    assert.equal(mergeTranscript('Keep me', '', '', ' '), 'Keep me');
  });

  it('merges notebook transcripts with paragraph breaks', () => {
    assert.equal(mergeTranscript('# Title\n', 'First sentence', 'draft', '\n\n'), '# Title\n\nFirst sentence draft');
    assert.equal(mergeTranscript('', 'Only speech', '', '\n\n'), 'Only speech');
  });
});
