import type { ChatMessage, TraceTokenUsage } from '../shared/types.ts';

const FARSIROUTER_CHAT_ENDPOINT = 'https://api.farsirouter.ir/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 90_000;

interface FarsiRouterUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

interface FarsiRouterMessage {
  role: 'system' | 'user' | 'assistant';
  content:
    | string
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      >;
}

function requireFarsiRouterApiKey(): string {
  const key = process.env.FARSIROUTER_API_KEY?.trim();
  if (!key) {
    throw new Error('FARSIROUTER_API_KEY is not configured in Settings > Secrets.');
  }
  return key;
}

function buildMessages(systemInstruction: string, activeChat: ChatMessage[]): FarsiRouterMessage[] {
  const messages: FarsiRouterMessage[] = [
    { role: 'system', content: systemInstruction },
  ];

  const recent = activeChat.slice(-18);
  for (let idx = 0; idx < recent.length; idx += 1) {
    const msg = recent[idx];
    const isLatestUser = msg.role === 'user' && idx === recent.length - 1;
    const text = msg.text?.trim() || '';

    if (msg.role === 'user' && isLatestUser && msg.images && msg.images.length > 0) {
      const contentParts: Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
      > = msg.images.map((img) => ({
        type: 'image_url',
        image_url: { url: `data:${img.mime_type};base64,${img.data}` },
      }));
      contentParts.push({
        type: 'text',
        text: text || 'Describe or analyze the attached image(s).',
      });
      messages.push({ role: 'user', content: contentParts });
      continue;
    }

    messages.push({
      role: msg.role === 'assistant' ? 'assistant' : 'user',
      content: text || (msg.images?.length ? '[attached image]' : ''),
    });
  }

  return messages;
}

function mapUsage(raw: FarsiRouterUsage | undefined): TraceTokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: TraceTokenUsage = {};
  if (typeof raw.prompt_tokens === 'number') out.input_tokens = raw.prompt_tokens;
  if (typeof raw.completion_tokens === 'number') out.output_tokens = raw.completion_tokens;
  if (typeof raw.total_tokens === 'number') out.total_tokens = raw.total_tokens;
  if (typeof raw.prompt_tokens_details?.cached_tokens === 'number') {
    out.cached_tokens = raw.prompt_tokens_details.cached_tokens;
  }
  if (typeof raw.completion_tokens_details?.reasoning_tokens === 'number') {
    out.thought_tokens = raw.completion_tokens_details.reasoning_tokens;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

async function readUpstreamError(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as {
        error?: { message?: string } | string;
        message?: string;
      };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return `FarsiRouter error (${res.status}): ${parsed.error.trim()}`;
      }
      if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) {
        return `FarsiRouter error (${res.status}): ${parsed.error.message}`;
      }
      if (parsed.message) {
        return `FarsiRouter error (${res.status}): ${parsed.message}`;
      }
    } catch {
      // fall through to generic status error without leaking unexpected raw payloads
    }
  }
  return `FarsiRouter request failed with status ${res.status}.`;
}

export async function callFarsiRouterChat(params: {
  model: string;
  systemInstruction: string;
  activeChat: ChatMessage[];
}): Promise<{
  replyText: string;
  thinkingSummary: string;
  tokenUsage?: TraceTokenUsage;
  generationLatencyMs: number;
}> {
  const apiKey = requireFarsiRouterApiKey();
  const messages = buildMessages(params.systemInstruction, params.activeChat);
  const start = Date.now();

  const res = await fetch(FARSIROUTER_CHAT_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: params.model,
      messages,
      stream: false,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(await readUpstreamError(res));
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
        reasoning_content?: string;
        reasoning?: string;
      };
    }>;
    usage?: FarsiRouterUsage;
  };

  const msg = data.choices?.[0]?.message;
  const content = msg?.content;
  const replyText =
    typeof content === 'string'
      ? content.trim()
      : Array.isArray(content)
        ? content
            .filter((part) => part?.type === 'text' && typeof part.text === 'string')
            .map((part) => part.text ?? '')
            .join('')
            .trim()
        : '';

  if (!replyText) {
    throw new Error('Empty response returned from FarsiRouter model.');
  }

  const reasoning =
    typeof msg?.reasoning_content === 'string'
      ? msg.reasoning_content
      : typeof msg?.reasoning === 'string'
        ? msg.reasoning
        : '';

  return {
    replyText,
    thinkingSummary: reasoning.trim().slice(0, 6000),
    tokenUsage: mapUsage(data.usage),
    generationLatencyMs: Date.now() - start,
  };
}

export async function callFarsiRouterChatStream(
  params: {
    model: string;
    systemInstruction: string;
    activeChat: ChatMessage[];
  },
  callbacks: {
    onDelta: (text: string) => void;
  },
): Promise<{
  replyText: string;
  thinkingSummary: string;
  tokenUsage?: TraceTokenUsage;
  generationLatencyMs: number;
}> {
  const apiKey = requireFarsiRouterApiKey();
  const messages = buildMessages(params.systemInstruction, params.activeChat);
  const start = Date.now();

  const res = await fetch(FARSIROUTER_CHAT_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model: params.model,
      messages,
      stream: true,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(await readUpstreamError(res));
  }

  if (!res.body) {
    throw new Error('FarsiRouter returned an empty response stream.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let replyText = '';
  let thinkingSummary = '';
  let usage: FarsiRouterUsage | undefined;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;

      let parsed: {
        choices?: Array<{
          delta?: {
            content?: string;
            reasoning_content?: string;
            reasoning?: string;
          };
          message?: { content?: string };
        }>;
        usage?: FarsiRouterUsage;
        error?: { message?: string } | string;
      };
      try {
        parsed = JSON.parse(payload);
      } catch {
        continue;
      }

      if (parsed.error) {
        const errMsg =
          typeof parsed.error === 'string'
            ? parsed.error
            : parsed.error.message || 'Upstream stream error.';
        throw new Error(`FarsiRouter error: ${errMsg}`);
      }

      if (parsed.usage) {
        usage = parsed.usage;
      }

      const choice = parsed.choices?.[0];
      const deltaText = choice?.delta?.content;
      if (typeof deltaText === 'string' && deltaText.length > 0) {
        replyText += deltaText;
        callbacks.onDelta(deltaText);
      }

      const reasoningDelta = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
      if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
        thinkingSummary += reasoningDelta;
      }
    }
  }

  const trimmed = replyText.trim();
  if (!trimmed) {
    throw new Error('Empty response returned from FarsiRouter model.');
  }

  return {
    replyText: trimmed,
    thinkingSummary: thinkingSummary.trim().slice(0, 6000),
    tokenUsage: mapUsage(usage),
    generationLatencyMs: Date.now() - start,
  };
}
