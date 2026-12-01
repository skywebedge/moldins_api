import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

const router = express.Router();

const sitePaymentSchema = z.object({
  siteId: z.string().min(1, 'साइट चयन आवश्यक है (Site is required)'),
  contractorId: z.string().optional(),
  type: z.enum(['CONTRACTOR', 'LABOUR', 'SUB_CONTRACTOR']).default('CONTRACTOR'),
  personName: z.string().min(1, 'नाम आवश्यक है (Person name is required)'),
  amount: z.number().positive('भुगतान राशि 0 से अधिक होनी चाहिए (Amount must be > 0)'),
  description: z.string().min(1, 'भुगतान विवरण आवश्यक है (Description is required)'),
  extraAmount: z.number().min(0).default(0),
  extraNote: z.string().optional(),
  paymentMode: z.enum(['CASH', 'CREDIT', 'BANK', 'ONLINE']).default('CASH'),
});

// GET /api/site-payments - List paginated payments with site and contractor details
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId, contractorId, type, status } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);
      const user = req.user!;
      const whereClause: Prisma.SitePaymentWhereInput = {
        deletedAt: null,
        ...(siteId ? { siteId: String(siteId) } : {}),
        ...(contractorId ? { contractorId: String(contractorId) } : {}),
        ...(type ? { type: String(type) as any } : {}),
        ...(status === 'APPROVED' ? { isApproved: true } : status === 'PENDING' ? { isApproved: false } : {}),
        ...(search
          ? {
              OR: [
                { personName: { contains: search } },
                { description: { contains: search } },
                { site: { name: { contains: search } } },
              ],
            }
          : {}),
      };

      if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
        whereClause.siteId = { in: user.assignedSiteIds };
      }

      const [payments, agg, pendingCount] = await Promise.all([
        prisma.sitePayment.findMany({
          where: whereClause,
          skip,
          take: limit,
          select: {
            id: true,
            siteId: true,
            contractorId: true,
            type: true,
            personName: true,
            amount: true,
            description: true,
            extraAmount: true,
            extraNote: true,
            totalAmount: true,
            paymentMode: true,
            isApproved: true,
            approvedBy: true,
            approvedAt: true,
            createdAt: true,
            site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
            contractor: { select: { id: true, name: true, nameHindi: true, currentBalance: true } },
          },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.sitePayment.aggregate({
          where: whereClause,
          _sum: { totalAmount: true },
          _count: { id: true },
        }),
        prisma.sitePayment.count({
          where: { ...whereClause, isApproved: false },
        }),
      ]);

      const total = agg._count.id;

      return res.json({
        success: true,
        data: payments,
        total,
        pagination: buildPaginationMeta(page, limit, total),
        summary: {
          totalCount: total,
          totalPaid: Number(agg._sum.totalAmount || 0),
          pendingCount,
          approvedCount: Math.max(0, total - pendingCount),
        },
      });
    } catch (error: any) {
      console.error('Error fetching site payments:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-payments - Record Payment + AUTO Total + Contractor Balance Reduction
router.post(
  '/',
  requireAuth,
  requirePermission('canManagePayments'),
  async (req: Request, res: Response) => {
    try {
      const parsed = sitePaymentSchema.parse(req.body);

      const amount = parsed.amount;
      const extraAmount = parsed.extraAmount || 0;
      const totalAmount = amount + extraAmount;

      const isManagerOrOwner = req.user?.role === 'OWNER' || req.user?.role === 'SITE_MANAGER';

      const payment = await prisma.$transaction(async (tx) => {
        // 1. Create SitePayment
        const p = await tx.sitePayment.create({
          data: {
            siteId: parsed.siteId,
            contractorId: parsed.contractorId,
            type: parsed.type,
            personName: parsed.personName,
            amount: new Prisma.Decimal(amount.toFixed(2)),
            description: parsed.description,
            extraAmount: new Prisma.Decimal(extraAmount.toFixed(2)),
            extraNote: parsed.extraNote,
            totalAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
            paymentMode: parsed.paymentMode,
            isApproved: isManagerOrOwner, // Automatically approved if manager/owner
            approvedBy: isManagerOrOwner ? req.user?.id : null,
            approvedAt: isManagerOrOwner ? new Date() : null,
            createdBy: req.user?.id,
          },
          include: {
            site: true,
            contractor: true,
          },
        });

        // 2. Reduce Contractor's Balance if approved and linked to contractor
        if (parsed.contractorId && isManagerOrOwner) {
          const contractor = await tx.contractor.findUnique({
            where: { id: parsed.contractorId },
          });
          if (contractor) {
            const newTotalPaid = Number(contractor.totalPaid) + totalAmount;
            const newBalance = Number(contractor.totalMeasured) - newTotalPaid;

            await tx.contractor.update({
              where: { id: contractor.id },
              data: {
                totalPaid: new Prisma.Decimal(newTotalPaid.toFixed(2)),
                currentBalance: new Prisma.Decimal(newBalance.toFixed(2)),
              },
            });
          }
        }

        // 3. Audit Log
        await tx.auditLog.create({
          data: {
            entityType: 'SITE_PAYMENT',
            entityId: p.id,
            action: 'CREATE',
            userId: req.user?.id || 'system',
            userPhone: req.user?.phone || 'unknown',
            userRole: req.user?.role || 'SUPERVISOR',
            newValues: JSON.stringify({
              person: parsed.personName,
              type: parsed.type,
              amount,
              extraAmount,
              totalAmount,
              isApproved: isManagerOrOwner,
            }),
          },
        });

        return p;
      });

      return res.status(201).json({
        success: true,
        message: 'ठेकेदार / लेबर भुगतान प्रविष्टि सफलतापूर्वक दर्ज हुई',
        data: payment,
      });
    } catch (error: any) {
      console.error('Error recording site payment:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// GET /api/site-payments/:id - Get payment details
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const payment = await prisma.sitePayment.findUnique({
        where: { id },
        include: {
          site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
          contractor: { select: { id: true, name: true, nameHindi: true, currentBalance: true } },
        },
      });
      if (!payment || payment.deletedAt) {
        return res.status(404).json({ success: false, error: 'Payment record not found' });
      }
      return res.json({ success: true, data: payment });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/site-payments/:id - Update payment details
router.put(
  '/:id',
  requireAuth,
  requirePermission('canManagePayments'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;

      const existing = await prisma.sitePayment.findUnique({ where: { id } });
      if (!existing || existing.deletedAt) {
        return res.status(404).json({ success: false, error: 'भुगतान रिकॉर्ड नहीं मिला' });
      }

      const amount = b.amount !== undefined ? Number(b.amount) : Number(existing.amount);
      const extraAmount = b.extraAmount !== undefined ? Number(b.extraAmount) : Number(existing.extraAmount);
      const totalAmount = amount + extraAmount;

      const updated = await prisma.sitePayment.update({
        where: { id },
        data: {
          ...(b.siteId ? { siteId: b.siteId } : {}),
          ...(b.contractorId !== undefined ? { contractorId: b.contractorId || null } : {}),
          ...(b.personName !== undefined ? { personName: b.personName } : {}),
          ...(b.type ? { type: b.type } : {}),
          amount,
          extraAmount,
          totalAmount,
          ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
          ...(b.description !== undefined ? { description: b.description } : {}),
          ...(b.extraNote !== undefined ? { extraNote: b.extraNote } : {}),
        },
      });

      return res.json({ success: true, message: 'भुगतान विवरण अपडेट हुआ', data: updated });
    } catch (error: any) {
      console.error('Error updating site payment:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/site-payments/:id/approve - Approve pending payment
router.put(
  '/:id/approve',
  requireAuth,
  requirePermission('canApprovePayments'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      const payment = await prisma.$transaction(async (tx) => {
        const p = await tx.sitePayment.findUnique({ where: { id } });
        if (!p) throw new Error('भुगतान रिकॉर्ड नहीं मिला');
        if (p.isApproved) throw new Error('यह भुगतान पहले से स्वीकृत है');

        const updated = await tx.sitePayment.update({
          where: { id },
          data: {
            isApproved: true,
            approvedBy: req.user?.id,
            approvedAt: new Date(),
          },
        });

        // Reduce contractor balance upon approval
        if (p.contractorId) {
          const contractor = await tx.contractor.findUnique({
            where: { id: p.contractorId },
          });
          if (contractor) {
            const newTotalPaid = Number(contractor.totalPaid) + Number(p.totalAmount);
            const newBalance = Number(contractor.totalMeasured) - newTotalPaid;

            await tx.contractor.update({
              where: { id: contractor.id },
              data: {
                totalPaid: new Prisma.Decimal(newTotalPaid.toFixed(2)),
                currentBalance: new Prisma.Decimal(newBalance.toFixed(2)),
              },
            });
          }
        }

        return updated;
      });

      return res.json({
        success: true,
        message: 'भुगतान स्वीकृत हुआ एवं ठेकेदार खाता अपडेट किया गया',
        data: payment,
      });
    } catch (error: any) {
      console.error('Error approving payment:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/site-payments/:id - Owner only money deletion
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canDeleteMoney'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const payment = await prisma.sitePayment.findFirst({
        where: { id, deletedAt: null },
      });
      if (!payment) {
        return res.status(404).json({ success: false, error: 'भुगतान रिकॉर्ड नहीं मिला' });
      }

      await prisma.$transaction(async (tx) => {
        await tx.sitePayment.update({
          where: { id },
          data: { deletedAt: new Date() },
        });

        // Rollback contractor balance if it was approved
        if (payment.contractorId && payment.isApproved) {
          const contractor = await tx.contractor.findUnique({
            where: { id: payment.contractorId },
          });
          if (contractor) {
            const newTotalPaid = Math.max(0, Number(contractor.totalPaid) - Number(payment.totalAmount));
            const newBalance = Number(contractor.totalMeasured) - newTotalPaid;
            await tx.contractor.update({
              where: { id: contractor.id },
              data: {
                totalPaid: new Prisma.Decimal(newTotalPaid.toFixed(2)),
                currentBalance: new Prisma.Decimal(newBalance.toFixed(2)),
              },
            });
          }
        }
      });

      return res.json({ success: true, message: 'भुगतान रिकॉर्ड सफलतापूर्वक हटाया गया' });
    } catch (error: any) {
      console.error('Error deleting site payment:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
