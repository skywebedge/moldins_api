import express, { Request, Response } from 'express';
import { z } from 'zod';
import {
  MaterialEntryType,
  MaterialUnit,
  StockMovementType,
  StockItemType,
  AuditAction,
  Prisma,
} from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { logAuditNonBlocking } from '../utils/auditHelper';
import { computeSyncedStock } from '../utils/openingStockHelper';
import { invalidateFactoryDashboardCache } from './factory-dashboard';
import { invalidateCapacityKpisCache } from './production-capacity';

const router = express.Router();

router.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    res.on('finish', () => {
      if (res.statusCode < 400) {
        invalidateFactoryDashboardCache();
        invalidateCapacityKpisCache();
      }
    });
  }
  next();
});

const materialEntrySchema = z.object({
  entryType: z.nativeEnum(MaterialEntryType).default(MaterialEntryType.INWARD),
  entryDate: z.string().optional(),
  challanNo: z.string().optional().nullable(),
  supplierId: z.string().optional().nullable(),
  rawMaterialId: z.string().optional(),
  rawMaterialName: z.string().optional(),
  rawMaterialUnit: z.string().optional(),
  quantity: z.union([z.number(), z.string()]).refine((v) => Number(v) > 0, {
    message: 'मात्रा शून्य से अधिक होनी चाहिए',
  }),
  rate: z.union([z.number(), z.string()]).default(0),
  vehicleNumber: z.string().optional().nullable(),
  grossWeight: z.union([z.number(), z.string()]).optional().nullable(),
  emptyTrolley: z.union([z.number(), z.string()]).optional().nullable(),
  photoUrl: z.string().optional().nullable(),
  isGpsMissing: z.boolean().default(false),
  latitude: z.union([z.number(), z.string()]).optional().nullable(),
  longitude: z.union([z.number(), z.string()]).optional().nullable(),
  accuracy: z.union([z.number(), z.string()]).optional().nullable(),
});

// Helper: Recompute raw material current stock from StockMovement ledger
export async function syncRawMaterialStock(tx: Prisma.TransactionClient, rawMaterialId: string) {
  const totalStock = await computeSyncedStock(tx, StockItemType.RAW_MATERIAL, rawMaterialId);

  await tx.rawMaterial.update({
    where: { id: rawMaterialId },
    data: { currentStock: totalStock },
  });

  return totalStock;
}

// GET /api/material-entries - List paginated inward / usage entries
router.get('/', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const { entryType, rawMaterialId, supplierId, startDate, endDate } = req.query;
    const { page, limit, skip, search } = parsePagination(req.query);

    const where: Prisma.MaterialEntryWhereInput = {
      deletedAt: null,
      ...(entryType ? { entryType: entryType as MaterialEntryType } : {}),
      ...(rawMaterialId ? { rawMaterialId: String(rawMaterialId) } : {}),
      ...(supplierId ? { supplierId: String(supplierId) } : {}),
      ...(startDate || endDate
        ? {
            entryDate: {
              ...(startDate ? { gte: new Date(String(startDate)) } : {}),
              ...(endDate ? { lte: new Date(String(endDate)) } : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { challanNo: { contains: search } },
              { vehicleNumber: { contains: search } },
              { rawMaterial: { name: { contains: search } } },
              { supplier: { name: { contains: search } } },
            ],
          }
        : {}),
    };

    const [entries, total] = await Promise.all([
      prisma.materialEntry.findMany({
        where,
        orderBy: { entryDate: 'desc' },
        skip,
        take: limit,
        include: {
          rawMaterial: {
            select: { id: true, name: true, nameHindi: true, unit: true, currentStock: true },
          },
          supplier: {
            select: { id: true, name: true, nameHindi: true, phone: true },
          },
        },
      }),
      prisma.materialEntry.count({ where }),
    ]);

    return res.json({
      success: true,
      data: entries,
      total,
      pagination: buildPaginationMeta(page, limit, total),
    });
  } catch (error: any) {
    console.error('Error fetching material entries:', error);
    return res.status(500).json({ success: false, message: 'माल आवक/खपत सूची लोड नहीं हो सकी' });
  }
});

// GET /api/material-entries/:id - Single entry details
router.get('/:id', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const entry = await prisma.materialEntry.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: {
        rawMaterial: true,
        supplier: true,
      },
    });

    if (!entry) {
      return res.status(404).json({ success: false, message: 'एंट्री नहीं मिली' });
    }

    return res.json({ success: true, data: entry });
  } catch (error: any) {
    console.error('Error fetching material entry:', error);
    return res.status(500).json({ success: false, message: 'एंट्री लोड नहीं हो सकी' });
  }
});

