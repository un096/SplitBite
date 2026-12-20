import { z } from 'zod';

const MAX_PAISE = 10_000_000; // ₹1,00,000 sanity cap

const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);

export const RegisterSchema = z
  .object({
    name: z.string().trim().min(2).max(40),
    email: z.string().trim().toLowerCase().pipe(z.email().max(120)),
    password: z.string().min(8).max(72),
    hostelBlockId: z.string().max(40).nullish(),
    homeLat: lat.nullish(),
    homeLng: lng.nullish(),
  })
  .refine((v) => (v.homeLat == null) === (v.homeLng == null), { message: 'Send both homeLat and homeLng, or neither', path: ['homeLat'] });

export const RefreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });
export const LogoutSchema = z.object({ refreshToken: z.string().min(20).max(200).optional() });

export const LoginSchema = z.object({
  email: z.string().trim().min(3).max(120),
  password: z.string().min(1).max(72),
});

export const UpdateMeSchema = z
  .object({
    hostelBlockId: z.string().max(40).nullable().optional(),
    homeLat: lat.nullable().optional(),
    homeLng: lng.nullable().optional(),
  })
  .refine((v) => v.hostelBlockId !== undefined || v.homeLat !== undefined || v.homeLng !== undefined, { message: 'Nothing to update' });

export const PaymentStatusSchema = z.object({ status: z.enum(['PENDING', 'PAID']) });
export const OrderSummarySchema = z.object({ orderId: z.uuid(), polish: z.boolean().optional() });

const ItemsSchema = z
  .array(z.object({ menuItemId: z.string().min(1).max(64), quantity: z.number().int().min(1).max(20) }))
  .min(1)
  .max(15);

export const CreateOrderSchema = z.object({
  restaurantId: z.string().min(1).max(64),
  blockId: z.string().max(40).nullish(),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  joinWindowSec: z.number().int().positive(),
  splitMode: z.enum(['equal', 'proportional']).default('equal'),
  items: ItemsSchema,
  tipPaise: z.number().int().min(0).max(MAX_PAISE).default(0),
  maxBudgetPaise: z.number().int().positive().max(MAX_PAISE).nullish(),
  source: z.enum(['manual', 'ai']).default('manual'),
});

export const JoinOrderSchema = z.object({
  items: ItemsSchema,
  tipPaise: z.number().int().min(0).max(MAX_PAISE).default(0),
  maxBudgetPaise: z.number().int().positive().max(MAX_PAISE).nullish(),
  source: z.enum(['manual', 'ai']).default('manual'),
});

export const NearbyQuerySchema = z.object({
  blockId: z.string().max(40).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});

export const ParseOrderSchema = z
  .object({
    text: z.string().min(1).max(500),
    restaurantId: z.string().max(64).optional(),
    orderId: z.uuid().optional(),
  })
  .refine((v) => v.restaurantId || v.orderId, { message: 'restaurantId or orderId is required' });

export const PredictQuerySchema = z.object({
  restaurantId: z.string().min(1).max(64),
  blockId: z.string().max(40).optional(),
  windowMin: z.coerce.number().min(1).max(30).optional(),
});

export const MetricsQuerySchema = z.object({ hours: z.coerce.number().min(1).max(168).default(24) });
