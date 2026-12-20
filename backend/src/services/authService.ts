import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { DataLayer } from '../data/types';
import type { PublicUser, User } from '../types';
import { AppError, conflict, notFound, unauthorized } from '../utils/errors';
import type { TokenBlacklist } from './auth/tokenBlacklist';

export interface AuthUser {
  id: string;
  name: string;
  /** Present on HTTP requests; used to blacklist the token on logout. */
  jti?: string;
  exp?: number;
}

export interface AuthSession {
  user: PublicUser;
  accessToken: string;
  accessExpiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
}

export interface AuthOptions {
  jwtSecret: string;
  accessTtl: string;
  refreshTtlDays: number;
}

export const toPublicUser = ({ passwordHash: _ph, ...rest }: User): PublicUser => rest;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * JWT access tokens (short-lived, carry jti for logout) + opaque rotating refresh tokens.
 *
 * Refresh rotation: every /refresh revokes the presented token and issues a new one in the same
 * family. If an already-rotated token is presented again, someone else has a copy of it, so the
 * whole family is revoked and both parties must sign in again.
 */
export class AuthService {
  /** Compared against when the email is unknown so both paths take similar time. */
  private dummyHash = bcrypt.hashSync('timing-safe-dummy', 10);

  constructor(
    private data: DataLayer,
    private blacklist: TokenBlacklist,
    private opts: AuthOptions,
  ) {}

  private signAccess(user: Pick<User, 'id' | 'name'>) {
    const jti = randomUUID();
    const token = jwt.sign({ name: user.name, typ: 'access' }, this.opts.jwtSecret, {
      subject: user.id,
      jwtid: jti,
      algorithm: 'HS256',
      expiresIn: this.opts.accessTtl as jwt.SignOptions['expiresIn'],
    });
    const { exp } = jwt.decode(token) as jwt.JwtPayload;
    return { token, expiresAt: new Date((exp ?? 0) * 1000).toISOString() };
  }

  private async issueRefresh(userId: string, familyId: string, userAgent: string | null) {
    const token = randomBytes(48).toString('base64url');
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + this.opts.refreshTtlDays * 86_400_000);
    await this.data.tokens.insert({ id, userId, tokenHash: sha256(token), familyId, expiresAt, userAgent });
    return { id, token, expiresAt };
  }

  private async session(user: User, familyId: string, userAgent: string | null): Promise<AuthSession & { refreshId: string }> {
    const access = this.signAccess(user);
    const refresh = await this.issueRefresh(user.id, familyId, userAgent);
    return {
      user: toPublicUser(user),
      accessToken: access.token,
      accessExpiresAt: access.expiresAt,
      refreshToken: refresh.token,
      refreshExpiresAt: refresh.expiresAt.toISOString(),
      refreshId: refresh.id,
    };
  }

  private strip({ refreshId: _r, ...s }: AuthSession & { refreshId: string }): AuthSession {
    return s;
  }

  /** Verifies an access token, including the logout blacklist. */
  async verifyAccess(token: string): Promise<AuthUser> {
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, this.opts.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      throw unauthorized('Invalid or expired token');
    }
    if (!payload.sub || payload.typ !== 'access') throw unauthorized('Invalid token');
    if (payload.jti && (await this.blacklist.has(payload.jti))) throw unauthorized('Session has been signed out');
    return { id: payload.sub, name: String(payload.name ?? 'Student'), jti: payload.jti, exp: payload.exp };
  }

  async register(
    input: { name: string; email: string; password: string; hostelBlockId?: string | null; homeLat?: number | null; homeLng?: number | null },
    userAgent: string | null = null,
  ): Promise<AuthSession> {
    if (input.hostelBlockId && !(await this.data.catalog.getBlock(input.hostelBlockId))) throw notFound('Hostel block');
    const passwordHash = await bcrypt.hash(input.password, 10);
    let user: User;
    try {
      user = await this.data.users.create({
        id: randomUUID(),
        name: input.name.trim(),
        email: input.email.trim().toLowerCase(),
        passwordHash,
        hostelBlockId: input.hostelBlockId ?? null,
        homeLat: input.homeLat ?? null,
        homeLng: input.homeLng ?? null,
      });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
      throw err;
    }
    return this.strip(await this.session(user, randomUUID(), userAgent));
  }

  async login(email: string, password: string, userAgent: string | null = null): Promise<AuthSession> {
    const user = await this.data.users.findByEmail(email.trim());
    const ok = await bcrypt.compare(password, user?.passwordHash ?? this.dummyHash);
    if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong email or password');
    return this.strip(await this.session(user, randomUUID(), userAgent));
  }

  async refresh(refreshToken: string, userAgent: string | null = null): Promise<AuthSession> {
    const record = await this.data.tokens.findByHash(sha256(refreshToken));
    if (!record) throw unauthorized('Unknown refresh token');
    if (record.revokedAt) {
      // A rotated or logged-out token came back: treat as theft and kill the whole family.
      await this.data.tokens.revokeFamily(record.familyId, 'reuse_detected');
      throw new AppError(401, 'REFRESH_REUSED', 'This session was signed out. Please sign in again.');
    }
    if (record.expiresAt.getTime() <= Date.now()) {
      await this.data.tokens.revoke(record.id, 'expired');
      throw new AppError(401, 'REFRESH_EXPIRED', 'Session expired. Please sign in again.');
    }
    const user = await this.data.users.findById(record.userId);
    if (!user) throw unauthorized('Account no longer exists');
    const next = await this.session(user, record.familyId, userAgent);
    await this.data.tokens.revoke(record.id, 'rotated', next.refreshId);
    return this.strip(next);
  }

  /** Revokes the refresh token's family and blacklists the current access token. */
  async logout(access: AuthUser, refreshToken?: string | null): Promise<void> {
    if (access.jti && access.exp) {
      await this.blacklist.add(access.jti, access.exp - Math.floor(Date.now() / 1000));
    }
    if (refreshToken) {
      const record = await this.data.tokens.findByHash(sha256(refreshToken));
      if (record && record.userId === access.id) await this.data.tokens.revokeFamily(record.familyId, 'logout');
    }
  }

  async me(userId: string) {
    const user = await this.data.users.findById(userId);
    if (!user) throw unauthorized('Account no longer exists');
    return toPublicUser(user);
  }

  async updateLocation(userId: string, loc: { hostelBlockId?: string | null; homeLat?: number | null; homeLng?: number | null }) {
    if (loc.hostelBlockId && !(await this.data.catalog.getBlock(loc.hostelBlockId))) throw notFound('Hostel block');
    if ((loc.homeLat == null) !== (loc.homeLng == null) && (loc.homeLat !== undefined || loc.homeLng !== undefined)) {
      throw new AppError(400, 'BAD_LOCATION', 'Send both lat and lng, or neither');
    }
    await this.data.users.updateLocation(userId, loc);
    return this.me(userId);
  }
}
