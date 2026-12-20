import type { Request, Response } from 'express';
import type { z } from 'zod';
import { authUser } from '../middleware/auth';
import type { AuthService } from '../services/authService';
import type { LoginSchema, LogoutSchema, RefreshSchema, RegisterSchema, UpdateMeSchema } from './schemas';

const ua = (req: Request) => (req.headers['user-agent'] ?? '').slice(0, 250) || null;

export function authController(auth: AuthService) {
  return {
    async register(req: Request, res: Response) {
      res.status(201).json(await auth.register(req.body as z.infer<typeof RegisterSchema>, ua(req)));
    },
    async login(req: Request, res: Response) {
      const { email, password } = req.body as z.infer<typeof LoginSchema>;
      res.json(await auth.login(email, password, ua(req)));
    },
    async refresh(req: Request, res: Response) {
      const { refreshToken } = req.body as z.infer<typeof RefreshSchema>;
      res.json(await auth.refresh(refreshToken, ua(req)));
    },
    async logout(req: Request, res: Response) {
      const { refreshToken } = req.body as z.infer<typeof LogoutSchema>;
      await auth.logout(authUser(req), refreshToken);
      res.status(204).end();
    },
    async me(req: Request, res: Response) {
      res.json({ user: await auth.me(authUser(req).id) });
    },
    async updateMe(req: Request, res: Response) {
      res.json({ user: await auth.updateLocation(authUser(req).id, req.body as z.infer<typeof UpdateMeSchema>) });
    },
  };
}
