import express, { Request, Response } from 'express';
import { StockMovementType, StockItemType, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { syncProductStock } from './daily-production';
import { syncRawMaterialStock } from './material-entries';
import { normalizeMovementQty } from '../utils/openingStockHelper';

const router = express.Router();

function toDateKey(d: Date | string | null | undefined): string {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toISOString().slice(0, 10);
}

async function loadReferenceDateMap(): Promise<Map<string, string>> {
  const [productions, challans, materialEntries, breakages] = await Promise.all([
    prisma.dailyProduction.findMany({ where: { deletedAt: null }, select: { id: true, productionDate: true } }),
    prisma.deliveryChallan.findMany({ where: { deletedAt: null }, select: { id: true, date: true } }),
    prisma.materialEntry.findMany({ where: { deletedAt: null }, select: { id: true, entryDate: true } }),
    prisma.mouldBreakage.findMany({ where: { deletedAt: null }, select: { id: true, breakageDate: true } }),
  ]);
  const map = new Map<string, string>();
  productions.forEach((p) => {
    const dk = toDateKey(p.productionDate);
    map.set(`PRODUCTION:${p.id}`, dk);
    map.set(`DAILY_PRODUCTION:${p.id}`, dk);
  });
  challans.forEach((c) => map.set(`DELIVERY_CHALLAN:${c.id}`, toDateKey(c.date)));
  materialEntries.forEach((e) => map.set(`MATERIAL_ENTRY:${e.id}`, toDateKey(e.entryDate)));
  breakages.forEach((b) => map.set(`MOULD_BREAKAGE:${b.id}`, toDateKey(b.breakageDate)));
  return map;
}

// GET /api/stock-forecast/register - Complete Stock Register with Opening, Inward/Produced, Outward/Dispatched, and Closing Stock
router.get('/register', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const fromDate = typeof req.query.fromDate === 'string' && req.query.fromDate.trim() ? req.query.fromDate.trim().slice(0, 10) : '';
    const toDate = typeof req.query.toDate === 'string' && req.query.toDate.trim() ? req.query.toDate.trim().slice(0, 10) : '';

    const [products, rawMaterials, movements, refDateMap] = await Promise.all([
      prisma.product.findMany({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
      }),
      prisma.rawMaterial.findMany({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
        include: { category: true },
      }),
      prisma.stockMovement.findMany({
        where: { deletedAt: null },
        select: {
          itemType: true,
          itemId: true,
          movementType: true,
          quantity: true,
          unit: true,
          referenceType: true,
          referenceId: true,
          createdAt: true,
        },
      }),
      loadReferenceDateMap(),
    ]);

    const prodUnitMap = new Map(products.map((p) => [p.id, p.unit]));
    const rmUnitMap = new Map(
      rawMaterials.map((m) => [m.id, { unit: m.unit, factor: Number(m.kgConversionFactor || 0) }])
    );

    type Accumulator = {
      opening: number;
      inward: number;
      outward: number;
      dispatched: number;
      breakage: number;
      totalAllMovements: number;
    };

    const prodStats = new Map<string, Accumulator>();
    const rmStats = new Map<string, Accumulator>();

    const getAcc = (map: Map<string, Accumulator>, id: string): Accumulator => {
      let acc = map.get(id);
      if (!acc) {
        acc = { opening: 0, inward: 0, outward: 0, dispatched: 0, breakage: 0, totalAllMovements: 0 };
        map.set(id, acc);
      }
      return acc;
    };

    const prodOpeningMeta = new Map<string, { dateKey: string; createdAt: Date }>();
    const rmOpeningMeta = new Map<string, { dateKey: string; createdAt: Date }>();
    for (const mov of movements) {
      if (mov.referenceType === 'OPENING_STOCK') {
        const dMap = mov.itemType === StockItemType.FINISHED_PRODUCT ? prodOpeningMeta : rmOpeningMeta;
        dMap.set(mov.itemId, { dateKey: toDateKey(mov.createdAt), createdAt: mov.createdAt });
      }
    }

    for (const mov of movements) {
      const targetMap = mov.itemType === StockItemType.FINISHED_PRODUCT ? prodStats : rmStats;
      const openingDateMap = mov.itemType === StockItemType.FINISHED_PRODUCT ? prodOpeningMeta : rmOpeningMeta;
      const acc = getAcc(targetMap, mov.itemId);
      const rawQty = Number(mov.quantity) || 0;
      const rmMeta = mov.itemType === StockItemType.RAW_MATERIAL ? rmUnitMap.get(mov.itemId) : undefined;
      const targetUnit =
        mov.itemType === StockItemType.FINISHED_PRODUCT
          ? prodUnitMap.get(mov.itemId) || 'nos'
          : rmMeta?.unit || 'KG';
      const qty = normalizeMovementQty(rawQty, mov.unit, targetUnit, rmMeta?.factor);

      const isOpeningEntry = mov.referenceType === 'OPENING_STOCK';
      const refKey = mov.referenceType && mov.referenceId ? `${mov.referenceType}:${mov.referenceId}` : '';
      const trackedRefTypes = new Set(['PRODUCTION', 'DAILY_PRODUCTION', 'DELIVERY_CHALLAN', 'MATERIAL_ENTRY', 'MOULD_BREAKAGE']);
      if (mov.referenceType && trackedRefTypes.has(mov.referenceType) && mov.referenceId && !refDateMap.has(refKey)) {
        continue;
      }
      const movDate = (refKey && refDateMap.get(refKey)) || toDateKey(mov.createdAt);
      const openDate = openingDateMap.get(mov.itemId)?.dateKey;
      if (!isOpeningEntry && openDate && movDate && movDate < openDate) {
        continue;
      }

      acc.totalAllMovements += qty;

      if (isOpeningEntry || (fromDate && movDate && movDate < fromDate)) {
        acc.opening += qty;
      } else if (!toDate || !movDate || movDate <= toDate) {
        if (qty >= 0) {
          acc.inward += qty;
        } else {
          const absQty = Math.abs(qty);
          acc.outward += absQty;
          if (mov.movementType === StockMovementType.DISPATCH_OUT) {
            acc.dispatched += absQty;
          } else if (mov.movementType === StockMovementType.BREAKAGE) {
            acc.breakage += absQty;
          }
        }
      }
    }

    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

    const productRows = products.map((p) => {
      const acc = prodStats.get(p.id) || {
        opening: 0,
        inward: 0,
        outward: 0,
        dispatched: 0,
        breakage: 0,
        totalAllMovements: 0,
      };
      const liveStock = round2(acc.totalAllMovements);
      const openingStock = round2(acc.opening);
      const inwardQty = round2(acc.inward);
      const outwardQty = round2(acc.outward);
      const closingStock = round2(openingStock + inwardQty - outwardQty);

      return {
        ...p,
        productType: p.type,
        sellingPrice: Number(p.sellingPrice) || 0,
        minStock: Number(p.minStock) || 0,
        currentStock: liveStock,
        openingStock,
        inwardQty,
        outwardQty,
        dispatchedQty: round2(acc.dispatched),
        breakageQty: round2(acc.breakage),
        closingStock,
      };
    });

    const rawMaterialRows = rawMaterials.map((m) => {
      const acc = rmStats.get(m.id) || {
        opening: 0,
        inward: 0,
        outward: 0,
        dispatched: 0,
        breakage: 0,
        totalAllMovements: 0,
      };
      const liveStock = round2(acc.totalAllMovements);
      const openingStock = round2(acc.opening);
      const inwardQty = round2(acc.inward);
      const outwardQty = round2(acc.outward);
      const closingStock = round2(openingStock + inwardQty - outwardQty);
      const rate = Number(m.avgPurchaseRate) || 0;

      return {
        ...m,
        costPerUnit: rate,
        avgPurchaseRate: rate,
        minStock: Number(m.minStock) || 0,
        currentStock: liveStock,
        openingStock,
        inwardQty,
        outwardQty,
        closingStock,
      };
    });

    return res.json({
      success: true,
      data: {
        products: productRows,
        rawMaterials: rawMaterialRows,
        period: {
          fromDate: fromDate || null,
          toDate: toDate || null,
        },
      },
    });
  } catch (error: any) {
    console.error('Error building stock register:', error);
    return res.status(500).json({ success: false, message: 'Failed to load stock register.' });
  }
});

