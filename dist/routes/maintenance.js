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
        const [records, total, existingMachines, dailyExpenses, purchaseBills] = await Promise.all([
            prisma_1.default.factoryMaintenance.findMany({
                where,
                orderBy: { maintenanceDate: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.factoryMaintenance.count({ where }),
            prisma_1.default.factoryMaintenance.findMany({
                where: { deletedAt: null },
                select: { itemMachine: true },
                distinct: ['itemMachine'],
            }),
            prisma_1.default.dailyExpense.findMany({
                where: {
                    deletedAt: null,
                    ...(startDate || endDate
                        ? {
                            expenseDate: {
                                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                            },
                        }
                        : {}),
                },
                orderBy: { expenseDate: 'desc' },
                take: 200,
            }),
            prisma_1.default.purchaseBill.findMany({
                where: {
                    deletedAt: null,
                    ...(startDate || endDate
                        ? {
                            billDate: {
                                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                            },
                        }
                        : {}),
                },
                orderBy: { billDate: 'desc' },
                take: 200,
            }),
        ]);
        const knownMachines = existingMachines
            .map((m) => (m.itemMachine || '').trim().toLowerCase())
            .filter((m) => m.length >= 3);
        const autoExpenseMaint = [];
        for (const exp of dailyExpenses) {
            if ((exp.remarks || '').includes('[Maintenance:'))
                continue;
            const headLower = (exp.expenseHead || '').toLowerCase();
            const remarksLower = (exp.remarks || '').toLowerCase();
            const combinedText = `${headLower} ${remarksLower}`;
            if (combinedText.includes('diesel') || combinedText.includes('डीजल'))
                continue;
            const isMaintKeyword = combinedText.includes('maintenance') ||
                combinedText.includes('repair') ||
                combinedText.includes('service') ||
                combinedText.includes('belt') ||
                combinedText.includes('मरम्मत');
            const matchedMachine = knownMachines.find((m) => headLower.includes(m) || remarksLower.includes(m));
            if (!isMaintKeyword && !matchedMachine)
                continue;
            if (search &&
                !headLower.includes(String(search).toLowerCase()) &&
                !remarksLower.includes(String(search).toLowerCase())) {
                continue;
            }
            autoExpenseMaint.push({
                id: `exp_${exp.id}`,
                maintenanceDate: exp.expenseDate,
                entryType: 'MAINTENANCE',
                itemMachine: exp.expenseHead,
                technicianName: exp.paidBy,
                hoursRun: 0,
                workDone: exp.remarks || exp.expenseHead,
                materialUsed: null,
                labourCost: exp.amount,
                materialCost: 0,
                totalAmount: exp.amount,
                paymentMode: exp.paymentMode,
                photoUrl: exp.receiptPhotoUrl,
                remarks: exp.remarks ? `${exp.remarks} (From Daily Expense)` : 'Auto-linked from Daily Expense Sheet',
                isExpenseAuto: true,
            });
        }
        const maintKeywords = ['maintenance', 'repair', 'service', 'spare', 'belt', 'bearing', 'welding', 'motor', 'oil', 'मरम्मत'];
        const autoPurchaseMaint = [];
        for (const pb of purchaseBills) {
            const itemsText = Array.isArray(pb.items)
                ? pb.items.map((it) => `${it?.name || ''}`).join(', ')
                : '';
            const combined = `${pb.partyName || ''} ${pb.remarks || ''} ${itemsText}`.toLowerCase();
            if (combined.includes('diesel') || combined.includes('डीजल'))
                continue;
            const isMaint = maintKeywords.some((kw) => combined.includes(kw)) ||
                knownMachines.some((m) => combined.includes(m));
            if (!isMaint)
                continue;
            if (search &&
                !combined.includes(String(search).toLowerCase()) &&
                !(pb.billNumber || '').toLowerCase().includes(String(search).toLowerCase())) {
                continue;
            }
            const isUnpaid = String(pb.paymentMode || '').toUpperCase() === 'CREDIT';
            autoPurchaseMaint.push({
                id: `pb_${pb.id}`,
                maintenanceDate: pb.billDate,
                entryType: 'MAINTENANCE',
                itemMachine: itemsText || pb.partyName,
                technicianName: pb.partyName,
                hoursRun: 0,
                workDone: pb.remarks || `Purchase Bill #${pb.billNumber || '—'}`,
                materialUsed: itemsText || null,
                labourCost: 0,
                materialCost: pb.totalAmount,
                totalAmount: pb.totalAmount,
                paymentMode: pb.paymentMode || 'CREDIT',
                photoUrl: pb.photoUrl,
                remarks: `Purchase Bill #${pb.billNumber || '—'} (${isUnpaid ? 'Unpaid / Credit' : pb.paymentMode})${pb.remarks ? ` — ${pb.remarks}` : ''}`,
                isPurchaseAuto: true,
            });
        }
        const isPureDiesel = (txt) => /diesel|डीजल/i.test(txt) && !/repair|maint|service|belt|bearing|मरम्मत/i.test(txt);
        const cleanRecords = records.filter((r) => !isPureDiesel(`${r.itemMachine || ''} ${r.workDone || ''} ${r.remarks || ''}`));
        const combinedRecords = [...cleanRecords, ...autoExpenseMaint, ...autoPurchaseMaint].sort((a, b) => new Date(b.maintenanceDate).getTime() - new Date(a.maintenanceDate).getTime());
        return res.json({
            success: true,
            data: combinedRecords,
            total: cleanRecords.length + autoExpenseMaint.length + autoPurchaseMaint.length,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, cleanRecords.length + autoExpenseMaint.length + autoPurchaseMaint.length),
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
        const totalAmt = labour + material;
        const totalAmount = new client_1.Prisma.Decimal(totalAmt);
        const record = await prisma_1.default.$transaction(async (tx) => {
            const created = await tx.factoryMaintenance.create({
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
            if (totalAmt > 0) {
                const desc = [created.workDone, created.materialUsed, created.remarks].filter(Boolean).join(' | ');
                await tx.dailyExpense.create({
                    data: {
                        expenseDate: created.maintenanceDate,
                        expenseHead: created.itemMachine,
                        amount: totalAmount,
                        paidBy: created.technicianName || req.user?.name || 'Factory',
                        paymentMode: created.paymentMode,
                        receiptPhotoUrl: created.photoUrl || null,
                        remarks: `[Maintenance:${created.id}]${desc ? ` ${desc}` : ''}`,
                        createdBy: req.user?.name,
                    },
                });
            }
            return created;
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
        const updated = await prisma_1.default.$transaction(async (tx) => {
            const rec = await tx.factoryMaintenance.update({
                where: { id },
                data: dataToUpdate,
            });
            const totalAmt = Number(rec.totalAmount || 0);
            const linkedExpense = await tx.dailyExpense.findFirst({
                where: { remarks: { contains: `[Maintenance:${id}]` }, deletedAt: null },
            });
            const desc = [rec.workDone, rec.materialUsed, rec.remarks].filter(Boolean).join(' | ');
            if (totalAmt > 0) {
                if (linkedExpense) {
                    await tx.dailyExpense.update({
                        where: { id: linkedExpense.id },
                        data: {
                            expenseDate: rec.maintenanceDate,
                            expenseHead: rec.itemMachine,
                            amount: rec.totalAmount,
                            paidBy: rec.technicianName || linkedExpense.paidBy,
                            paymentMode: rec.paymentMode,
                            receiptPhotoUrl: rec.photoUrl || null,
                            remarks: `[Maintenance:${id}]${desc ? ` ${desc}` : ''}`,
                        },
                    });
                }
                else {
                    await tx.dailyExpense.create({
                        data: {
                            expenseDate: rec.maintenanceDate,
                            expenseHead: rec.itemMachine,
                            amount: rec.totalAmount,
                            paidBy: rec.technicianName || req.user?.name || 'Factory',
                            paymentMode: rec.paymentMode,
                            receiptPhotoUrl: rec.photoUrl || null,
                            remarks: `[Maintenance:${id}]${desc ? ` ${desc}` : ''}`,
                            createdBy: req.user?.name,
                        },
                    });
                }
            }
            else if (linkedExpense) {
                await tx.dailyExpense.delete({ where: { id: linkedExpense.id } });
            }
            return rec;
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
        await prisma_1.default.$transaction(async (tx) => {
            await tx.dailyExpense.deleteMany({
                where: { remarks: { contains: `[Maintenance:${id}]` } },
            });
            await tx.factoryMaintenance.delete({
                where: { id },
            });
        });
        return res.json({ success: true, message: 'रिकॉर्ड हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
