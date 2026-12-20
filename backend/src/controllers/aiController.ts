import type { Request, Response } from 'express';
import type { z } from 'zod';
import type { Container } from '../container';
import { authUser } from '../middleware/auth';
import { predictJoin, PREDICTOR_MODEL } from '../services/ai/joinPredictor';
import { parseOrder } from '../services/ai/parseOrder';
import { notFound } from '../utils/errors';
import type { MetricsQuerySchema, OrderSummarySchema, ParseOrderSchema, PredictQuerySchema } from './schemas';

export function aiController(c: Container) {
  return {
    /** POST /api/ai/parse-order */
    async parseOrder(req: Request, res: Response) {
      const body = req.body as z.infer<typeof ParseOrderSchema>;
      let restaurantId = body.restaurantId;
      if (body.orderId) {
        const order = await c.data.orders.get(body.orderId);
        if (!order) throw notFound('Order');
        restaurantId = order.restaurantId;
      }
      const restaurant = await c.views.restaurant(restaurantId!);
      if (!restaurant) throw notFound('Restaurant');
      const menu = await c.data.catalog.getMenu(restaurant.id);
      const result = await parseOrder(
        { llm: c.llm, observability: c.observability, timeoutMs: c.env.LLM_PARSE_TIMEOUT_MS },
        { text: body.text, menu, userId: authUser(req).id },
      );
      res.json({ restaurantId: restaurant.id, result });
    },

    /** GET /api/ai/predict-window (alias: /predict-join) */
    async predictWindow(req: Request, res: Response) {
      const started = performance.now();
      const q = res.locals.query as z.infer<typeof PredictQuerySchema>;
      const me = authUser(req);
      const restaurant = await c.views.restaurant(q.restaurantId);
      if (!restaurant) throw notFound('Restaurant');
      const presence = await c.presence.get(me.id);
      const user = await c.data.users.findById(me.id);
      const blockId = q.blockId ?? presence?.blockId ?? user?.hostelBlockId ?? null;
      const block = await c.views.block(blockId);
      const neighbours = await c.presence.findNearby({
        blockId: block?.id ?? null,
        lat: block?.lat ?? presence?.lat ?? null,
        lng: block?.lng ?? presence?.lng ?? null,
        radiusM: c.env.DEFAULT_RADIUS_M,
        excludeUserIds: [me.id],
      });
      const history = block ? await c.data.orders.blockStats(block.id, 14) : undefined;
      const prediction = predictJoin({
        now: new Date(),
        timeZone: c.env.APP_TIMEZONE,
        onlineNeighbours: neighbours.length,
        restaurantPopularity: restaurant.popularity,
        windowMin: q.windowMin,
        minWindowMin: Math.ceil(c.env.MIN_JOIN_WINDOW_SEC / 60),
        maxWindowMin: Math.floor(c.env.MAX_JOIN_WINDOW_SEC / 60),
        history,
      });
      await c.observability.record({
        feature: 'join_predict',
        model: PREDICTOR_MODEL,
        latencyMs: Math.round(performance.now() - started),
        promptTokens: null,
        completionTokens: null,
        schemaValid: true,
        fallbackTriggered: false,
        errorReason: null,
        userId: me.id,
      });
      res.json({ prediction, block: block ? { id: block.id, name: block.name } : null });
    },

    /** POST /api/ai/order-summary: guardrail checklist + group checkout message for one order. */
    async orderSummary(req: Request, res: Response) {
      const { orderId, polish } = req.body as z.infer<typeof OrderSummarySchema>;
      const result = await c.coordinator.orderSummary(orderId, { polish: polish ?? true });
      if (!result) throw notFound('Order');
      res.json({ summary: result });
    },

    /** GET /api/ai/metrics: LLM health from ai_events plus money the platform saved students. */
    async metrics(_req: Request, res: Response) {
      const q = res.locals.query as z.infer<typeof MetricsQuerySchema>;
      const [metrics, savings, blocks] = await Promise.all([
        c.observability.metrics(q.hours),
        c.data.orders.savingsStats(30),
        c.data.catalog.listBlocks(),
      ]);
      const blockName = new Map(blocks.map((b) => [b.id, b.name]));
      res.json({
        metrics,
        llm: { enabled: c.llm.enabled, model: c.llm.model },
        savings: {
          windowDays: 30,
          ...savings,
          avgGroupSize: savings.lockedOrders ? Math.round((savings.participants / savings.lockedOrders) * 10) / 10 : 0,
          byBlock: savings.byBlock.map((b) => ({ ...b, blockName: b.blockId ? (blockName.get(b.blockId) ?? b.blockId) : 'Custom location' })),
        },
      });
    },
  };
}
