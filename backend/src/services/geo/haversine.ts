const EARTH_RADIUS_M = 6_371_008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in metres between two lat/lng points. */
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface Locatable {
  blockId: string | null;
  lat: number | null;
  lng: number | null;
}

/** Same hostel block, or both have coordinates within `radiusM`. */
export function isNearby(a: Locatable, b: Locatable, radiusM: number): boolean {
  if (a.blockId && b.blockId && a.blockId === b.blockId) return true;
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return false;
  return haversineMeters(a.lat, a.lng, b.lat, b.lng) <= radiusM;
}
