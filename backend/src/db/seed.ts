import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import { DEMO_PASSWORD, SEED_BLOCKS, SEED_DEMO_USERS, SEED_MENU, SEED_RESTAURANTS } from '../data/seedData';
import type { DataLayer } from '../data/types';

/** Idempotent catalog seed (ON CONFLICT DO UPDATE keeps prices in sync with seedData.ts). */
export async function seedCatalog(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const b of SEED_BLOCKS) {
      await client.query(
        `INSERT INTO hostel_blocks(id, name, campus, lat, lng) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, campus=EXCLUDED.campus, lat=EXCLUDED.lat, lng=EXCLUDED.lng`,
        [b.id, b.name, b.campus, b.lat, b.lng],
      );
    }
    for (const r of SEED_RESTAURANTS) {
      await client.query(
        `INSERT INTO restaurants(id, name, cuisine, delivery_fee_paise, platform_fee_paise, min_order_paise, lat, lng, popularity, avg_prep_min, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, cuisine=EXCLUDED.cuisine,
           delivery_fee_paise=EXCLUDED.delivery_fee_paise, platform_fee_paise=EXCLUDED.platform_fee_paise,
           min_order_paise=EXCLUDED.min_order_paise, popularity=EXCLUDED.popularity, avg_prep_min=EXCLUDED.avg_prep_min`,
        [r.id, r.name, r.cuisine, r.deliveryFeePaise, r.platformFeePaise, r.minOrderPaise, r.lat, r.lng, r.popularity, r.avgPrepMin, r.isActive],
      );
    }
    for (const item of SEED_MENU) {
      await client.query(
        `INSERT INTO menu_items(id, restaurant_id, name, price_paise, is_veg, tags, prep_time_min, is_available)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, price_paise=EXCLUDED.price_paise, is_veg=EXCLUDED.is_veg,
           tags=EXCLUDED.tags, prep_time_min=EXCLUDED.prep_time_min`,
        [item.id, item.restaurantId, item.name, item.pricePaise, item.isVeg, item.tags, item.prepTimeMin, item.isAvailable],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Creates demo accounts if missing. Works with any DataLayer (memory or postgres). */
export async function seedDemoUsers(data: DataLayer): Promise<void> {
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  for (const u of SEED_DEMO_USERS) {
    if (await data.users.findByEmail(u.email)) continue;
    await data.users.create({ id: randomUUID(), name: u.name, email: u.email, passwordHash: hash, hostelBlockId: u.hostelBlockId });
  }
}
