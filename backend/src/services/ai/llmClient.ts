import OpenAI from 'openai';

export type LlmErrorReason = 'llm_disabled' | 'timeout' | 'rate_limited' | 'llm_error';

export class LlmError extends Error {
  constructor(public readonly reason: LlmErrorReason, message: string) {
    super(message);
    this.name = 'LlmError';
  }
}

export interface LlmRequest {
  system: string;
  user: string;
  timeoutMs: number;
  /** Ask the provider for a JSON object (OpenAI `response_format: json_object`, supported by Gemini & Groq). */
  json: boolean;
  temperature?: number;
}

export interface LlmResponse {
  content: string;
  model: string;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number;
}

export interface LlmClient {
  readonly enabled: boolean;
  readonly model: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

/** Hard deadline that holds even if the underlying SDK ignores its abort signal. */
export function withDeadline<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new LlmError('timeout', `LLM call exceeded ${ms}ms`));
    }, ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

export interface OpenAICompatibleOptions {
  apiKey: string;
  baseURL: string;
  model: string;
  reasoningEffort?: string;
}

/** Works with any OpenAI-compatible endpoint: Gemini, Groq, OpenAI, OpenRouter, Ollama... */
export class OpenAICompatibleClient implements LlmClient {
  readonly enabled = true;
  readonly model: string;
  private client: OpenAI;
  private reasoningEffort?: string;

  constructor(opts: OpenAICompatibleOptions) {
    this.model = opts.model;
    this.reasoningEffort = opts.reasoningEffort;
    // Retries are disabled on purpose: a retry would blow the latency budget; we fall back instead.
    this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseURL, maxRetries: 0 });
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const started = performance.now();
    const controller = new AbortController();
    const body = {
      model: this.model,
      temperature: req.temperature ?? 0,
      messages: [
        { role: 'system' as const, content: req.system },
        { role: 'user' as const, content: req.user },
      ],
      ...(req.json ? { response_format: { type: 'json_object' as const } } : {}),
      ...(this.reasoningEffort ? { reasoning_effort: this.reasoningEffort } : {}),
    };
    try {
      const res = await withDeadline(
        this.client.chat.completions.create(body as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, {
          signal: controller.signal,
          timeout: req.timeoutMs,
        }),
        req.timeoutMs,
        () => controller.abort(),
      );
      return {
        content: res.choices[0]?.message?.content ?? '',
        model: res.model || this.model,
        promptTokens: res.usage?.prompt_tokens ?? null,
        completionTokens: res.usage?.completion_tokens ?? null,
        latencyMs: Math.round(performance.now() - started),
      };
    } catch (err) {
      if (err instanceof LlmError) throw err;
      if (err instanceof OpenAI.APIConnectionTimeoutError || err instanceof OpenAI.APIUserAbortError) {
        throw new LlmError('timeout', 'LLM request timed out');
      }
      if (err instanceof OpenAI.RateLimitError) throw new LlmError('rate_limited', 'LLM provider rate limit hit');
      const message = err instanceof Error ? err.message : String(err);
      throw new LlmError('llm_error', message.slice(0, 300));
    }
  }
}

/** Used when no API key is configured: every AI feature degrades to its deterministic fallback. */
export class DisabledLlmClient implements LlmClient {
  readonly enabled = false;
  readonly model = 'disabled';
  async complete(): Promise<LlmResponse> {
    throw new LlmError('llm_disabled', 'No LLM_API_KEY configured');
  }
}
