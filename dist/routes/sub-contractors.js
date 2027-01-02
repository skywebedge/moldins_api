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
const subContractorWorkSchema = zod_1.z
    .object({
    subContractorId: zod_1.z.string().min(1, 'सब-ठेकेदार चुनना आवश्यक है'),
    date: zod_1.z.string().optional(),
    itemWork: zod_1.z.string().min(1, 'कार्य / काम का विवरण आवश्यक है'),
    quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) >= 0, {
        message: 'मात्रा शून्य से कम नहीं हो सकती',
    }),
    rate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) >= 0, {
        message: 'दर अमान्य है',
    }),
    paidAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    paymentMode: (0, paymentMode_1.paymentModeField)(client_1.PaymentMode.CASH),
    settlementDate: zod_1.z.string().optional().nullable(),
    remarks: zod_1.z.string().optional().nullable(),
})
    .refine((d) => Number(d.quantity) > 0 || Number(d.paidAmount || 0) > 0, {
    message: 'मात्रा या भुगतान राशि शून्य से अधिक होनी चाहिए',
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
        // Also include Daily Production contractor labour entries, Delivery Challan loading/unloading & Daily Expense payments
        const [contractorParties, dailyProductions, dailyExpenses, deliveryChallans] = await Promise.all([
            prisma_1.default.party.findMany({
                where: { deletedAt: null, type: client_1.PartyType.SUB_CONTRACTOR },
                select: { id: true, name: true, nameHindi: true, phone: true },
            }),
            prisma_1.default.dailyProduction.findMany({
                where: {
                    deletedAt: null,
                    subContractLabour: { not: null },
                    ...(startDate || endDate
                        ? {
                            productionDate: {
                                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                            },
                        }
                        : {}),
                },
                include: {
                    product: { select: { name: true } },
                },
                orderBy: { productionDate: 'desc' },
                take: 200,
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
                take: 300,
            }),
            prisma_1.default.deliveryChallan.findMany({
                where: {
                    deletedAt: null,
                    siteSupervisorName: { not: null },
                    OR: [
                        { loadingCharges: { gt: 0 } },
                        { unloadingCharges: { gt: 0 } },
                    ],
                    ...(startDate || endDate
                        ? {
                            date: {
                                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                            },
                        }
                        : {}),
                },
                select: {
                    id: true,
                    challanNo: true,
                    date: true,
                    loadingCharges: true,
                    unloadingCharges: true,
                    siteSupervisorName: true,
                    vehicles: { select: { vehicleNumber: true }, take: 1 },
                },
                orderBy: { date: 'desc' },
                take: 300,
            }),
        ]);
        const autoProductionEntries = [];
        for (const prod of dailyProductions) {
            const labourName = (prod.subContractLabour || '').trim();
            if (!labourName || Number(prod.labourAmount || 0) <= 0)
                continue;
            const matchedParty = contractorParties.find((c) => c.name.trim().toLowerCase() === labourName.toLowerCase());
            const resolvedId = matchedParty?.id || `name:${labourName.toLowerCase()}`;
            if (subContractorId && resolvedId !== String(subContractorId))
                continue;
            if (search &&
                !labourName.toLowerCase().includes(String(search).toLowerCase()) &&
                !(prod.product?.name || '').toLowerCase().includes(String(search).toLowerCase())) {
                continue;
            }
            // Avoid duplicating if a manual ledger entry already exists for same contractor, date & amount
            const prodDateStr = new Date(prod.productionDate).toISOString().split('T')[0];
            const prodAmt = Number(prod.labourAmount || 0);
            const alreadyLogged = entries.some((e) => (e.subContractorId === resolvedId ||
                (e.subContractor?.name || '').trim().toLowerCase() === labourName.toLowerCase()) &&
                new Date(e.date).toISOString().split('T')[0] === prodDateStr &&
                Math.abs(Number(e.workAmount) - prodAmt) < 0.01);
            if (alreadyLogged)
                continue;
            autoProductionEntries.push({
                id: `prod_${prod.id}`,
                subContractorId: resolvedId,
                subContractor: matchedParty || {
                    id: resolvedId,
                    name: labourName,
                    nameHindi: null,
                    phone: '',
                },
                date: prod.productionDate,
                itemWork: `${prod.product?.name || 'Production'} (${prod.grade})`,
                quantity: prod.piecesProduced,
                rate: prod.perUnitPrice,
                workAmount: prod.labourAmount,
                paidAmount: 0,
                balanceAmount: prod.labourAmount,
                paymentMode: client_1.PaymentMode.CREDIT,
                remarks: 'Auto-linked from Daily Production',
                isProductionAuto: true,
            });
        }
        const isLoadingUnloadingText = (txt) => /loading|unloading|transport|tractor|bhada|bharaai|bhari|khali|भराई|खाली|ट्रैक्टर|भाड़ा|गाड़ी/i.test(txt);
        const normalizeNameToken = (raw) => (raw || '')
            .toLowerCase()
            .replace(/\b(labour|labor|thekedaar|thekedar|contractor|mistri|group|company)\b/g, '')
            .replace(/oo/g, 'u')
            .replace(/[^a-z0-9]/g, '');
        const autoExpenseEntries = [];
        for (const exp of dailyExpenses) {
            if ((exp.remarks || '').includes('[SubContractor:'))
                continue;
            const headLower = (exp.expenseHead || '').toLowerCase();
            const remarksLower = (exp.remarks || '').toLowerCase();
            const combinedExp = `${headLower} ${remarksLower}`;
            const matchedParty = (exp.partyId ? contractorParties.find((c) => c.id === exp.partyId) : undefined) ||
                contractorParties.find((c) => {
                    const cName = c.name.trim().toLowerCase();
                    const cToken = normalizeNameToken(c.name);
                    return ((cName && (headLower.includes(cName) || remarksLower.includes(cName))) ||
                        (cToken.length >= 3 && normalizeNameToken(combinedExp).includes(cToken)));
                });
            if (!matchedParty)
                continue;
            if (subContractorId && matchedParty.id !== String(subContractorId))
                continue;
            if (search &&
                !matchedParty.name.toLowerCase().includes(String(search).toLowerCase()) &&
                !headLower.includes(String(search).toLowerCase())) {
                continue;
            }
            const amt = Number(exp.amount || 0);
            if (amt <= 0)
                continue;
            const isLoadUnload = isLoadingUnloadingText(combinedExp);
            autoExpenseEntries.push({
                id: `exp_${exp.id}`,
                subContractorId: matchedParty.id,
                subContractor: matchedParty,
                date: exp.expenseDate,
                itemWork: `${exp.expenseHead} (Daily Expense)`,
                workCategory: isLoadUnload ? 'LOADING_UNLOADING' : 'PRODUCTION',
                quantity: 1,
                rate: 0,
                workAmount: 0,
                paidAmount: amt,
                balanceAmount: -amt,
                paymentMode: exp.paymentMode,
                remarks: exp.remarks || 'Auto-linked from Daily Expense Sheet',
                isExpenseAuto: true,
            });
        }
        const taggedManual = entries.map((e) => ({
            ...e,
            workCategory: isLoadingUnloadingText(`${e.itemWork || ''} ${e.remarks || ''}`)
                ? 'LOADING_UNLOADING'
                : 'PRODUCTION',
        }));
        const taggedProd = autoProductionEntries.map((e) => ({
            ...e,
            workCategory: 'PRODUCTION',
        }));
        const autoChallanEntries = [];
        for (const dc of deliveryChallans) {
            const person = (dc.siteSupervisorName || '').trim();
            if (!person)
                continue;
            const personLower = person.toLowerCase();
            const personToken = normalizeNameToken(person);
            const matchedParty = contractorParties.find((c) => {
                const cName = c.name.trim().toLowerCase();
                const cToken = normalizeNameToken(c.name);
                return ((cName && (personLower.includes(cName) || cName.includes(personLower))) ||
                    (cToken.length >= 3 && personToken.includes(cToken)));
            });
            if (!matchedParty)
                continue;
            if (subContractorId && matchedParty.id !== String(subContractorId))
                continue;
            if (search &&
                !matchedParty.name.toLowerCase().includes(String(search).toLowerCase()) &&
                !(dc.challanNo || '').toLowerCase().includes(String(search).toLowerCase())) {
                continue;
            }
            const vehicleNo = dc.vehicles?.[0]?.vehicleNumber || '';
            const legs = [
                { kind: 'Loading', amt: Number(dc.loadingCharges || 0) },
                { kind: 'Unloading', amt: Number(dc.unloadingCharges || 0) },
            ];
            for (const leg of legs) {
                if (leg.amt <= 0)
                    continue;
                const alreadyLogged = entries.some((e) => e.subContractorId === matchedParty.id &&
                    (e.itemWork || '').includes(dc.challanNo) &&
                    (e.itemWork || '').toLowerCase().includes(leg.kind.toLowerCase()));
                if (alreadyLogged)
                    continue;
                autoChallanEntries.push({
                    id: `dc_${dc.id}_${leg.kind.toLowerCase()}`,
                    subContractorId: matchedParty.id,
                    subContractor: matchedParty,
                    date: dc.date,
                    itemWork: `${leg.kind} - ${dc.challanNo}${vehicleNo ? ` (${vehicleNo})` : ''}`,
                    workCategory: 'LOADING_UNLOADING',
                    quantity: 1,
                    rate: leg.amt,
                    workAmount: leg.amt,
                    paidAmount: 0,
                    balanceAmount: leg.amt,
                    paymentMode: 'CREDIT',
                    remarks: `Auto-linked from Delivery Challan ${dc.challanNo}`,
                    isChallanAuto: true,
                });
            }
        }
        const combinedEntries = [...taggedManual, ...taggedProd, ...autoExpenseEntries, ...autoChallanEntries].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        // Calculate summary totals per sub-contractor (normalized so spelling/casing variants merge)
        const normalizeContractorKey = (raw) => (raw || 'unknown')
            .toLowerCase()
            .replace(/\b(labour|labor|thekedaar|thekedar|contractor|mistri|group|company)\b/g, '')
            .replace(/oo/g, 'u')
            .replace(/[^a-z0-9]/g, '') || raw.trim().toLowerCase();
        const formatContractorName = (raw, key) => {
            if (key === 'mulchand')
                return 'Mulchand Labour Contractor';
            if (key === 'prakash')
                return 'Prakash Labour Contractor';
            if (key === 'kamal')
                return 'Kamal Labour Contractor';
            const base = (raw || 'Contractor')
                .replace(/\b(labour|labor|thekedaar|thekedar|contractor|mistri|group|company)\b/gi, '')
                .replace(/\s+/g, ' ')
                .trim();
            if (!base)
                return (raw || 'Contractor').trim();
            const titled = base
                .split(' ')
                .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
                .join(' ');
            return `${titled} Labour Contractor`;
        };
        const summaryByContractor = {};
        for (const e of combinedEntries) {
            const rawName = (e.subContractor?.name || 'Unknown').trim();
            const key = normalizeContractorKey(rawName);
            if (!summaryByContractor[key]) {
                summaryByContractor[key] = {
                    subContractorId: e.subContractorId || '',
                    name: formatContractorName(rawName, key),
                    totalWork: 0,
                    totalPaid: 0,
                    balance: 0,
                };
            }
            if (!summaryByContractor[key].subContractorId && e.subContractorId) {
                summaryByContractor[key].subContractorId = e.subContractorId;
            }
            summaryByContractor[key].totalWork += Number(e.workAmount);
            summaryByContractor[key].totalPaid += Number(e.paidAmount);
            summaryByContractor[key].balance += Number(e.balanceAmount);
        }
        return res.json({
            success: true,
            data: combinedEntries,
            summary: Object.values(summaryByContractor),
            total: total + autoProductionEntries.length + autoExpenseEntries.length + autoChallanEntries.length,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total + autoProductionEntries.length + autoExpenseEntries.length + autoChallanEntries.length),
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
        const record = await prisma_1.default.$transaction(async (tx) => {
            const created = await tx.subContractorLedger.create({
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
                    settlementDate: data.settlementDate ? new Date(data.settlementDate) : null,
                    remarks: data.remarks,
                    createdBy: req.user?.name,
                },
                include: { subContractor: true },
            });
            if (Number(paid) > 0) {
                await tx.dailyExpense.create({
                    data: {
                        expenseDate: created.date,
                        expenseHead: `Sub-Contractor: ${contractor.name}`,
                        amount: paid,
                        paidBy: req.user?.name || 'Factory',
                        paymentMode: created.paymentMode,
                        partyId: data.subContractorId,
                        settlementDate: created.settlementDate,
                        remarks: `[SubContractor:${created.id}] ${created.itemWork}${created.remarks ? ` | ${created.remarks}` : ''}`,
                        createdBy: req.user?.name,
                    },
                });
            }
            return created;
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
            ...(b.settlementDate !== undefined
                ? { settlementDate: b.settlementDate ? new Date(b.settlementDate) : null }
                : {}),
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
        const updated = await prisma_1.default.$transaction(async (tx) => {
            const rec = await tx.subContractorLedger.update({
                where: { id },
                data: dataToUpdate,
                include: { subContractor: true },
            });
            const paidNum = Number(rec.paidAmount || 0);
            const linkedExpense = await tx.dailyExpense.findFirst({
                where: { remarks: { contains: `[SubContractor:${id}]` }, deletedAt: null },
            });
            if (paidNum > 0) {
                const contractorName = rec.subContractor?.name || 'Sub-Contractor';
                if (linkedExpense) {
                    await tx.dailyExpense.update({
                        where: { id: linkedExpense.id },
                        data: {
                            expenseDate: rec.date,
                            expenseHead: `Sub-Contractor: ${contractorName}`,
                            amount: rec.paidAmount,
                            paymentMode: rec.paymentMode,
                            partyId: rec.subContractorId,
                            settlementDate: rec.settlementDate,
                            remarks: `[SubContractor:${id}] ${rec.itemWork}${rec.remarks ? ` | ${rec.remarks}` : ''}`,
                        },
                    });
                }
                else {
                    await tx.dailyExpense.create({
                        data: {
                            expenseDate: rec.date,
                            expenseHead: `Sub-Contractor: ${contractorName}`,
                            amount: rec.paidAmount,
                            paidBy: req.user?.name || 'Factory',
                            paymentMode: rec.paymentMode,
                            partyId: rec.subContractorId,
                            settlementDate: rec.settlementDate,
                            remarks: `[SubContractor:${id}] ${rec.itemWork}${rec.remarks ? ` | ${rec.remarks}` : ''}`,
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
        await prisma_1.default.$transaction(async (tx) => {
            await tx.dailyExpense.deleteMany({
                where: { remarks: { contains: `[SubContractor:${id}]` } },
            });
            await tx.subContractorLedger.delete({
                where: { id },
            });
        });
        return res.json({ success: true, message: 'खाता रिकॉर्ड हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
