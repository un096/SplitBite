/** Guardrails for text going into and coming out of an LLM. */

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Strips control chars, collapses whitespace, caps length. Applied before any user text reaches a prompt. */
export function sanitizeUserText(text: string, maxLen = 500): string {
  return text.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/** Pulls every number out of free text: "₹1,200.50", "4", "15" → [1200.5, 4, 15] */
export function extractNumbers(text: string): number[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((s) => Number(s.replace(/,/g, ''))).filter(Number.isFinite);
}

/**
 * Hallucination check for LLM-written summaries: every number in the text must come from the
 * deterministic facts we gave the model. One invented number => reject and use the template.
 */
export function verifyNumbersGrounded(text: string, allowed: number[]): { ok: boolean; ungrounded: number[] } {
  const allowedSet = new Set(allowed.map((n) => Math.round(n * 100)));
  const ungrounded = extractNumbers(text).filter((n) => !allowedSet.has(Math.round(n * 100)));
  return { ok: ungrounded.length === 0, ungrounded };
}

/** Strips ```json fences some models wrap around JSON despite response_format. */
export function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1]! : trimmed;
}
