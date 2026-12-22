import type http from "http";
import { GoogleGenAI, Modality, type LiveServerMessage, type Session } from "@google/genai";
import { WebSocket, WebSocketServer } from "ws";

export const LIVE_STT_MODEL = "gemini-transcribe-live-1";
export const LIVE_STT_WS_PATH = "/api/stt/live";
const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const MAX_AUDIO_BASE64_CHARS = 128 * 1024;
const MAX_SESSION_MS = 10 * 60 * 1000;

let cachedLiveAi: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function getLiveAiClient(readApiKey: () => string | undefined): GoogleGenAI | null {
  const apiKey = readApiKey();
  if (!apiKey) return null;
  if (!cachedLiveAi || cachedApiKey !== apiKey) {
    // Live API (BidiGenerateContent) requires v1beta on @google/genai >= 3.0.0.
    cachedLiveAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    cachedApiKey = apiKey;
  }
  return cachedLiveAi;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function formatLiveSttError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : err && typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string"
        ? (err as { message: string }).message
        : String(err);
  if (/API_KEY_INVALID|invalid.*api key|401/i.test(raw)) {
    return "Gemini API key is invalid or missing.";
  }
  if (/PERMISSION_DENIED|403/i.test(raw)) {
    return "Permission denied by the Gemini Live transcription service.";
  }
  if (/RESOURCE_EXHAUSTED|quota|429/i.test(raw)) {
    return "Transcription rate limit reached. Wait a moment and try again.";
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return `Live transcription model "${LIVE_STT_MODEL}" is unavailable.`;
  }
  return raw || "Live transcription connection failed.";
}

/**
 * Attaches the /api/stt/live WebSocket bridge to an HTTP server.
 * Streams browser 16 kHz PCM audio directly into Gemini Transcribe Live 1.
 */
export function attachLiveSttWebSocketServer(
  server: http.Server,
  readApiKey: () => string | undefined,
): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  server.on("upgrade", (req, socket, head) => {
    let pathname = "";
    try {
      const host = req.headers.host ?? "localhost";
      pathname = new URL(req.url ?? "/", `http://${host}`).pathname;
    } catch {
      return;
    }

    if (pathname !== LIVE_STT_WS_PATH) {
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (clientWs) => {
    const liveAi = getLiveAiClient(readApiKey);
    if (!liveAi) {
      sendJson(clientWs, {
        type: "error",
        error: "Gemini API key is not configured on the server.",
      });
      clientWs.close();
      return;
    }

    let closed = false;
    let session: Session | null = null;
    let sessionPromise: Promise<Session> | null = null;

    const sessionTimer = setTimeout(() => {
      if (closed) return;
      sendJson(clientWs, { type: "error", error: "Transcription session limit reached." });
      teardown(false);
    }, MAX_SESSION_MS);

    const teardown = (sendClosedEvent: boolean) => {
      if (closed) return;
      closed = true;
      clearTimeout(sessionTimer);

      const activeSession = session;
      session = null;
      if (activeSession) {
        try {
          activeSession.sendRealtimeInput({ audioStreamEnd: true });
        } catch {
          // ignore if socket already closing
        }
        try {
          activeSession.close();
        } catch {
          // ignore
        }
      }

      if (sendClosedEvent) {
        sendJson(clientWs, { type: "closed" });
      }
      if (
        clientWs.readyState === WebSocket.OPEN ||
        clientWs.readyState === WebSocket.CONNECTING
      ) {
        try {
          clientWs.close();
        } catch {
          // ignore
        }
      }
    };

    sessionPromise = liveAi.live.connect({
      model: LIVE_STT_MODEL,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {
          languageCodes: ["fa-IR", "en-US"],
        },
      },
      callbacks: {
        onopen: () => {
          if (closed) return;
          sendJson(clientWs, { type: "ready" });
        },
        onmessage: (message: LiveServerMessage) => {
          if (closed) return;
          const content = message.serverContent;
          if (content?.interimInputTranscription?.text) {
            sendJson(clientWs, {
              type: "interim",
              text: content.interimInputTranscription.text,
            });
          }
          if (content?.inputTranscription?.text) {
            sendJson(clientWs, {
              type: "final",
              text: content.inputTranscription.text,
            });
          }
        },
        onerror: (err) => {
          if (closed) return;
          console.error("[stt-live] Gemini Live error:", err);
          sendJson(clientWs, {
            type: "error",
            error: formatLiveSttError(err),
          });
          teardown(false);
        },
        onclose: () => {
          if (closed) return;
          teardown(true);
        },
      },
    });

    sessionPromise
      .then((connected) => {
        if (closed) {
          try {
            connected.close();
          } catch {
            // ignore
          }
          return;
        }
        session = connected;
      })
      .catch((err) => {
        if (closed) return;
        console.error("[stt-live] Failed to connect:", err);
        sendJson(clientWs, {
          type: "error",
          error: formatLiveSttError(err),
        });
        teardown(false);
      });

    clientWs.on("message", (raw) => {
      if (closed) return;
      let parsed: { type?: string; audio?: unknown };
      try {
        parsed = JSON.parse(raw.toString()) as { type?: string; audio?: unknown };
      } catch {
        return;
      }

      if (parsed.type === "stop") {
        teardown(true);
        return;
      }

      if (parsed.type === "audio" && typeof parsed.audio === "string") {
        if (parsed.audio.length === 0 || parsed.audio.length > MAX_AUDIO_BASE64_CHARS) {
          return;
        }
        const audioData = parsed.audio;
        sessionPromise
          ?.then((connected) => {
            if (closed) return;
            connected.sendRealtimeInput({
              audio: {
                data: audioData,
                mimeType: "audio/pcm;rate=16000",
              },
            });
          })
          .catch(() => {
            // handled in connect catch
          });
      }
    });

    clientWs.on("close", () => {
      teardown(false);
    });

    clientWs.on("error", () => {
      teardown(false);
    });
  });

  return wss;
}
