"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
// GET /api/party-summary - Per party Inward, Outward, P&L, GST, Cash vs Credit
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { partyId, period } = req.query;
        let dateFilterEntryDate = {};
        let dateFilterDate = {};
        if (period && period !== 'ALL') {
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
        // 5. Aggregate sub-contractor ledger per contractor
        const subContractorLedgers = await prisma_1.default.subContractorLedger.findMany({
            where: { deletedAt: null, ...dateFilterDate },
        });
        const partySummaryList = parties.map((p) => {
            // Inward entries for this party (as supplier)
            const inwardItems = materialEntries.filter((m) => m.supplierId === p.id);
            let inwardTotal = inwardItems.reduce((sum, m) => sum + Number(m.amount || 0), 0);
            // Outward challans for this party (as client)
            const outwardItems = deliveryChallans.filter((c) => c.partyId === p.id);
            const outwardTotal = outwardItems.reduce((sum, c) => sum + Number(c.totalAmount || 0), 0);
            // Sub-contractor labor entries
            const contractorItems = subContractorLedgers.filter((s) => s.subContractorId === p.id);
            const contractorWorkTotal = contractorItems.reduce((sum, s) => sum + Number(s.workAmount || 0), 0);
            const contractorPaidTotal = contractorItems.reduce((sum, s) => sum + Number(s.paidAmount || 0), 0);
            const contractorBalance = contractorWorkTotal - contractorPaidTotal;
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
            // Profit / Net Margin Estimate: Outward - Inward
            const netPnL = outwardTotal - inwardTotal;
            const currentBalance = p.type === 'SUB_CONTRACTOR' ? contractorBalance : Number(p.currentBalance || 0);
            return {
                id: p.id,
                name: p.name,
                nameHindi: p.nameHindi,
                type: p.type, // CLIENT, SUPPLIER, SUB_CONTRACTOR
                phone: p.phone,
                gstin: p.gstin || 'Unregistered',
                address: p.address,
                inwardAmount: inwardTotal,
                outwardAmount: outwardTotal,
                cashOutward,
                creditOutward,
                quotedTotal,
                netPnL,
                currentBalance,
                transactionCount: inwardItems.length + outwardItems.length + contractorItems.length,
            };
        });
        // Overall totals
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
        const party = await prisma_1.default.party.findUnique({
            where: { id },
        });
        if (!party || party.deletedAt) {
            return res.status(404).json({ success: false, message: 'Party nahi mili' });
        }
        // Aggregate inward purchases from MaterialEntry
        const materialEntries = await prisma_1.default.materialEntry.findMany({
            where: { supplierId: party.id, deletedAt: null },
            include: { rawMaterial: true },
            orderBy: { entryDate: 'desc' },
        });
        let inwardTotal = materialEntries.reduce((sum, m) => sum + Number(m.amount || 0), 0);
        // Aggregate outward sales from DeliveryChallan
        const deliveryChallans = await prisma_1.default.deliveryChallan.findMany({
            where: { partyId: party.id, deletedAt: null },
            include: { items: { include: { product: true } } },
            orderBy: { date: 'desc' },
        });
        const outwardTotal = deliveryChallans.reduce((sum, c) => sum + Number(c.totalAmount || 0), 0);
        // Sub-contractor ledger entries
        const subContractorLedgers = await prisma_1.default.subContractorLedger.findMany({
            where: { subContractorId: party.id, deletedAt: null },
            orderBy: { date: 'desc' },
        });
        const contractorWorkTotal = subContractorLedgers.reduce((sum, s) => sum + Number(s.workAmount || 0), 0);
        const contractorPaidTotal = subContractorLedgers.reduce((sum, s) => sum + Number(s.paidAmount || 0), 0);
        const contractorBalance = contractorWorkTotal - contractorPaidTotal;
        if (party.type === 'SUB_CONTRACTOR') {
            inwardTotal = contractorWorkTotal;
        }
        const netPnL = outwardTotal - inwardTotal;
        const currentBalance = party.type === 'SUB_CONTRACTOR' ? contractorBalance : Number(party.currentBalance || 0);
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
                netPnL,
                currentBalance,
                materialEntries,
                deliveryChallans,
                subContractorLedgers,
            },
        });
    }
    catch (error) {
        console.error('Error fetching party detail:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
