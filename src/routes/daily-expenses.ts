import express, { Request, Response } from 'express';
import { z } from 'zod';
import { PaymentMode, Prisma } from '@prisma/client';
import { paymentModeField } from '../utils/paymentMode';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

const router = express.Router();

const dailyExpenseSchema = z.object({
  expenseDate: z.string().optional(),
  expenseHead: z.string().min(1, 'खर्च का मद / हेड आवश्यक है (Expense head is required)'),
  subHead: z.string().optional().nullable(),
  purchaseBillId: z.string().optional().nullable(),
  amount: z.union([z.number(), z.string()]).refine((v) => Number(v) > 0, {
    message: 'राशि शून्य से अधिक होनी चाहिए',
  }),
  paidBy: z.string().min(1, 'खर्च करने वाले व्यक्ति का नाम आवश्यक है (Paid by is required)'),
  paymentMode: paymentModeField(PaymentMode.CASH),
  partyId: z.string().optional().nullable(),
  settlementDate: z.string().optional().nullable(),
  receiptPhotoUrl: z.string().optional().nullable(),
  remarks: z.string().optional().nullable(),
});

const cashGivenSchema = z.object({
  givenDate: z.string().optional(),
  personName: z.string().min(1, 'व्यक्ति का नाम आवश्यक है'),
  amount: z.union([z.number(), z.string()]).refine((v) => Number(v) > 0, {
    message: 'दी गई नकद राशि शून्य से अधिक होनी चाहिए',
  }),
  remarks: z.string().optional().nullable(),
});

