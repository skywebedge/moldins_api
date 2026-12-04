"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.logAuditNonBlocking = logAuditNonBlocking;
const prisma_1 = __importDefault(require("../prisma"));
/**
 * Safely writes a non-blocking audit log record so transient audit errors
 * or Prisma Decimal serialization issues never abort completed mutations.
 */
async function logAuditNonBlocking(data) {
    try {
        await prisma_1.default.auditLog.create({
            data: {
                entityType: data.entityType,
                entityId: data.entityId,
                action: data.action,
                userId: data.userId || null,
                userPhone: data.userPhone || null,
                userRole: data.userRole || null,
                ...(data.previousValues !== undefined
                    ? { previousValues: JSON.parse(JSON.stringify(data.previousValues)) }
                    : {}),
                ...(data.newValues !== undefined
                    ? { newValues: JSON.parse(JSON.stringify(data.newValues)) }
                    : {}),
                ...(data.reason !== undefined ? { reason: data.reason } : {}),
            },
        });
    }
    catch (err) {
        console.error(`[AuditLog] Non-critical audit write failed for ${data.entityType}:`, err);
    }
}
