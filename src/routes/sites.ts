import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { archiveUniqueValue, isForeignKeyError, isUniqueConstraintError } from '../utils/deleteHelper';

const router = express.Router();

const siteSchema = z.object({
  name: z.string().min(1, 'साइट का नाम आवश्यक है (Site name is required)'),
  nameHindi: z.string().optional(),
  workOrderNo: z.string().min(1, 'वर्क ऑर्डर नंबर आवश्यक है (Work order number is required)'),
  department: z.string().min(1, 'विभाग (Department) आवश्यक है (e.g. NHAI, PWD)'),
  orderValue: z.number().positive('ऑर्डर मूल्य सकारात्मक होना चाहिए (Order value must be > 0)'),
  tenderRateBelowAbove: z.number().default(0), // % below (-) or above (+)
  deductionPct: z.number().min(0).max(100).default(0), // % deduction e.g. 2%
  startDate: z.string().min(1, 'आरंभ तिथि आवश्यक है (Start date is required)'),
  completionDate: z.string().min(1, 'समाप्ति तिथि आवश्यक है (Completion date is required)'),
  status: z.enum(['PLANNING', 'ACTIVE', 'COMPLETED', 'ON_HOLD']).optional(),
  location: z.string().optional(),
  assignedSupervisorId: z.string().optional(),
  boqFileUrl: z.string().optional(),
  estimateFileUrl: z.string().optional(),
  customMilestones: z
    .array(
      z.object({
        milestoneNumber: z.number().min(1).max(6),
        name: z.string(),
        date: z.string(),
        percentage: z.number(),
        remarks: z.string().optional(),
      })
    )
    .optional(),
});

// Helper to compute automatic milestone schedule
function calculateDefaultMilestones(startDate: Date, completionDate: Date, orderValue: number) {
  const diffTime = completionDate.getTime() - startDate.getTime();
  const defaultPercentages = [15, 20, 20, 20, 15, 10]; // Sum = 100%
  const romanNumbers = ['I', 'II', 'III', 'IV', 'V', 'VI'];

  return defaultPercentages.map((pct, idx) => {
    const fraction = (idx + 1) / 6;
    const milestoneDate = new Date(startDate.getTime() + diffTime * fraction);
    const amount = (orderValue * pct) / 100;

    return {
      milestoneNumber: idx + 1,
      name: `माइलस्टोन ${romanNumbers[idx]} (Milestone ${romanNumbers[idx]})`,
      date: milestoneDate,
      percentage: new Prisma.Decimal(pct),
      amount: new Prisma.Decimal(amount.toFixed(2)),
      status: 'PENDING' as const,
      remarks: `${pct}% निर्माण कार्य पूर्णता लक्ष्य`,
    };
  });
}

