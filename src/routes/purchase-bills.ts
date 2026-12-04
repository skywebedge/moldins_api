import express, { Request, Response } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

const router = express.Router();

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

      const bill = await prisma.purchaseBill.create({
        data: {
          partyId: partyId || null,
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

      await prisma.purchaseBill.delete({
        where: { id: req.params.id },
      });

      return res.json({ success: true, message: 'Purchase bill deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting purchase bill:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
