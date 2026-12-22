"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const daily_production_1 = require("./daily-production");
const pagination_1 = require("../utils/pagination");
const auditHelper_1 = require("../utils/auditHelper");
const router = express_1.default.Router();
const mouldBreakageSchema = zod_1.z.object({
    breakageDate: zod_1.z.string().optional(),
    mouldName: zod_1.z.string().min(1, 'मोल्ड का नाम आवश्यक है (Mould name is required)'),
    mouldCategory: zod_1.z.string().min(1, 'मोल्ड श्रेणी आवश्यक है (Mould category is required)'),
    piecesBroken: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
        message: 'टूटे हुए नग शून्य से अधिक होने चाहिए (Broken pieces must be > 0)',
    }),
    ratePerPiece: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().default(0),
    amount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional(),
    remarks: zod_1.z.string().optional().nullable(),
    productId: zod_1.z.string().optional().nullable(),
});
const electricityReadingSchema = zod_1.z.object({
    readingDate: zod_1.z.string().optional(),
    meterNumber: zod_1.z.string().optional().nullable(),
    previousMeter: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) >= 0, {
        message: 'पिछला मीटर शून्य या अधिक होना चाहिए (Previous meter must be >= 0)',
    }),
    todayMeter: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) >= 0, {
        message: 'आज का मीटर शून्य या अधिक होना चाहिए (Today meter must be >= 0)',
    }),
    billExpense: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
});
// ==========================================
// 1. MOULD BREAKAGE ENDPOINTS
// ==========================================
// GET /api/breakage-electricity/breakage - List paginated breakage logs
router.get('/breakage', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { category, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(category ? { mouldCategory: String(category) } : {}),
            ...(startDate || endDate
                ? {
                    breakageDate: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
            ...(search
                ? {
                    OR: [
                        { mouldName: { contains: search } },
                        { mouldCategory: { contains: search } },
                        { remarks: { contains: search } },
                    ],
                }
                : {}),
        };
        const [breakages, total] = await Promise.all([
            prisma_1.default.mouldBreakage.findMany({
                where,
                orderBy: { breakageDate: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.mouldBreakage.count({ where }),
        ]);
        return res.json({
            success: true,
            data: breakages,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching mould breakages:', error);
        return res.status(500).json({
            success: false,
            error: 'टूट-फूट डेटा लोड करने में त्रुटि (Error fetching mould breakages)',
            details: error.message,
        });
    }
});
// POST /api/breakage-electricity/breakage - Record mould breakage
router.post('/breakage', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = mouldBreakageSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                error: parsed.error.issues[0]?.message || 'मान्य डेटा दर्ज करें',
                details: parsed.error.issues,
            });
        }
        const data = parsed.data;
        const piecesBroken = new client_1.Prisma.Decimal(data.piecesBroken);
        const ratePerPiece = new client_1.Prisma.Decimal(Number(data.ratePerPiece) || 0);
        const computedAmount = data.amount !== undefined && data.amount !== ''
            ? new client_1.Prisma.Decimal(Number(data.amount) || 0)
            : piecesBroken.mul(ratePerPiece);
        const result = await prisma_1.default.$transaction(async (tx) => {
            // 1. Create breakage record
            const breakage = await tx.mouldBreakage.create({
                data: {
                    breakageDate: data.breakageDate ? new Date(data.breakageDate) : new Date(),
                    mouldName: data.mouldName,
                    mouldCategory: data.mouldCategory,
                    piecesBroken,
                    ratePerPiece,
                    amount: computedAmount,
                    remarks: data.remarks,
                    createdBy: req.user?.name || 'Factory Manager',
                },
            });
            // 2. If linked to finished product, create StockMovement of type BREAKAGE
            if (data.productId) {
                const product = await tx.product.findUnique({
                    where: { id: data.productId },
                });
                if (product) {
                    await tx.stockMovement.create({
                        data: {
                            itemType: client_1.StockItemType.FINISHED_PRODUCT,
                            itemId: data.productId,
                            movementType: client_1.StockMovementType.BREAKAGE,
                            quantity: new client_1.Prisma.Decimal(-Math.abs(Number(piecesBroken))),
                            unit: product.unit || 'nos',
                            referenceType: 'MOULD_BREAKAGE',
                            referenceId: breakage.id,
                            notes: `मोल्ड टूट-फूट: ${data.mouldName} (${piecesBroken} नग)`,
                            createdBy: req.user?.name || 'Factory Manager',
                        },
                    });
                    await (0, daily_production_1.syncProductStock)(tx, data.productId);
                }
            }
            // 3. Audit log
            await tx.auditLog.create({
                data: {
                    entityType: 'MOULD_BREAKAGE',
                    entityId: breakage.id,
                    action: client_1.AuditAction.CREATE,
                    userId: req.user?.id,
                    userPhone: req.user?.phone,
                    userRole: req.user?.role,
                    newValues: {
                        mouldName: data.mouldName,
                        mouldCategory: data.mouldCategory,
                        piecesBroken: Number(piecesBroken),
                    },
                },
            });
            return breakage;
        });
        return res.status(201).json({
            success: true,
            message: 'मोल्ड टूट-फूट सफलतापूर्वक दर्ज हुई (Mould breakage recorded successfully)',
            data: result,
        });
    }
    catch (error) {
        console.error('Error recording mould breakage:', error);
        return res.status(500).json({
            success: false,
            error: 'मोल्ड टूट-फूट दर्ज करने में त्रुटि (Failed to record mould breakage)',
            details: error.message,
        });
    }
});
// GET /api/breakage-electricity/breakage/:id - Get single breakage record
router.get('/breakage/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const breakage = await prisma_1.default.mouldBreakage.findFirst({
            where: { id, deletedAt: null },
        });
        if (!breakage) {
            return res.status(404).json({
                success: false,
                error: 'मोल्ड टूट-फूट रिकॉर्ड नहीं मिला (Mould breakage record not found)',
            });
        }
        return res.json({ success: true, data: breakage });
    }
    catch (error) {
        console.error('Error fetching mould breakage:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/breakage-electricity/breakage/:id - Update breakage
router.put('/breakage/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const bDate = b.breakageDate || b.date;
        const updated = await prisma_1.default.$transaction(async (tx) => {
            const existingRec = await tx.mouldBreakage.findUnique({ where: { id } });
            const nextPieces = b.piecesBroken !== undefined
                ? Number(b.piecesBroken) || 0
                : Number(existingRec?.piecesBroken || 0);
            const nextRate = b.ratePerPiece !== undefined
                ? Number(b.ratePerPiece) || 0
                : Number(existingRec?.ratePerPiece || 0);
            const nextAmount = b.amount !== undefined && b.amount !== ''
                ? Number(b.amount) || 0
                : nextPieces * nextRate;
            const rec = await tx.mouldBreakage.update({
                where: { id },
                data: {
                    ...(bDate ? { breakageDate: new Date(bDate) } : {}),
                    ...(b.mouldName !== undefined ? { mouldName: b.mouldName } : {}),
                    ...(b.mouldCategory !== undefined ? { mouldCategory: b.mouldCategory } : {}),
                    ...(b.piecesBroken !== undefined ? { piecesBroken: new client_1.Prisma.Decimal(nextPieces) } : {}),
                    ...(b.ratePerPiece !== undefined ? { ratePerPiece: new client_1.Prisma.Decimal(nextRate) } : {}),
                    ...(b.piecesBroken !== undefined || b.ratePerPiece !== undefined || b.amount !== undefined
                        ? { amount: new client_1.Prisma.Decimal(nextAmount) }
                        : {}),
                    ...(b.remarks !== undefined ? { remarks: b.remarks || null } : {}),
                },
            });
            if (b.piecesBroken !== undefined) {
                const linkedMovs = await tx.stockMovement.findMany({
                    where: { referenceType: 'MOULD_BREAKAGE', referenceId: id, deletedAt: null },
                });
                if (linkedMovs.length > 0) {
                    await tx.stockMovement.updateMany({
                        where: { referenceType: 'MOULD_BREAKAGE', referenceId: id, deletedAt: null },
                        data: { quantity: new client_1.Prisma.Decimal(-Math.abs(Number(b.piecesBroken) || 0)) },
                    });
                    for (const m of linkedMovs) {
                        if (m.itemType === client_1.StockItemType.FINISHED_PRODUCT) {
                            await (0, daily_production_1.syncProductStock)(tx, m.itemId);
                        }
                    }
                }
            }
            return rec;
        });
        return res.json({ success: true, data: updated, message: 'मोल्ड टूट-फूट अपडेट हुई' });
    }
    catch (error) {
        console.error('Error updating mould breakage:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/breakage-electricity/breakage/:id - Soft delete breakage
router.delete('/breakage/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.mouldBreakage.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({
                success: false,
                error: 'रिकॉर्ड नहीं मिला (Record not found)',
            });
        }
        await prisma_1.default.$transaction(async (tx) => {
            const linkedMovements = await tx.stockMovement.findMany({
                where: {
                    referenceType: 'MOULD_BREAKAGE',
                    referenceId: id,
                    deletedAt: null,
                },
            });
            if (linkedMovements.length > 0) {
                await tx.stockMovement.deleteMany({
                    where: {
                        referenceType: 'MOULD_BREAKAGE',
                        referenceId: id,
                    },
                });
                for (const mov of linkedMovements) {
                    if (mov.itemType === client_1.StockItemType.FINISHED_PRODUCT) {
                        await (0, daily_production_1.syncProductStock)(tx, mov.itemId);
                    }
                }
            }
            await tx.mouldBreakage.delete({
                where: { id },
            });
            await tx.auditLog.create({
                data: {
                    entityType: 'MOULD_BREAKAGE',
                    entityId: id,
                    action: client_1.AuditAction.DELETE,
                    userId: req.user?.id,
                    userPhone: req.user?.phone,
                    userRole: req.user?.role,
                    previousValues: existing,
                },
            });
        });
        return res.json({
            success: true,
            message: 'मोल्ड टूट-फूट रिकॉर्ड हटा दिया गया (Breakage record deleted)',
        });
    }
    catch (error) {
        console.error('Error deleting mould breakage:', error);
        return res.status(500).json({
            success: false,
            error: 'हटाने में त्रुटि (Failed to delete record)',
            details: error.message,
        });
    }
});
// ==========================================
// 2. ELECTRICITY READING ENDPOINTS
// ==========================================
// GET /api/breakage-electricity/electricity/latest - Get latest reading
router.get('/electricity/latest', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (_req, res) => {
    try {
        const latest = await prisma_1.default.electricityReading.findFirst({
            where: { deletedAt: null },
            orderBy: { readingDate: 'desc' },
        });
        return res.json({
            success: true,
            data: latest,
        });
    }
    catch (error) {
        console.error('Error getting latest reading:', error);
        return res.status(500).json({
            success: false,
            error: 'नवीनतम मीटर रीडिंग लोड करने में त्रुटि',
            details: error.message,
        });
    }
});
// GET /api/breakage-electricity/electricity - List electricity readings
router.get('/electricity', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(search ? { meterNumber: { contains: search } } : {}),
            ...(startDate || endDate
                ? {
                    readingDate: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
        };
        const [readings, total] = await Promise.all([
            prisma_1.default.electricityReading.findMany({
                where,
                orderBy: { readingDate: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.electricityReading.count({ where }),
        ]);
        return res.json({
            success: true,
            data: readings,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching electricity readings:', error);
        return res.status(500).json({
            success: false,
            error: 'मीटर रीडिंग डेटा लोड करने में त्रुटि (Error fetching meter readings)',
            details: error.message,
        });
    }
});
// POST /api/breakage-electricity/electricity - Record electricity reading
router.post('/electricity', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = electricityReadingSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                error: parsed.error.issues[0]?.message || 'मान्य डेटा दर्ज करें',
                details: parsed.error.issues,
            });
        }
        const data = parsed.data;
        const prev = new client_1.Prisma.Decimal(data.previousMeter);
        const today = new client_1.Prisma.Decimal(data.todayMeter);
        if (today.lt(prev)) {
            return res.status(400).json({
                success: false,
                error: 'आज की रीडिंग पिछली रीडिंग से कम नहीं हो सकती (Today meter cannot be less than previous meter)',
            });
        }
        // Server-side AUTO calculation: Units consumed = Today - Previous
        const unitsConsumed = today.sub(prev);
        const billExpense = new client_1.Prisma.Decimal(data.billExpense || 0);
        const reading = await prisma_1.default.electricityReading.create({
            data: {
                readingDate: data.readingDate ? new Date(data.readingDate) : new Date(),
                meterNumber: data.meterNumber || 'MAIN-01',
                previousMeter: prev,
                todayMeter: today,
                unitsConsumed,
                billExpense,
                createdBy: req.user?.name || 'Factory Manager',
            },
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'ELECTRICITY_READING',
            entityId: reading.id,
            action: client_1.AuditAction.CREATE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            newValues: {
                previousMeter: Number(prev),
                todayMeter: Number(today),
                unitsConsumed: Number(unitsConsumed),
                billExpense: Number(billExpense),
            },
        });
        return res.status(201).json({
            success: true,
            message: 'बिजली मीटर रीडिंग दर्ज हुई (Electricity reading recorded successfully)',
            data: reading,
        });
    }
    catch (error) {
        console.error('Error creating electricity reading:', error);
        return res.status(500).json({
            success: false,
            error: 'रीडिंग दर्ज करने में त्रुटि (Failed to record electricity reading)',
            details: error.message,
        });
    }
});
// GET /api/breakage-electricity/electricity/:id - Single reading details
router.get('/electricity/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const reading = await prisma_1.default.electricityReading.findFirst({
            where: { id, deletedAt: null },
        });
        if (!reading) {
            return res.status(404).json({
                success: false,
                error: 'मीटर रीडिंग रिकॉर्ड नहीं मिला (Reading not found)',
            });
        }
        return res.json({ success: true, data: reading });
    }
    catch (error) {
        console.error('Error fetching reading:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/breakage-electricity/electricity/:id - Update electricity reading
router.put('/electricity/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const prev = b.previousMeter !== undefined ? Number(b.previousMeter) : (b.openingKwh !== undefined ? Number(b.openingKwh) : undefined);
        const today = b.todayMeter !== undefined ? Number(b.todayMeter) : (b.closingKwh !== undefined ? Number(b.closingKwh) : undefined);
        const bill = b.billExpense !== undefined ? Number(b.billExpense) : undefined;
        const dataToUpdate = {
            ...(b.readingDate ? { readingDate: new Date(b.readingDate) } : {}),
            ...(b.meterNumber !== undefined ? { meterNumber: b.meterNumber || null } : {}),
        };
        if (prev !== undefined)
            dataToUpdate.previousMeter = new client_1.Prisma.Decimal(prev);
        if (today !== undefined)
            dataToUpdate.todayMeter = new client_1.Prisma.Decimal(today);
        if (bill !== undefined)
            dataToUpdate.billExpense = new client_1.Prisma.Decimal(bill);
        if (prev !== undefined || today !== undefined) {
            const existing = await prisma_1.default.electricityReading.findUnique({ where: { id } });
            if (existing) {
                const p = prev !== undefined ? prev : Number(existing.previousMeter);
                const t = today !== undefined ? today : Number(existing.todayMeter);
                const units = Math.max(0, t - p);
                dataToUpdate.unitsConsumed = new client_1.Prisma.Decimal(units);
            }
        }
        const updated = await prisma_1.default.electricityReading.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'मीटर रीडिंग अपडेट हुई' });
    }
    catch (error) {
        console.error('Error updating electricity reading:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/breakage-electricity/electricity/:id - Soft delete reading
router.delete('/electricity/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.electricityReading.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({
                success: false,
                error: 'मीटर रीडिंग रिकॉर्ड नहीं मिला (Reading not found)',
            });
        }
        await prisma_1.default.electricityReading.delete({
            where: { id },
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'ELECTRICITY_READING',
            entityId: id,
            action: client_1.AuditAction.DELETE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
        });
        return res.json({
            success: true,
            message: 'मीटर रीडिंग रिकॉर्ड हटा दिया गया (Reading record deleted)',
        });
    }
    catch (error) {
        console.error('Error deleting electricity reading:', error);
        return res.status(500).json({
            success: false,
            error: 'हटाने में त्रुटि (Failed to delete reading)',
            details: error.message,
        });
    }
});
exports.default = router;
