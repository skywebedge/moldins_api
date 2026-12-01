import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import prisma from '../prisma';
import { ROLE_PERMISSIONS, RolePermissions } from '../config/permissions';

export interface AuthUser {
  id: string;
  phone: string;
  name: string;
  email: string | null;
  role: UserRole;
  assignedSiteIds: string[];
  permissions: RolePermissions;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const JWT_SECRET = process.env.JWT_SECRET || 'moldins_default_jwt_secret_change_in_production';

// In-memory cache for user validation (60-second TTL)
// Avoids hammering MySQL on every single API request while maintaining security
interface CachedUser {
  user: AuthUser;
  expiresAt: number;
}
const userAuthCache = new Map<string, CachedUser>();
const AUTH_CACHE_TTL_MS = 60 * 1000; // 60 seconds

export function invalidateUserAuthCache(userId?: string) {
  if (userId) {
    userAuthCache.delete(userId);
  } else {
    userAuthCache.clear();
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    // 1. Get token from httpOnly cookie or Authorization header
    let token = req.cookies?.auth_token;
    if (!token && req.headers.authorization?.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Please sign in.',
        code: 'UNAUTHORIZED',
      });
    }

    // 2. Verify token cryptographically
    const decoded = jwt.verify(token, JWT_SECRET) as {
      userId: string;
      phone: string;
      role: UserRole;
      name?: string;
      email?: string;
      assignedSiteIds?: string[];
    };

    // 3. Fast Path: Check in-memory user cache first (0ms, no DB query)
    const cached = userAuthCache.get(decoded.userId);
    const now = Date.now();

    if (cached && cached.expiresAt > now) {
      req.user = cached.user;
      return next();
    }

    // 4. Cache Miss: Verify user exists and is active in DB (only once every 60s per user)
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        phone: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        assignedSiteIds: true,
        deletedAt: true,
      },
    });

    if (!user || user.deletedAt !== null || !user.isActive) {
      userAuthCache.delete(decoded.userId);
      return res.status(401).json({
        success: false,
        message: 'Account inactive.',
        code: 'ACCOUNT_INACTIVE',
      });
    }

    const assignedSites: string[] = Array.isArray(user.assignedSiteIds)
      ? (user.assignedSiteIds as string[])
      : [];

    const authUser: AuthUser = {
      id: user.id,
      phone: user.phone,
      name: user.name,
      email: user.email,
      role: user.role,
      assignedSiteIds: assignedSites,
      permissions: ROLE_PERMISSIONS[user.role],
    };

    // Cache the verified user in memory
    userAuthCache.set(user.id, {
      user: authUser,
      expiresAt: now + AUTH_CACHE_TTL_MS,
    });

    req.user = authUser;
    next();
  } catch (error: any) {
    return res.status(401).json({
      success: false,
      message: 'Session expired. Please sign in.',
      code: 'TOKEN_INVALID',
    });
  }
}

export function requireRole(...roles: (UserRole | UserRole[])[]) {
  const flatRoles = roles.flat();
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Please sign in.',
      });
    }

    if (!flatRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Access denied.',
        code: 'FORBIDDEN',
      });
    }

    next();
  };
}

export function requirePermission(permissionKey: keyof RolePermissions) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Please sign in.',
      });
    }

    if (!req.user.permissions[permissionKey]) {
      return res.status(403).json({
        success: false,
        message: 'Permission denied.',
        code: 'FORBIDDEN',
      });
    }

    next();
  };
}
