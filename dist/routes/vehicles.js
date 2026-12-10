"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const client_1 = require("@prisma/client");
const paymentMode_1 = require("../utils/paymentMode");
const zod_1 = require("zod");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const pagination_1 = require("../utils/pagination");
const deleteHelper_1 = require("../utils/deleteHelper");
const router = express_1.default.Router();
const vehicleMasterSchema = zod_1.z.object({
    vehicleNumber: zod_1.z.string().min(1, 'वाहन नंबर आवश्यक है (Vehicle number is required)'),
    vehicleType: zod_1.z.string().min(1, 'वाहन का प्रकार आवश्यक है (Vehicle type is required)'),
    readingType: zod_1.z.nativeEnum(client_1.VehicleReadingType).default(client_1.VehicleReadingType.KM),
    ownerName: zod_1.z.string().optional().nullable(),
    isActive: zod_1.z.boolean().default(true),
});
const vehicleLogSchema = zod_1.z.object({
    vehicleId: zod_1.z.string().min(1, 'वाहन चयन आवश्यक है (Vehicle is required)'),
    siteId: zod_1.z.string().optional().nullable(),
    date: zod_1.z.string().optional(),
    readingType: zod_1.z.nativeEnum(client_1.VehicleReadingType).default(client_1.VehicleReadingType.KM),
    openingReading: zod_1.z.number().min(0, 'ओपनिंग रीडिंग 0 या अधिक होनी चाहिए'),
    closingReading: zod_1.z.number().min(0, 'क्लोजिंग रीडिंग 0 या अधिक होनी चाहिए'),
    dieselOpening: zod_1.z.number().min(0).default(0),
    dieselAdded: zod_1.z.number().min(0).default(0),
    dieselClosing: zod_1.z.number().min(0).default(0),
    petrolAmount: zod_1.z.number().min(0).default(0),
    paymentMode: (0, paymentMode_1.paymentModeField)(client_1.PaymentMode.CASH),
    driverName: zod_1.z.string().optional().nullable(),
});
// GET /api/vehicles - List paginated vehicles
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { isActive } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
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
            prisma_1.default.vehicle.findMany({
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
            prisma_1.default.vehicle.count({ where: whereClause }),
        ]);
        return res.json({
            success: true,
            data: vehicles,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching vehicles:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/vehicles - Register new vehicle
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = vehicleMasterSchema.parse(req.body);
        const existing = await prisma_1.default.vehicle.findUnique({
            where: { vehicleNumber: validated.vehicleNumber },
        });
        if (existing) {
            if (!existing.deletedAt) {
                return res.status(400).json({
                    success: false,
                    error: `वाहन नंबर ${validated.vehicleNumber} पहले से पंजीकृत है (Vehicle number already exists)`,
                });
            }
            await prisma_1.default.vehicleLog.deleteMany({
                where: { vehicleId: existing.id, deletedAt: { not: null } },
            });
            try {
                await prisma_1.default.vehicle.delete({ where: { id: existing.id } });
            }
            catch (err) {
                if (!(0, deleteHelper_1.isForeignKeyError)(err))
                    throw err;
                await prisma_1.default.vehicle.update({
                    where: { id: existing.id },
                    data: { vehicleNumber: (0, deleteHelper_1.archiveUniqueValue)(existing.vehicleNumber, existing.id) },
                });
            }
        }
        const vehicle = await prisma_1.default.vehicle.create({
            data: {
                ...validated,
                createdBy: req.user?.id,
            },
        });
        return res.status(201).json({ success: true, data: vehicle });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating vehicle:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/vehicles/logs - List paginated vehicle logs with summary KPIs
router.get('/logs', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { vehicleId, siteId, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const user = req.user;
        const whereClause = {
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
            prisma_1.default.vehicleLog.findMany({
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
            prisma_1.default.vehicleLog.aggregate({
                where: whereClause,
                _sum: { dieselUsed: true, dieselAdded: true, petrolAmount: true },
                _count: { id: true },
            }),
            prisma_1.default.vehicleLog.groupBy({
                by: ['readingType'],
                where: whereClause,
                _sum: { runTotal: true },
            }),
            prisma_1.default.vehicleLog.aggregate({
                where: { ...whereClause, paymentMode: client_1.PaymentMode.CREDIT },
                _sum: { petrolAmount: true },
            }),
        ]);
        let totalRunKm = 0;
        let totalRunHours = 0;
        runByReading.forEach((r) => {
            if (r.readingType === client_1.VehicleReadingType.KM)
                totalRunKm = Number(r._sum.runTotal || 0);
            else
                totalRunHours += Number(r._sum.runTotal || 0);
        });
        const total = agg._count.id;
        return res.json({
            success: true,
            data: logs,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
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
    }
    catch (error) {
        console.error('Error fetching vehicle logs:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/vehicles/logs - Record vehicle daily log with AUTO calculations
router.post('/logs', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = vehicleLogSchema.parse(req.body);
        if (validated.closingReading < validated.openingReading) {
            return res.status(400).json({
                success: false,
                error: 'क्लोजिंग रीडिंग ओपनिंग से कम नहीं हो सकती (Closing reading cannot be less than opening reading)',
            });
        }
        // AUTO: Run = Closing - Opening
        const runTotal = new client_1.Prisma.Decimal(validated.closingReading).minus(new client_1.Prisma.Decimal(validated.openingReading));
        // AUTO: Diesel used = Opening + Added - Closing
        const dieselOpeningDec = new client_1.Prisma.Decimal(validated.dieselOpening);
        const dieselAddedDec = new client_1.Prisma.Decimal(validated.dieselAdded);
        const dieselClosingDec = new client_1.Prisma.Decimal(validated.dieselClosing);
        const availableDiesel = dieselOpeningDec.plus(dieselAddedDec);
        if (dieselClosingDec.greaterThan(availableDiesel)) {
            return res.status(400).json({
                success: false,
                error: 'डीजल क्लोजिंग उपलब्ध डीजल (ओपनिंग + डाला गया) से अधिक नहीं हो सकता (Diesel closing exceeds available diesel)',
            });
        }
        const dieselUsed = availableDiesel.minus(dieselClosingDec);
        const log = await prisma_1.default.vehicleLog.create({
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
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating vehicle log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/vehicles/logs/:id - Get specific vehicle log
router.get('/logs/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const log = await prisma_1.default.vehicleLog.findUnique({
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
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/vehicles/:id - Get specific vehicle master
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const vehicle = await prisma_1.default.vehicle.findUnique({
            where: { id },
        });
        if (!vehicle || vehicle.deletedAt) {
            return res.status(404).json({ success: false, error: 'Vehicle not found' });
        }
        return res.json({ success: true, data: vehicle });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/vehicles/:id - Update vehicle master
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        if (b.vehicleNumber !== undefined) {
            const dup = await prisma_1.default.vehicle.findFirst({
                where: { vehicleNumber: b.vehicleNumber, id: { not: id } },
            });
            if (dup) {
                if (!dup.deletedAt) {
                    return res.status(400).json({
                        success: false,
                        error: `वाहन नंबर ${b.vehicleNumber} पहले से पंजीकृत है (Vehicle number already exists)`,
                    });
                }
                await prisma_1.default.vehicle.update({
                    where: { id: dup.id },
                    data: { vehicleNumber: (0, deleteHelper_1.archiveUniqueValue)(dup.vehicleNumber, dup.id) },
                });
            }
        }
        const updated = await prisma_1.default.vehicle.update({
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
    }
    catch (error) {
        if ((0, deleteHelper_1.isUniqueConstraintError)(error)) {
            return res.status(400).json({ success: false, error: 'वाहन नंबर पहले से पंजीकृत है (Vehicle number already exists)' });
        }
        console.error('Error updating vehicle:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/vehicles/logs/:id - Update vehicle log
router.put('/logs/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const opening = b.openingReading !== undefined ? Number(b.openingReading) : undefined;
        const closing = b.closingReading !== undefined ? Number(b.closingReading) : undefined;
        const dOpen = b.dieselOpening !== undefined ? Number(b.dieselOpening) : undefined;
        const dAdd = b.dieselAdded !== undefined ? Number(b.dieselAdded) : undefined;
        const dClose = b.dieselClosing !== undefined ? Number(b.dieselClosing) : undefined;
        const dataToUpdate = {
            ...(b.vehicleId ? { vehicleId: b.vehicleId } : {}),
            ...(b.siteId !== undefined ? { siteId: b.siteId || null } : {}),
            ...(b.date ? { date: new Date(b.date) } : {}),
            ...(b.readingType ? { readingType: b.readingType } : {}),
            ...(b.petrolAmount !== undefined ? { petrolAmount: Number(b.petrolAmount) } : {}),
            ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
            ...(b.driverName !== undefined ? { driverName: b.driverName || null } : {}),
        };
        if (opening !== undefined)
            dataToUpdate.openingReading = opening;
        if (closing !== undefined)
            dataToUpdate.closingReading = closing;
        if (opening !== undefined && closing !== undefined) {
            dataToUpdate.runTotal = closing - opening;
        }
        if (dOpen !== undefined)
            dataToUpdate.dieselOpening = dOpen;
        if (dAdd !== undefined)
            dataToUpdate.dieselAdded = dAdd;
        if (dClose !== undefined)
            dataToUpdate.dieselClosing = dClose;
        if (dOpen !== undefined && dAdd !== undefined && dClose !== undefined) {
            dataToUpdate.dieselUsed = dOpen + dAdd - dClose;
        }
        const updated = await prisma_1.default.vehicleLog.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'वाहन लॉग अपडेट किया गया' });
    }
    catch (error) {
        console.error('Error updating vehicle log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/vehicles/logs/:id - Permanently delete vehicle log
router.delete('/logs/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.vehicleLog.delete({
            where: { id },
        });
        return res.json({ success: true, message: 'वाहन लॉग हटाया गया' });
    }
    catch (error) {
        console.error('Error deleting vehicle log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/vehicles/:id - Permanently delete vehicle (fallback to soft delete with released number if logs exist)
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const vehicle = await prisma_1.default.vehicle.findFirst({
            where: { id, deletedAt: null },
        });
        if (!vehicle) {
            return res.status(404).json({ success: false, error: 'वाहन नहीं मिला' });
        }
        await prisma_1.default.vehicleLog.deleteMany({
            where: { vehicleId: id, deletedAt: { not: null } },
        });
        try {
            await prisma_1.default.vehicle.delete({
                where: { id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            await prisma_1.default.vehicle.update({
                where: { id },
                data: {
                    deletedAt: new Date(),
                    isActive: false,
                    vehicleNumber: (0, deleteHelper_1.archiveUniqueValue)(vehicle.vehicleNumber, id),
                },
            });
        }
        return res.json({
            success: true,
            message: 'वाहन सफलतापूर्वक हटाया गया (Vehicle deleted successfully)',
        });
    }
    catch (error) {
        console.error('Error deleting vehicle:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
