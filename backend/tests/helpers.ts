import { randomUUID } from 'node:crypto';
import { loadEnv, type Env } from '../src/config/env';
import { buildContainer, type ContainerOverrides } from '../src/container';
import type { DataLayer } from '../src/data/types';
import { LlmError, type LlmClient, type LlmRequest, type LlmResponse } from '../src/services/ai/llmClient';

export type ScriptedReply =
  | { content: string; delayMs?: number; promptTokens?: number }
  | { error: LlmError }
  | { hangMs: number };

/** Deterministic stand-in for the LLM. Records every request it receives. */
export class FakeLlm implements LlmClient {
  readonly enabled = true;
  readonly model = 'fake-llm-1';
  requests: LlmRequest[] = [];
  constructor(private replies: ScriptedReply[]) {}

  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.requests.push(req);
    const reply = this.replies.shift() ?? this.replies[this.replies.length - 1];
    if (!reply) throw new LlmError('llm_error', 'no scripted reply');
    if ('error' in reply) throw reply.error;
    if ('hangMs' in reply) {
      // Simulates a provider that ignores the abort signal; the client's deadline must still fire.
      await new Promise((_, reject) =>
        setTimeout(() => reject(new LlmError('timeout', `exceeded ${req.timeoutMs}ms`)), Math.min(reply.hangMs, req.timeoutMs)),
      );
    }
    const r = reply as { content: string; delayMs?: number; promptTokens?: number };
    if (r.delayMs) await new Promise((res) => setTimeout(res, r.delayMs));
    return { content: r.content, model: this.model, promptTokens: r.promptTokens ?? 120, completionTokens: 40, latencyMs: r.delayMs ?? 5 };
  }
}

export function testEnv(extra: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    SEED_DEMO_USERS: 'false',
    JWT_SECRET: 'test-secret-test-secret',
    MIN_JOIN_WINDOW_SEC: '60',
    MAX_JOIN_WINDOW_SEC: '600',
    LOCK_SWEEP_INTERVAL_MS: '100000',
    ...extra,
  });
}

export async function testContainer(overrides: ContainerOverrides = {}, envExtra: Record<string, string> = {}) {
  return buildContainer(testEnv(envExtra), overrides);
}

export async function makeUser(data: DataLayer, name: string, blockId: string | null = 'block-b') {
  return data.users.create({
    id: randomUUID(),
    name,
    email: `${name.toLowerCase()}-${randomUUID().slice(0, 8)}@test.dev`,
    passwordHash: 'x',
    hostelBlockId: blockId,
  });
}

/** Settles all promises and returns fulfilled values + rejection error codes. */
export async function settle<T>(promises: Promise<T>[]) {
  const results = await Promise.allSettled(promises);
  return {
    ok: results.filter((r): r is PromiseFulfilledResult<Awaited<T>> => r.status === 'fulfilled').map((r) => r.value),
    errors: results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => (r.reason as { code?: string }).code ?? String(r.reason)),
  };
}
