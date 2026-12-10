import express, { Request, Response } from 'express';
import { Prisma, VehicleReadingType, PaymentMode } from '@prisma/client';
import { paymentModeField } from '../utils/paymentMode';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { archiveUniqueValue, isForeignKeyError, isUniqueConstraintError } from '../utils/deleteHelper';

const router = express.Router();

const vehicleMasterSchema = z.object({
  vehicleNumber: z.string().min(1, 'वाहन नंबर आवश्यक है (Vehicle number is required)'),
  vehicleType: z.string().min(1, 'वाहन का प्रकार आवश्यक है (Vehicle type is required)'),
  readingType: z.nativeEnum(VehicleReadingType).default(VehicleReadingType.KM),
  ownerName: z.string().optional().nullable(),
  isActive: z.boolean().default(true),
});

const vehicleLogSchema = z.object({
  vehicleId: z.string().min(1, 'वाहन चयन आवश्यक है (Vehicle is required)'),
  siteId: z.string().optional().nullable(),
  date: z.string().optional(),
  readingType: z.nativeEnum(VehicleReadingType).default(VehicleReadingType.KM),
  openingReading: z.number().min(0, 'ओपनिंग रीडिंग 0 या अधिक होनी चाहिए'),
  closingReading: z.number().min(0, 'क्लोजिंग रीडिंग 0 या अधिक होनी चाहिए'),
  dieselOpening: z.number().min(0).default(0),
  dieselAdded: z.number().min(0).default(0),
  dieselClosing: z.number().min(0).default(0),
  petrolAmount: z.number().min(0).default(0),
  paymentMode: paymentModeField(PaymentMode.CASH),
  driverName: z.string().optional().nullable(),
});

