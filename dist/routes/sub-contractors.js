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
const pagination_1 = require("../utils/pagination");
const router = express_1.default.Router();
const subContractorWorkSchema = zod_1.z.object({
    subContractorId: zod_1.z.string().min(1, 'सब-ठेकेदार चुनना आवश्यक है'),
    date: zod_1.z.string().optional(),
    itemWork: zod_1.z.string().min(1, 'कार्य / काम का विवरण आवश्यक है'),
    quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
        message: 'मात्रा शून्य से अधिक होनी चाहिए',
    }),
    rate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) >= 0, {
        message: 'दर अमान्य है',
    }),
    paidAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    paymentMode: zod_1.z.nativeEnum(client_1.PaymentMode).default(client_1.PaymentMode.CASH),
    remarks: zod_1.z.string().optional().nullable(),
});
// GET /api/sub-contractors - List paginated ledger entries with contractor details & balance
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { subContractorId, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(subContractorId ? { subContractorId: String(subContractorId) } : {}),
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
                        { itemWork: { contains: search } },
                        { subContractor: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [entries, total] = await Promise.all([
            prisma_1.default.subContractorLedger.findMany({
                where,
                orderBy: { date: 'desc' },
                skip,
                take: limit,
                include: {
                    subContractor: {
                        select: { id: true, name: true, nameHindi: true, phone: true },
                    },
                },
            }),
            prisma_1.default.subContractorLedger.count({ where }),
        ]);
        // Calculate summary totals per sub-contractor
        const summaryByContractor = {};
        for (const e of entries) {
            const id = e.subContractorId;
            const name = e.subContractor?.name || 'Unknown';
            if (!summaryByContractor[id]) {
                summaryByContractor[id] = { name, totalWork: 0, totalPaid: 0, balance: 0 };
            }
            summaryByContractor[id].totalWork += Number(e.workAmount);
            summaryByContractor[id].totalPaid += Number(e.paidAmount);
            summaryByContractor[id].balance += Number(e.balanceAmount);
        }
        return res.json({
            success: true,
            data: entries,
            summary: Object.values(summaryByContractor),
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/sub-contractors - Record sub-contractor work & payment with AUTO calculations
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = subContractorWorkSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const data = parsed.data;
        const contractor = await prisma_1.default.party.findUnique({
            where: { id: data.subContractorId },
        });
        if (!contractor) {
            return res.status(404).json({ success: false, error: 'ठेकेदार नहीं मिला' });
        }
        const qty = new client_1.Prisma.Decimal(data.quantity);
        const rate = new client_1.Prisma.Decimal(data.rate);
        const workAmount = qty.mul(rate);
        const paid = new client_1.Prisma.Decimal(data.paidAmount || 0);
        const balanceAmount = workAmount.sub(paid);
        const record = await prisma_1.default.subContractorLedger.create({
            data: {
                subContractorId: data.subContractorId,
                date: data.date ? new Date(data.date) : new Date(),
                itemWork: data.itemWork,
                quantity: qty,
                rate,
                workAmount,
                paidAmount: paid,
                balanceAmount,
                paymentMode: data.paymentMode,
                remarks: data.remarks,
                createdBy: req.user?.name,
            },
            include: { subContractor: true },
        });
        return res.status(201).json({
            success: true,
            message: 'सब-ठेकेदार खाता एंट्री दर्ज की गई',
            data: record,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/sub-contractors/:id - Get single sub-contractor entry
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.subContractorLedger.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Sub-contractor record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/sub-contractors/:id - Update sub contractor ledger
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const qty = b.quantity !== undefined ? Number(b.quantity) : undefined;
        const rate = b.rate !== undefined ? Number(b.rate) : undefined;
        const paid = b.paidAmount !== undefined ? Number(b.paidAmount) : undefined;
        const dataToUpdate = {
            ...(b.subContractorId ? { subContractorId: b.subContractorId } : {}),
            ...(b.date ? { date: new Date(b.date) } : {}),
            ...(b.itemWork !== undefined ? { itemWork: b.itemWork } : {}),
            ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
            ...(b.remarks !== undefined ? { remarks: b.remarks || null } : {}),
        };
        if (qty !== undefined)
            dataToUpdate.quantity = new client_1.Prisma.Decimal(qty);
        if (rate !== undefined)
            dataToUpdate.rate = new client_1.Prisma.Decimal(rate);
        if (paid !== undefined)
            dataToUpdate.paidAmount = new client_1.Prisma.Decimal(paid);
        if (qty !== undefined || rate !== undefined || paid !== undefined) {
            const existing = await prisma_1.default.subContractorLedger.findUnique({ where: { id } });
            if (existing) {
                const q = qty !== undefined ? qty : Number(existing.quantity);
                const r = rate !== undefined ? rate : Number(existing.rate);
                const p = paid !== undefined ? paid : Number(existing.paidAmount);
                const work = q * r;
                dataToUpdate.workAmount = new client_1.Prisma.Decimal(work);
                dataToUpdate.balanceAmount = new client_1.Prisma.Decimal(work - p);
            }
        }
        const updated = await prisma_1.default.subContractorLedger.update({
            where: { id },
            data: dataToUpdate,
            include: { subContractor: true },
        });
        return res.json({ success: true, data: updated, message: 'सब-ठेकेदार खाता अपडेट किया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/sub-contractors/:id - Soft delete
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.subContractorLedger.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'खाता रिकॉर्ड हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
