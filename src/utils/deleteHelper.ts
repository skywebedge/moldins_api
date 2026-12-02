import { Prisma } from '@prisma/client';

export function isForeignKeyError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003';
}

export function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Generates a unique archived value <= 191 chars when a soft-delete fallback
 * is needed because foreign keys prevent physical deletion.
 */
export function archiveUniqueValue(value: string, id: string): string {
  return `${value.slice(0, 140)}__deleted_${id}`;
}

/**
 * Computes the next sequential code like `QT-2026-0004` or `PO-105` from
 * existing values so deleting an earlier record never causes collisions.
 */
export function nextSequentialNumber(
  prefix: string,
  existingValues: string[],
  padLength = 4,
  minStart = 0
): string {
  let maxNum = minStart;
  for (const val of existingValues) {
    if (!val.startsWith(prefix)) continue;
    const suffix = val.slice(prefix.length);
    const parsed = Number.parseInt(suffix, 10);
    if (Number.isFinite(parsed) && String(parsed) === suffix.replace(/^0+(?=\d)/, '') && parsed > maxNum) {
      maxNum = parsed;
    } else if (Number.isFinite(parsed) && /^\d+$/.test(suffix) && parsed > maxNum) {
      maxNum = parsed;
    }
  }
  const next = maxNum + 1;
  return `${prefix}${padLength > 0 ? String(next).padStart(padLength, '0') : String(next)}`;
}
