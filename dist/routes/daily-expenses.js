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
const dailyExpenseSchema = zod_1.z.object({
    expenseDate: zod_1.z.string().optional(),
    expenseHead: zod_1.z.string().min(1, 'खर्च का मद / हेड आवश्यक है (Expense head is required)'),
    subHead: zod_1.z.string().optional().nullable(),
    purchaseBillId: zod_1.z.string().optional().nullable(),
    amount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
        message: 'राशि शून्य से अधिक होनी चाहिए',
    }),
    paidBy: zod_1.z.string().min(1, 'खर्च करने वाले व्यक्ति का नाम आवश्यक है (Paid by is required)'),
    paymentMode: (0, paymentMode_1.paymentModeField)(client_1.PaymentMode.CASH),
    partyId: zod_1.z.string().optional().nullable(),
    settlementDate: zod_1.z.string().optional().nullable(),
    receiptPhotoUrl: zod_1.z.string().optional().nullable(),
    remarks: zod_1.z.string().optional().nullable(),
});
const cashGivenSchema = zod_1.z.object({
    givenDate: zod_1.z.string().optional(),
    personName: zod_1.z.string().min(1, 'व्यक्ति का नाम आवश्यक है'),
    amount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
        message: 'दी गई नकद राशि शून्य से अधिक होनी चाहिए',
    }),
    remarks: zod_1.z.string().optional().nullable(),
});
// GET /api/daily-expenses - List paginated daily expenses
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { expenseHead, paidBy, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(expenseHead ? { expenseHead: String(expenseHead) } : {}),
            ...(paidBy ? { paidBy: String(paidBy) } : {}),
            ...(startDate || endDate
                ? {
                    expenseDate: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
            ...(search
                ? {
                    OR: [
                        { expenseHead: { contains: search } },
                        { paidBy: { contains: search } },
                        { remarks: { contains: search } },
                    ],
                }
                : {}),
        };
        const [expenses, total] = await Promise.all([
            prisma_1.default.dailyExpense.findMany({
                where,
                orderBy: { expenseDate: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.dailyExpense.count({ where }),
        ]);
        return res.json({
            success: true,
            data: expenses,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/daily-expenses - Record expense
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = dailyExpenseSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const data = parsed.data;
        const combinedHead = data.subHead && data.subHead.trim()
            ? `${data.expenseHead.trim()} — ${data.subHead.trim()}`
            : data.expenseHead.trim();
        const expense = await prisma_1.default.$transaction(async (tx) => {
            let finalRemarks = data.remarks || '';
            if (data.purchaseBillId) {
                const bill = await tx.purchaseBill.findUnique({
                    where: { id: data.purchaseBillId },
                });
                if (bill && !bill.deletedAt) {
                    const pbTag = `[PurchaseBill:${bill.id}]`;
                    if (!finalRemarks.includes(pbTag)) {
                        finalRemarks = `${pbTag} Bill #${bill.billNumber || '—'} (${bill.partyName})${finalRemarks ? ` | ${finalRemarks}` : ''}`;
                    }
                    await tx.paymentTransaction.create({
                        data: {
                            date: data.expenseDate ? new Date(data.expenseDate) : new Date(),
                            settlementDate: data.settlementDate ? new Date(data.settlementDate) : null,
                            partyName: bill.partyName,
                            type: 'OUTWARD_PAYMENT',
                            category: 'PURCHASE_BILL_PAYMENT',
                            amount: new client_1.Prisma.Decimal(data.amount),
                            paymentMode: String(data.paymentMode || 'CASH'),
                            referenceNo: bill.billNumber || bill.id.slice(-6),
                            remarks: `Paid via Daily Expense (${combinedHead})${data.remarks ? ` - ${data.remarks}` : ''}`,
                            createdBy: req.user?.name || null,
                        },
                    });
                }
            }
            return tx.dailyExpense.create({
                data: {
                    expenseDate: data.expenseDate ? new Date(data.expenseDate) : new Date(),
                    expenseHead: combinedHead,
                    amount: new client_1.Prisma.Decimal(data.amount),
                    paidBy: data.paidBy,
                    paymentMode: data.paymentMode,
                    partyId: data.partyId || null,
                    settlementDate: data.settlementDate ? new Date(data.settlementDate) : null,
                    receiptPhotoUrl: data.receiptPhotoUrl,
                    remarks: finalRemarks || null,
                    createdBy: req.user?.name,
                },
            });
        });
        return res.status(201).json({
            success: true,
            message: 'खर्च दर्ज किया गया',
            data: expense,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/daily-expenses/cash-given - List cash given to staff/managers
router.get('/cash-given', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (_req, res) => {
    try {
        const cashGivenRecords = await prisma_1.default.cashGiven.findMany({
            where: { deletedAt: null },
            orderBy: { givenDate: 'desc' },
        });
        return res.json({ success: true, data: cashGivenRecords });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/daily-expenses/cash-given - Record cash advance/given to person
router.post('/cash-given', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = cashGivenSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const data = parsed.data;
        const record = await prisma_1.default.cashGiven.create({
            data: {
                givenDate: data.givenDate ? new Date(data.givenDate) : new Date(),
                personName: data.personName,
                amount: new client_1.Prisma.Decimal(data.amount),
                remarks: data.remarks,
                createdBy: req.user?.name,
            },
        });
        return res.status(201).json({
            success: true,
            message: 'नकद राशि दी गई दर्ज की गई',
            data: record,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/daily-expenses/daybook - Get complete Daybook / रोजनामचा (Opening, Inward, Outward, Closing) for a given date
router.get('/daybook', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const dateStr = String(req.query.date || new Date().toISOString().split('T')[0]).slice(0, 10);
        const startOfDay = new Date(`${dateStr}T00:00:00.000Z`);
        const endOfDay = new Date(`${dateStr}T23:59:59.999Z`);
        // 1. Calculate opening balance (all prior cash inward minus all prior expenses)
        const priorInward = await prisma_1.default.cashGiven.findMany({
            where: { deletedAt: null, givenDate: { lt: startOfDay } },
            select: { amount: true },
        });
        const priorExpenses = await prisma_1.default.dailyExpense.findMany({
            where: { deletedAt: null, expenseDate: { lt: startOfDay } },
            select: { amount: true },
        });
        const totalPriorInward = priorInward.reduce((sum, c) => sum + Number(c.amount), 0);
        const totalPriorExpenses = priorExpenses.reduce((sum, e) => sum + Number(e.amount), 0);
        const openingBalance = Math.max(0, totalPriorInward - totalPriorExpenses);
        // 2. Fetch day's cash inward / receipts
        const dayCashInward = await prisma_1.default.cashGiven.findMany({
            where: { deletedAt: null, givenDate: { gte: startOfDay, lte: endOfDay } },
            orderBy: { givenDate: 'asc' },
        });
        // 3. Fetch day's expenses
        const dayExpenses = await prisma_1.default.dailyExpense.findMany({
            where: { deletedAt: null, expenseDate: { gte: startOfDay, lte: endOfDay } },
            orderBy: { expenseDate: 'asc' },
        });
        const totalInwardToday = dayCashInward.reduce((sum, c) => sum + Number(c.amount), 0);
        const totalGrossInward = openingBalance + totalInwardToday; // कुल आमद
        const totalExpensesToday = dayExpenses.reduce((sum, e) => sum + Number(e.amount), 0); // कुल खर्च
        const closingBalance = totalGrossInward - totalExpensesToday; // कुल शेष रहे
        return res.json({
            success: true,
            data: {
                date: dateStr,
                openingBalance,
                dayCashInward,
                dayExpenses,
                totalInwardToday,
                totalGrossInward,
                totalExpensesToday,
                closingBalance,
            },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/daily-expenses/cash-given/:id - Delete cash inward record
router.delete('/cash-given/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canDeleteMoney'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.cashGiven.delete({
            where: { id },
        });
        return res.json({ success: true, message: 'आवक / रोकड़ रिकॉर्ड हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/daily-expenses/balances - AUTO: Balance with each person = Cash given - Expenses
router.get('/balances', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (_req, res) => {
    try {
        // 1. Fetch all cash given grouped by person
        const cashGivenList = await prisma_1.default.cashGiven.findMany({
            where: { deletedAt: null },
        });
        // 2. Fetch all expenses paid in CASH grouped by person
        const cashExpenses = await prisma_1.default.dailyExpense.findMany({
            where: { deletedAt: null, paymentMode: client_1.PaymentMode.CASH },
        });
        const balances = {};
        for (const cg of cashGivenList) {
            const p = cg.personName.trim();
            if (!balances[p]) {
                balances[p] = { person: p, cashGiven: 0, expensesPaid: 0, balanceInHand: 0 };
            }
            balances[p].cashGiven += Number(cg.amount);
        }
        for (const ex of cashExpenses) {
            const p = ex.paidBy.trim();
            if (!balances[p]) {
                balances[p] = { person: p, cashGiven: 0, expensesPaid: 0, balanceInHand: 0 };
            }
            balances[p].expensesPaid += Number(ex.amount);
        }
        // Calculate balanceInHand = cashGiven - expensesPaid
        for (const key of Object.keys(balances)) {
            balances[key].balanceInHand = balances[key].cashGiven - balances[key].expensesPaid;
        }
        return res.json({
            success: true,
            data: Object.values(balances),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/daily-expenses/:id - Get single daily expense
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.dailyExpense.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Daily expense record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/daily-expenses/:id - Update daily expense
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.dailyExpense.update({
            where: { id },
            data: {
                ...(b.expenseDate ? { expenseDate: new Date(b.expenseDate) } : {}),
                ...(b.expenseHead !== undefined ? { expenseHead: b.expenseHead } : {}),
                ...(b.amount !== undefined ? { amount: new client_1.Prisma.Decimal(b.amount) } : {}),
                ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
                ...(b.paidBy !== undefined ? { paidBy: b.paidBy } : {}),
                ...(b.partyId !== undefined ? { partyId: b.partyId || null } : {}),
                ...(b.settlementDate !== undefined
                    ? { settlementDate: b.settlementDate ? new Date(b.settlementDate) : null }
                    : {}),
                ...(b.receiptPhotoUrl !== undefined
                    ? { receiptPhotoUrl: b.receiptPhotoUrl || null }
                    : b.photoUrl !== undefined
                        ? { receiptPhotoUrl: b.photoUrl || null }
                        : {}),
                ...(b.remarks !== undefined ? { remarks: b.remarks || null } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'खर्च रिकॉर्ड अपडेट किया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/daily-expenses/:id - Owner only money deletion
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canDeleteMoney'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.dailyExpense.delete({
            where: { id },
        });
        return res.json({ success: true, message: 'खर्च रिकॉर्ड हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