// GET /api/sites - List paginated active sites with milestone & inventory count
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const user = req.user!;
      const { page, limit, skip, search } = parsePagination(req.query);
      const { status } = req.query;

      const whereClause: Prisma.SiteWhereInput = {
        deletedAt: null,
        ...(status && status !== 'ALL' ? { status: String(status) as any } : {}),
        ...(search
          ? {
              OR: [
                { name: { contains: search } },
                { workOrderNo: { contains: search } },
                { department: { contains: search } },
                { location: { contains: search } },
              ],
            }
          : {}),
      };

      // Supervisor restriction to assigned sites
      if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
        whereClause.id = { in: user.assignedSiteIds };
      }

      const [sites, agg] = await Promise.all([
        prisma.site.findMany({
          where: whereClause,
          skip,
          take: limit,
          select: {
            id: true,
            name: true,
            nameHindi: true,
            workOrderNo: true,
            department: true,
            orderValue: true,
            tenderRateBelowAbove: true,
            deductionPct: true,
            deductionAmount: true,
            netOrderValue: true,
            startDate: true,
            completionDate: true,
            status: true,
            location: true,
            assignedSupervisorId: true,
            createdAt: true,
            milestones: {
              where: { deletedAt: null },
              select: {
                id: true,
                milestoneNumber: true,
                name: true,
                date: true,
                percentage: true,
                amount: true,
                status: true,
                remarks: true,
              },
              orderBy: { milestoneNumber: 'asc' },
            },
            _count: {
              select: {
                purchases: true,
                inventories: true,
                measurements: true,
                payments: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        }),
        prisma.site.aggregate({
          where: whereClause,
          _sum: { orderValue: true, deductionAmount: true, netOrderValue: true },
          _count: { id: true },
        }),
      ]);

      const total = agg._count.id;

      return res.json({
        success: true,
        data: sites,
        total,
        pagination: buildPaginationMeta(page, limit, total),
        summary: {
          totalSites: total,
          totalOrderValue: Number(agg._sum.orderValue || 0),
          totalDeductions: Number(agg._sum.deductionAmount || 0),
          totalNetValue: Number(agg._sum.netOrderValue || 0),
        },
      });
    } catch (error: any) {
      console.error('Error fetching sites:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/sites/:id - Get specific site details
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const site = await prisma.site.findFirst({
        where: { id, deletedAt: null },
        include: {
          milestones: {
            where: { deletedAt: null },
            orderBy: { milestoneNumber: 'asc' },
          },
          purchases: {
            where: { deletedAt: null },
            select: {
              id: true,
              challanNo: true,
              date: true,
              supplierName: true,
              totalAmount: true,
              items: {
                select: { id: true, itemName: true, quantity: true, unit: true, rate: true, amount: true },
              },
            },
            orderBy: { date: 'desc' },
            take: 10,
          },
          inventories: {
            where: { deletedAt: null },
            orderBy: { currentStock: 'desc' },
          },
        },
      });

      if (!site) {
        return res.status(404).json({ success: false, error: 'साइट नहीं मिली (Site not found)' });
      }

      return res.json({ success: true, data: site });
    } catch (error: any) {
      console.error('Error fetching site details:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/sites - Create Site + Auto Deduction + Auto 6 Milestones Schedule
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const parsed = siteSchema.parse(req.body);

      // Check duplicate workOrderNo (including legacy soft-deleted sites)
      const existing = await prisma.site.findFirst({
        where: { workOrderNo: parsed.workOrderNo },
      });
      if (existing) {
        if (!existing.deletedAt) {
          return res.status(400).json({
            success: false,
            error: `वर्क ऑर्डर नंबर "${parsed.workOrderNo}" पहले से दर्ज है`,
          });
        }
        await prisma.site.update({
          where: { id: existing.id },
          data: { workOrderNo: archiveUniqueValue(existing.workOrderNo, existing.id) },
        });
      }

      const orderValue = parsed.orderValue;
      const deductionPct = parsed.deductionPct;
      const deductionAmount = (orderValue * deductionPct) / 100;
      const netOrderValue = orderValue - deductionAmount;

      const startDate = new Date(parsed.startDate);
      const completionDate = new Date(parsed.completionDate);

      // Milestones calculation
      let milestonesData;
      if (parsed.customMilestones && parsed.customMilestones.length === 6) {
        milestonesData = parsed.customMilestones.map((m) => ({
          milestoneNumber: m.milestoneNumber,
          name: m.name,
          date: new Date(m.date),
          percentage: new Prisma.Decimal(m.percentage),
          amount: new Prisma.Decimal(((orderValue * m.percentage) / 100).toFixed(2)),
          status: 'PENDING' as const,
          remarks: m.remarks,
        }));
      } else {
        milestonesData = calculateDefaultMilestones(startDate, completionDate, orderValue);
      }

      const createdSite = await prisma.$transaction(async (tx) => {
        const site = await tx.site.create({
          data: {
            name: parsed.name,
            nameHindi: parsed.nameHindi || parsed.name,
            workOrderNo: parsed.workOrderNo,
            department: parsed.department,
            orderValue: new Prisma.Decimal(orderValue),
            tenderRateBelowAbove: new Prisma.Decimal(parsed.tenderRateBelowAbove),
            deductionPct: new Prisma.Decimal(deductionPct),
            deductionAmount: new Prisma.Decimal(deductionAmount.toFixed(2)),
            netOrderValue: new Prisma.Decimal(netOrderValue.toFixed(2)),
            startDate,
            completionDate,
            location: parsed.location,
            assignedSupervisorId: parsed.assignedSupervisorId,
            boqFileUrl: parsed.boqFileUrl,
            estimateFileUrl: parsed.estimateFileUrl,
            createdBy: req.user?.id,
            milestones: {
              create: milestonesData,
            },
          },
          include: {
            milestones: {
              orderBy: { milestoneNumber: 'asc' },
            },
          },
        });

        // Audit log
        await tx.auditLog.create({
          data: {
            entityType: 'SITE',
            entityId: site.id,
            action: 'CREATE',
            userId: req.user?.id || 'system',
            userPhone: req.user?.phone || 'unknown',
            userRole: req.user?.role || 'OWNER',
            newValues: JSON.stringify({
              name: site.name,
              workOrderNo: site.workOrderNo,
              orderValue,
              netOrderValue,
            }),
          },
        });

        return site;
      });

      return res.status(201).json({
        success: true,
        message: 'नई निर्माण साइट एवं माइलस्टोन अनुसूची सफलतापूर्वक बनाई गई',
        data: createdSite,
      });
    } catch (error: any) {
      if (isUniqueConstraintError(error)) {
        return res.status(400).json({ success: false, error: 'वर्क ऑर्डर नंबर पहले से दर्ज है' });
      }
      console.error('Error creating site:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/sites/:id - Update Site details
router.put(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const parsed = siteSchema.partial().parse(req.body);

      const existing = await prisma.site.findFirst({
        where: { id, deletedAt: null },
      });
      if (!existing) {
        return res.status(404).json({ success: false, error: 'साइट नहीं मिली' });
      }

      if (parsed.workOrderNo) {
        const dupSite = await prisma.site.findFirst({
          where: { workOrderNo: parsed.workOrderNo, id: { not: id } },
        });
        if (dupSite) {
          if (!dupSite.deletedAt) {
            return res.status(400).json({
              success: false,
              error: `वर्क ऑर्डर नंबर "${parsed.workOrderNo}" पहले से दर्ज है`,
            });
          }
          await prisma.site.update({
            where: { id: dupSite.id },
            data: { workOrderNo: archiveUniqueValue(dupSite.workOrderNo, dupSite.id) },
          });
        }
      }

      const orderValue = parsed.orderValue ?? Number(existing.orderValue);
      const deductionPct = parsed.deductionPct ?? Number(existing.deductionPct);
      const deductionAmount = (orderValue * deductionPct) / 100;
      const netOrderValue = orderValue - deductionAmount;

      const updatedSite = await prisma.site.update({
        where: { id },
        data: {
          ...(parsed.name ? { name: parsed.name } : {}),
          ...(parsed.nameHindi ? { nameHindi: parsed.nameHindi } : {}),
          ...(parsed.workOrderNo ? { workOrderNo: parsed.workOrderNo } : {}),
          ...(parsed.department ? { department: parsed.department } : {}),
          ...(parsed.orderValue !== undefined ? { orderValue: new Prisma.Decimal(orderValue) } : {}),
          ...(parsed.tenderRateBelowAbove !== undefined
            ? { tenderRateBelowAbove: new Prisma.Decimal(parsed.tenderRateBelowAbove) }
            : {}),
          deductionPct: new Prisma.Decimal(deductionPct),
          deductionAmount: new Prisma.Decimal(deductionAmount.toFixed(2)),
          netOrderValue: new Prisma.Decimal(netOrderValue.toFixed(2)),
          ...(parsed.startDate ? { startDate: new Date(parsed.startDate) } : {}),
          ...(parsed.completionDate ? { completionDate: new Date(parsed.completionDate) } : {}),
          ...(parsed.status ? { status: parsed.status } : {}),
          ...(parsed.location ? { location: parsed.location } : {}),
          ...(parsed.assignedSupervisorId ? { assignedSupervisorId: parsed.assignedSupervisorId } : {}),
          ...(parsed.boqFileUrl ? { boqFileUrl: parsed.boqFileUrl } : {}),
          ...(parsed.estimateFileUrl ? { estimateFileUrl: parsed.estimateFileUrl } : {}),
        },
        include: {
          milestones: {
            where: { deletedAt: null },
            orderBy: { milestoneNumber: 'asc' },
          },
        },
      });

      return res.json({
        success: true,
        message: 'साइट विवरण सफलतापूर्वक अपडेट हुआ',
        data: updatedSite,
      });
    } catch (error: any) {
      if (isUniqueConstraintError(error)) {
        return res.status(400).json({ success: false, error: 'वर्क ऑर्डर नंबर पहले से दर्ज है' });
      }
      console.error('Error updating site:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/sites/:siteId/milestones/:milestoneId - Update milestone status or date
router.put(
  '/:siteId/milestones/:milestoneId',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId, milestoneId } = req.params;
      const { status, remarks, date } = req.body;

      const updated = await prisma.siteMilestone.update({
        where: { id: milestoneId, siteId },
        data: {
          ...(status ? { status } : {}),
          ...(remarks ? { remarks } : {}),
          ...(date ? { date: new Date(date) } : {}),
        },
      });

      return res.json({
        success: true,
        message: 'माइलस्टोन प्रगति सफलतापूर्वक अपडेट हुई',
        data: updated,
      });
    } catch (error: any) {
      console.error('Error updating milestone:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/sites/:id - Permanently delete site (fallback to soft delete if inter-site transfers exist)
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const existing = await prisma.site.findUnique({ where: { id } });
      if (!existing || existing.deletedAt) {
        return res.status(404).json({ success: false, error: 'साइट नहीं मिली (Site not found)' });
      }

      try {
        await prisma.site.delete({
          where: { id },
        });
      } catch (err) {
        if (!isForeignKeyError(err)) throw err;
        await prisma.site.update({
          where: { id },
          data: {
            deletedAt: new Date(),
            workOrderNo: archiveUniqueValue(existing.workOrderNo, id),
          },
        });
      }
      return res.json({ success: true, message: 'साइट सफलतापूर्वक हटाई गई' });
    } catch (error: any) {
      console.error('Error deleting site:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
