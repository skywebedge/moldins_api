import { Prisma, StockItemType, StockMovementType } from '@prisma/client';
import prisma from '../prisma';
import { syncProductStock } from '../routes/daily-production';
import { syncRawMaterialStock } from '../routes/material-entries';

/**
 * Returns the current OPENING_STOCK ledger sum for a finished product or raw material.
 */
export async function getOpeningStockBalance(itemType: StockItemType, itemId: string): Promise<number> {
  const res = await prisma.stockMovement.aggregate({
    where: {
      itemType,
      itemId,
      referenceType: 'OPENING_STOCK',
      deletedAt: null,
    },
    _sum: { quantity: true },
  });
  return Number(res._sum.quantity || 0);
}

/**
 * Replaces the OPENING_STOCK ledger entry for an item inside a transaction and re-syncs currentStock.
 */
export async function setOpeningStockMovement(
  tx: Prisma.TransactionClient,
  params: {
    itemType: StockItemType;
    itemId: string;
    openingQty: number;
    unit: string;
    createdBy?: string | null;
    notes?: string;
  }
): Promise<number> {
  const { itemType, itemId, openingQty, unit, createdBy, notes } = params;
  const cleanQty = Math.round((openingQty + Number.EPSILON) * 100) / 100;

  await tx.stockMovement.deleteMany({
    where: {
      itemType,
      itemId,
      referenceType: 'OPENING_STOCK',
      referenceId: itemId,
    },
  });

  if (cleanQty !== 0) {
    await tx.stockMovement.create({
      data: {
        itemType,
        itemId,
        movementType: StockMovementType.ADJUSTMENT,
        quantity: new Prisma.Decimal(cleanQty),
        unit,
        referenceType: 'OPENING_STOCK',
        referenceId: itemId,
        notes: notes || `Initial opening stock (${cleanQty} ${unit})`,
        createdBy: createdBy || 'Factory Manager',
        createdAt: new Date('2000-01-01T00:00:00.000Z'),
      },
    });
  }

  const updated =
    itemType === StockItemType.FINISHED_PRODUCT
      ? await syncProductStock(tx, itemId)
      : await syncRawMaterialStock(tx, itemId);

  return Number(updated);
}
