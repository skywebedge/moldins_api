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
const rentalSchema = zod_1.z.object({
    rentalDate: zod_1.z.string().optional(),
    itemRented: zod_1.z.string().min(1, 'किराए पर ली/दी गई वस्तु का नाम आवश्यक है (Item name is required)'),
    ratePerDay: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) >= 0, {
        message: 'दर शून्य या उससे अधिक होनी चाहिए',
    }),
    fromDate: zod_1.z.string().min(1, 'प्रारंभ दिनांक आवश्यक है (From date is required)'),
    toDate: zod_1.z.string().min(1, 'अंतिम दिनांक आवश्यक है (To date is required)'),
    totalDays: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional(),
    totalAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional(),
    billingType: zod_1.z.enum(['DAILY', 'HOURLY', 'IN_HOUSE_TIMING']).optional(),
    paymentMode: (0, paymentMode_1.paymentModeField)(client_1.PaymentMode.CASH),
    dieselAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional(),
    dieselLitres: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional(),
    photoUrl: zod_1.z.string().optional().nullable(),
    remarks: zod_1.z.string().optional().nullable(),
});
// Helper: Calculate total days between two dates inclusive
function calculateRentalDays(fromDateStr, toDateStr) {
    const from = new Date(fromDateStr);
    const to = new Date(toDateStr);
    const diffTime = to.getTime() - from.getTime();
    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1;
    return Math.max(1, diffDays);
}
// GET /api/rentals - List paginated factory rentals
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(search
                ? {
                    OR: [
                        { itemRented: { contains: search } },
                        { remarks: { contains: search } },
                    ],
                }
                : {}),
            ...(startDate || endDate
                ? {
                    rentalDate: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
        };
        const [rentals, total, dailyExpenses, maintenances] = await Promise.all([
            prisma_1.default.factoryRental.findMany({
                where,
                orderBy: { rentalDate: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.factoryRental.count({ where }),
            prisma_1.default.dailyExpense.findMany({
                where: { deletedAt: null },
                select: { id: true, expenseDate: true, expenseHead: true, amount: true, remarks: true, paymentMode: true, paidBy: true },
            }),
            prisma_1.default.factoryMaintenance.findMany({
                where: { deletedAt: null },
                select: { id: true, maintenanceDate: true, itemMachine: true, totalAmount: true, workDone: true, paymentMode: true, remarks: true },
            }),
        ]);
        const dieselExpenses = dailyExpenses.filter((e) => {
            const text = `${e.expenseHead || ''} ${e.remarks || ''}`.toLowerCase();
            return text.includes('diesel') || text.includes('डीजल');
        });
        const normToken = (s) => (s || '').toLowerCase().replace(/[\s\-_]+/g, '');
        const matchesMachine = (itemRaw, targetRaw) => {
            const item = itemRaw.trim().toLowerCase();
            const target = targetRaw.trim().toLowerCase();
            if (!item || item.length < 2 || !target)
                return false;
            if (target.includes(item) || item.includes(target))
                return true;
            const itemNorm = normToken(item);
            const targetNorm = normToken(target);
            if (itemNorm.length >= 3 && (targetNorm.includes(itemNorm) || itemNorm.includes(targetNorm)))
                return true;
            // Match significant tokens like vehicle numbers (e.g. "1166", "RJ20RB1166")
            const tokens = item.split(/[\s\-_/(),]+/).filter((t) => t.length >= 4 && /\d/.test(t));
            return tokens.some((t) => targetNorm.includes(normToken(t)));
        };
        const enrichedRentals = rentals.map((r) => {
            const dieselAmount = dieselExpenses
                .filter((e) => {
                const rem = e.remarks || '';
                if (rem.includes(`[RentalDiesel:${r.id}]`))
                    return true;
                if (rem.includes('[RentalDiesel:'))
                    return false;
                return matchesMachine(r.itemRented || '', `${e.expenseHead || ''} ${rem}`);
            })
                .reduce((s, e) => s + Number(e.amount || 0), 0);
            const maintenanceAmount = maintenances
                .filter((m) => matchesMachine(r.itemRented || '', m.itemMachine || ''))
                .reduce((s, m) => s + Number(m.totalAmount || 0), 0);
            return {
                ...r,
                dieselAmount,
                maintenanceAmount,
            };
        });
        const dieselLogRows = [
            ...dieselExpenses
                .filter((e) => !(e.remarks || '').includes('[RentalDiesel:'))
                .map((e) => ({
                id: `diesel_exp_${e.id}`,
                rentalDate: e.expenseDate,
                fromDate: e.expenseDate,
                toDate: e.expenseDate,
                itemRented: e.expenseHead || 'Diesel Entry',
                ratePerDay: 0,
                totalDays: 0,
                totalAmount: 0,
                dieselAmount: Number(e.amount || 0),
                maintenanceAmount: 0,
                paymentMode: e.paymentMode || 'CASH',
                remarks: `Diesel (${e.paidBy || 'Expense'})${e.remarks ? ` — ${e.remarks}` : ''}`,
                isDieselLog: true,
            })),
            ...maintenances
                .filter((m) => {
                const txt = `${m.itemMachine || ''} ${m.workDone || ''} ${m.remarks || ''}`;
                return /diesel|डीजल/i.test(txt) && !/repair|maint|service|belt|bearing|मरम्मत/i.test(txt);
            })
                .map((m) => ({
                id: `diesel_maint_${m.id}`,
                rentalDate: m.maintenanceDate,
                fromDate: m.maintenanceDate,
                toDate: m.maintenanceDate,
                itemRented: m.itemMachine || 'Diesel Entry',
                ratePerDay: 0,
                totalDays: 0,
                totalAmount: 0,
                dieselAmount: Number(m.totalAmount || 0),
                maintenanceAmount: 0,
                paymentMode: m.paymentMode || 'CREDIT',
                remarks: `Diesel — ${m.workDone || m.remarks || 'Diesel Entry'}`,
                isDieselLog: true,
            })),
        ];
        const allCombined = [...enrichedRentals, ...dieselLogRows].sort((a, b) => new Date(b.rentalDate).getTime() - new Date(a.rentalDate).getTime());
        return res.json({
            success: true,
            data: allCombined,
            total: total + dieselLogRows.length,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total + dieselLogRows.length),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/rentals - Create factory rental entry with AUTO Amount = Days x Rate
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = rentalSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const data = parsed.data;
        const calculatedDays = calculateRentalDays(data.fromDate, data.toDate);
        const finalDays = data.totalDays !== undefined && Number(data.totalDays) > 0
            ? Number(data.totalDays)
            : calculatedDays;
        const rate = Number(data.ratePerDay || 0);
        const totalAmount = data.billingType === 'IN_HOUSE_TIMING'
            ? new client_1.Prisma.Decimal(Number(data.totalAmount || 0))
            : data.totalAmount !== undefined && Number(data.totalAmount) > 0
                ? new client_1.Prisma.Decimal(Number(data.totalAmount))
                : new client_1.Prisma.Decimal(finalDays * rate);
        const dieselAmtNum = Number(data.dieselAmount || 0);
        const dieselLitresNum = Number(data.dieselLitres || 0);
        const rental = await prisma_1.default.$transaction(async (tx) => {
            const created = await tx.factoryRental.create({
                data: {
                    rentalDate: data.rentalDate ? new Date(data.rentalDate) : new Date(),
                    itemRented: data.itemRented,
                    ratePerDay: new client_1.Prisma.Decimal(rate),
                    fromDate: new Date(data.fromDate),
                    toDate: new Date(data.toDate),
                    totalDays: new client_1.Prisma.Decimal(finalDays),
                    totalAmount,
                    paymentMode: data.paymentMode,
                    photoUrl: data.photoUrl,
                    remarks: data.remarks,
                    createdBy: req.user?.name,
                },
            });
            if (dieselAmtNum > 0) {
                const litreTag = dieselLitresNum > 0 ? `${dieselLitresNum} Ltr • ` : '';
                await tx.dailyExpense.create({
                    data: {
                        expenseDate: created.rentalDate,
                        expenseHead: `Fuel & Diesel — ${data.itemRented}`,
                        amount: new client_1.Prisma.Decimal(dieselAmtNum),
                        paidBy: req.user?.name || 'Factory',
                        paymentMode: data.paymentMode,
                        remarks: `[RentalDiesel:${created.id}] ${litreTag}${data.remarks || 'Diesel Filled'}`,
                        createdBy: req.user?.name,
                    },
                });
            }
            return created;
        });
        return res.status(201).json({
            success: true,
            message: 'फैक्ट्री किराया एंट्री दर्ज की गई',
            data: rental,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/rentals/:id - Get single rental record
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.factoryRental.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Rental record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/rentals/:id - Update rental record
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const rate = b.ratePerDay !== undefined ? Number(b.ratePerDay) : undefined;
        const days = b.totalDays !== undefined ? Number(b.totalDays) : undefined;
        const dataToUpdate = {
            ...(b.rentalDate ? { rentalDate: new Date(b.rentalDate) } : {}),
            ...(b.itemRented !== undefined ? { itemRented: b.itemRented } : {}),
            ...(b.fromDate ? { fromDate: new Date(b.fromDate) } : {}),
            ...(b.toDate ? { toDate: new Date(b.toDate) } : {}),
            ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
            ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
            ...(b.remarks !== undefined ? { remarks: b.remarks || null } : {}),
        };
        if (rate !== undefined)
            dataToUpdate.ratePerDay = new client_1.Prisma.Decimal(rate);
        if (days !== undefined)
            dataToUpdate.totalDays = new client_1.Prisma.Decimal(days);
        if (b.totalAmount !== undefined && Number(b.totalAmount) > 0) {
            dataToUpdate.totalAmount = new client_1.Prisma.Decimal(Number(b.totalAmount));
        }
        else if (rate !== undefined && days !== undefined) {
            dataToUpdate.totalAmount = new client_1.Prisma.Decimal(rate * days);
        }
        const updated = await prisma_1.default.factoryRental.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'किराया एंट्री अपडेट की गई' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/rentals/:id - Soft delete
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.factoryRental.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.json({ success: true, message: 'किराया रिकॉर्ड हटाया गया' });
        }
        try {
            await prisma_1.default.factoryRental.delete({ where: { id } });
        }
        catch {
            await prisma_1.default.factoryRental.update({
                where: { id },
                data: { deletedAt: new Date() },
            });
        }
        return res.json({ success: true, message: 'किराया रिकॉर्ड हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
