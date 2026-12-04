import { Router, Request, Response } from 'express';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

const router = Router();

const paymentSchema = z.object({
  date: z.string().min(1),
  partyName: z.string().min(1),
  type: z.enum(['INWARD_RECEIPT', 'OUTWARD_PAYMENT', 'ADVANCE_GIVEN', 'ADVANCE_RECEIVED']).default('INWARD_RECEIPT'),
  category: z.string().default('CLIENT_PAYMENT'),
  amount: z.union([z.number(), z.string()]).transform((v) => Number(v)),
  paymentMode: z.string().default('BANK'),
  referenceNo: z.string().optional().nullable(),
  quotationRef: z.string().optional().nullable(),
  orderRef: z.string().optional().nullable(),
  rateExFactory: z.union([z.number(), z.string()]).optional().nullable(),
  transportCharges: z.union([z.number(), z.string()]).optional().nullable(),
  gstAmount: z.union([z.number(), z.string()]).optional().nullable(),
  remarks: z.string().optional().nullable(),
  status: z.string().default('COMPLETED'),
});

// GET /api/payments - List paginated payment transactions + summary aggregates
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { page, limit, skip, search } = parsePagination(req.query);
      const { category, type, paymentMode, startDate, endDate } = req.query;

      const where: any = { deletedAt: null };
      if (category && category !== 'ALL') where.category = String(category);
      if (type && type !== 'ALL') where.type = String(type);
      if (paymentMode && paymentMode !== 'ALL') where.paymentMode = String(paymentMode);
      if (startDate || endDate) {
        where.date = {};
        if (startDate) where.date.gte = new Date(String(startDate));
        if (endDate) where.date.lte = new Date(`${String(endDate).slice(0, 10)}T23:59:59.999Z`);
      }
      if (search) {
        where.OR = [
          { partyName: { contains: search } },
          { referenceNo: { contains: search } },
          { quotationRef: { contains: search } },
          { orderRef: { contains: search } },
          { remarks: { contains: search } },
        ];
      }

      const [rows, total] = await Promise.all([
        prisma.paymentTransaction.findMany({
          where,
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
          skip,
          take: limit,
        }),
        prisma.paymentTransaction.count({ where }),
      ]);

      return res.json({
        success: true,
        data: rows.map((r) => ({
          ...r,
          amount: Number(r.amount),
          rateExFactory: r.rateExFactory !== null ? Number(r.rateExFactory) : undefined,
          transportCharges: r.transportCharges !== null ? Number(r.transportCharges) : undefined,
          gstAmount: r.gstAmount !== null ? Number(r.gstAmount) : undefined,
          date: r.date.toISOString().split('T')[0],
        })),
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error.message || 'Failed to load payments' });
    }
  }
);

// POST /api/payments - Record new payment transaction
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const parsed = paymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, message: parsed.error.issues[0]?.message || 'Invalid input' });
      }
      const d = parsed.data;
      if (!Number.isFinite(d.amount) || d.amount <= 0) {
        return res.status(400).json({ success: false, message: 'Amount must be greater than zero' });
      }

      const created = await prisma.paymentTransaction.create({
        data: {
          date: new Date(d.date),
          partyName: d.partyName.trim(),
          type: d.type,
          category: d.category,
          amount: d.amount,
          paymentMode: d.paymentMode,
          referenceNo: d.referenceNo || null,
          quotationRef: d.quotationRef || null,
          orderRef: d.orderRef || null,
          rateExFactory: d.rateExFactory !== undefined && d.rateExFactory !== null && d.rateExFactory !== '' ? Number(d.rateExFactory) : null,
          transportCharges: d.transportCharges !== undefined && d.transportCharges !== null && d.transportCharges !== '' ? Number(d.transportCharges) : null,
          gstAmount: d.gstAmount !== undefined && d.gstAmount !== null && d.gstAmount !== '' ? Number(d.gstAmount) : null,
          remarks: d.remarks || null,
          status: d.status || 'COMPLETED',
          createdBy: (req as any).user?.id || null,
        },
      });

      return res.status(201).json({
        success: true,
        data: { ...created, amount: Number(created.amount), date: created.date.toISOString().split('T')[0] },
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error.message || 'Failed to save payment' });
    }
  }
);

// PUT /api/payments/:id - Update payment transaction
router.put(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const existing = await prisma.paymentTransaction.findFirst({
        where: { id: req.params.id, deletedAt: null },
      });
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Payment transaction not found' });
      }
      const parsed = paymentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, message: parsed.error.issues[0]?.message || 'Invalid input' });
      }
      const d = parsed.data;
      if (!Number.isFinite(d.amount) || d.amount <= 0) {
        return res.status(400).json({ success: false, message: 'Amount must be greater than zero' });
      }
      const updated = await prisma.paymentTransaction.update({
        where: { id: existing.id },
        data: {
          date: new Date(d.date),
          partyName: d.partyName.trim(),
          type: d.type,
          category: d.category,
          amount: d.amount,
          paymentMode: d.paymentMode,
          referenceNo: d.referenceNo || null,
          quotationRef: d.quotationRef || null,
          orderRef: d.orderRef || null,
          rateExFactory: d.rateExFactory !== undefined && d.rateExFactory !== null && d.rateExFactory !== '' ? Number(d.rateExFactory) : null,
          transportCharges: d.transportCharges !== undefined && d.transportCharges !== null && d.transportCharges !== '' ? Number(d.transportCharges) : null,
          gstAmount: d.gstAmount !== undefined && d.gstAmount !== null && d.gstAmount !== '' ? Number(d.gstAmount) : null,
          remarks: d.remarks || null,
          status: d.status || existing.status,
        },
      });
      return res.json({
        success: true,
        data: { ...updated, amount: Number(updated.amount), date: updated.date.toISOString().split('T')[0] },
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error.message || 'Failed to update payment' });
    }
  }
);

// DELETE /api/payments/:id - Soft delete payment transaction
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const existing = await prisma.paymentTransaction.findFirst({
        where: { id: req.params.id, deletedAt: null },
      });
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Payment transaction not found' });
      }
      await prisma.paymentTransaction.delete({
        where: { id: existing.id },
      });
      return res.json({ success: true, message: 'Payment transaction deleted' });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error.message || 'Failed to delete payment' });
    }
  }
);

export default router;
