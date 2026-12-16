import { Body, Controller, Get, HttpCode, Inject, Ip, Post } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { AppError } from '../../common/app-error.js';
import { CurrentUser, Public, ROLE_PERMISSIONS, signToken, type AuthUser } from '../../common/auth.js';
import type { Db } from '../../common/db-helpers.js';
import { RateLimiter } from '../../common/rate-limit.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { parse } from '../../common/validation.js';
import type { AppConfig } from '../../config.js';

const RegisterBody = z.object({
  name: z.string().trim().min(2, 'Enter your name.').max(80).regex(/^\p{L}[\p{L}\p{M} .'-]*$/u, 'Use letters only in your name.'),
  email: z.string().trim().toLowerCase().max(200).pipe(z.email('Enter a valid email address.')),
  password: z
    .string()
    .min(8, 'Use at least 8 characters.')
    .max(200)
    .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Use at least one letter and one number.'),
  phone: z.string().trim().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number.').optional(),
});
// Generous on purpose: behind a shared proxy or office network many real customers share one address.
const MAX_SIGN_UPS_PER_HOUR = 20;

const LoginBody = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) });

// Per-IP limit on FAILED sign-in attempts (10 per minute). Successful sign-ins don't count,
// so staff switching accounts are never locked out. Counters live in Postgres (RateLimiter),
// so the limit survives a restart and holds across several API instances.
const MAX_FAILED_SIGN_INS = 10;
const WINDOW_SECONDS = 60;

/** Dev sign-in for the MVP (real SSO/OIDC replaces this later; review doc §16). */
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    private readonly limiter: RateLimiter,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() raw: unknown, @Ip() ip: string) {
    const who = `login:${ip ?? 'unknown'}`;
    await this.limiter.assertAllowed(who, MAX_FAILED_SIGN_INS, 'Too many failed sign-in attempts. Wait a minute and try again.');
    const body = parse(LoginBody, raw);
    const user = await this.db.selectFrom('users').selectAll().where('email', '=', body.email).executeTakeFirst();
    // Same message and similar timing whether the email exists or not.
    const ok = await bcrypt.compare(body.password, user?.password_hash ?? '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
    if (!user || !ok) {
      await this.limiter.hit(who, WINDOW_SECONDS);
      throw new AppError('UNAUTHENTICATED', 'Email or password is incorrect.');
    }
    const authUser: AuthUser = { id: user.id, role: user.role, email: user.email, name: user.name };
    return { token: await signToken(authUser, this.cfg.JWT_SECRET), user: { ...authUser, permissions: ROLE_PERMISSIONS[user.role] } };
  }

  /** Customer sign-up. Staff accounts are never created here. */
  @Public()
  @Post('register')
  async register(@Body() raw: unknown, @Ip() ip: string) {
    const who = `register:${ip ?? 'unknown'}`;
    await this.limiter.assertAllowed(who, MAX_SIGN_UPS_PER_HOUR, 'Too many accounts created from here. Try again in an hour.');
    const body = parse(RegisterBody, raw);
    const taken = () => new AppError('VALIDATION_FAILED', 'Some fields are missing or invalid.', { fields: { email: 'An account with this email already exists. Sign in instead.' } });
    if (await this.db.selectFrom('users').select('id').where('email', '=', body.email).executeTakeFirst()) throw taken();
    await this.limiter.hit(who, 3600);
    let user;
    try {
      user = await this.db
        .insertInto('users')
        .values({ email: body.email, name: body.name, phone: body.phone ?? null, role: 'CUSTOMER', password_hash: await bcrypt.hash(body.password, 10) })
        .returning(['id', 'role', 'email', 'name'])
        .executeTakeFirstOrThrow();
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw taken(); // two sign-ups with the same email at once
      throw err;
    }
    const authUser: AuthUser = { id: user.id, role: user.role, email: user.email, name: user.name };
    return { token: await signToken(authUser, this.cfg.JWT_SECRET), user: { ...authUser, permissions: ROLE_PERMISSIONS[user.role] } };
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return { ...user, permissions: ROLE_PERMISSIONS[user.role] };
  }
}
