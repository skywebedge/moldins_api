"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.syncRawMaterialStock = syncRawMaterialStock;
const express_1 = __importDefault(require("express"));
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const pagination_1 = require("../utils/pagination");
const auditHelper_1 = require("../utils/auditHelper");
const openingStockHelper_1 = require("../utils/openingStockHelper");
const factory_dashboard_1 = require("./factory-dashboard");
const production_capacity_1 = require("./production-capacity");
const router = express_1.default.Router();
router.use((req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        res.on('finish', () => {
            if (res.statusCode < 400) {
                (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
                (0, production_capacity_1.invalidateCapacityKpisCache)();
            }
        });
    }
    next();
});
const materialEntrySchema = zod_1.z.object({
    entryType: zod_1.z.nativeEnum(client_1.MaterialEntryType).default(client_1.MaterialEntryType.INWARD),
    entryDate: zod_1.z.string().optional(),
    challanNo: zod_1.z.string().optional().nullable(),
    supplierId: zod_1.z.string().optional().nullable(),
    rawMaterialId: zod_1.z.string().optional(),
    rawMaterialName: zod_1.z.string().optional(),
    rawMaterialUnit: zod_1.z.string().optional(),
    quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
        message: 'मात्रा शून्य से अधिक होनी चाहिए',
    }),
    rate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    vehicleNumber: zod_1.z.string().optional().nullable(),
    grossWeight: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    emptyTrolley: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    photoUrl: zod_1.z.string().optional().nullable(),
    isGpsMissing: zod_1.z.boolean().default(false),
    latitude: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    longitude: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    accuracy: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
});
// Helper: Recompute raw material current stock from StockMovement ledger
async function syncRawMaterialStock(tx, rawMaterialId) {
    const totalStock = await (0, openingStockHelper_1.computeSyncedStock)(tx, client_1.StockItemType.RAW_MATERIAL, rawMaterialId);
    await tx.rawMaterial.update({
        where: { id: rawMaterialId },
        data: { currentStock: totalStock },
    });
    return totalStock;
}
// GET /api/material-entries - List paginated inward / usage entries
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { entryType, rawMaterialId, supplierId, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(entryType ? { entryType: entryType } : {}),
            ...(rawMaterialId ? { rawMaterialId: String(rawMaterialId) } : {}),
            ...(supplierId ? { supplierId: String(supplierId) } : {}),
            ...(startDate || endDate
                ? {
                    entryDate: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
            ...(search
                ? {
                    OR: [
                        { challanNo: { contains: search } },
                        { vehicleNumber: { contains: search } },
                        { rawMaterial: { name: { contains: search } } },
                        { supplier: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [entries, total] = await Promise.all([
            prisma_1.default.materialEntry.findMany({
                where,
                orderBy: { entryDate: 'desc' },
                skip,
                take: limit,
                include: {
                    rawMaterial: {
                        select: { id: true, name: true, nameHindi: true, unit: true, currentStock: true },
                    },
                    supplier: {
                        select: { id: true, name: true, nameHindi: true, phone: true },
                    },
                },
            }),
            prisma_1.default.materialEntry.count({ where }),
        ]);
        return res.json({
            success: true,
            data: entries,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching material entries:', error);
        return res.status(500).json({ success: false, message: 'माल आवक/खपत सूची लोड नहीं हो सकी' });
    }
});
// GET /api/material-entries/:id - Single entry details
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const entry = await prisma_1.default.materialEntry.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: {
                rawMaterial: true,
                supplier: true,
            },
        });
        if (!entry) {
            return res.status(404).json({ success: false, message: 'एंट्री नहीं मिली' });
        }
        return res.json({ success: true, data: entry });
    }
    catch (error) {
        console.error('Error fetching material entry:', error);
        return res.status(500).json({ success: false, message: 'एंट्री लोड नहीं हो सकी' });
    }
});
// POST /api/material-entries - Create inward or usage entry
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageStock'), async (req, res) => {
    try {
        const parsed = materialEntrySchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'गलत जानकारी दर्ज की गई है',
                errors: parsed.error.errors,
            });
        }
        const { entryType, entryDate, challanNo, supplierId, rawMaterialId, rawMaterialName, rawMaterialUnit, quantity, rate, vehicleNumber, grossWeight, emptyTrolley, photoUrl, isGpsMissing, latitude, longitude, accuracy, } = parsed.data;
        // 1. Fetch or auto-create raw material
        let rawMaterial = rawMaterialId
            ? await prisma_1.default.rawMaterial.findFirst({
                where: { id: rawMaterialId, deletedAt: null },
            })
            : null;
        if (!rawMaterial && rawMaterialName && rawMaterialName.trim()) {
            const cleanName = rawMaterialName.trim();
            const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
            const cleanNorm = norm(cleanName);
            const allActive = await prisma_1.default.rawMaterial.findMany({
                where: { deletedAt: null },
            });
            rawMaterial =
                allActive.find((m) => m.name.trim().toLowerCase() === cleanName.toLowerCase()) ||
                    allActive.find((m) => cleanNorm && norm(m.name) === cleanNorm) ||
                    null;
            if (!rawMaterial) {
                let defaultCat = await prisma_1.default.materialCategory.findFirst({
                    where: { deletedAt: null },
                    orderBy: { createdAt: 'asc' },
                });
                if (!defaultCat) {
                    defaultCat = await prisma_1.default.materialCategory.create({
                        data: { name: 'General', nameHindi: 'सामान्य' },
                    });
                }
                const unitUp = String(rawMaterialUnit || 'KG').toUpperCase().trim();
                const resolvedUnit = unitUp === 'TON' || unitUp === 'TONNE'
                    ? client_1.MaterialUnit.TONNE
                    : unitUp === 'CFT'
                        ? client_1.MaterialUnit.CFT
                        : unitUp === 'GRAM' || unitUp === 'GM'
                            ? client_1.MaterialUnit.GRAM
                            : unitUp === 'NOS' || unitUp === 'PCS' || unitUp === 'BAGS'
                                ? client_1.MaterialUnit.NOS
                                : unitUp === 'LITRE' || unitUp === 'LTR'
                                    ? client_1.MaterialUnit.LITRE
                                    : client_1.MaterialUnit.KG;
                rawMaterial = await prisma_1.default.rawMaterial.create({
                    data: {
                        name: cleanName,
                        categoryId: defaultCat.id,
                        unit: resolvedUnit,
                        avgPurchaseRate: new client_1.Prisma.Decimal(rate || 0),
                        currentStock: new client_1.Prisma.Decimal(0),
                        minStock: new client_1.Prisma.Decimal(0),
                        createdBy: req.user?.id,
                    },
                });
            }
        }
        if (!rawMaterial) {
            return res.status(404).json({ success: false, message: 'कच्चा माल नहीं मिला' });
        }
        const resolvedRawMaterialId = rawMaterial.id;
        const qtyNum = new client_1.Prisma.Decimal(quantity);
        const rateNum = new client_1.Prisma.Decimal(rate || 0);
        // AUTO calculation 1: Amount = Qty * Rate
        const amountNum = qtyNum.mul(rateNum);
        // AUTO calculation 2: Net weight = Gross - Empty (if weights entered)
        let netWeightNum = null;
        if (grossWeight !== undefined && emptyTrolley !== undefined && grossWeight !== null && emptyTrolley !== null && grossWeight !== '') {
            const gross = new client_1.Prisma.Decimal(grossWeight);
            const empty = new client_1.Prisma.Decimal(emptyTrolley || 0);
            netWeightNum = gross.sub(empty);
        }
        // 2. Execute Transaction: Create Entry + Immutable StockMovement + Sync Stock Balance
        const result = await prisma_1.default.$transaction(async (tx) => {
            // a. Create MaterialEntry
            const entry = await tx.materialEntry.create({
                data: {
                    entryType,
                    entryDate: entryDate ? new Date(entryDate) : new Date(),
                    challanNo: challanNo || null,
                    supplierId: supplierId || null,
                    rawMaterialId: resolvedRawMaterialId,
                    quantity: qtyNum,
                    rate: rateNum,
                    amount: amountNum,
                    vehicleNumber: vehicleNumber || null,
                    grossWeight: grossWeight ? new client_1.Prisma.Decimal(grossWeight) : null,
                    emptyTrolley: emptyTrolley ? new client_1.Prisma.Decimal(emptyTrolley) : null,
                    netWeight: netWeightNum,
                    photoUrl: photoUrl || null,
                    isGpsMissing: isGpsMissing || false,
                    createdBy: req.user?.id,
                },
                include: {
                    rawMaterial: true,
                    supplier: true,
                },
            });
            // b. Create Immutable StockMovement
            // Inward = positive delta (+), Usage = negative delta (-)
            const movementDelta = entryType === client_1.MaterialEntryType.INWARD ? qtyNum : qtyNum.negated();
            await tx.stockMovement.create({
                data: {
                    itemType: client_1.StockItemType.RAW_MATERIAL,
                    itemId: resolvedRawMaterialId,
                    movementType: entryType === client_1.MaterialEntryType.INWARD
                        ? client_1.StockMovementType.INWARD
                        : client_1.StockMovementType.USAGE,
                    quantity: movementDelta,
                    unit: rawMaterial.unit,
                    rate: rateNum,
                    referenceType: 'MATERIAL_ENTRY',
                    referenceId: entry.id,
                    notes: `${entryType === client_1.MaterialEntryType.INWARD ? 'आवक (Inward)' : 'खपत (Usage)'} चालान #${challanNo || '—'}${vehicleNumber ? ` गाड़ी #${vehicleNumber}` : ''}`,
                    createdBy: req.user?.id,
                },
            });
            // c. Sync stock ledger balance into raw_materials cache
            const updatedBalance = await syncRawMaterialStock(tx, resolvedRawMaterialId);
            // d. If Inward with positive rate, update average purchase rate
            if (entryType === client_1.MaterialEntryType.INWARD && rateNum.gt(0)) {
                await tx.rawMaterial.update({
                    where: { id: resolvedRawMaterialId },
                    data: { avgPurchaseRate: rateNum },
                });
            }
            // e. If Photo uploaded, save Attachment record with GPS
            if (photoUrl) {
                await tx.attachment.create({
                    data: {
                        entityType: 'MATERIAL_ENTRY',
                        entityId: entry.id,
                        fileName: challanNo ? `Challan_${challanNo}` : `Entry_${entry.id}`,
                        fileUrl: photoUrl,
                        fileType: 'image',
                        latitude: latitude ? new client_1.Prisma.Decimal(latitude) : null,
                        longitude: longitude ? new client_1.Prisma.Decimal(longitude) : null,
                        accuracy: accuracy ? new client_1.Prisma.Decimal(accuracy) : null,
                        capturedAt: new Date(),
                    },
                });
            }
            return { entry, updatedBalance };
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'MATERIAL_ENTRY',
            entityId: result.entry.id,
            action: client_1.AuditAction.CREATE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            newValues: result.entry,
            reason: `${entryType === client_1.MaterialEntryType.INWARD ? 'माल आवक' : 'माल खपत'} दर्ज की गई: ${rawMaterial.name} (${qtyNum} ${rawMaterial.unit})`,
        });
        return res.status(201).json({
            success: true,
            data: result.entry,
            currentStock: result.updatedBalance,
            message: `${entryType === client_1.MaterialEntryType.INWARD ? 'माल आवक' : 'खपत'} सुरक्षित हो गई। नया स्टॉक: ${result.updatedBalance} ${rawMaterial.unit}`,
        });
    }
    catch (error) {
        console.error('Error creating material entry:', error);
        return res.status(500).json({ success: false, message: 'एंट्री सेव नहीं हो पाई: ' + error.message });
    }
});
// DELETE /api/material-entries/:id - Permanently delete entry and reverse stock movement
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageStock'), async (req, res) => {
    try {
        const existing = await prisma_1.default.materialEntry.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: { rawMaterial: true },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'एंट्री नहीं मिली' });
        }
        // Transaction to permanently delete entry & linked stock movement, then re-sync stock
        await prisma_1.default.$transaction(async (tx) => {
            // 1. Delete existing movement
            await tx.stockMovement.deleteMany({
                where: {
                    referenceType: 'MATERIAL_ENTRY',
                    referenceId: req.params.id,
                },
            });
            // 2. Permanently delete entry
            await tx.materialEntry.delete({
                where: { id: req.params.id },
            });
            // 3. Re-sync raw material stock ledger
            await syncRawMaterialStock(tx, existing.rawMaterialId);
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'MATERIAL_ENTRY',
            entityId: existing.id,
            action: client_1.AuditAction.DELETE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
            reason: `माल एंट्री हटाई गई: ${existing.rawMaterial?.name} (${existing.quantity})`,
        });
        return res.json({
            success: true,
            message: 'एंट्री हटा दी गई और स्टॉक स्वतः सही हो गया',
        });
    }
    catch (error) {
        console.error('Error deleting material entry:', error);
        return res.status(500).json({ success: false, message: 'एंट्री नहीं हटाई जा सकी' });
    }
});
// PUT /api/material-entries/:id - Edit material entry & re-sync stock
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageStock'), async (req, res) => {
    try {
        const { id } = req.params;
        const { entryType, entryDate, challanNo, supplierId, rawMaterialId, rawMaterialName, rawMaterialUnit, quantity, rate, vehicleNumber, grossWeight, emptyTrolley, photoUrl, } = req.body;
        const existing = await prisma_1.default.materialEntry.findFirst({
            where: { id, deletedAt: null },
            include: { rawMaterial: true },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'एंट्री नहीं मिली (Entry not found)' });
        }
        const updated = await prisma_1.default.$transaction(async (tx) => {
            const oldMatId = existing.rawMaterialId;
            const targetMatId = rawMaterialId || oldMatId;
            const targetType = entryType || existing.entryType;
            const qtyNum = quantity !== undefined ? new client_1.Prisma.Decimal(quantity) : existing.quantity;
            const rateNum = rate !== undefined ? new client_1.Prisma.Decimal(rate) : existing.rate;
            const amountNum = qtyNum.mul(rateNum);
            let netWeightNum = existing.netWeight;
            if (grossWeight !== undefined || emptyTrolley !== undefined) {
                const gw = grossWeight !== undefined ? Number(grossWeight) : (existing.grossWeight ? Number(existing.grossWeight) : 0);
                const et = emptyTrolley !== undefined ? Number(emptyTrolley) : (existing.emptyTrolley ? Number(existing.emptyTrolley) : 0);
                if (gw > 0) {
                    netWeightNum = new client_1.Prisma.Decimal(gw - et);
                }
            }
            const updatedEntry = await tx.materialEntry.update({
                where: { id },
                data: {
                    ...(entryType !== undefined ? { entryType: targetType } : {}),
                    ...(entryDate ? { entryDate: new Date(entryDate) } : {}),
                    ...(challanNo !== undefined ? { challanNo: challanNo || null } : {}),
                    ...(supplierId !== undefined ? { supplierId: supplierId || null } : {}),
                    ...(rawMaterialId !== undefined ? { rawMaterialId: targetMatId } : {}),
                    ...(quantity !== undefined ? { quantity: qtyNum } : {}),
                    ...(rate !== undefined ? { rate: rateNum } : {}),
                    amount: amountNum,
                    ...(vehicleNumber !== undefined ? { vehicleNumber: vehicleNumber || null } : {}),
                    ...(grossWeight !== undefined ? { grossWeight: grossWeight ? new client_1.Prisma.Decimal(grossWeight) : null } : {}),
                    ...(emptyTrolley !== undefined ? { emptyTrolley: emptyTrolley ? new client_1.Prisma.Decimal(emptyTrolley) : null } : {}),
                    netWeight: netWeightNum,
                    ...(photoUrl !== undefined ? { photoUrl: photoUrl || null } : {}),
                },
                include: { rawMaterial: true, supplier: true },
            });
            // Update associated stock movement if quantity, rate, material, or type changed
            const movementDelta = targetType === client_1.MaterialEntryType.INWARD ? qtyNum : qtyNum.negated();
            await tx.stockMovement.updateMany({
                where: {
                    referenceType: 'MATERIAL_ENTRY',
                    referenceId: id,
                    deletedAt: null,
                },
                data: {
                    itemId: targetMatId,
                    quantity: movementDelta,
                    rate: rateNum,
                },
            });
            // Resync stock ledger for both old and target raw materials
            await syncRawMaterialStock(tx, oldMatId);
            if (targetMatId !== oldMatId) {
                await syncRawMaterialStock(tx, targetMatId);
            }
            return updatedEntry;
        });
        return res.json({
            success: true,
            data: updated,
            message: 'Material entry updated successfully.',
        });
    }
    catch (error) {
        console.error('Error updating material entry:', error);
        return res.status(500).json({ success: false, message: error.message || 'एंट्री अपडेट नहीं हो सकी' });
    }
});
exports.default = router;
