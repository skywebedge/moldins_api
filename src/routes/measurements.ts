import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

const router = express.Router();

const measurementSchema = z.object({
  siteId: z.string().min(1, 'साइट चयन आवश्यक है (Site is required)'),
  contractorId: z.string().min(1, 'ठेकेदार चयन आवश्यक है (Contractor is required)'),
  date: z.string().optional(),
  workDescription: z.string().min(1, 'कार्य विवरण आवश्यक है (Work description is required)'),
  unit: z.enum(['CUM', 'SQM']).default('CUM'),
  length: z.number().positive('लंबाई 0 से अधिक होनी चाहिए (Length must be > 0)'),
  width: z.number().positive('चौड़ाई 0 से अधिक होनी चाहिए (Width must be > 0)'),
  height: z.number().optional(), // Required for CUM
  rate: z.number().positive('दर 0 से अधिक होनी चाहिए (Rate must be > 0)'),
  paymentNow: z.number().min(0).default(0),
  photoUrl: z.string().optional(),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
  accuracy: z.number().optional(),
  isGpsMissing: z.boolean().default(false),
});

// GET /api/measurements - List paginated measurements with site & contractor details
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId, contractorId } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);
      const user = req.user!;
      const whereClause: Prisma.MeasurementWhereInput = {
        deletedAt: null,
        ...(siteId ? { siteId: String(siteId) } : {}),
        ...(contractorId ? { contractorId: String(contractorId) } : {}),
        ...(search
          ? {
              OR: [
                { workDescription: { contains: search } },
                { contractor: { name: { contains: search } } },
                { contractor: { nameHindi: { contains: search } } },
                { site: { name: { contains: search } } },
              ],
            }
          : {}),
      };

      if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
        whereClause.siteId = { in: user.assignedSiteIds };
      }

      const [measurements, agg] = await Promise.all([
        prisma.measurement.findMany({
          where: whereClause,
          skip,
          take: limit,
          select: {
            id: true,
            siteId: true,
            contractorId: true,
            date: true,
            workDescription: true,
            unit: true,
            length: true,
            width: true,
            height: true,
            quantity: true,
            rate: true,
            amount: true,
            paymentNow: true,
            todayBalance: true,
            cumulativeBalance: true,
            photoUrl: true,
            latitude: true,
            longitude: true,
            isGpsMissing: true,
            site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
            contractor: { select: { id: true, name: true, nameHindi: true, type: true, currentBalance: true } },
          },
          orderBy: { date: 'desc' },
        }),
        prisma.measurement.aggregate({
          where: whereClause,
          _sum: { amount: true, quantity: true, paymentNow: true },
          _count: { id: true },
        }),
      ]);

      const total = agg._count.id;

      return res.json({
        success: true,
        data: measurements,
        total,
        pagination: buildPaginationMeta(page, limit, total),
        summary: {
          totalCount: total,
          totalMeasuredAmount: Number(agg._sum.amount || 0),
          totalQuantity: Number(agg._sum.quantity || 0),
          totalPaidNow: Number(agg._sum.paymentNow || 0),
        },
      });
    } catch (error: any) {
      console.error('Error fetching measurements:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/measurements/:id
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const measurement = await prisma.measurement.findFirst({
        where: { id, deletedAt: null },
        include: {
          site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
          contractor: { select: { id: true, name: true, nameHindi: true, type: true, currentBalance: true } },
        },
      });

      if (!measurement) {
        return res.status(404).json({ success: false, error: 'मापन रिकॉर्ड नहीं मिला' });
      }

      return res.json({ success: true, data: measurement });
    } catch (error: any) {
      console.error('Error fetching measurement:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/measurements - Record Measurement + AUTO Volume/Area + AUTO Amount + AUTO Balance Recalculation
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const parsed = measurementSchema.parse(req.body);

      // Site Supervisor site isolation check
      if (req.user?.permissions.isRestrictedToAssignedSites && req.user.assignedSiteIds?.length > 0) {
        if (!req.user.assignedSiteIds.includes(parsed.siteId)) {
          return res.status(403).json({
            success: false,
            message: 'केवल अपनी आवंटित साइट के लिए माप दर्ज करने की अनुमति है (Restricted to assigned site)',
            code: 'FORBIDDEN_SITE_ISOLATION',
          });
        }
      }

      // Verify contractor exists
      const contractor = await prisma.contractor.findFirst({
        where: { id: parsed.contractorId, deletedAt: null },
      });
      if (!contractor) {
        return res.status(404).json({ success: false, error: 'ठेकेदार नहीं मिला (Contractor not found)' });
      }

      // AUTO Quantity Calculation:
      // cum = L x W x H; sqm = L x W
      let quantity = 0;
      if (parsed.unit === 'CUM') {
        const h = parsed.height ?? 1;
        quantity = parsed.length * parsed.width * h;
      } else {
        quantity = parsed.length * parsed.width;
      }

      // AUTO Amount = Qty x Rate
      const amount = quantity * parsed.rate;
      const paymentNow = parsed.paymentNow || 0;

      // AUTO Today balance = Amount - Payment now
      const todayBalance = amount - paymentNow;

      // Cumulative balance calculation
      const previousBalance = Number(contractor.currentBalance || 0);
      const cumulativeBalance = previousBalance + todayBalance;

      const measurementDate = parsed.date ? new Date(parsed.date) : new Date();

      const createdMeasurement = await prisma.$transaction(async (tx) => {
        // 1. Create Measurement record
        const m = await tx.measurement.create({
          data: {
            siteId: parsed.siteId,
            contractorId: parsed.contractorId,
            date: measurementDate,
            workDescription: parsed.workDescription,
            unit: parsed.unit,
            length: new Prisma.Decimal(parsed.length.toFixed(3)),
            width: new Prisma.Decimal(parsed.width.toFixed(3)),
            height: parsed.height !== undefined ? new Prisma.Decimal(parsed.height.toFixed(3)) : null,
            quantity: new Prisma.Decimal(quantity.toFixed(3)),
            rate: new Prisma.Decimal(parsed.rate.toFixed(2)),
            amount: new Prisma.Decimal(amount.toFixed(2)),
            paymentNow: new Prisma.Decimal(paymentNow.toFixed(2)),
            todayBalance: new Prisma.Decimal(todayBalance.toFixed(2)),
            cumulativeBalance: new Prisma.Decimal(cumulativeBalance.toFixed(2)),
            photoUrl: parsed.photoUrl,
            latitude: parsed.latitude ? new Prisma.Decimal(parsed.latitude) : null,
            longitude: parsed.longitude ? new Prisma.Decimal(parsed.longitude) : null,
            accuracy: parsed.accuracy ? new Prisma.Decimal(parsed.accuracy) : null,
            isGpsMissing: parsed.isGpsMissing,
            createdBy: req.user?.id,
          },
          include: {
            contractor: true,
            site: true,
          },
        });

        // 2. If immediate payment was given (paymentNow > 0), log SitePayment
        if (paymentNow > 0) {
          await tx.sitePayment.create({
            data: {
              siteId: parsed.siteId,
              contractorId: parsed.contractorId,
              type: contractor.type,
              personName: contractor.name,
              amount: new Prisma.Decimal(paymentNow.toFixed(2)),
              description: `नाप प्रविष्टि (#${m.id.slice(-6)}) पर तुरंत भुगतान (Instant payment on measurement)`,
              extraAmount: new Prisma.Decimal(0),
              totalAmount: new Prisma.Decimal(paymentNow.toFixed(2)),
              paymentMode: 'CASH',
              isApproved: true,
              approvedBy: req.user?.id,
              approvedAt: new Date(),
              createdBy: req.user?.id,
            },
          });
        }

        // 3. Update Contractor balances
        const newTotalMeasured = Number(contractor.totalMeasured) + amount;
        const newTotalPaid = Number(contractor.totalPaid) + paymentNow;
        const newCurrentBalance = newTotalMeasured - newTotalPaid;

        await tx.contractor.update({
          where: { id: contractor.id },
          data: {
            totalMeasured: new Prisma.Decimal(newTotalMeasured.toFixed(2)),
            totalPaid: new Prisma.Decimal(newTotalPaid.toFixed(2)),
            currentBalance: new Prisma.Decimal(newCurrentBalance.toFixed(2)),
          },
        });

        // 4. Audit Log
        await tx.auditLog.create({
          data: {
            entityType: 'MEASUREMENT',
            entityId: m.id,
            action: 'CREATE',
            userId: req.user?.id || 'system',
            userPhone: req.user?.phone || 'unknown',
            userRole: req.user?.role || 'SUPERVISOR',
            newValues: JSON.stringify({
              contractor: contractor.name,
              work: parsed.workDescription,
              quantity,
              unit: parsed.unit,
              amount,
              paymentNow,
              cumulativeBalance,
            }),
          },
        });

        return m;
      });

      return res.status(201).json({
        success: true,
        message: 'मापन प्रविष्टि सफलतापूर्वक दर्ज हुई एवं ठेकेदार खाता अपडेट किया गया',
        data: createdMeasurement,
      });
    } catch (error: any) {
      console.error('Error creating measurement:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/measurements/:id - Update measurement
router.put(
  '/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const length = b.length !== undefined ? Number(b.length) : undefined;
      const width = b.width !== undefined ? Number(b.width) : undefined;
      const height = b.height !== undefined ? Number(b.height) : undefined;
      const rate = b.rate !== undefined ? Number(b.rate) : undefined;

      const dataToUpdate: any = {
        ...(b.workDescription !== undefined ? { workDescription: b.workDescription } : {}),
        ...(b.unit !== undefined ? { unit: b.unit } : {}),
        ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
        ...(b.paymentNow !== undefined ? { paymentNow: Number(b.paymentNow) } : {}),
        ...(b.date ? { date: new Date(b.date) } : {}),
      };
      if (length !== undefined) dataToUpdate.length = length;
      if (width !== undefined) dataToUpdate.width = width;
      if (height !== undefined) dataToUpdate.height = height;
      if (rate !== undefined) dataToUpdate.rate = rate;

      // Recalculate quantity & amount if dimensions/rate changed
      if (length !== undefined || width !== undefined || height !== undefined || rate !== undefined) {
        const existing = await prisma.measurement.findUnique({ where: { id } });
        if (existing) {
          const l = length !== undefined ? length : Number(existing.length);
          const w = width !== undefined ? width : Number(existing.width);
          const h = height !== undefined ? height : (existing.height ? Number(existing.height) : 1);
          const r = rate !== undefined ? rate : Number(existing.rate);
          const qty = l * w * (h || 1);
          dataToUpdate.quantity = qty;
          dataToUpdate.amount = qty * r;
        }
      }

      const updated = await prisma.measurement.update({
        where: { id },
        data: dataToUpdate,
      });
      return res.json({ success: true, data: updated, message: 'मापन प्रविष्टि सफलतापूर्वक अपडेट की गई' });
    } catch (error: any) {
      console.error('Error updating measurement:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/measurements/:id
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const measurement = await prisma.measurement.findFirst({
        where: { id, deletedAt: null },
      });
      if (!measurement) {
        return res.status(404).json({ success: false, error: 'मापन प्रविष्टि नहीं मिली' });
      }

      await prisma.$transaction(async (tx) => {
        await tx.measurement.update({
          where: { id },
          data: { deletedAt: new Date() },
        });

        // Rollback contractor balances
        const contractor = await tx.contractor.findUnique({
          where: { id: measurement.contractorId },
        });
        if (contractor) {
          const newMeasured = Math.max(0, Number(contractor.totalMeasured) - Number(measurement.amount));
          const newPaid = Math.max(0, Number(contractor.totalPaid) - Number(measurement.paymentNow));
          await tx.contractor.update({
            where: { id: contractor.id },
            data: {
              totalMeasured: new Prisma.Decimal(newMeasured.toFixed(2)),
              totalPaid: new Prisma.Decimal(newPaid.toFixed(2)),
              currentBalance: new Prisma.Decimal((newMeasured - newPaid).toFixed(2)),
            },
          });
        }
      });

      return res.json({ success: true, message: 'मापन प्रविष्टि सफलतापूर्वक हटाई गई' });
    } catch (error: any) {
      console.error('Error deleting measurement:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