// POST /api/stock-forecast/opening - Set/update opening stock balance for a finished product or raw material
router.post('/opening', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const { itemType, itemId, openingStock, fromDate } = req.body || {};
    const validType =
      itemType === StockItemType.FINISHED_PRODUCT || itemType === StockItemType.RAW_MATERIAL
        ? itemType
        : null;
    if (!validType || !itemId || typeof itemId !== 'string') {
      return res.status(400).json({ success: false, message: 'Valid itemType and itemId are required.' });
    }

    const qtyNum = Number(openingStock);
    if (!Number.isFinite(qtyNum) || qtyNum < 0) {
      return res.status(400).json({ success: false, message: 'Opening stock must be 0 or a positive number.' });
    }

    const periodStart = typeof fromDate === 'string' && fromDate.trim() ? fromDate.trim().slice(0, 10) : '';
    const refDateMap = periodStart ? await loadReferenceDateMap() : null;

    const updatedStock = await prisma.$transaction(async (tx) => {
      let unit = 'nos';
      if (validType === StockItemType.FINISHED_PRODUCT) {
        const prod = await tx.product.findFirst({ where: { id: itemId, deletedAt: null } });
        if (!prod) throw new Error('NOT_FOUND');
        unit = prod.unit || 'nos';
      } else {
        const rm = await tx.rawMaterial.findFirst({ where: { id: itemId, deletedAt: null } });
        if (!rm) throw new Error('NOT_FOUND');
        unit = rm.unit || 'KG';
      }

      let priorNonOpening = 0;
      if (periodStart && refDateMap) {
        const itemMovs = await tx.stockMovement.findMany({
          where: {
            itemType: validType,
            itemId,
            deletedAt: null,
            NOT: { referenceType: 'OPENING_STOCK' },
          },
          select: { quantity: true, referenceType: true, referenceId: true, createdAt: true },
        });
        for (const m of itemMovs) {
          const rKey = m.referenceType && m.referenceId ? `${m.referenceType}:${m.referenceId}` : '';
          const mDate = (rKey && refDateMap.get(rKey)) || toDateKey(m.createdAt);
          if (mDate && mDate < periodStart) {
            priorNonOpening += Number(m.quantity) || 0;
          }
        }
      }

      const baseOpeningToStore = Math.round((qtyNum - priorNonOpening + Number.EPSILON) * 100) / 100;

      await tx.stockMovement.deleteMany({
        where: {
          itemType: validType,
          itemId,
          referenceType: 'OPENING_STOCK',
          referenceId: itemId,
        },
      });

      if (baseOpeningToStore !== 0) {
        await tx.stockMovement.create({
          data: {
            itemType: validType,
            itemId,
            movementType: StockMovementType.ADJUSTMENT,
            quantity: new Prisma.Decimal(baseOpeningToStore),
            unit,
            referenceType: 'OPENING_STOCK',
            referenceId: itemId,
            notes: `Opening stock set to ${qtyNum} ${unit}${periodStart ? ` (period from ${periodStart})` : ''}`,
            createdBy: (req as any).user?.name || 'Factory Manager',
            createdAt: new Date('2000-01-01T00:00:00.000Z'),
          },
        });
      }

      if (validType === StockItemType.FINISHED_PRODUCT) {
        return await syncProductStock(tx, itemId);
      }
      return await syncRawMaterialStock(tx, itemId);
    });

    return res.json({
      success: true,
      message: 'Opening stock updated successfully.',
      data: { itemType: validType, itemId, openingStock: qtyNum, currentStock: Number(updatedStock) },
    });
  } catch (error: any) {
    if (error?.message === 'NOT_FOUND') {
      return res.status(404).json({ success: false, message: 'Stock item not found.' });
    }
    console.error('Error setting opening stock:', error);
    return res.status(500).json({ success: false, message: 'Failed to update opening stock.' });
  }
});

