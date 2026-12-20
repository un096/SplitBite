import type { MenuItem } from '../../types';
import { normalizeTokens } from './menuMatcher';

/**
 * Deterministic fallback used when the LLM is disabled, times out, or returns invalid JSON.
 * It only pre-fills the manual menu picker; the user always reviews the result.
 */

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const DIETARY_PATTERNS: [RegExp, string][] = [
  [/\bnon[\s-]?veg(etarian)?\b/i, 'non-veg'],
  [/\b(?<!non[\s-]?)(pure\s+)?veg(etarian)?\b/i, 'veg'],
  [/\bjain\b/i, 'jain'],
  [/\b(less|mild|not too)\s+spic(y|e)\b|\bmild\b/i, 'mild'],
  [/\b(extra\s+)?spicy\b/i, 'spicy'],
  [/\bno\s+onions?\b/i, 'no onion'],
  [/\bno\s+garlic\b/i, 'no garlic'],
  [/\begg(less|-free| free)\b/i, 'eggless'],
];

const BUDGET_RE =
  /(?:under|below|within|max(?:imum)?|budget(?:\s+of)?|up\s*to|less\s+than|<)\s*(?:rs\.?|inr|₹)?\s*(\d{2,6})/i;

export function extractBudgetRupees(text: string): number | null {
  const m = text.match(BUDGET_RE);
  return m ? Number(m[1]) : null;
}

export function extractDietaryTags(text: string): string[] {
  const tags: string[] = [];
  for (const [re, tag] of DIETARY_PATTERNS) {
    if (!re.test(text)) continue;
    if (tag === 'spicy' && tags.includes('mild')) continue;
    if (tag === 'veg' && tags.includes('non-veg')) continue;
    tags.push(tag);
  }
  return tags;
}

export interface HeuristicItem {
  menuItemId: string;
  name: string;
  quantity: number;
}

export function heuristicParse(text: string, menu: MenuItem[]) {
  const tokens = normalizeTokens(text.replace(/₹\s*\d+/g, ' '));
  const items: HeuristicItem[] = [];
  const used = new Set<number>();

  // Longest names first so "Paneer Butter Masala" wins over "Butter ..." items.
  const candidates = [...menu].sort((a, b) => normalizeTokens(b.name).length - normalizeTokens(a.name).length);
  for (const item of candidates) {
    const nameTokens = normalizeTokens(item.name);
    if (!nameTokens.length) continue;
    for (let i = 0; i + nameTokens.length <= tokens.length; i++) {
      const window = tokens.slice(i, i + nameTokens.length);
      if (window.join(' ') !== nameTokens.join(' ')) continue;
      if ([...Array(nameTokens.length).keys()].some((k) => used.has(i + k))) continue;
      nameTokens.forEach((_, k) => used.add(i + k));
      const prev = tokens[i - 1] ?? '';
      const qty = /^\d+$/.test(prev) ? Number(prev) : (NUMBER_WORDS[prev] ?? 1);
      items.push({ menuItemId: item.id, name: item.name, quantity: Math.min(Math.max(qty, 1), 20) });
      break;
    }
  }
  return {
    items,
    maxBudgetRupees: extractBudgetRupees(text),
    dietaryTags: extractDietaryTags(text),
  };
}
