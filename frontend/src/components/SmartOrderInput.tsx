import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import type { ParseOrderResult } from '../lib/types';
import { useLive } from '../lib/live';
import { formatINR } from '../lib/money';
import { Button, inputClass } from './ui';

const fallbackCopy: Record<string, string> = {
  llm_disabled: 'AI ordering is off on this server, so items were matched from your text directly.',
  timeout: 'The AI took longer than 6 seconds, so items were matched from your text directly.',
  rate_limited: 'The AI provider is busy right now, so items were matched from your text directly.',
  llm_error: "The AI couldn't be reached, so items were matched from your text directly.",
  invalid_json: "The AI's reply wasn't valid JSON and was discarded. Items were matched from your text directly.",
  schema_invalid: "The AI's reply failed validation and was discarded. Items were matched from your text directly.",
  no_valid_items: 'None of those items are on this menu.',
};

interface Props {
  target: { restaurantId?: string; orderId?: string };
  onApply(result: ParseOrderResult): void;
  disabled?: boolean;
}

export function SmartOrderInput({ target, onApply, disabled }: Props) {
  const { bumpAi } = useLive();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ParseOrderResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function read() {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { result } = await api.parseOrder(text, target);
      setResult(result);
      onApply(result);
      bumpAi();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <label htmlFor="nl-order" className="flex items-center gap-2 text-sm font-medium">
        <Sparkles size={16} className="text-turmeric-deep dark:text-turmeric" /> Describe your order
      </label>
      <div className="mt-1 flex gap-2">
        <textarea
          id="nl-order"
          rows={2}
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void read();
            }
          }}
          placeholder="2 butter naans and a paneer butter masala under ₹350, spicy"
          className={`${inputClass} mt-0 resize-none`}
        />
        <Button onClick={read} disabled={disabled || busy || !text.trim()} className="self-stretch">
          {busy ? 'Reading…' : 'Fill items'}
        </Button>
      </div>
      {error && <p className="mt-2 text-sm text-chili" role="alert">{error}</p>}
      {result && <ParseStatus r={result} />}
    </div>
  );
}

function ParseStatus({ r }: { r: ParseOrderResult }) {
  const tone = r.status === 'ok' ? 'border-leaf' : r.status === 'needs_review' ? 'border-turmeric' : 'border-rule';
  const head =
    r.status === 'ok'
      ? `Filled ${r.items.length} ${r.items.length === 1 ? 'item' : 'items'} (${formatINR(r.subtotal)}). Check them below.`
      : r.status === 'needs_review'
        ? 'Filled what matched. Check these before joining:'
        : `${fallbackCopy[r.fallback_reason ?? 'llm_error'] ?? 'Items were matched from your text directly.'} Pick anything missing below.`;
  return (
    <div className={`mt-2 rounded-md border-l-4 bg-surface-2/60 px-3 py-2 text-sm ${tone}`} role="status">
      <p>{head}</p>
      {(r.unmatched.length > 0 || r.warnings.length > 0) && (
        <ul className="mt-1 list-disc pl-5 text-muted">
          {r.unmatched.map((u) => (
            <li key={u.text}>
              {u.reason === 'not_on_menu' ? `“${u.text}” isn't on this menu` : `“${u.text}” could be ${u.candidates?.join(' or ')}`}
            </li>
          ))}
          {r.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <p className="mt-1 text-xs text-muted">
        {r.source === 'llm' ? `${r.meta.model}, ${r.meta.latency_ms} ms, schema ${r.meta.schema_valid ? 'valid' : 'invalid'}` : 'Matched without AI'}
        {r.dietary_tags.length > 0 && `. Noted: ${r.dietary_tags.join(', ')}`}
        {r.notes && `. Note: ${r.notes}`}
      </p>
    </div>
  );
}
