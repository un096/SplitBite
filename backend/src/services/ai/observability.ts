import { randomUUID } from 'node:crypto';
import type { AiEventsRepo, NewAiEvent } from '../../data/types';
import type { AiEvent, AiFeature } from '../../types';
import { logger } from '../../utils/logger';

export interface FeatureMetrics {
  feature: AiFeature;
  calls: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  schemaValidRate: number;
  fallbackRate: number;
  avgPromptTokens: number | null;
  topErrors: { reason: string; count: number }[];
}

export interface AiMetrics {
  windowHours: number;
  totalCalls: number;
  features: FeatureMetrics[];
  recent: AiEvent[];
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

/** Writes one ai_events row per AI call and aggregates them for the insights panel. */
export class AiObservability {
  constructor(private repo: AiEventsRepo) {}

  /** Never throws: observability must not break the request path. */
  async record(event: Omit<NewAiEvent, 'id'>): Promise<AiEvent | null> {
    try {
      const saved = await this.repo.insert({ ...event, id: randomUUID() });
      logger.info({ aiEvent: { ...event } }, 'ai_event');
      return saved;
    } catch (err) {
      logger.warn({ err }, 'failed to record ai_event');
      return null;
    }
  }

  async metrics(windowHours = 24): Promise<AiMetrics> {
    const since = new Date(Date.now() - windowHours * 3_600_000);
    const events = await this.repo.recent(1000, since);
    const byFeature = new Map<AiFeature, AiEvent[]>();
    for (const e of events) byFeature.set(e.feature, [...(byFeature.get(e.feature) ?? []), e]);

    const features: FeatureMetrics[] = [...byFeature.entries()].map(([feature, list]) => {
      const lat = list.map((e) => e.latencyMs).sort((a, b) => a - b);
      const tokens = list.map((e) => e.promptTokens).filter((t): t is number => t != null);
      const errors = new Map<string, number>();
      for (const e of list) if (e.errorReason) errors.set(e.errorReason, (errors.get(e.errorReason) ?? 0) + 1);
      return {
        feature,
        calls: list.length,
        p50LatencyMs: percentile(lat, 50),
        p95LatencyMs: percentile(lat, 95),
        schemaValidRate: list.filter((e) => e.schemaValid).length / list.length,
        fallbackRate: list.filter((e) => e.fallbackTriggered).length / list.length,
        avgPromptTokens: tokens.length ? Math.round(tokens.reduce((a, b) => a + b, 0) / tokens.length) : null,
        topErrors: [...errors.entries()]
          .map(([reason, count]) => ({ reason, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 3),
      };
    });
    return { windowHours, totalCalls: events.length, features, recent: events.slice(0, 15) };
  }
}
