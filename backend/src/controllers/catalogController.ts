import type { Request, Response } from 'express';
import type { Container } from '../container';
import { DEMO_PASSWORD, SEED_DEMO_USERS } from '../data/seedData';
import { notFound } from '../utils/errors';

export function catalogController(c: Container) {
  return {
    async config(_req: Request, res: Response) {
      res.json({
        blocks: await c.data.catalog.listBlocks(),
        minJoinWindowSec: c.env.MIN_JOIN_WINDOW_SEC,
        maxJoinWindowSec: c.env.MAX_JOIN_WINDOW_SEC,
        maxParticipants: c.env.MAX_PARTICIPANTS,
        defaultRadiusM: c.env.DEFAULT_RADIUS_M,
        llm: { enabled: c.llm.enabled, model: c.llm.model },
        demo: c.env.SEED_DEMO_USERS
          ? { password: DEMO_PASSWORD, users: SEED_DEMO_USERS.map((u) => ({ name: u.name, email: u.email, hostelBlockId: u.hostelBlockId })) }
          : null,
      });
    },
    /** GET /api/zones: hostel blocks with live online counts and open orders, for the zone picker. */
    async zones(_req: Request, res: Response) {
      const [blocks, open] = await Promise.all([c.data.catalog.listBlocks(), c.data.orders.listOpen()]);
      const zones = await Promise.all(
        blocks.map(async (b) => ({
          ...b,
          onlineCount: await c.presence.countOnline(b.id),
          openOrders: open.filter((o) => o.blockId === b.id && o.expiresAt.getTime() > Date.now()).length,
        })),
      );
      res.json({ zones, defaultRadiusM: c.env.DEFAULT_RADIUS_M });
    },
    async restaurants(_req: Request, res: Response) {
      const list = await c.data.catalog.listRestaurants();
      res.json({ restaurants: list.map((r) => ({ ...r, fees: c.views.fees(r) })) });
    },
    async restaurant(req: Request, res: Response) {
      const r = await c.data.catalog.getRestaurant(String(req.params.id));
      if (!r) throw notFound('Restaurant');
      res.json({ restaurant: { ...r, fees: c.views.fees(r) }, menu: await c.data.catalog.getMenu(r.id) });
    },
  };
}
