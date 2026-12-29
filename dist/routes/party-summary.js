"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const nameCheck_1 = require("../utils/nameCheck");
const router = express_1.default.Router();
// GET /api/party-summary - Per party Inward, Outward, P&L, GST, Cash vs Credit
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { partyId, period, fromDate, toDate } = req.query;
        let dateFilterEntryDate = {};
        let dateFilterDate = {};
        if (fromDate || toDate) {
            dateFilterEntryDate.entryDate = {};
            dateFilterDate.date = {};
            if (fromDate) {
                const start = new Date(String(fromDate));
                dateFilterEntryDate.entryDate.gte = start;
                dateFilterDate.date.gte = start;
            }
            if (toDate) {
                const end = new Date(String(toDate));
                end.setHours(23, 59, 59, 999);
                dateFilterEntryDate.entryDate.lte = end;
                dateFilterDate.date.lte = end;
            }
        }
        else if (period && period !== 'ALL') {
            const now = new Date();
            let startDate = null;
            let endDate = null;
            if (period === 'THIS_MONTH') {
                startDate = new Date(now.getFullYear(), now.getMonth(), 1);
                endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
            }
            else if (period === 'LAST_MONTH') {
                startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
                endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
            }
            else if (period === 'THIS_FY') {
                const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
                startDate = new Date(fyStartYear, 3, 1);
                endDate = new Date(fyStartYear + 1, 2, 31, 23, 59, 59, 999);
            }
            if (startDate && endDate) {
                dateFilterEntryDate = { entryDate: { gte: startDate, lte: endDate } };
                dateFilterDate = { date: { gte: startDate, lte: endDate } };
            }
        }
        // 1. Fetch parties
        const parties = await prisma_1.default.party.findMany({
            where: {
                deletedAt: null,
                ...(partyId ? { id: String(partyId) } : {}),
            },
            orderBy: { name: 'asc' },
        });
        // 2. Aggregate inward purchases from MaterialEntry per party
        const materialEntries = await prisma_1.default.materialEntry.findMany({
            where: { deletedAt: null, ...dateFilterEntryDate },
        });
        // 3. Aggregate outward sales from DeliveryChallan per party
        const deliveryChallans = await prisma_1.default.deliveryChallan.findMany({
            where: { deletedAt: null, ...dateFilterDate },
        });
        // 4. Aggregate quotations and orders per party
        const quotations = await prisma_1.default.quotation.findMany({
            where: { deletedAt: null },
        });
        // 5. Aggregate sub-contractor ledger, daily production labour, daily expenses, and cash inward
        const prodDateFilter = dateFilterDate.date ? { productionDate: dateFilterDate.date } : {};
        const expDateFilter = dateFilterDate.date ? { expenseDate: dateFilterDate.date } : {};
        const cgDateFilter = dateFilterDate.date ? { givenDate: dateFilterDate.date } : {};
        const [subContractorLedgers, dailyProductions, dailyExpenses, cashGivens, paymentTransactions, purchaseBills] = await Promise.all([
            prisma_1.default.subContractorLedger.findMany({
                where: { deletedAt: null, ...dateFilterDate },
            }),
            prisma_1.default.dailyProduction.findMany({
                where: { deletedAt: null, subContractLabour: { not: null }, ...prodDateFilter },
                select: { id: true, productionDate: true, subContractLabour: true, labourAmount: true },
            }),
            prisma_1.default.dailyExpense.findMany({
                where: { deletedAt: null, ...expDateFilter },
                select: { id: true, expenseDate: true, expenseHead: true, amount: true, remarks: true },
            }),
            prisma_1.default.cashGiven.findMany({
                where: { deletedAt: null, ...cgDateFilter },
                select: { id: true, givenDate: true, personName: true, amount: true },
            }),
            prisma_1.default.paymentTransaction.findMany({
                where: { deletedAt: null, ...dateFilterDate },
            }),
            prisma_1.default.purchaseBill.findMany({
                where: {
                    deletedAt: null,
                    ...(dateFilterDate.date ? { billDate: dateFilterDate.date } : {}),
                },
            }),
        ]);
        const normalizeContractorKey = (raw) => (raw || 'unknown')
            .toLowerCase()
            .replace(/\b(labour|labor|thekedaar|thekedar|contractor|mistri|group|company)\b/g, '')
            .replace(/oo/g, 'u')
            .replace(/[^a-z0-9]/g, '') || raw.trim().toLowerCase();
        const partySummaryList = parties.map((p) => {
            // Inward entries for this party (as supplier) — exclude auto-linked [PB:] entries to avoid double-counting PurchaseBills
            const inwardItems = materialEntries.filter((m) => m.supplierId === p.id && !(m.challanNo || '').includes('[PB:'));
            const partyPurchaseBills = purchaseBills.filter((b) => b.partyId === p.id ||
                ((0, nameCheck_1.normalizeEntityName)(b.partyName || '') !== '' &&
                    (0, nameCheck_1.normalizeEntityName)(b.partyName || '') === (0, nameCheck_1.normalizeEntityName)(p.name)));
            let inwardTotal = inwardItems.reduce((sum, m) => sum + Number(m.amount || 0), 0) +
                partyPurchaseBills.reduce((sum, b) => sum + Number(b.totalAmount || 0), 0);
            // Outward challans for this party (as client)
            const outwardItems = deliveryChallans.filter((c) => c.partyId === p.id);
            const outwardTotal = outwardItems.reduce((sum, c) => sum + Number(c.totalAmount || 0), 0);
            // Sub-contractor labor entries (Manual Ledger + Daily Production + Daily Expense + PaymentTransaction)
            const contractorItems = subContractorLedgers.filter((s) => s.subContractorId === p.id);
            const manualWorkTotal = contractorItems.reduce((sum, s) => sum + Number(s.workAmount || 0), 0);
            const manualPaidTotal = contractorItems.reduce((sum, s) => sum + Number(s.paidAmount || 0), 0);
            let prodWorkTotal = 0;
            let expPaidTotal = 0;
            if (p.type === 'SUB_CONTRACTOR') {
                const pKey = normalizeContractorKey(p.name);
                for (const prod of dailyProductions) {
                    const lName = (prod.subContractLabour || '').trim();
                    if (!lName || Number(prod.labourAmount || 0) <= 0)
                        continue;
                    if (normalizeContractorKey(lName) !== pKey)
                        continue;
                    const pDateStr = new Date(prod.productionDate).toISOString().split('T')[0];
                    const amt = Number(prod.labourAmount || 0);
                    const alreadyLogged = contractorItems.some((e) => new Date(e.date).toISOString().split('T')[0] === pDateStr &&
                        Math.abs(Number(e.workAmount) - amt) < 0.01);
                    if (!alreadyLogged)
                        prodWorkTotal += amt;
                }
                for (const exp of dailyExpenses) {
                    if ((exp.remarks || '').includes('[SubContractor:'))
                        continue;
                    const headLower = (exp.expenseHead || '').toLowerCase();
                    const remarksLower = (exp.remarks || '').toLowerCase();
                    const pLower = p.name.trim().toLowerCase();
                    if (headLower.includes(pLower) ||
                        remarksLower.includes(pLower) ||
                        normalizeContractorKey(exp.expenseHead || '') === pKey) {
                        expPaidTotal += Number(exp.amount || 0);
                    }
                }
            }
            const contractorWorkTotal = manualWorkTotal + prodWorkTotal;
            if (p.type === 'SUB_CONTRACTOR') {
                inwardTotal = contractorWorkTotal;
            }
            // Cash vs Credit breakdown
            const cashOutward = outwardItems
                .filter((c) => c.paymentMode === 'CASH')
                .reduce((sum, c) => sum + Number(c.totalAmount || 0), 0);
            const creditOutward = outwardItems
                .filter((c) => c.paymentMode === 'CREDIT')
                .reduce((sum, c) => sum + Number(c.totalAmount || 0), 0);
            // Quotations count
            const partyQuotes = quotations.filter((q) => q.partyId === p.id);
            const quotedTotal = partyQuotes.reduce((sum, q) => sum + Number(q.totalAmount || 0), 0);
            // Factory payment transactions + Daily Expense / Cash Inward matching this party name
            const partyNorm = p.name.trim().toLowerCase();
            const partyPayments = paymentTransactions.filter((tx) => (tx.partyName || '').trim().toLowerCase() === partyNorm);
            const cashInwardForClient = p.type === 'CLIENT'
                ? cashGivens
                    .filter((cg) => {
                    const src = (cg.personName || '').trim().toLowerCase();
                    return src && partyNorm && (src.includes(partyNorm) || partyNorm.includes(src));
                })
                    .reduce((sum, cg) => sum + Number(cg.amount || 0), 0)
                : 0;
            const expensePaidForSupplier = p.type === 'SUPPLIER'
                ? dailyExpenses
                    .filter((exp) => {
                    if ((exp.remarks || '').includes('[SubContractor:'))
                        return false;
                    const h = (exp.expenseHead || '').trim().toLowerCase();
                    const r = (exp.remarks || '').trim().toLowerCase();
                    return partyNorm && (h.includes(partyNorm) || r.includes(partyNorm));
                })
                    .reduce((sum, exp) => sum + Number(exp.amount || 0), 0)
                : 0;
            const paymentsReceived = partyPayments
                .filter((tx) => tx.type === 'INWARD_RECEIPT' || tx.type === 'ADVANCE_RECEIVED')
                .reduce((sum, tx) => sum + Number(tx.amount || 0), 0) + cashInwardForClient;
            const paymentsPaid = partyPayments
                .filter((tx) => tx.type === 'OUTWARD_PAYMENT' || tx.type === 'ADVANCE_GIVEN')
                .reduce((sum, tx) => sum + Number(tx.amount || 0), 0) + expensePaidForSupplier;
            const contractorPaidTotal = manualPaidTotal + expPaidTotal + paymentsPaid;
            const contractorBalance = contractorWorkTotal - contractorPaidTotal;
            const totalClientReceived = paymentsReceived + cashOutward;
            const computedClientBalance = outwardTotal - totalClientReceived;
            const computedSupplierBalance = inwardTotal - paymentsPaid;
            const currentBalance = p.type === 'SUB_CONTRACTOR'
                ? contractorBalance
                : p.type === 'CLIENT'
                    ? (outwardTotal > 0 || totalClientReceived > 0 ? computedClientBalance : Number(p.currentBalance || 0))
                    : p.type === 'SUPPLIER'
                        ? (inwardTotal > 0 || paymentsPaid > 0 ? computedSupplierBalance : Number(p.currentBalance || 0))
                        : Number(p.currentBalance || 0);
            // Paid Out / Received calculation
            const paidOut = p.type === 'SUB_CONTRACTOR'
                ? contractorPaidTotal
                : p.type === 'CLIENT'
                    ? totalClientReceived
                    : paymentsPaid > 0
                        ? paymentsPaid
                        : inwardTotal;
            return {
                id: p.id,
                name: p.name,
                nameHindi: p.nameHindi,
                type: p.type,
                phone: p.phone,
                gstin: p.gstin || 'Unregistered',
                address: p.address,
                inwardAmount: inwardTotal,
                outwardAmount: outwardTotal,
                cashOutward,
                creditOutward,
                quotedTotal,
                contractorPaidTotal,
                paidOut,
                netPnL: outwardTotal - inwardTotal,
                currentBalance,
                transactionCount: inwardItems.length + outwardItems.length + contractorItems.length + partyPayments.length,
            };
        });
        const totalInwardAll = partySummaryList.reduce((sum, p) => sum + p.inwardAmount, 0);
        const totalOutwardAll = partySummaryList.reduce((sum, p) => sum + p.outwardAmount, 0);
        const totalCreditOutstanding = partySummaryList.reduce((sum, p) => sum + p.creditOutward, 0);
        return res.json({
            success: true,
            data: partySummaryList,
            totals: {
                totalInward: totalInwardAll,
                totalOutward: totalOutwardAll,
                totalCreditOutstanding,
                netPosition: totalOutwardAll - totalInwardAll,
            },
        });
    }
    catch (error) {
        console.error('Error fetching party summary:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/party-summary/:id - Single Party Summary & Ledger Details
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const { fromDate, toDate } = req.query;
        const party = await prisma_1.default.party.findUnique({
            where: { id },
        });
        if (!party || party.deletedAt) {
            return res.status(404).json({ success: false, message: 'Party not found' });
        }
        let dateFilterEntryDate = {};
        let dateFilterDate = {};
        if (fromDate || toDate) {
            dateFilterEntryDate.entryDate = {};
            dateFilterDate.date = {};
            if (fromDate) {
                const start = new Date(String(fromDate));
                dateFilterEntryDate.entryDate.gte = start;
                dateFilterDate.date.gte = start;
            }
            if (toDate) {
                const end = new Date(String(toDate));
                end.setHours(23, 59, 59, 999);
                dateFilterEntryDate.entryDate.lte = end;
                dateFilterDate.date.lte = end;
            }
        }
        // Aggregate inward purchases from MaterialEntry
        const materialEntries = await prisma_1.default.materialEntry.findMany({
            where: { supplierId: party.id, deletedAt: null, ...dateFilterEntryDate },
            include: { rawMaterial: true },
            orderBy: { entryDate: 'desc' },
        });
        let inwardTotal = materialEntries.reduce((sum, m) => sum + Number(m.amount || 0), 0);
        // Aggregate outward sales from DeliveryChallan
        const deliveryChallans = await prisma_1.default.deliveryChallan.findMany({
            where: { partyId: party.id, deletedAt: null, ...dateFilterDate },
            include: { items: { include: { product: true } } },
            orderBy: { date: 'desc' },
        });
        const outwardTotal = deliveryChallans.reduce((sum, c) => sum + Number(c.totalAmount || 0), 0);
        // Sub-contractor ledger entries
        const subContractorLedgers = await prisma_1.default.subContractorLedger.findMany({
            where: { subContractorId: party.id, deletedAt: null, ...dateFilterDate },
            orderBy: { date: 'desc' },
        });
        const contractorWorkTotal = subContractorLedgers.reduce((sum, s) => sum + Number(s.workAmount || 0), 0);
        const contractorPaidTotal = subContractorLedgers.reduce((sum, s) => sum + Number(s.paidAmount || 0), 0);
        const contractorBalance = contractorWorkTotal - contractorPaidTotal;
        if (party.type === 'SUB_CONTRACTOR') {
            inwardTotal = contractorWorkTotal;
        }
        const allPaymentTransactions = await prisma_1.default.paymentTransaction.findMany({
            where: {
                deletedAt: null,
                ...dateFilterDate,
            },
            orderBy: { date: 'desc' },
        });
        const partyNorm = party.name.trim().toLowerCase();
        const paymentTransactions = allPaymentTransactions.filter((tx) => (tx.partyName || '').trim().toLowerCase() === partyNorm);
        const paymentsReceived = paymentTransactions
            .filter((tx) => tx.type === 'INWARD_RECEIPT' || tx.type === 'ADVANCE_RECEIVED')
            .reduce((sum, tx) => sum + Number(tx.amount || 0), 0);
        const paymentsPaid = paymentTransactions
            .filter((tx) => tx.type === 'OUTWARD_PAYMENT' || tx.type === 'ADVANCE_GIVEN')
            .reduce((sum, tx) => sum + Number(tx.amount || 0), 0);
        const netPnL = outwardTotal - inwardTotal;
        const cashOutward = deliveryChallans
            .filter((c) => c.paymentMode === 'CASH')
            .reduce((sum, c) => sum + Number(c.totalAmount || 0), 0);
        const totalClientReceived = paymentsReceived + cashOutward;
        const currentBalance = party.type === 'SUB_CONTRACTOR'
            ? contractorBalance
            : party.type === 'CLIENT'
                ? (outwardTotal > 0 || totalClientReceived > 0 ? outwardTotal - totalClientReceived : Number(party.currentBalance || 0))
                : party.type === 'SUPPLIER'
                    ? (inwardTotal > 0 || paymentsPaid > 0 ? inwardTotal - paymentsPaid : Number(party.currentBalance || 0))
                    : Number(party.currentBalance || 0);
        const paidOut = party.type === 'SUB_CONTRACTOR'
            ? contractorPaidTotal
            : party.type === 'CLIENT'
                ? totalClientReceived
                : paymentsPaid > 0
                    ? paymentsPaid
                    : inwardTotal;
        const unifiedEntries = [];
        for (const m of materialEntries) {
            const d = new Date(m.entryDate);
            const dateStr = d.toISOString().split('T')[0];
            const monthStr = dateStr.slice(0, 7);
            const amt = Number(m.amount || 0);
            unifiedEntries.push({
                id: m.id,
                date: dateStr,
                month: monthStr,
                type: 'Material Inward',
                refNo: m.challanNo || '—',
                description: `${m.rawMaterial?.name || 'Raw Material'} (${m.quantity} ${m.rawMaterial?.unit || ''})`,
                amountBilled: amt,
                amountPaid: 0,
                balanceDue: amt,
            });
        }
        for (const c of deliveryChallans) {
            const d = new Date(c.date);
            const dateStr = d.toISOString().split('T')[0];
            const monthStr = dateStr.slice(0, 7);
            const amt = Number(c.totalAmount || 0);
            const isCash = c.paymentMode === 'CASH';
            unifiedEntries.push({
                id: c.id,
                date: dateStr,
                month: monthStr,
                type: 'Delivery Challan',
                refNo: c.challanNo,
                description: `Challan Dispatch (${c.paymentMode})`,
                amountBilled: amt,
                amountPaid: isCash ? amt : 0,
                balanceDue: isCash ? 0 : amt,
            });
        }
        for (const s of subContractorLedgers) {
            const d = new Date(s.date);
            const dateStr = d.toISOString().split('T')[0];
            const monthStr = dateStr.slice(0, 7);
            const workAmt = Number(s.workAmount || 0);
            const paidAmt = Number(s.paidAmount || 0);
            unifiedEntries.push({
                id: s.id,
                date: dateStr,
                month: monthStr,
                type: 'Sub Contractor Work',
                refNo: s.itemWork,
                description: `Work: ${s.itemWork} (${s.quantity} units @ ₹${s.rate})`,
                amountBilled: workAmt,
                amountPaid: paidAmt,
                balanceDue: workAmt - paidAmt,
            });
        }
        for (const tx of paymentTransactions) {
            const d = new Date(tx.date);
            const dateStr = d.toISOString().split('T')[0];
            const monthStr = dateStr.slice(0, 7);
            const amt = Number(tx.amount || 0);
            const isReceipt = tx.type === 'INWARD_RECEIPT' || tx.type === 'ADVANCE_RECEIVED';
            unifiedEntries.push({
                id: tx.id,
                date: dateStr,
                month: monthStr,
                type: isReceipt ? 'Payment Receipt' : 'Payment Paid',
                refNo: tx.referenceNo || tx.paymentMode || '—',
                description: `${tx.category.replace(/_/g, ' ')} (${tx.paymentMode})${tx.remarks ? ` — ${tx.remarks}` : ''}`,
                amountBilled: 0,
                amountPaid: amt,
                balanceDue: -amt,
            });
        }
        // Sort date-wise descending
        unifiedEntries.sort((a, b) => b.date.localeCompare(a.date));
        // Construct Month-wise Aggregation
        const monthMap = new Map();
        for (const entry of unifiedEntries) {
            const existing = monthMap.get(entry.month) || {
                month: entry.month,
                amountBilled: 0,
                amountPaid: 0,
                balanceDue: 0,
                count: 0,
            };
            existing.amountBilled += entry.amountBilled;
            existing.amountPaid += entry.amountPaid;
            existing.balanceDue += entry.balanceDue;
            existing.count += 1;
            monthMap.set(entry.month, existing);
        }
        const monthWiseEntries = Array.from(monthMap.values()).sort((a, b) => b.month.localeCompare(a.month));
        return res.json({
            success: true,
            data: {
                id: party.id,
                name: party.name,
                nameHindi: party.nameHindi,
                type: party.type,
                phone: party.phone,
                gstin: party.gstin || 'Unregistered',
                address: party.address,
                inwardAmount: inwardTotal,
                outwardAmount: outwardTotal,
                contractorWorkTotal,
                contractorPaidTotal,
                paidOut,
                netPnL,
                currentBalance,
                materialEntries,
                deliveryChallans,
                subContractorLedgers,
                paymentTransactions,
                unifiedEntries,
                monthWiseEntries,
            },
        });
    }
    catch (error) {
        console.error('Error fetching party detail:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
