import type { HostelBlock, MenuItem, Restaurant } from '../types';

/** Demo catalog shared by the in-memory driver and the Postgres seeder. Prices are in paise. */

const CAMPUS = 'Demo Campus';

export const SEED_BLOCKS: HostelBlock[] = [
  { id: 'block-a', name: 'Block A Hostel', campus: CAMPUS, lat: 17.98402, lng: 79.53021 },
  { id: 'block-b', name: 'Block B Hostel', campus: CAMPUS, lat: 17.98455, lng: 79.53102 },
  { id: 'block-c', name: 'Block C Hostel', campus: CAMPUS, lat: 17.98511, lng: 79.53188 },
  { id: 'girls-1', name: 'Girls Hostel 1', campus: CAMPUS, lat: 17.98290, lng: 79.52895 },
  { id: 'pg-block', name: 'PG Block', campus: CAMPUS, lat: 17.98720, lng: 79.53490 },
];

export const SEED_RESTAURANTS: Restaurant[] = [
  {
    id: 'r-punjabi-dhaba', name: 'Punjabi Tadka Dhaba', cuisine: 'North Indian',
    deliveryFeePaise: 6000, platformFeePaise: 1000, minOrderPaise: 25000,
    lat: 17.9921, lng: 79.5402, popularity: 0.82, avgPrepMin: 25, isActive: true,
  },
  {
    id: 'r-biryani-house', name: 'Hyderabadi Biryani House', cuisine: 'Biryani',
    deliveryFeePaise: 5000, platformFeePaise: 1000, minOrderPaise: 30000,
    lat: 17.9688, lng: 79.5944, popularity: 0.91, avgPrepMin: 30, isActive: true,
  },
  {
    id: 'r-midnight-pizza', name: 'Midnight Pizza Co.', cuisine: 'Pizza',
    deliveryFeePaise: 4900, platformFeePaise: 900, minOrderPaise: 20000,
    lat: 17.9802, lng: 79.5513, popularity: 0.74, avgPrepMin: 20, isActive: true,
  },
  {
    id: 'r-wok-express', name: 'Wok Express', cuisine: 'Chinese',
    deliveryFeePaise: 4500, platformFeePaise: 800, minOrderPaise: 15000,
    lat: 17.9755, lng: 79.5397, popularity: 0.63, avgPrepMin: 18, isActive: true,
  },
  {
    id: 'r-dosa-corner', name: 'Udupi Dosa Corner', cuisine: 'South Indian',
    deliveryFeePaise: 3000, platformFeePaise: 500, minOrderPaise: 10000,
    lat: 17.9862, lng: 79.5280, popularity: 0.58, avgPrepMin: 12, isActive: true,
  },
];

/** Kitchen prep time by dish type, in minutes. */
function prepFor(restaurantId: string, tags: string[]): number {
  if (tags.includes('drink')) return 3;
  if (tags.includes('dessert')) return 5;
  if (tags.includes('bread') || tags.includes('side') || tags.includes('breakfast')) return 8;
  if (tags.includes('dosa')) return 10;
  if (tags.includes('noodles')) return 12;
  if (tags.includes('starter')) return 14;
  if (tags.includes('pizza')) return 16;
  if (tags.includes('rice')) return restaurantId === 'r-biryani-house' ? 25 : 14;
  if (tags.includes('curry')) return 18;
  return 15;
}

const m = (
  id: string, restaurantId: string, name: string, rupees: number, isVeg: boolean, tags: string[] = [],
): MenuItem => ({
  id, restaurantId, name, pricePaise: rupees * 100, isVeg, tags, prepTimeMin: prepFor(restaurantId, tags), isAvailable: true,
});

