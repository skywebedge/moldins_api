import { Prisma, StockItemType, StockMovementType } from '@prisma/client';
import prisma from '../prisma';
import { syncProductStock } from '../routes/daily-production';
import { syncRawMaterialStock } from '../routes/material-entries';

function toDateKey(d: Date | string | null | undefined): string {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toISOString().slice(0, 10);
}

export function normalizeMovementQty(
  qty: number,
  movUnit: string | null | undefined,
  targetUnit: string | null | undefined,
  kgConversionFactor?: number | null
): number {
  const mU = (movUnit || '').trim().toUpperCase();
  const tU = (targetUnit || '').trim().toUpperCase();
  if (!mU || !tU || mU === tU) return qty;
  const cftToKg = kgConversionFactor && kgConversionFactor > 1 ? kgConversionFactor : 48;

  if (tU === 'CFT' && (mU === 'KG' || mU === 'KGS')) return qty / cftToKg;
  if (tU === 'CFT' && (mU === 'GRAM' || mU === 'G' || mU === 'GM')) return qty / 1000 / cftToKg;
  if (tU === 'CFT' && (mU === 'TONNE' || mU === 'TON')) return (qty * 1000) / cftToKg;

  if (tU === 'KG' && mU === 'CFT') return qty * cftToKg;
  if (tU === 'KG' && (mU === 'GRAM' || mU === 'G' || mU === 'GM')) return qty / 1000;
  if (tU === 'KG' && (mU === 'TONNE' || mU === 'TON')) return qty * 1000;

  if ((tU === 'GRAM' || tU === 'G') && mU === 'KG') return qty * 1000;
  if (tU === 'TONNE' && mU === 'KG') return qty / 1000;

  return qty;
}

/**
 * Computes synced stock from StockMovement ledger.
 * If an OPENING_STOCK entry exists, only movements on or after that opening date are added to it.
 */
export async function computeSyncedStock(
  tx: Prisma.TransactionClient,
  itemType: StockItemType,
  itemId: string
): Promise<Prisma.Decimal> {
  const movements = await tx.stockMovement.findMany({
    where: { itemType, itemId, deletedAt: null },
    select: {
      quantity: true,
      unit: true,
      referenceType: true,
      referenceId: true,
      createdAt: true,
    },
  });

  let targetUnit = 'KG';
  let kgFactor = 48;
  if (itemType === StockItemType.RAW_MATERIAL) {
    const rm = await tx.rawMaterial.findUnique({
      where: { id: itemId },
      select: { unit: true, kgConversionFactor: true },
    });
    if (rm?.unit) targetUnit = rm.unit;
    if (rm?.kgConversionFactor && Number(rm.kgConversionFactor) > 1) {
      kgFactor = Number(rm.kgConversionFactor);
    }
  } else {
    const prod = await tx.product.findUnique({
      where: { id: itemId },
      select: { unit: true },
    });
    if (prod?.unit) targetUnit = prod.unit;
  }

  const openingMov = movements.find((m) => m.referenceType === 'OPENING_STOCK');
  if (!openingMov) {
    const total = movements.reduce(
      (sum, m) => sum + normalizeMovementQty(Number(m.quantity) || 0, m.unit, targetUnit, kgFactor),
      0
    );
    return new Prisma.Decimal(Math.round((total + Number.EPSILON) * 100) / 100);
  }

  const openingDateKey = toDateKey(openingMov.createdAt);
  const prodIds = movements.filter((m) => (m.referenceType === 'PRODUCTION' || m.referenceType === 'DAILY_PRODUCTION') && m.referenceId).map((m) => m.referenceId!);
  const challanIds = movements.filter((m) => m.referenceType === 'DELIVERY_CHALLAN' && m.referenceId).map((m) => m.referenceId!);
  const entryIds = movements.filter((m) => m.referenceType === 'MATERIAL_ENTRY' && m.referenceId).map((m) => m.referenceId!);
  const breakageIds = movements.filter((m) => m.referenceType === 'MOULD_BREAKAGE' && m.referenceId).map((m) => m.referenceId!);

  const [prods, challans, entries, breakages] = await Promise.all([
    prodIds.length ? tx.dailyProduction.findMany({ where: { id: { in: prodIds } }, select: { id: true, productionDate: true } }) : [],
    challanIds.length ? tx.deliveryChallan.findMany({ where: { id: { in: challanIds } }, select: { id: true, date: true } }) : [],
    entryIds.length ? tx.materialEntry.findMany({ where: { id: { in: entryIds } }, select: { id: true, entryDate: true } }) : [],
    breakageIds.length ? tx.mouldBreakage.findMany({ where: { id: { in: breakageIds } }, select: { id: true, breakageDate: true } }) : [],
  ]);

  const refDateMap = new Map<string, string>();
  prods.forEach((p) => {
    const dk = toDateKey(p.productionDate);
    refDateMap.set(`PRODUCTION:${p.id}`, dk);
    refDateMap.set(`DAILY_PRODUCTION:${p.id}`, dk);
  });
  challans.forEach((c) => refDateMap.set(`DELIVERY_CHALLAN:${c.id}`, toDateKey(c.date)));
  entries.forEach((e) => refDateMap.set(`MATERIAL_ENTRY:${e.id}`, toDateKey(e.entryDate)));
  breakages.forEach((b) => refDateMap.set(`MOULD_BREAKAGE:${b.id}`, toDateKey(b.breakageDate)));

  const isDefaultEpochOpening = !openingDateKey || openingDateKey <= '2000-01-02';
  let total = 0;
  for (const m of movements) {
    const qty = normalizeMovementQty(Number(m.quantity) || 0, m.unit, targetUnit, kgFactor);
    if (m.referenceType === 'OPENING_STOCK') {
      total += qty;
      continue;
    }
    const refKey = m.referenceType && m.referenceId ? `${m.referenceType}:${m.referenceId}` : '';
    const movDate = (refKey && refDateMap.get(refKey)) || toDateKey(m.createdAt);
    const createdAfterOpening = m.createdAt && openingMov.createdAt ? m.createdAt >= openingMov.createdAt : true;
    if (isDefaultEpochOpening || createdAfterOpening || !movDate || movDate >= openingDateKey) {
      total += qty;
    }
  }

  return new Prisma.Decimal(Math.round((total + Number.EPSILON) * 100) / 100);
}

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
    openingDate?: Date | string;
  }
): Promise<number> {
  const { itemType, itemId, openingQty, unit, createdBy, notes, openingDate } = params;
  const cleanQty = Math.round((openingQty + Number.EPSILON) * 100) / 100;
  const resolvedDate = openingDate
    ? new Date(openingDate)
    : new Date('2000-01-01T00:00:00.000Z');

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
        createdAt: resolvedDate,
      },
    });
  }

  const updated =
    itemType === StockItemType.FINISHED_PRODUCT
      ? await syncProductStock(tx, itemId)
      : await syncRawMaterialStock(tx, itemId);

  return Number(updated);
}