// GET /api/vehicles - List paginated vehicles
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { isActive } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);
      const whereClause: Prisma.VehicleWhereInput = {
        deletedAt: null,
        ...(isActive !== undefined ? { isActive: isActive === 'true' } : {}),
        ...(search
          ? {
              OR: [
                { vehicleNumber: { contains: search } },
                { vehicleType: { contains: search } },
                { ownerName: { contains: search } },
              ],
            }
          : {}),
      };

      const [vehicles, total] = await Promise.all([
        prisma.vehicle.findMany({
          where: whereClause,
          skip,
          take: limit,
          include: {
            _count: {
              select: { logs: true },
            },
          },
          orderBy: { vehicleNumber: 'asc' },
        }),
        prisma.vehicle.count({ where: whereClause }),
      ]);

      return res.json({
        success: true,
        data: vehicles,
        total,
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      console.error('Error fetching vehicles:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/vehicles - Register new vehicle
router.post(
  '/',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = vehicleMasterSchema.parse(req.body);

      const existing = await prisma.vehicle.findUnique({
        where: { vehicleNumber: validated.vehicleNumber },
      });

      if (existing) {
        if (!existing.deletedAt) {
          return res.status(400).json({
            success: false,
            error: `वाहन नंबर ${validated.vehicleNumber} पहले से पंजीकृत है (Vehicle number already exists)`,
          });
        }
        await prisma.vehicleLog.deleteMany({
          where: { vehicleId: existing.id, deletedAt: { not: null } },
        });
        try {
          await prisma.vehicle.delete({ where: { id: existing.id } });
        } catch (err) {
          if (!isForeignKeyError(err)) throw err;
          await prisma.vehicle.update({
            where: { id: existing.id },
            data: { vehicleNumber: archiveUniqueValue(existing.vehicleNumber, existing.id) },
          });
        }
      }

      const vehicle = await prisma.vehicle.create({
        data: {
          ...validated,
          createdBy: req.user?.id,
        },
      });

      return res.status(201).json({ success: true, data: vehicle });
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating vehicle:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/vehicles/logs - List paginated vehicle logs with summary KPIs
router.get(
  '/logs',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { vehicleId, siteId, startDate, endDate } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);
      const user = req.user!;

      const whereClause: Prisma.VehicleLogWhereInput = {
        deletedAt: null,
        ...(vehicleId ? { vehicleId: String(vehicleId) } : {}),
        ...(siteId ? { siteId: String(siteId) } : {}),
        ...(startDate || endDate
          ? {
              date: {
                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
              },
            }
          : {}),
        ...(search
          ? {
              OR: [
                { driverName: { contains: search } },
                { vehicle: { vehicleNumber: { contains: search } } },
                { vehicle: { vehicleType: { contains: search } } },
              ],
            }
          : {}),
      };

      if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
        whereClause.siteId = { in: user.assignedSiteIds };
      }

      const [logs, agg, runByReading, creditAgg] = await Promise.all([
        prisma.vehicleLog.findMany({
          where: whereClause,
          skip,
          take: limit,
          select: {
            id: true,
            vehicleId: true,
            siteId: true,
            date: true,
            readingType: true,
            openingReading: true,
            closingReading: true,
            runTotal: true,
            dieselOpening: true,
            dieselAdded: true,
            dieselClosing: true,
            dieselUsed: true,
            petrolAmount: true,
            paymentMode: true,
            driverName: true,
            vehicle: {
              select: {
                id: true,
                vehicleNumber: true,
                vehicleType: true,
                readingType: true,
                ownerName: true,
              },
            },
          },
          orderBy: { date: 'desc' },
        }),
        prisma.vehicleLog.aggregate({
          where: whereClause,
          _sum: { dieselUsed: true, dieselAdded: true, petrolAmount: true },
          _count: { id: true },
        }),
        prisma.vehicleLog.groupBy({
          by: ['readingType'],
          where: whereClause,
          _sum: { runTotal: true },
        }),
        prisma.vehicleLog.aggregate({
          where: { ...whereClause, paymentMode: PaymentMode.CREDIT },
          _sum: { petrolAmount: true },
        }),
      ]);

      let totalRunKm = 0;
      let totalRunHours = 0;
      runByReading.forEach((r) => {
        if (r.readingType === VehicleReadingType.KM) totalRunKm = Number(r._sum.runTotal || 0);
        else totalRunHours += Number(r._sum.runTotal || 0);
      });

      const total = agg._count.id;

      return res.json({
        success: true,
        data: logs,
        total,
        pagination: buildPaginationMeta(page, limit, total),
        summary: {
          totalLogs: total,
          totalRunKm,
          totalRunHours,
          totalDieselUsed: Number(agg._sum.dieselUsed || 0),
          totalDieselAdded: Number(agg._sum.dieselAdded || 0),
          totalPetrolAmount: Number(agg._sum.petrolAmount || 0),
          totalCreditPayable: Number(creditAgg._sum.petrolAmount || 0),
        },
      });
    } catch (error: any) {
      console.error('Error fetching vehicle logs:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/vehicles/logs - Record vehicle daily log with AUTO calculations
router.post(
  '/logs',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = vehicleLogSchema.parse(req.body);

      if (validated.closingReading < validated.openingReading) {
        return res.status(400).json({
          success: false,
          error: 'क्लोजिंग रीडिंग ओपनिंग से कम नहीं हो सकती (Closing reading cannot be less than opening reading)',
        });
      }

      // AUTO: Run = Closing - Opening
      const runTotal = new Prisma.Decimal(validated.closingReading).minus(
        new Prisma.Decimal(validated.openingReading)
      );

      // AUTO: Diesel used = Opening + Added - Closing
      const dieselOpeningDec = new Prisma.Decimal(validated.dieselOpening);
      const dieselAddedDec = new Prisma.Decimal(validated.dieselAdded);
      const dieselClosingDec = new Prisma.Decimal(validated.dieselClosing);

      const availableDiesel = dieselOpeningDec.plus(dieselAddedDec);
      if (dieselClosingDec.greaterThan(availableDiesel)) {
        return res.status(400).json({
          success: false,
          error: 'डीजल क्लोजिंग उपलब्ध डीजल (ओपनिंग + डाला गया) से अधिक नहीं हो सकता (Diesel closing exceeds available diesel)',
        });
      }

      const dieselUsed = availableDiesel.minus(dieselClosingDec);

      const log = await prisma.vehicleLog.create({
        data: {
          vehicleId: validated.vehicleId,
          siteId: validated.siteId || null,
          date: validated.date ? new Date(validated.date) : new Date(),
          readingType: validated.readingType,
          openingReading: validated.openingReading,
          closingReading: validated.closingReading,
          runTotal,
          dieselOpening: validated.dieselOpening,
          dieselAdded: validated.dieselAdded,
          dieselClosing: validated.dieselClosing,
          dieselUsed,
          petrolAmount: validated.petrolAmount,
          paymentMode: validated.paymentMode,
          driverName: validated.driverName || null,
          createdBy: req.user?.id,
        },
        include: {
          vehicle: true,
        },
      });

      return res.status(201).json({
        success: true,
        data: log,
        message: 'वाहन लॉग सफलतापूर्वक दर्ज किया गया (Vehicle log recorded successfully)',
      });
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating vehicle log:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/vehicles/logs/:id - Get specific vehicle log
router.get(
  '/logs/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const log = await prisma.vehicleLog.findUnique({
        where: { id },
        include: {
          vehicle: {
            select: {
              id: true,
              vehicleNumber: true,
              vehicleType: true,
              readingType: true,
              ownerName: true,
            },
          },
        },
      });
      if (!log || log.deletedAt) {
        return res.status(404).json({ success: false, error: 'Vehicle log not found' });
      }
      return res.json({ success: true, data: log });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/vehicles/:id - Get specific vehicle master
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const vehicle = await prisma.vehicle.findUnique({
        where: { id },
      });
      if (!vehicle || vehicle.deletedAt) {
        return res.status(404).json({ success: false, error: 'Vehicle not found' });
      }
      return res.json({ success: true, data: vehicle });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/vehicles/:id - Update vehicle master
router.put(
  '/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      if (b.vehicleNumber !== undefined) {
        const dup = await prisma.vehicle.findFirst({
          where: { vehicleNumber: b.vehicleNumber, id: { not: id } },
        });
        if (dup) {
          if (!dup.deletedAt) {
            return res.status(400).json({
              success: false,
              error: `वाहन नंबर ${b.vehicleNumber} पहले से पंजीकृत है (Vehicle number already exists)`,
            });
          }
          await prisma.vehicle.update({
            where: { id: dup.id },
            data: { vehicleNumber: archiveUniqueValue(dup.vehicleNumber, dup.id) },
          });
        }
      }
      const updated = await prisma.vehicle.update({
        where: { id },
        data: {
          ...(b.vehicleNumber !== undefined ? { vehicleNumber: b.vehicleNumber } : {}),
          ...(b.vehicleType !== undefined ? { vehicleType: b.vehicleType } : {}),
          ...(b.readingType ? { readingType: b.readingType } : {}),
          ...(b.ownerName !== undefined ? { ownerName: b.ownerName || null } : {}),
          ...(b.isActive !== undefined ? { isActive: Boolean(b.isActive) } : {}),
        },
      });
      return res.json({ success: true, data: updated, message: 'वाहन सफलतापूर्वक अपडेट किया गया' });
    } catch (error: any) {
      if (isUniqueConstraintError(error)) {
        return res.status(400).json({ success: false, error: 'वाहन नंबर पहले से पंजीकृत है (Vehicle number already exists)' });
      }
      console.error('Error updating vehicle:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/vehicles/logs/:id - Update vehicle log
router.put(
  '/logs/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const opening = b.openingReading !== undefined ? Number(b.openingReading) : undefined;
      const closing = b.closingReading !== undefined ? Number(b.closingReading) : undefined;
      const dOpen = b.dieselOpening !== undefined ? Number(b.dieselOpening) : undefined;
      const dAdd = b.dieselAdded !== undefined ? Number(b.dieselAdded) : undefined;
      const dClose = b.dieselClosing !== undefined ? Number(b.dieselClosing) : undefined;

      const dataToUpdate: any = {
        ...(b.vehicleId ? { vehicleId: b.vehicleId } : {}),
        ...(b.siteId !== undefined ? { siteId: b.siteId || null } : {}),
        ...(b.date ? { date: new Date(b.date) } : {}),
        ...(b.readingType ? { readingType: b.readingType } : {}),
        ...(b.petrolAmount !== undefined ? { petrolAmount: Number(b.petrolAmount) } : {}),
        ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
        ...(b.driverName !== undefined ? { driverName: b.driverName || null } : {}),
      };
      if (opening !== undefined) dataToUpdate.openingReading = opening;
      if (closing !== undefined) dataToUpdate.closingReading = closing;
      if (opening !== undefined && closing !== undefined) {
        dataToUpdate.runTotal = closing - opening;
      }
      if (dOpen !== undefined) dataToUpdate.dieselOpening = dOpen;
      if (dAdd !== undefined) dataToUpdate.dieselAdded = dAdd;
      if (dClose !== undefined) dataToUpdate.dieselClosing = dClose;
      if (dOpen !== undefined && dAdd !== undefined && dClose !== undefined) {
        dataToUpdate.dieselUsed = dOpen + dAdd - dClose;
      }

      const updated = await prisma.vehicleLog.update({
        where: { id },
        data: dataToUpdate,
      });
      return res.json({ success: true, data: updated, message: 'वाहन लॉग अपडेट किया गया' });
    } catch (error: any) {
      console.error('Error updating vehicle log:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/vehicles/logs/:id - Permanently delete vehicle log
router.delete(
  '/logs/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.vehicleLog.delete({
        where: { id },
      });
      return res.json({ success: true, message: 'वाहन लॉग हटाया गया' });
    } catch (error: any) {
      console.error('Error deleting vehicle log:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/vehicles/:id - Permanently delete vehicle (fallback to soft delete with released number if logs exist)
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const vehicle = await prisma.vehicle.findFirst({
        where: { id, deletedAt: null },
      });
      if (!vehicle) {
        return res.status(404).json({ success: false, error: 'वाहन नहीं मिला' });
      }

      await prisma.vehicleLog.deleteMany({
        where: { vehicleId: id, deletedAt: { not: null } },
      });

      try {
        await prisma.vehicle.delete({
          where: { id },
        });
      } catch (err) {
        if (!isForeignKeyError(err)) throw err;
        await prisma.vehicle.update({
          where: { id },
          data: {
            deletedAt: new Date(),
            isActive: false,
            vehicleNumber: archiveUniqueValue(vehicle.vehicleNumber, id),
          },
        });
      }

      return res.json({
        success: true,
        message: 'वाहन सफलतापूर्वक हटाया गया (Vehicle deleted successfully)',
      });
    } catch (error: any) {
      console.error('Error deleting vehicle:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
