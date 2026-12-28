import express, { Request, Response } from 'express';
import { z } from 'zod';
import { MaterialEntryType, PaymentMode, Prisma, StockItemType, StockMovementType } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { syncRawMaterialStock } from './material-entries';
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

function toExpensePaymentMode(mode?: string | null): PaymentMode {
  const m = String(mode || 'BANK').toUpperCase();
  if (m === 'CASH') return PaymentMode.CASH;
  if (m === 'CREDIT') return PaymentMode.CREDIT;
  if (m === 'ONLINE' || m === 'UPI') return PaymentMode.ONLINE;
  return PaymentMode.BANK;
}

const purchaseBillSchema = z.object({
  partyId: z.string().optional().nullable(),
  partyName: z.string().min(1, 'Party or vendor name is required'),
  billNumber: z.string().optional().nullable(),
  billDate: z.string().min(1, 'Bill date is required'),
  totalAmount: z.union([z.number(), z.string()]),
  items: z.any().optional().nullable(),
  paymentMode: z.string().default('BANK'),
  photoUrl: z.string().optional().nullable(),
  remarks: z.string().optional().nullable(),
});

// GET /api/purchase-bills - List paginated purchase bills
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { startDate, endDate } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const where: any = {
        deletedAt: null,
      };

      if (search) {
        where.OR = [
          { partyName: { contains: search } },
          { billNumber: { contains: search } },
          { remarks: { contains: search } },
        ];
      }

      if (startDate || endDate) {
        where.billDate = {};
        if (startDate) {
          where.billDate.gte = new Date(String(startDate));
        }
        if (endDate) {
          const end = new Date(String(endDate));
          end.setHours(23, 59, 59, 999);
          where.billDate.lte = end;
        }
      }

      const [bills, total] = await Promise.all([
        prisma.purchaseBill.findMany({
          where,
          orderBy: { billDate: 'desc' },
          skip,
          take: limit,
        }),
        prisma.purchaseBill.count({ where }),
      ]);

      return res.json({
        success: true,
        data: bills,
        total,
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      console.error('Error fetching purchase bills:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/purchase-bills/:id - Single purchase bill
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const bill = await prisma.purchaseBill.findFirst({
        where: { id: req.params.id, deletedAt: null },
      });

      if (!bill) {
        return res.status(404).json({ success: false, message: 'Purchase bill not found' });
      }

      return res.json({ success: true, data: bill });
    } catch (error: any) {
      console.error('Error fetching purchase bill:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/purchase-bills - Create new purchase bill
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const parsed = purchaseBillSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          message: parsed.error.errors[0]?.message || 'Invalid input data',
          errors: parsed.error.errors,
        });
      }

      const {
        partyId,
        partyName,
        billNumber,
        billDate,
        totalAmount,
        items,
        paymentMode,
        photoUrl,
        remarks,
      } = parsed.data;

      // Resolve partyId if not provided
      let resolvedPartyId = partyId || null;
      if (!resolvedPartyId && partyName) {
        const allParties = await prisma.party.findMany({
          where: { deletedAt: null },
          select: { id: true, name: true },
        });
        const matchedParty = allParties.find(
          (p) => p.name.trim().toLowerCase() === partyName.trim().toLowerCase()
        );
        if (matchedParty) resolvedPartyId = matchedParty.id;
      }

      const bill = await prisma.$transaction(async (tx) => {
        const createdBill = await tx.purchaseBill.create({
          data: {
            partyId: resolvedPartyId,
            partyName,
            billNumber: billNumber || null,
            billDate: new Date(billDate),
            totalAmount: Number(totalAmount) || 0,
            items: items ? items : undefined,
            paymentMode: paymentMode || 'BANK',
            photoUrl: photoUrl || null,
            remarks: remarks || null,
            createdBy: (req as any).user?.id || null,
          },
        });

        // 1. Link matching Raw Material line items to MaterialEntry + StockMovement + RawMaterial Master
        if (Array.isArray(items) && items.length > 0) {
          const allRawMaterials = await tx.rawMaterial.findMany({
            where: { deletedAt: null },
          });
          const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
          for (const it of items) {
            const itemName = String(it?.name || '').trim();
            const itemRmId = it?.rawMaterialId ? String(it.rawMaterialId) : null;
            const qty = Number(it?.qty || 0);
            const rate = Number(it?.rate || 0);
            if ((!itemName && !itemRmId) || qty <= 0) continue;

            const matchedRm =
              (itemRmId ? allRawMaterials.find((rm) => rm.id === itemRmId) : null) ||
              allRawMaterials.find((rm) => rm.name.trim().toLowerCase() === itemName.toLowerCase()) ||
              allRawMaterials.find((rm) => norm(itemName) && norm(rm.name) === norm(itemName));
            if (!matchedRm) continue;

            const qtyDec = new Prisma.Decimal(qty);
            const rateDec = new Prisma.Decimal(rate);
            const amtDec = qtyDec.mul(rateDec);

            const entry = await tx.materialEntry.create({
              data: {
                entryType: MaterialEntryType.INWARD,
                entryDate: new Date(billDate),
                challanNo: billNumber ? `${billNumber} [PB:${createdBill.id}]` : `[PB:${createdBill.id}]`,
                supplierId: resolvedPartyId,
                rawMaterialId: matchedRm.id,
                quantity: qtyDec,
                rate: rateDec,
                amount: amtDec,
                photoUrl: photoUrl || null,
                createdBy: (req as any).user?.id || null,
              },
            });

            await tx.stockMovement.create({
              data: {
                itemType: StockItemType.RAW_MATERIAL,
                itemId: matchedRm.id,
                movementType: StockMovementType.INWARD,
                quantity: qtyDec,
                unit: matchedRm.unit,
                rate: rateDec,
                referenceType: 'MATERIAL_ENTRY',
                referenceId: entry.id,
                notes: `[PurchaseBill:${createdBill.id}] Bill #${billNumber || '—'} (${partyName})`,
                createdBy: (req as any).user?.id || null,
              },
            });

            await syncRawMaterialStock(tx, matchedRm.id);
            if (rate > 0) {
              await tx.rawMaterial.update({
                where: { id: matchedRm.id },
                data: { avgPurchaseRate: rateDec },
              });
            }
          }
        }

        // 2. If paid immediately (not CREDIT), record in Daily Expense Sheet under Purchase head
        const modeUpper = String(paymentMode || 'BANK').toUpperCase();
        const billAmt = Number(totalAmount) || 0;
        if (modeUpper !== 'CREDIT' && billAmt > 0) {
          await tx.dailyExpense.create({
            data: {
              expenseDate: new Date(billDate),
              expenseHead: `Purchase — ${partyName}`,
              amount: new Prisma.Decimal(billAmt),
              paidBy: (req as any).user?.name || 'Factory',
              paymentMode: toExpensePaymentMode(modeUpper),
              receiptPhotoUrl: photoUrl || null,
              remarks: `[PurchaseBill:${createdBill.id}] Bill #${billNumber || '—'}${remarks ? ` | ${remarks}` : ''}`,
              createdBy: (req as any).user?.name || null,
            },
          });
        }

        return createdBill;
      });

      return res.status(201).json({
        success: true,
        message: 'Purchase bill recorded successfully',
        data: bill,
      });
    } catch (error: any) {
      console.error('Error creating purchase bill:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/purchase-bills/:id - Update purchase bill
router.put(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const existing = await prisma.purchaseBill.findUnique({
        where: { id: req.params.id },
      });

      if (!existing || existing.deletedAt) {
        return res.status(404).json({ success: false, message: 'Purchase bill not found' });
      }

      const parsed = purchaseBillSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          message: parsed.error.errors[0]?.message || 'Invalid input data',
          errors: parsed.error.errors,
        });
      }

      const {
        partyId,
        partyName,
        billNumber,
        billDate,
        totalAmount,
        items,
        paymentMode,
        photoUrl,
        remarks,
      } = parsed.data;

      const updated = await prisma.purchaseBill.update({
        where: { id: req.params.id },
        data: {
          ...(partyId !== undefined ? { partyId: partyId || null } : {}),
          ...(partyName !== undefined ? { partyName } : {}),
          ...(billNumber !== undefined ? { billNumber: billNumber || null } : {}),
          ...(billDate !== undefined ? { billDate: new Date(billDate) } : {}),
          ...(totalAmount !== undefined ? { totalAmount: Number(totalAmount) || 0 } : {}),
          ...(items !== undefined ? { items: items ? items : Prisma.DbNull } : {}),
          ...(paymentMode !== undefined ? { paymentMode: paymentMode || 'BANK' } : {}),
          ...(photoUrl !== undefined ? { photoUrl: photoUrl || null } : {}),
          ...(remarks !== undefined ? { remarks: remarks || null } : {}),
        },
      });

      return res.json({
        success: true,
        message: 'Purchase bill updated successfully',
        data: updated,
      });
    } catch (error: any) {
      console.error('Error updating purchase bill:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/purchase-bills/:id - Soft delete purchase bill
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const existing = await prisma.purchaseBill.findUnique({
        where: { id: req.params.id },
      });

      if (!existing || existing.deletedAt) {
        return res.status(404).json({ success: false, message: 'Purchase bill not found' });
      }

      await prisma.$transaction(async (tx) => {
        const pbTag = `[PB:${existing.id}]`;
        const linkedEntries = await tx.materialEntry.findMany({
          where: { deletedAt: null, challanNo: { contains: pbTag } },
          select: { id: true, rawMaterialId: true },
        });
        if (linkedEntries.length > 0) {
          const entryIds = linkedEntries.map((e) => e.id);
          await tx.stockMovement.updateMany({
            where: { referenceType: 'MATERIAL_ENTRY', referenceId: { in: entryIds } },
            data: { deletedAt: new Date() },
          });
          await tx.materialEntry.updateMany({
            where: { id: { in: entryIds } },
            data: { deletedAt: new Date() },
          });
          const rmIds = Array.from(new Set(linkedEntries.map((e) => e.rawMaterialId)));
          for (const rmId of rmIds) {
            await syncRawMaterialStock(tx, rmId);
          }
        }

        await tx.dailyExpense.updateMany({
          where: { deletedAt: null, remarks: { contains: `[PurchaseBill:${existing.id}]` } },
          data: { deletedAt: new Date() },
        });

        await tx.purchaseBill.delete({
          where: { id: req.params.id },
        });
      });

      return res.json({ success: true, message: 'Purchase bill deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting purchase bill:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