// POST /api/material-entries - Create inward or usage entry
router.post('/', requireAuth, requirePermission('canManageStock'), async (req: Request, res: Response) => {
  try {
    const parsed = materialEntrySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || 'गलत जानकारी दर्ज की गई है',
        errors: parsed.error.errors,
      });
    }

    const {
      entryType,
      entryDate,
      challanNo,
      supplierId,
      rawMaterialId,
      rawMaterialName,
      rawMaterialUnit,
      quantity,
      rate,
      vehicleNumber,
      grossWeight,
      emptyTrolley,
      photoUrl,
      isGpsMissing,
      latitude,
      longitude,
      accuracy,
    } = parsed.data;

    // 1. Fetch or auto-create raw material
    let rawMaterial = rawMaterialId
      ? await prisma.rawMaterial.findFirst({
          where: { id: rawMaterialId, deletedAt: null },
        })
      : null;

    if (!rawMaterial && rawMaterialName && rawMaterialName.trim()) {
      const cleanName = rawMaterialName.trim();
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      const cleanNorm = norm(cleanName);
      const allActive = await prisma.rawMaterial.findMany({
        where: { deletedAt: null },
      });
      rawMaterial =
        allActive.find((m) => m.name.trim().toLowerCase() === cleanName.toLowerCase()) ||
        allActive.find((m) => cleanNorm && norm(m.name) === cleanNorm) ||
        null;

      if (!rawMaterial) {
        let defaultCat = await prisma.materialCategory.findFirst({
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
        });
        if (!defaultCat) {
          defaultCat = await prisma.materialCategory.create({
            data: { name: 'General', nameHindi: 'सामान्य' },
          });
        }

        const unitUp = String(rawMaterialUnit || 'KG').toUpperCase().trim();
        const resolvedUnit: MaterialUnit =
          unitUp === 'TON' || unitUp === 'TONNE'
            ? MaterialUnit.TONNE
            : unitUp === 'CFT'
            ? MaterialUnit.CFT
            : unitUp === 'GRAM' || unitUp === 'GM'
            ? MaterialUnit.GRAM
            : unitUp === 'NOS' || unitUp === 'PCS' || unitUp === 'BAGS'
            ? MaterialUnit.NOS
            : unitUp === 'LITRE' || unitUp === 'LTR'
            ? MaterialUnit.LITRE
            : MaterialUnit.KG;

        rawMaterial = await prisma.rawMaterial.create({
          data: {
            name: cleanName,
            categoryId: defaultCat.id,
            unit: resolvedUnit,
            avgPurchaseRate: new Prisma.Decimal(rate || 0),
            currentStock: new Prisma.Decimal(0),
            minStock: new Prisma.Decimal(0),
            createdBy: req.user?.id,
          },
        });
      }
    }

    if (!rawMaterial) {
      return res.status(404).json({ success: false, message: 'कच्चा माल नहीं मिला' });
    }
    const resolvedRawMaterialId = rawMaterial.id;

    const qtyNum = new Prisma.Decimal(quantity);
    const rateNum = new Prisma.Decimal(rate || 0);

    // AUTO calculation 1: Amount = Qty * Rate
    const amountNum = qtyNum.mul(rateNum);

    // AUTO calculation 2: Net weight = Gross - Empty (if weights entered)
    let netWeightNum: Prisma.Decimal | null = null;
    if (grossWeight !== undefined && emptyTrolley !== undefined && grossWeight !== null && emptyTrolley !== null && grossWeight !== '') {
      const gross = new Prisma.Decimal(grossWeight);
      const empty = new Prisma.Decimal(emptyTrolley || 0);
      netWeightNum = gross.sub(empty);
    }

    // 2. Execute Transaction: Create Entry + Immutable StockMovement + Sync Stock Balance
    const result = await prisma.$transaction(async (tx) => {
      // a. Create MaterialEntry
      const entry = await tx.materialEntry.create({
        data: {
          entryType,
          entryDate: entryDate ? new Date(entryDate) : new Date(),
          challanNo: challanNo || null,
          supplierId: supplierId || null,
          rawMaterialId: resolvedRawMaterialId,
          quantity: qtyNum,
          rate: rateNum,
          amount: amountNum,
          vehicleNumber: vehicleNumber || null,
          grossWeight: grossWeight ? new Prisma.Decimal(grossWeight) : null,
          emptyTrolley: emptyTrolley ? new Prisma.Decimal(emptyTrolley) : null,
          netWeight: netWeightNum,
          photoUrl: photoUrl || null,
          isGpsMissing: isGpsMissing || false,
          createdBy: req.user?.id,
        },
        include: {
          rawMaterial: true,
          supplier: true,
        },
      });

      // b. Create Immutable StockMovement
      // Inward = positive delta (+), Usage = negative delta (-)
      const movementDelta = entryType === MaterialEntryType.INWARD ? qtyNum : qtyNum.negated();

      await tx.stockMovement.create({
        data: {
          itemType: StockItemType.RAW_MATERIAL,
          itemId: resolvedRawMaterialId,
          movementType:
            entryType === MaterialEntryType.INWARD
              ? StockMovementType.INWARD
              : StockMovementType.USAGE,
          quantity: movementDelta,
          unit: rawMaterial.unit,
          rate: rateNum,
          referenceType: 'MATERIAL_ENTRY',
          referenceId: entry.id,
          notes: `${entryType === MaterialEntryType.INWARD ? 'आवक (Inward)' : 'खपत (Usage)'} चालान #${challanNo || '—'}${
            vehicleNumber ? ` गाड़ी #${vehicleNumber}` : ''
          }`,
          createdBy: req.user?.id,
        },
      });

      // c. Sync stock ledger balance into raw_materials cache
      const updatedBalance = await syncRawMaterialStock(tx, resolvedRawMaterialId);

      // d. If Inward with positive rate, update average purchase rate
      if (entryType === MaterialEntryType.INWARD && rateNum.gt(0)) {
        await tx.rawMaterial.update({
          where: { id: resolvedRawMaterialId },
          data: { avgPurchaseRate: rateNum },
        });
      }

      // e. If Photo uploaded, save Attachment record with GPS
      if (photoUrl) {
        await tx.attachment.create({
          data: {
            entityType: 'MATERIAL_ENTRY',
            entityId: entry.id,
            fileName: challanNo ? `Challan_${challanNo}` : `Entry_${entry.id}`,
            fileUrl: photoUrl,
            fileType: 'image',
            latitude: latitude ? new Prisma.Decimal(latitude) : null,
            longitude: longitude ? new Prisma.Decimal(longitude) : null,
            accuracy: accuracy ? new Prisma.Decimal(accuracy) : null,
            capturedAt: new Date(),
          },
        });
      }

      return { entry, updatedBalance };
    });

    await logAuditNonBlocking({
      entityType: 'MATERIAL_ENTRY',
      entityId: result.entry.id,
      action: AuditAction.CREATE,
      userId: req.user?.id,
      userPhone: req.user?.phone,
      userRole: req.user?.role,
      newValues: result.entry,
      reason: `${entryType === MaterialEntryType.INWARD ? 'माल आवक' : 'माल खपत'} दर्ज की गई: ${rawMaterial.name} (${qtyNum} ${rawMaterial.unit})`,
    });

    return res.status(201).json({
      success: true,
      data: result.entry,
      currentStock: result.updatedBalance,
      message: `${entryType === MaterialEntryType.INWARD ? 'माल आवक' : 'खपत'} सुरक्षित हो गई। नया स्टॉक: ${result.updatedBalance} ${rawMaterial.unit}`,
    });
  } catch (error: any) {
    console.error('Error creating material entry:', error);
    return res.status(500).json({ success: false, message: 'एंट्री सेव नहीं हो पाई: ' + error.message });
  }
});

// DELETE /api/material-entries/:id - Permanently delete entry and reverse stock movement
router.delete('/:id', requireAuth, requirePermission('canManageStock'), async (req: Request, res: Response) => {
  try {
    const existing = await prisma.materialEntry.findFirst({
      where: { id: req.params.id, deletedAt: null },
      include: { rawMaterial: true },
    });

    if (!existing) {
      return res.status(404).json({ success: false, message: 'एंट्री नहीं मिली' });
    }

    // Transaction to permanently delete entry & linked stock movement, then re-sync stock
    await prisma.$transaction(async (tx) => {
      // 1. Delete existing movement
      await tx.stockMovement.deleteMany({
        where: {
          referenceType: 'MATERIAL_ENTRY',
          referenceId: req.params.id,
        },
      });

      // 2. Permanently delete entry
      await tx.materialEntry.delete({
        where: { id: req.params.id },
      });

      // 3. Re-sync raw material stock ledger
      await syncRawMaterialStock(tx, existing.rawMaterialId);
    });

    await logAuditNonBlocking({
      entityType: 'MATERIAL_ENTRY',
      entityId: existing.id,
      action: AuditAction.DELETE,
      userId: req.user?.id,
      userPhone: req.user?.phone,
      userRole: req.user?.role,
      previousValues: existing,
      reason: `माल एंट्री हटाई गई: ${existing.rawMaterial?.name} (${existing.quantity})`,
    });

    return res.json({
      success: true,
      message: 'एंट्री हटा दी गई और स्टॉक स्वतः सही हो गया',
    });
  } catch (error: any) {
    console.error('Error deleting material entry:', error);
    return res.status(500).json({ success: false, message: 'एंट्री नहीं हटाई जा सकी' });
  }
});

// PUT /api/material-entries/:id - Edit material entry & re-sync stock
router.put('/:id', requireAuth, requirePermission('canManageStock'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      entryType,
      entryDate,
      challanNo,
      supplierId,
      rawMaterialId,
      rawMaterialName,
      rawMaterialUnit,
      quantity,
      rate,
      vehicleNumber,
      grossWeight,
      emptyTrolley,
      photoUrl,
    } = req.body;

    const existing = await prisma.materialEntry.findFirst({
      where: { id, deletedAt: null },
      include: { rawMaterial: true },
    });

    if (!existing) {
      return res.status(404).json({ success: false, message: 'एंट्री नहीं मिली (Entry not found)' });
    }

    const updated = await prisma.$transaction(async (tx) => {
      const oldMatId = existing.rawMaterialId;
      const targetMatId = rawMaterialId || oldMatId;
      const targetType = entryType || existing.entryType;

      const qtyNum = quantity !== undefined ? new Prisma.Decimal(quantity) : existing.quantity;
      const rateNum = rate !== undefined ? new Prisma.Decimal(rate) : existing.rate;
      const amountNum = qtyNum.mul(rateNum);

      let netWeightNum: Prisma.Decimal | null = existing.netWeight;
      if (grossWeight !== undefined || emptyTrolley !== undefined) {
        const gw = grossWeight !== undefined ? Number(grossWeight) : (existing.grossWeight ? Number(existing.grossWeight) : 0);
        const et = emptyTrolley !== undefined ? Number(emptyTrolley) : (existing.emptyTrolley ? Number(existing.emptyTrolley) : 0);
        if (gw > 0) {
          netWeightNum = new Prisma.Decimal(gw - et);
        }
      }

      const updatedEntry = await tx.materialEntry.update({
        where: { id },
        data: {
          ...(entryType !== undefined ? { entryType: targetType } : {}),
          ...(entryDate ? { entryDate: new Date(entryDate) } : {}),
          ...(challanNo !== undefined ? { challanNo: challanNo || null } : {}),
          ...(supplierId !== undefined ? { supplierId: supplierId || null } : {}),
          ...(rawMaterialId !== undefined ? { rawMaterialId: targetMatId } : {}),
          ...(quantity !== undefined ? { quantity: qtyNum } : {}),
          ...(rate !== undefined ? { rate: rateNum } : {}),
          amount: amountNum,
          ...(vehicleNumber !== undefined ? { vehicleNumber: vehicleNumber || null } : {}),
          ...(grossWeight !== undefined ? { grossWeight: grossWeight ? new Prisma.Decimal(grossWeight) : null } : {}),
          ...(emptyTrolley !== undefined ? { emptyTrolley: emptyTrolley ? new Prisma.Decimal(emptyTrolley) : null } : {}),
          netWeight: netWeightNum,
          ...(photoUrl !== undefined ? { photoUrl: photoUrl || null } : {}),
        },
        include: { rawMaterial: true, supplier: true },
      });

      // Update associated stock movement if quantity, rate, material, or type changed
      const movementDelta = targetType === MaterialEntryType.INWARD ? qtyNum : qtyNum.negated();
      await tx.stockMovement.updateMany({
        where: {
          referenceType: 'MATERIAL_ENTRY',
          referenceId: id,
          deletedAt: null,
        },
        data: {
          itemId: targetMatId,
          quantity: movementDelta,
          rate: rateNum,
        },
      });

      // Resync stock ledger for both old and target raw materials
      await syncRawMaterialStock(tx, oldMatId);
      if (targetMatId !== oldMatId) {
        await syncRawMaterialStock(tx, targetMatId);
      }

      return updatedEntry;
    });

    return res.json({
      success: true,
      data: updated,
      message: 'Material entry updated successfully.',
    });
  } catch (error: any) {
    console.error('Error updating material entry:', error);
    return res.status(500).json({ success: false, message: error.message || 'एंट्री अपडेट नहीं हो सकी' });
  }
});

export default router;