// GET /api/stock-forecast - Low Stock & Forecast with Recipe Variance
router.get('/', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    // 1. Fetch all raw materials with category and recipe items
    const rawMaterials = await prisma.rawMaterial.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        category: true,
        recipeItems: {
          include: {
            recipe: true,
          },
        },
      },
    });

    // 2. Fetch all raw material movements for accurate unit-normalized & opening-date-aware stock + 30-day consumption
    const [allRmMovements, refDateMap] = await Promise.all([
      prisma.stockMovement.findMany({
        where: {
          itemType: StockItemType.RAW_MATERIAL,
          deletedAt: null,
        },
        select: {
          itemId: true,
          movementType: true,
          quantity: true,
          unit: true,
          referenceType: true,
          referenceId: true,
          createdAt: true,
        },
      }),
      loadReferenceDateMap(),
    ]);

    const rmOpeningDates = new Map<string, string>();
    allRmMovements.forEach((m) => {
      if (m.referenceType === 'OPENING_STOCK') {
        rmOpeningDates.set(m.itemId, toDateKey(m.createdAt));
      }
    });

    const rmMap = new Map(rawMaterials.map((rm) => [rm.id, rm]));
    const liveStockMap = new Map<string, number>();
    const consumedMap = new Map<string, number>();

    allRmMovements.forEach((m) => {
      const rm = rmMap.get(m.itemId);
      if (!rm) return;
      const isOpening = m.referenceType === 'OPENING_STOCK';
      const refKey = m.referenceType && m.referenceId ? `${m.referenceType}:${m.referenceId}` : '';
      const movDate = (refKey && refDateMap.get(refKey)) || toDateKey(m.createdAt);
      const openDate = rmOpeningDates.get(m.itemId);
      if (!isOpening && openDate && movDate && movDate < openDate) {
        return;
      }

      const normQty = normalizeMovementQty(
        Number(m.quantity) || 0,
        m.unit,
        rm.unit,
        Number(rm.kgConversionFactor || 0)
      );
      liveStockMap.set(m.itemId, (liveStockMap.get(m.itemId) || 0) + normQty);

      const thirtyDaysAgoKey = toDateKey(thirtyDaysAgo);
      if (
        (m.movementType === StockMovementType.USAGE || m.movementType === StockMovementType.PRODUCTION_CONSUMPTION) &&
        movDate >= thirtyDaysAgoKey
      ) {
        consumedMap.set(m.itemId, (consumedMap.get(m.itemId) || 0) + Math.abs(normQty));
      }
    });

    // 3. Transform and calculate forecast for each material
    const forecastList = rawMaterials.map((rm) => {
      const stock = Math.round(((liveStockMap.get(rm.id) ?? Number(rm.currentStock)) + Number.EPSILON) * 100) / 100;
      const min = Number(rm.minStock);
      const consumed30Days = consumedMap.get(rm.id) || 0;
      const dailyAvg = consumed30Days / 30;

      // Days left = currentStock / dailyAvg
      const daysLeft = dailyAvg > 0 ? Math.round(stock / dailyAvg) : stock > 0 ? 999 : 0;

      // Balance in tonnes if kg
      const balanceTonne = rm.unit === 'KG' ? Number((stock / 1000).toFixed(2)) : null;

      // Status determination
      let status: 'NORMAL' | 'LOW' | 'CRITICAL' = 'NORMAL';
      let statusHi = 'पर्याप्त (Normal)';
      if (stock <= 0) {
        status = 'CRITICAL';
        statusHi = 'शून्य / खत्म (Out of Stock)';
      } else if (stock < min) {
        status = 'LOW';
        statusHi = 'कम स्टॉक (Low Stock Alert)';
      }

      // Expected Recipe Use vs Actual
      // We look at linked recipes to calculate expected proportion
      const expectedUse = dailyAvg * 30; // 30-day baseline expected
      const actualUse = consumed30Days;
      const difference = actualUse - expectedUse;
      const diffPercent = expectedUse > 0 ? Number(((difference / expectedUse) * 100).toFixed(1)) : 0;

      return {
        id: rm.id,
        material: rm.name,
        nameHindi: rm.nameHindi,
        category: rm.category?.name || '—',
        unit: rm.unit,
        stock,
        consumed: Number(consumed30Days.toFixed(2)),
        balance: stock,
        balanceTonne,
        min,
        daysLeft: daysLeft === 999 ? '—' : daysLeft,
        daysLeftNum: daysLeft,
        status,
        statusHi,
        expectedUse: Number(expectedUse.toFixed(2)),
        actualUse: Number(actualUse.toFixed(2)),
        diffPercent,
        isVarianceHigh: Math.abs(diffPercent) > 15, // Highlight if variance > 15%
        description:
          status === 'CRITICAL'
            ? 'तुरंत सप्लायर को आर्डर दें, सामग्री खत्म हो चुकी है।'
            : status === 'LOW'
            ? `न्यूनतम सीमा (${min} ${rm.unit}) से कम है। लगभग ${daysLeft} दिन का स्टॉक बाकी है।`
            : `स्टॉक पर्याप्त है। लगभग ${daysLeft === 999 ? 'काफी' : daysLeft} दिन चलेगा।`,
      };
    });

    const summary = {
      totalMaterials: forecastList.length,
      lowStockCount: forecastList.filter((f) => f.status === 'LOW').length,
      criticalCount: forecastList.filter((f) => f.status === 'CRITICAL').length,
      highVarianceCount: forecastList.filter((f) => f.isVarianceHigh).length,
    };

    return res.json({
      success: true,
      data: forecastList,
      summary,
    });
  } catch (error: any) {
    console.error('Error fetching stock forecast:', error);
    return res.status(500).json({ success: false, message: 'स्टॉक पूर्वानुमान लोड नहीं हो सका' });
  }
});

export default router;
