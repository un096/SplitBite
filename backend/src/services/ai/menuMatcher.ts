import type { MenuItem } from '../../types';

const STOPWORDS = new Set(['a', 'an', 'the', 'of', 'and', 'with', 'plate', 'plates', 'piece', 'pieces', 'pcs', 'order']);

export function normalizeTokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !STOPWORDS.has(t))
    .map((t) => (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));
}

function dice(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  const overlap = new Set(a.filter((t) => setB.has(t))).size;
  return (2 * overlap) / (new Set(a).size + setB.size);
}

export const MATCH_THRESHOLD = 0.6;
const AMBIGUITY_MARGIN = 0.05;

export type MatchResult =
  | { kind: 'match'; item: MenuItem; confidence: number; via: 'id' | 'name' }
  | { kind: 'ambiguous'; candidates: MenuItem[] }
  | { kind: 'none' };

/**
 * Grounds an LLM-produced item against the real menu. The LLM's text is never trusted for price or id:
 * we resolve to a menu row (exact id, else fuzzy name) and read the price from the database.
 */
export function matchMenuItem(menu: MenuItem[], name: string, menuItemId?: string | null): MatchResult {
  if (menuItemId) {
    const byId = menu.find((m) => m.id === menuItemId);
    if (byId) {
      // Guard against the model pairing a valid id with an unrelated name.
      const sim = dice(normalizeTokens(name), normalizeTokens(byId.name));
      if (sim >= 0.34 || !name.trim()) return { kind: 'match', item: byId, confidence: 1, via: 'id' };
    }
  }
  const q = normalizeTokens(name);
  const scored = menu
    .map((item) => {
      const t = normalizeTokens(item.name);
      const exact = t.join(' ') === q.join(' ');
      return { item, score: exact ? 1 : dice(q, t) };
    })
    .sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  if (!best || best.score < MATCH_THRESHOLD) return { kind: 'none' };
  if (best.score < 1 && second && best.score - second.score < AMBIGUITY_MARGIN) {
    return { kind: 'ambiguous', candidates: scored.filter((s) => best.score - s.score < AMBIGUITY_MARGIN).map((s) => s.item) };
  }
  return { kind: 'match', item: best.item, confidence: Math.round(best.score * 100) / 100, via: 'name' };
}
