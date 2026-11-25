import express, { Request, Response } from 'express';
import { Prisma, VehicleReadingType, PaymentMode } from '@prisma/client';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';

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
  paymentMode: z.nativeEnum(PaymentMode).default(PaymentMode.CASH),
  driverName: z.string().optional().nullable(),
});

// GET /api/vehicles - List all vehicles
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { search, isActive } = req.query;
      const whereClause: Prisma.VehicleWhereInput = {
        deletedAt: null,
        ...(isActive !== undefined ? { isActive: isActive === 'true' } : {}),
        ...(search
          ? {
              OR: [
                { vehicleNumber: { contains: String(search) } },
                { vehicleType: { contains: String(search) } },
                { ownerName: { contains: String(search) } },
              ],
            }
          : {}),
      };

      const vehicles = await prisma.vehicle.findMany({
        where: whereClause,
        include: {
          _count: {
            select: { logs: true },
          },
        },
        orderBy: { vehicleNumber: 'asc' },
      });

      return res.json({ success: true, data: vehicles });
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
        return res.status(400).json({
          success: false,
          error: `वाहन नंबर ${validated.vehicleNumber} पहले से पंजीकृत है (Vehicle number already exists)`,
        });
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

// GET /api/vehicles/logs - List vehicle logs with summary KPIs
router.get(
  '/logs',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { vehicleId, siteId, startDate, endDate } = req.query;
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
      };

      if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
        whereClause.siteId = { in: user.assignedSiteIds };
      }

      const logs = await prisma.vehicleLog.findMany({
        where: whereClause,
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
        orderBy: { date: 'desc' },
      });

      // Calculate summary metrics
      let totalRunKm = new Prisma.Decimal(0);
      let totalRunHours = new Prisma.Decimal(0);
      let totalDieselUsed = new Prisma.Decimal(0);
      let totalDieselAdded = new Prisma.Decimal(0);
      let totalPetrolAmount = new Prisma.Decimal(0);
      let totalCreditPayable = new Prisma.Decimal(0);

      logs.forEach((log) => {
        if (log.readingType === VehicleReadingType.KM) {
          totalRunKm = totalRunKm.plus(log.runTotal);
        } else {
          totalRunHours = totalRunHours.plus(log.runTotal);
        }
        totalDieselUsed = totalDieselUsed.plus(log.dieselUsed);
        totalDieselAdded = totalDieselAdded.plus(log.dieselAdded);
        totalPetrolAmount = totalPetrolAmount.plus(log.petrolAmount);

        if (log.paymentMode === PaymentMode.CREDIT) {
          // Petrol or diesel in credit
          totalCreditPayable = totalCreditPayable.plus(log.petrolAmount);
        }
      });

      return res.json({
        success: true,
        data: logs,
        summary: {
          totalLogs: logs.length,
          totalRunKm: totalRunKm.toNumber(),
          totalRunHours: totalRunHours.toNumber(),
          totalDieselUsed: totalDieselUsed.toNumber(),
          totalDieselAdded: totalDieselAdded.toNumber(),
          totalPetrolAmount: totalPetrolAmount.toNumber(),
          totalCreditPayable: totalCreditPayable.toNumber(),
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
          vehicle: true,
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

// DELETE /api/vehicles/logs/:id - Soft delete vehicle log
router.delete(
  '/logs/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.vehicleLog.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'वाहन लॉग हटाया गया' });
    } catch (error: any) {
      console.error('Error deleting vehicle log:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/vehicles/:id - Soft delete vehicle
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

      await prisma.vehicle.update({
        where: { id },
        data: { deletedAt: new Date(), isActive: false },
      });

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
