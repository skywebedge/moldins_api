"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.invalidateUserAuthCache = invalidateUserAuthCache;
exports.requireAuth = requireAuth;
exports.requireRole = requireRole;
exports.requirePermission = requirePermission;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const prisma_1 = __importDefault(require("../prisma"));
const permissions_1 = require("../config/permissions");
const JWT_SECRET = process.env.JWT_SECRET || 'moldins_default_jwt_secret_change_in_production';
const userAuthCache = new Map();
const AUTH_CACHE_TTL_MS = 60 * 1000; // 60 seconds
function invalidateUserAuthCache(userId) {
    if (userId) {
        userAuthCache.delete(userId);
    }
    else {
        userAuthCache.clear();
    }
}
async function requireAuth(req, res, next) {
    try {
        // 1. Get token from httpOnly cookie or Authorization header
        let token = req.cookies?.auth_token;
        if (!token && req.headers.authorization?.startsWith('Bearer ')) {
            token = req.headers.authorization.split(' ')[1];
        }
        if (!token) {
            return res.status(401).json({
                success: false,
                message: 'Kripya login karein (Please login to continue)',
                code: 'UNAUTHORIZED',
            });
        }
        // 2. Verify token cryptographically
        const decoded = jsonwebtoken_1.default.verify(token, JWT_SECRET);
        // 3. Fast Path: Check in-memory user cache first (0ms, no DB query)
        const cached = userAuthCache.get(decoded.userId);
        const now = Date.now();
        if (cached && cached.expiresAt > now) {
            req.user = cached.user;
            return next();
        }
        // 4. Cache Miss: Verify user exists and is active in DB (only once every 60s per user)
        const user = await prisma_1.default.user.findUnique({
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
                message: 'User account inactive hai ya band kar diya gaya hai (Account inactive)',
                code: 'ACCOUNT_INACTIVE',
            });
        }
        const assignedSites = Array.isArray(user.assignedSiteIds)
            ? user.assignedSiteIds
            : [];
        const authUser = {
            id: user.id,
            phone: user.phone,
            name: user.name,
            email: user.email,
            role: user.role,
            assignedSiteIds: assignedSites,
            permissions: permissions_1.ROLE_PERMISSIONS[user.role],
        };
        // Cache the verified user in memory
        userAuthCache.set(user.id, {
            user: authUser,
            expiresAt: now + AUTH_CACHE_TTL_MS,
        });
        req.user = authUser;
        next();
    }
    catch (error) {
        return res.status(401).json({
            success: false,
            message: 'Session expire ho gaya hai, kripya fir se login karein (Session expired)',
            code: 'TOKEN_INVALID',
        });
    }
}
function requireRole(...roles) {
    const flatRoles = roles.flat();
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: 'Kripya login karein (Please login)',
            });
        }
        if (!flatRoles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                message: 'Aapke paas is page ya kaam ki anumati nahi hai (Access Denied)',
                code: 'FORBIDDEN',
            });
        }
        next();
    };
}
function requirePermission(permissionKey) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                message: 'Kripya login karein (Please login)',
            });
        }
        if (!req.user.permissions[permissionKey]) {
            return res.status(403).json({
                success: false,
                message: 'Aapke paas is action ki anumati nahi hai (Permission Denied)',
                code: 'FORBIDDEN',
            });
        }
        next();
    };
}
