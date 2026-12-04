import prisma from '../prisma';

/**
 * Safely writes a non-blocking audit log record so transient audit errors
 * or Prisma Decimal serialization issues never abort completed mutations.
 */
export async function logAuditNonBlocking(data: {
  entityType: string;
  entityId: string;
  action: any;
  userId?: string | null;
  userPhone?: string | null;
  userRole?: string | null;
  previousValues?: any;
  newValues?: any;
  reason?: string;
}): Promise<void> {
  try {
    await prisma.auditLog.create({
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
  } catch (err) {
    console.error(`[AuditLog] Non-critical audit write failed for ${data.entityType}:`, err);
  }
}
