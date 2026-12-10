"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const paymentMode_1 = require("../utils/paymentMode");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const pagination_1 = require("../utils/pagination");
const router = express_1.default.Router();
const maintenanceSchema = zod_1.z.object({
    maintenanceDate: zod_1.z.string().optional(),
    entryType: zod_1.z.enum(['MAINTENANCE', 'LOGBOOK']).default('MAINTENANCE'),
    itemMachine: zod_1.z.string().min(1, 'मशीन / उपकरण का नाम आवश्यक है'),
    technicianName: zod_1.z.string().default('Operator'),
    hoursRun: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    workDone: zod_1.z.string().optional().nullable(),
    materialUsed: zod_1.z.string().optional().nullable(),
    labourCost: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    materialCost: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    paymentMode: (0, paymentMode_1.paymentModeField)(client_1.PaymentMode.CASH),
    photoUrl: zod_1.z.string().optional().nullable(),
    remarks: zod_1.z.string().optional().nullable(),
});
// GET /api/maintenance - List paginated maintenance records
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(search
                ? {
                    OR: [
                        { itemMachine: { contains: search } },
                        { technicianName: { contains: search } },
                        { materialUsed: { contains: search } },
                    ],
                }
                : {}),
            ...(startDate || endDate
                ? {
                    maintenanceDate: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
        };
        const [records, total] = await Promise.all([
            prisma_1.default.factoryMaintenance.findMany({
                where,
                orderBy: { maintenanceDate: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.factoryMaintenance.count({ where }),
        ]);
        return res.json({
            success: true,
            data: records,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/maintenance - Record machine maintenance with AUTO Total = Labour + Material
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = maintenanceSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const data = parsed.data;
        const labour = Number(data.labourCost || 0);
        const material = Number(data.materialCost || 0);
        const totalAmount = new client_1.Prisma.Decimal(labour + material);
        const record = await prisma_1.default.factoryMaintenance.create({
            data: {
                maintenanceDate: data.maintenanceDate ? new Date(data.maintenanceDate) : new Date(),
                entryType: data.entryType || 'MAINTENANCE',
                itemMachine: data.itemMachine,
                technicianName: data.technicianName || 'Operator',
                hoursRun: new client_1.Prisma.Decimal(Number(data.hoursRun || 0)),
                workDone: data.workDone || null,
                materialUsed: data.materialUsed,
                labourCost: new client_1.Prisma.Decimal(labour),
                materialCost: new client_1.Prisma.Decimal(material),
                totalAmount,
                paymentMode: data.paymentMode,
                photoUrl: data.photoUrl,
                remarks: data.remarks,
                createdBy: req.user?.name,
            },
        });
        return res.status(201).json({
            success: true,
            message: 'मरम्मत रिकॉर्ड दर्ज किया गया',
            data: record,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/maintenance/:id - Get single factory maintenance record
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.factoryMaintenance.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Maintenance record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/maintenance/:id - Update factory maintenance
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const labour = b.labourCost !== undefined ? Number(b.labourCost) : undefined;
        const mat = b.materialCost !== undefined ? Number(b.materialCost) : undefined;
        const dataToUpdate = {
            ...(b.maintenanceDate ? { maintenanceDate: new Date(b.maintenanceDate) } : {}),
            ...(b.entryType !== undefined ? { entryType: b.entryType } : {}),
            ...(b.itemMachine !== undefined ? { itemMachine: b.itemMachine } : {}),
            ...(b.technicianName !== undefined ? { technicianName: b.technicianName || null } : {}),
            ...(b.hoursRun !== undefined ? { hoursRun: new client_1.Prisma.Decimal(Number(b.hoursRun || 0)) } : {}),
            ...(b.workDone !== undefined ? { workDone: b.workDone || null } : {}),
            ...(b.materialUsed !== undefined ? { materialUsed: b.materialUsed || null } : {}),
            ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
            ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
            ...(b.remarks !== undefined ? { remarks: b.remarks || null } : {}),
        };
        if (labour !== undefined)
            dataToUpdate.labourCost = new client_1.Prisma.Decimal(labour);
        if (mat !== undefined)
            dataToUpdate.materialCost = new client_1.Prisma.Decimal(mat);
        if (labour !== undefined || mat !== undefined) {
            const existing = await prisma_1.default.factoryMaintenance.findUnique({ where: { id } });
            if (existing) {
                const l = labour !== undefined ? labour : Number(existing.labourCost);
                const m = mat !== undefined ? mat : Number(existing.materialCost);
                dataToUpdate.totalAmount = new client_1.Prisma.Decimal(l + m);
            }
        }
        const updated = await prisma_1.default.factoryMaintenance.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'मरम्मत रिकॉर्ड अपडेट किया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/maintenance/:id - Soft delete
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.factoryMaintenance.delete({
            where: { id },
        });
        return res.json({ success: true, message: 'रिकॉर्ड हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
