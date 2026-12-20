import { createMemoryDataLayer } from '../src/data/memory/memoryStore';
import { DisabledLlmClient } from '../src/services/ai/llmClient';
import { polishSummary, summaryFacts, templateSummary } from '../src/services/ai/lockSummary';
import { AiObservability } from '../src/services/ai/observability';
import { computeSplit } from '../src/services/split/splitCalculator';
import { FakeLlm } from './helpers';

const split = computeSplit({
  deliveryFeePaise: 6000,
  platformFeePaise: 0,
  sharedTaxBps: 0,
  foodTaxBps: 0,
  mode: 'equal',
  participants: ['a', 'b', 'c', 'd'].map((u) => ({ userId: u, itemsSubtotalPaise: 10000 })),
});
const facts = summaryFacts('Punjabi Tadka Dhaba', split);

describe('lock summary', () => {
  it('template matches the product copy', () => {
    expect(templateSummary(facts)).toBe(
      'Order locked with 4 students from Punjabi Tadka Dhaba. Delivery & platform fees of ₹60 split 4 ways (₹15 each). You saved at least ₹45 each!',
    );
  });

  const deps = (llm: FakeLlm | DisabledLlmClient) => {
    const data = createMemoryDataLayer();
    return { deps: { llm, observability: new AiObservability(data.aiEvents), timeoutMs: 1000 }, data };
  };

  it('accepts a grounded LLM message', async () => {
    const { deps: d } = deps(new FakeLlm([{ content: JSON.stringify({ message: 'Locked! 4 of you split ₹60, so it is ₹15 each and ₹45 saved per head 🎉' }) }]));
    expect(await polishSummary(d, facts)).toEqual(expect.objectContaining({ source: 'llm' }));
  });

  it('rejects an LLM message with an invented number and logs why', async () => {
    const { deps: d, data } = deps(new FakeLlm([{ content: JSON.stringify({ message: 'Locked! 5 of you saved ₹50 each on delivery!' }) }]));
    const res = await polishSummary(d, facts);
    expect(res).toEqual({ text: templateSummary(facts), source: 'template' });
    const [ev] = await data.aiEvents.recent(1);
    expect(ev).toMatchObject({ feature: 'lock_summary', fallbackTriggered: true });
    expect(ev!.errorReason).toMatch(/ungrounded_numbers: 5, 50/);
  });

  it('uses the template without calling anything when the LLM is disabled', async () => {
    const { deps: d, data } = deps(new DisabledLlmClient());
    expect((await polishSummary(d, facts)).source).toBe('template');
    expect(await data.aiEvents.recent(5)).toHaveLength(0);
  });
});