export const SEED_MENU: MenuItem[] = [
  m('m-butter-naan', 'r-punjabi-dhaba', 'Butter Naan', 45, true, ['bread']),
  m('m-tandoori-roti', 'r-punjabi-dhaba', 'Tandoori Roti', 25, true, ['bread']),
  m('m-paneer-butter-masala', 'r-punjabi-dhaba', 'Paneer Butter Masala', 220, true, ['curry', 'mild']),
  m('m-kadai-paneer', 'r-punjabi-dhaba', 'Kadai Paneer', 230, true, ['curry', 'spicy']),
  m('m-dal-makhani', 'r-punjabi-dhaba', 'Dal Makhani', 180, true, ['curry']),
  m('m-butter-chicken', 'r-punjabi-dhaba', 'Butter Chicken', 280, false, ['curry', 'mild']),
  m('m-jeera-rice', 'r-punjabi-dhaba', 'Jeera Rice', 140, true, ['rice']),
  m('m-lassi', 'r-punjabi-dhaba', 'Sweet Lassi', 70, true, ['drink']),

  m('m-chicken-dum-biryani', 'r-biryani-house', 'Chicken Dum Biryani', 260, false, ['rice', 'spicy']),
  m('m-mutton-biryani', 'r-biryani-house', 'Mutton Biryani', 340, false, ['rice', 'spicy']),
  m('m-veg-biryani', 'r-biryani-house', 'Veg Biryani', 200, true, ['rice']),
  m('m-paneer-biryani', 'r-biryani-house', 'Paneer Biryani', 230, true, ['rice', 'spicy']),
  m('m-chicken-65', 'r-biryani-house', 'Chicken 65', 210, false, ['starter', 'spicy']),
  m('m-double-ka-meetha', 'r-biryani-house', 'Double Ka Meetha', 90, true, ['dessert']),

  m('m-margherita', 'r-midnight-pizza', 'Margherita Pizza', 199, true, ['pizza']),
  m('m-farmhouse', 'r-midnight-pizza', 'Farmhouse Pizza', 289, true, ['pizza']),
  m('m-peri-peri-chicken-pizza', 'r-midnight-pizza', 'Peri Peri Chicken Pizza', 349, false, ['pizza', 'spicy']),
  m('m-garlic-bread', 'r-midnight-pizza', 'Garlic Bread', 129, true, ['side']),
  m('m-coke', 'r-midnight-pizza', 'Coke 500ml', 60, true, ['drink']),

  m('m-veg-hakka-noodles', 'r-wok-express', 'Veg Hakka Noodles', 150, true, ['noodles']),
  m('m-schezwan-fried-rice', 'r-wok-express', 'Schezwan Fried Rice', 170, true, ['rice', 'spicy']),
  m('m-chilli-chicken', 'r-wok-express', 'Chilli Chicken', 220, false, ['starter', 'spicy']),
  m('m-veg-manchurian', 'r-wok-express', 'Veg Manchurian', 160, true, ['starter']),
  m('m-momos', 'r-wok-express', 'Steamed Veg Momos', 110, true, ['starter']),

  m('m-masala-dosa', 'r-dosa-corner', 'Masala Dosa', 80, true, ['dosa']),
  m('m-onion-uttapam', 'r-dosa-corner', 'Onion Uttapam', 90, true, ['dosa']),
  m('m-idli-vada', 'r-dosa-corner', 'Idli Vada Combo', 70, true, ['breakfast']),
  m('m-filter-coffee', 'r-dosa-corner', 'Filter Coffee', 35, true, ['drink']),
];

export const DEMO_PASSWORD = 'demo1234';
export const SEED_DEMO_USERS = [
  { name: 'Aarav', email: 'aarav@demo.splitbite.app', hostelBlockId: 'block-b' },
  { name: 'Diya', email: 'diya@demo.splitbite.app', hostelBlockId: 'block-b' },
  { name: 'Kabir', email: 'kabir@demo.splitbite.app', hostelBlockId: 'block-b' },
  { name: 'Ishaan', email: 'ishaan@demo.splitbite.app', hostelBlockId: 'block-b' },
  { name: 'Meera', email: 'meera@demo.splitbite.app', hostelBlockId: 'block-a' },
  { name: 'Rohan', email: 'rohan@demo.splitbite.app', hostelBlockId: 'block-a' },
];
