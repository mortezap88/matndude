import { useCallback, useEffect, useRef, useState } from 'react';
import {
  TARGET_SAMPLE_RATE,
  bytesToBase64,
  downsampleFloat32,
  float32ToPcm16Bytes,
} from '../utils/stt';

export type LiveSttStatus = 'idle' | 'connecting' | 'listening' | 'error';

export interface UseLiveTranscriptionOptions {
  /** Called right when a live session starts so the caller can snapshot current text. */
  onSessionStart?: () => void;
  /** Called whenever finalized and/or interim speech updates during the session. */
  onTranscriptUpdate?: (committed: string, interim: string) => void;
  /** Called when the server or microphone reports an error. */
  onError?: (message: string) => void;
}

interface ServerSttMessage {
  type?: 'ready' | 'interim' | 'final' | 'error' | 'closed';
  text?: string;
  error?: string;
}

function getSttWebSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/stt/live`;
}

function mapMicError(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name?: unknown }).name);
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Microphone access denied. Allow microphone permission in your browser settings and refresh the preview.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No microphone found.';
    }
    if (name === 'NotReadableError') {
      return 'Microphone is busy in another app.';
    }
  }
  return err instanceof Error ? err.message : 'Unable to start microphone.';
}

/**
 * Streams 16 kHz mono 16-bit PCM microphone audio over WebSocket to /api/stt/live,
 * which bridges to Gemini Transcribe Live 1 on the server.
 */
export function useLiveTranscription(options: UseLiveTranscriptionOptions = {}) {
  const [status, setStatus] = useState<LiveSttStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [interimText, setInterimText] = useState('');

  const onSessionStartRef = useRef(options.onSessionStart);
  const onTranscriptUpdateRef = useRef(options.onTranscriptUpdate);
  const onErrorRef = useRef(options.onError);
  onSessionStartRef.current = options.onSessionStart;
  onTranscriptUpdateRef.current = options.onTranscriptUpdate;
  onErrorRef.current = options.onError;

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const activeRef = useRef(false);
  const wsReadyRef = useRef(false);
  const committedRef = useRef('');
  const interimRef = useRef('');

  const cleanupMedia = useCallback(() => {
    activeRef.current = false;
    wsReadyRef.current = false;

    const processor = processorRef.current;
    processorRef.current = null;
    if (processor) {
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
      } catch {
        // ignore
      }
    }

    const source = sourceRef.current;
    sourceRef.current = null;
    if (source) {
      try {
        source.disconnect();
      } catch {
        // ignore
      }
    }

    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }

    const audioCtx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (audioCtx && audioCtx.state !== 'closed') {
      void audioCtx.close().catch(() => {});
    }
  }, []);

  const stop = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    cleanupMedia();

    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'stop' }));
        }
        ws.close();
      } catch {
        // ignore
      }
    }

    interimRef.current = '';
    setInterimText('');
    setStatus((prev) => (prev === 'error' ? prev : 'idle'));
  }, [cleanupMedia]);

  const start = useCallback(async () => {
    if (activeRef.current) return;

    setError(null);
    setInterimText('');
    committedRef.current = '';
    interimRef.current = '';
    setStatus('connecting');

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      const msg = 'Microphone capture is not supported in this browser.';
      setError(msg);
      setStatus('error');
      onErrorRef.current?.(msg);
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          sampleRate: { ideal: TARGET_SAMPLE_RATE },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const msg = mapMicError(err);
      setError(msg);
      setStatus('error');
      onErrorRef.current?.(msg);
      return;
    }

    activeRef.current = true;
    streamRef.current = stream;
    onSessionStartRef.current?.();

    const ws = new WebSocket(getSttWebSocketUrl());
    wsRef.current = ws;

    const failSession = (message: string) => {
      cleanupMedia();
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      try {
        ws.close();
      } catch {
        // ignore
      }
      interimRef.current = '';
      setInterimText('');
      setError(message);
      setStatus('error');
      onErrorRef.current?.(message);
    };

    const startAudioPipeline = async () => {
      if (!activeRef.current || !streamRef.current) return;
      try {
        const AudioCtxCtor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const audioCtx = new AudioCtxCtor({ sampleRate: TARGET_SAMPLE_RATE });
        audioCtxRef.current = audioCtx;
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }
        if (!activeRef.current) return;

        const source = audioCtx.createMediaStreamSource(streamRef.current);
        sourceRef.current = source;

        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        const gainZero = audioCtx.createGain();
        gainZero.gain.value = 0;

        processor.onaudioprocess = (event) => {
          if (!activeRef.current || !wsReadyRef.current) return;
          const socket = wsRef.current;
          if (!socket || socket.readyState !== WebSocket.OPEN) return;
          const inputData = event.inputBuffer.getChannelData(0);
          const downsampled = downsampleFloat32(inputData, audioCtx.sampleRate, TARGET_SAMPLE_RATE);
          const pcmBytes = float32ToPcm16Bytes(downsampled);
          if (pcmBytes.length === 0) return;
          socket.send(
            JSON.stringify({
              type: 'audio',
              audio: bytesToBase64(pcmBytes),
            }),
          );
        };

        source.connect(processor);
        processor.connect(gainZero);
        gainZero.connect(audioCtx.destination);
      } catch (err) {
        failSession(mapMicError(err));
      }
    };

    ws.onmessage = (event) => {
      let msg: ServerSttMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerSttMessage;
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        if (!activeRef.current) return;
        wsReadyRef.current = true;
        setStatus('listening');
        void startAudioPipeline();
        return;
      }

      if (msg.type === 'interim') {
        const text = typeof msg.text === 'string' ? msg.text : '';
        interimRef.current = text;
        setInterimText(text);
        onTranscriptUpdateRef.current?.(committedRef.current, interimRef.current);
        return;
      }

      if (msg.type === 'final') {
        const segment = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (segment) {
          committedRef.current = committedRef.current
            ? `${committedRef.current} ${segment}`
            : segment;
        }
        interimRef.current = '';
        setInterimText('');
        onTranscriptUpdateRef.current?.(committedRef.current, '');
        return;
      }

      if (msg.type === 'error') {
        failSession(msg.error || 'Live transcription failed.');
        return;
      }

      if (msg.type === 'closed') {
        cleanupMedia();
        wsRef.current = null;
        interimRef.current = '';
        setInterimText('');
        setStatus((prev) => (prev === 'error' ? prev : 'idle'));
      }
    };

    ws.onerror = () => {
      if (activeRef.current) {
        failSession('Lost connection to live transcription service.');
      }
    };

    ws.onclose = () => {
      if (wsRef.current === ws) {
        wsRef.current = null;
      }
      if (activeRef.current) {
        cleanupMedia();
        interimRef.current = '';
        setInterimText('');
        setStatus((prev) => (prev === 'error' ? prev : 'idle'));
      }
    };
  }, [cleanupMedia]);

  const toggle = useCallback(() => {
    if (activeRef.current || status === 'connecting' || status === 'listening') {
      stop();
    } else {
      void start();
    }
  }, [start, status, stop]);

  const clearError = useCallback(() => {
    setError(null);
    setStatus((prev) => (prev === 'error' ? 'idle' : prev));
  }, []);

  useEffect(() => {
    return () => {
      stop();
    };
  }, [stop]);

  return {
    status,
    isConnecting: status === 'connecting',
    isListening: status === 'listening',
    isActive: status === 'connecting' || status === 'listening',
    interimText,
    error,
    start,
    stop,
    toggle,
    clearError,
  };
}