// GET /api/daily-expenses - List paginated daily expenses
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { expenseHead, paidBy, startDate, endDate } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const where: Prisma.DailyExpenseWhereInput = {
        deletedAt: null,
        ...(expenseHead ? { expenseHead: String(expenseHead) } : {}),
        ...(paidBy ? { paidBy: String(paidBy) } : {}),
        ...(startDate || endDate
          ? {
              expenseDate: {
                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
              },
            }
          : {}),
        ...(search
          ? {
              OR: [
                { expenseHead: { contains: search } },
                { paidBy: { contains: search } },
                { remarks: { contains: search } },
              ],
            }
          : {}),
      };

      const [expenses, total] = await Promise.all([
        prisma.dailyExpense.findMany({
          where,
          orderBy: { expenseDate: 'desc' },
          skip,
          take: limit,
        }),
        prisma.dailyExpense.count({ where }),
      ]);

      return res.json({
        success: true,
        data: expenses,
        total,
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/daily-expenses - Record expense
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const parsed = dailyExpenseSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
      }

      const data = parsed.data;
      const combinedHead =
        data.subHead && data.subHead.trim()
          ? `${data.expenseHead.trim()} — ${data.subHead.trim()}`
          : data.expenseHead.trim();

      const expense = await prisma.$transaction(async (tx) => {
        let finalRemarks = data.remarks || '';
        if (data.purchaseBillId) {
          const bill = await tx.purchaseBill.findUnique({
            where: { id: data.purchaseBillId },
          });
          if (bill && !bill.deletedAt) {
            const pbTag = `[PurchaseBill:${bill.id}]`;
            if (!finalRemarks.includes(pbTag)) {
              finalRemarks = `${pbTag} Bill #${bill.billNumber || '—'} (${bill.partyName})${finalRemarks ? ` | ${finalRemarks}` : ''}`;
            }
            await tx.paymentTransaction.create({
              data: {
                date: data.expenseDate ? new Date(data.expenseDate) : new Date(),
                settlementDate: data.settlementDate ? new Date(data.settlementDate) : null,
                partyName: bill.partyName,
                type: 'OUTWARD_PAYMENT',
                category: 'PURCHASE_BILL_PAYMENT',
                amount: new Prisma.Decimal(data.amount),
                paymentMode: String(data.paymentMode || 'CASH'),
                referenceNo: bill.billNumber || bill.id.slice(-6),
                remarks: `Paid via Daily Expense (${combinedHead})${data.remarks ? ` - ${data.remarks}` : ''}`,
                createdBy: (req as any).user?.name || null,
              },
            });
          }
        }

        return tx.dailyExpense.create({
          data: {
            expenseDate: data.expenseDate ? new Date(data.expenseDate) : new Date(),
            expenseHead: combinedHead,
            amount: new Prisma.Decimal(data.amount),
            paidBy: data.paidBy,
            paymentMode: data.paymentMode,
            partyId: data.partyId || null,
            settlementDate: data.settlementDate ? new Date(data.settlementDate) : null,
            receiptPhotoUrl: data.receiptPhotoUrl,
            remarks: finalRemarks || null,
            createdBy: (req as any).user?.name,
          },
        });
      });

      return res.status(201).json({
        success: true,
        message: 'खर्च दर्ज किया गया',
        data: expense,
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/daily-expenses/cash-given - List cash given to staff/managers
router.get(
  '/cash-given',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (_req: Request, res: Response) => {
    try {
      const cashGivenRecords = await prisma.cashGiven.findMany({
        where: { deletedAt: null },
        orderBy: { givenDate: 'desc' },
      });
      return res.json({ success: true, data: cashGivenRecords });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/daily-expenses/cash-given - Record cash advance/given to person
router.post(
  '/cash-given',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const parsed = cashGivenSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
      }

      const data = parsed.data;
      const record = await prisma.cashGiven.create({
        data: {
          givenDate: data.givenDate ? new Date(data.givenDate) : new Date(),
          personName: data.personName,
          amount: new Prisma.Decimal(data.amount),
          remarks: data.remarks,
          createdBy: (req as any).user?.name,
        },
      });

      return res.status(201).json({
        success: true,
        message: 'नकद राशि दी गई दर्ज की गई',
        data: record,
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/daily-expenses/daybook - Get complete Daybook / रोजनामचा (Opening, Inward, Outward, Closing) for a given date
router.get(
  '/daybook',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const dateStr = String(req.query.date || new Date().toISOString().split('T')[0]).slice(0, 10);
      const startOfDay = new Date(`${dateStr}T00:00:00.000Z`);
      const endOfDay = new Date(`${dateStr}T23:59:59.999Z`);

      // 1. Calculate opening balance (all prior cash inward minus all prior expenses)
      const priorInward = await prisma.cashGiven.findMany({
        where: { deletedAt: null, givenDate: { lt: startOfDay } },
        select: { amount: true },
      });
      const priorExpenses = await prisma.dailyExpense.findMany({
        where: { deletedAt: null, expenseDate: { lt: startOfDay } },
        select: { amount: true },
      });

      const totalPriorInward = priorInward.reduce((sum, c) => sum + Number(c.amount), 0);
      const totalPriorExpenses = priorExpenses.reduce((sum, e) => sum + Number(e.amount), 0);
      const openingBalance = Math.max(0, totalPriorInward - totalPriorExpenses);

      // 2. Fetch day's cash inward / receipts
      const dayCashInward = await prisma.cashGiven.findMany({
        where: { deletedAt: null, givenDate: { gte: startOfDay, lte: endOfDay } },
        orderBy: { givenDate: 'asc' },
      });

      // 3. Fetch day's expenses
      const dayExpenses = await prisma.dailyExpense.findMany({
        where: { deletedAt: null, expenseDate: { gte: startOfDay, lte: endOfDay } },
        orderBy: { expenseDate: 'asc' },
      });

      const totalInwardToday = dayCashInward.reduce((sum, c) => sum + Number(c.amount), 0);
      const totalGrossInward = openingBalance + totalInwardToday; // कुल आमद
      const totalExpensesToday = dayExpenses.reduce((sum, e) => sum + Number(e.amount), 0); // कुल खर्च
      const closingBalance = totalGrossInward - totalExpensesToday; // कुल शेष रहे

      return res.json({
        success: true,
        data: {
          date: dateStr,
          openingBalance,
          dayCashInward,
          dayExpenses,
          totalInwardToday,
          totalGrossInward,
          totalExpensesToday,
          closingBalance,
        },
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/daily-expenses/cash-given/:id - Delete cash inward record
router.delete(
  '/cash-given/:id',
  requireAuth,
  requirePermission('canDeleteMoney'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.cashGiven.delete({
        where: { id },
      });
      return res.json({ success: true, message: 'आवक / रोकड़ रिकॉर्ड हटाया गया' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/daily-expenses/balances - AUTO: Balance with each person = Cash given - Expenses
router.get(
  '/balances',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (_req: Request, res: Response) => {
    try {
      // 1. Fetch all cash given grouped by person
      const cashGivenList = await prisma.cashGiven.findMany({
        where: { deletedAt: null },
      });

      // 2. Fetch all expenses paid in CASH grouped by person
      const cashExpenses = await prisma.dailyExpense.findMany({
        where: { deletedAt: null, paymentMode: PaymentMode.CASH },
      });

      const balances: Record<string, { person: string; cashGiven: number; expensesPaid: number; balanceInHand: number }> = {};

      for (const cg of cashGivenList) {
        const p = cg.personName.trim();
        if (!balances[p]) {
          balances[p] = { person: p, cashGiven: 0, expensesPaid: 0, balanceInHand: 0 };
        }
        balances[p].cashGiven += Number(cg.amount);
      }

      for (const ex of cashExpenses) {
        const p = ex.paidBy.trim();
        if (!balances[p]) {
          balances[p] = { person: p, cashGiven: 0, expensesPaid: 0, balanceInHand: 0 };
        }
        balances[p].expensesPaid += Number(ex.amount);
      }

      // Calculate balanceInHand = cashGiven - expensesPaid
      for (const key of Object.keys(balances)) {
        balances[key].balanceInHand = balances[key].cashGiven - balances[key].expensesPaid;
      }

      return res.json({
        success: true,
        data: Object.values(balances),
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/daily-expenses/:id - Get single daily expense
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.dailyExpense.findUnique({
        where: { id },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Daily expense record not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/daily-expenses/:id - Update daily expense
router.put(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.dailyExpense.update({
        where: { id },
        data: {
          ...(b.expenseDate ? { expenseDate: new Date(b.expenseDate) } : {}),
          ...(b.expenseHead !== undefined ? { expenseHead: b.expenseHead } : {}),
          ...(b.amount !== undefined ? { amount: new Prisma.Decimal(b.amount) } : {}),
          ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
          ...(b.paidBy !== undefined ? { paidBy: b.paidBy } : {}),
          ...(b.partyId !== undefined ? { partyId: b.partyId || null } : {}),
          ...(b.settlementDate !== undefined
            ? { settlementDate: b.settlementDate ? new Date(b.settlementDate) : null }
            : {}),
          ...(b.receiptPhotoUrl !== undefined
            ? { receiptPhotoUrl: b.receiptPhotoUrl || null }
            : b.photoUrl !== undefined
            ? { receiptPhotoUrl: b.photoUrl || null }
            : {}),
          ...(b.remarks !== undefined ? { remarks: b.remarks || null } : {}),
        },
      });
      return res.json({ success: true, data: updated, message: 'खर्च रिकॉर्ड अपडेट किया गया' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/daily-expenses/:id - Owner only money deletion
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canDeleteMoney'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.dailyExpense.delete({
        where: { id },
      });
      return res.json({ success: true, message: 'खर्च रिकॉर्ड हटाया गया' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
