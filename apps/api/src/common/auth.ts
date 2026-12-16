import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { jwtVerify, SignJWT } from 'jose';
import type { Request } from 'express';
import { AppError } from './app-error.js';
import { CONFIG } from './tokens.js';
import type { AppConfig } from '../config.js';

export type Role = 'CUSTOMER' | 'SUPPORT' | 'WAREHOUSE' | 'LOGISTICS' | 'FINANCE' | 'ADMIN';

/** Fine-grained permissions (review doc §9). Code checks permissions, never role names. */
export type Permission =
  | 'me'
  | 'orders.read.any'
  | 'returns.read.any'
  | 'returns.review'
  | 'returns.receive'
  | 'returns.inspect'
  | 'pickups.manage'
  | 'refunds.read'
  | 'refunds.manage'
  | 'audit.read'
  | 'policy.manage'
  | 'catalog.manage'
  | 'simulator.use';

const STAFF_READ: Permission[] = ['orders.read.any', 'returns.read.any'];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  CUSTOMER: ['me'],
  SUPPORT: [...STAFF_READ, 'returns.review', 'refunds.read', 'simulator.use'],
  WAREHOUSE: [...STAFF_READ, 'returns.receive', 'returns.inspect'],
  LOGISTICS: [...STAFF_READ, 'pickups.manage', 'simulator.use'],
  FINANCE: [...STAFF_READ, 'refunds.read', 'refunds.manage'],
  ADMIN: [
    ...STAFF_READ,
    'returns.review',
    'returns.receive',
    'returns.inspect',
    'pickups.manage',
    'refunds.read',
    'refunds.manage',
    'audit.read',
    'policy.manage',
    'catalog.manage',
    'simulator.use',
  ],
};

export interface AuthUser {
  id: string;
  role: Role;
  email: string;
  name: string;
}

export const IS_PUBLIC = 'isPublic';
export const PERMISSIONS = 'permissions';
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Route needs ALL listed permissions. */
export const Requires = (...perms: Permission[]) => SetMetadata(PERMISSIONS, perms);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest<Request & { user: AuthUser }>().user;
});

export const CorrelationId = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  return String(ctx.switchToHttp().getRequest<Request>().headers['x-correlation-id'] ?? '');
});

const TOKEN_TTL = '8h';

export async function signToken(user: AuthUser, secret: string): Promise<string> {
  return new SignJWT({ role: user.role, email: user.email, name: user.name })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setIssuer('otr-api')
    .setExpirationTime(TOKEN_TTL)
    .sign(new TextEncoder().encode(secret));
}

/** Global guard: every route needs a valid token unless marked @Public(); then checks @Requires(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new AppError('UNAUTHENTICATED', 'Please sign in.');
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(this.cfg.JWT_SECRET), {
        issuer: 'otr-api',
        algorithms: ['HS256'],
      });
      req.user = {
        id: String(payload.sub),
        role: payload.role as Role,
        email: String(payload.email),
        name: String(payload.name),
      };
    } catch {
      throw new AppError('UNAUTHENTICATED', 'Your session has expired. Please sign in again.');
    }

    const needed = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS, targets) ?? [];
    const granted = ROLE_PERMISSIONS[req.user.role] ?? [];
    if (!needed.every((p) => granted.includes(p))) {
      throw new AppError('FORBIDDEN', 'You do not have permission to do this.');
    }
    return true;
  }
}

export function hasPermission(user: AuthUser, p: Permission): boolean {
  return ROLE_PERMISSIONS[user.role]?.includes(p) ?? false;
}
