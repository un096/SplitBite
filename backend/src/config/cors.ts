/**
 * CORS_ORIGINS is a comma-separated list. Entries may contain "*" wildcards, e.g.
 *   https://splitbite.vercel.app,https://splitbite-*.vercel.app   (production + Vercel previews)
 * A single "*" allows any origin (not recommended outside local dev).
 */
export function buildOriginMatcher(raw: string): (origin: string | undefined) => boolean {
  const entries = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (entries.includes('*')) return () => true;
  const patterns = entries.map(
    (e) => new RegExp(`^${e.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-z0-9-]+')}$`, 'i'),
  );
  return (origin) => !origin || patterns.some((p) => p.test(origin));
}

export function corsOptions(raw: string) {
  const allowed = buildOriginMatcher(raw);
  return {
    origin(origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) {
      cb(null, allowed(origin));
    },
  };
}
