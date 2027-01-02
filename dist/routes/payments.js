"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const pagination_1 = require("../utils/pagination");
const nameCheck_1 = require("../utils/nameCheck");
const router = (0, express_1.Router)();
const paymentSchema = zod_1.z.object({
    date: zod_1.z.string().min(1),
    partyName: zod_1.z.string().min(1),
    type: zod_1.z.enum(['INWARD_RECEIPT', 'OUTWARD_PAYMENT', 'ADVANCE_GIVEN', 'ADVANCE_RECEIVED']).default('INWARD_RECEIPT'),
    category: zod_1.z.string().default('CLIENT_PAYMENT'),
    amount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).transform((v) => Number(v)),
    paymentMode: zod_1.z.string().default('BANK'),
    referenceNo: zod_1.z.string().optional().nullable(),
    quotationRef: zod_1.z.string().optional().nullable(),
    orderRef: zod_1.z.string().optional().nullable(),
    rateExFactory: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    transportCharges: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    gstAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    photoUrl: zod_1.z.string().optional().nullable(),
    remarks: zod_1.z.string().optional().nullable(),
    status: zod_1.z.string().default('COMPLETED'),
    settlementDate: zod_1.z.string().optional().nullable(),
});
// GET /api/payments/ledgers - Unified Khata (Account-wise Running Ledger) for all parties & accounts
router.get('/ledgers', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { fromDate, toDate } = req.query;
        const startIso = fromDate ? String(fromDate).slice(0, 10) : '';
        const endIso = toDate ? String(toDate).slice(0, 10) : '';
        const [parties, challans, materialEntries, subContractors, purchaseBills, paymentTx, dailyExpenses, cashGivens] = await Promise.all([
            prisma_1.default.party.findMany({ where: { deletedAt: null }, orderBy: { name: 'asc' } }),
            prisma_1.default.deliveryChallan.findMany({
                where: { deletedAt: null },
                include: {
                    party: { select: { id: true, name: true, nameHindi: true, type: true, phone: true, address: true, gstin: true } },
                    vehicles: true,
                    items: { include: { product: { select: { id: true, name: true, unit: true } } } },
                },
                orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
            }),
            prisma_1.default.materialEntry.findMany({
                where: { deletedAt: null, entryType: 'INWARD', supplierId: { not: null } },
                include: {
                    supplier: { select: { id: true, name: true, nameHindi: true, type: true, phone: true, address: true, gstin: true } },
                    rawMaterial: { select: { id: true, name: true, unit: true } },
                },
                orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }],
            }),
            prisma_1.default.subContractorLedger.findMany({
                where: { deletedAt: null },
                include: {
                    subContractor: { select: { id: true, name: true, nameHindi: true, type: true, phone: true, address: true, gstin: true } },
                },
                orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
            }),
            prisma_1.default.purchaseBill.findMany({
                where: { deletedAt: null },
                orderBy: [{ billDate: 'asc' }, { createdAt: 'asc' }],
            }),
            prisma_1.default.paymentTransaction.findMany({
                where: { deletedAt: null },
                orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
            }),
            prisma_1.default.dailyExpense.findMany({
                where: { deletedAt: null },
                orderBy: [{ expenseDate: 'asc' }, { createdAt: 'asc' }],
            }),
            prisma_1.default.cashGiven.findMany({
                where: { deletedAt: null },
                orderBy: [{ givenDate: 'asc' }, { createdAt: 'asc' }],
            }),
        ]);
        const accountMap = new Map();
        const partyById = new Map();
        const partyKeyByName = new Map();
        const getOrCreateAccount = (info) => {
            const cleanName = String(info.name || 'Unknown Account').trim() || 'Unknown Account';
            const normName = (0, nameCheck_1.normalizeEntityName)(cleanName) || cleanName.toLowerCase();
            const existingKey = (info.partyId && partyById.get(info.partyId)) ||
                partyKeyByName.get(normName);
            if (existingKey && accountMap.has(existingKey)) {
                return accountMap.get(existingKey);
            }
            const key = info.partyId ? `party:${info.partyId}` : `name:${normName}`;
            if (info.partyId)
                partyById.set(info.partyId, key);
            partyKeyByName.set(normName, key);
            const acc = {
                key,
                partyId: info.partyId || undefined,
                partyName: cleanName,
                nameHindi: info.nameHindi || null,
                partyType: info.partyType || 'OTHER',
                phone: info.phone || null,
                address: info.address || null,
                gstin: info.gstin || null,
                totalDebit: 0,
                totalCredit: 0,
                closingBalance: 0,
                drCr: 'Dr',
                lastDate: '',
                entries: [],
            };
            accountMap.set(key, acc);
            return acc;
        };
        // Seed party master (including any non-zero Opening Balance)
        for (const p of parties) {
            const acc = getOrCreateAccount({
                partyId: p.id,
                name: p.name,
                nameHindi: p.nameHindi,
                partyType: p.type,
                phone: p.phone,
                address: p.address,
                gstin: p.gstin,
            });
            const ob = Number(p.openingBalance || 0);
            if (ob !== 0) {
                const obDate = p.createdAt ? p.createdAt.toISOString().split('T')[0] : '2000-01-01';
                acc.entries.push({
                    id: `ob-${p.id}`,
                    date: obDate,
                    sortKey: `0000-00-00T00-${p.id}`,
                    particulars: 'Opening Balance (शुरुआती बकाया)',
                    source: 'PAYMENT',
                    debit: ob > 0 ? ob : 0,
                    credit: ob < 0 ? Math.abs(ob) : 0,
                    balance: 0,
                    drCr: ob >= 0 ? 'Dr' : 'Cr',
                });
            }
        }
        // 1. Delivery Challans (Goods, Freight/Loading, GST, Cash Receipt)
        for (const c of challans) {
            const acc = getOrCreateAccount({
                partyId: c.partyId,
                name: c.party?.name || 'Client',
                nameHindi: c.party?.nameHindi,
                partyType: c.party?.type || 'CLIENT',
                phone: c.party?.phone,
                address: c.party?.address,
                gstin: c.party?.gstin,
            });
            const dateStr = c.date.toISOString().split('T')[0];
            const ts = c.createdAt.toISOString();
            const vehicleNo = c.vehicles?.map((v) => v.vehicleNumber).filter(Boolean).join(', ') || '';
            if (c.items && c.items.length > 0) {
                c.items.forEach((it, idx) => {
                    const amt = Number(it.amount || 0);
                    if (amt <= 0)
                        return;
                    acc.entries.push({
                        id: `${c.id}-item-${idx}`,
                        date: dateStr,
                        sortKey: `${dateStr}T01-${ts}-${idx}`,
                        particulars: `Ch. #${c.challanNo}${vehicleNo ? ` • ${vehicleNo}` : ''} • ${it.product?.name || 'Goods'}`,
                        subText: c.paymentMode ? `Mode: ${c.paymentMode}` : undefined,
                        rateQty: `${Number(it.pieces || 0).toLocaleString('en-IN')} × ₹${Number(it.rate || 0)}`,
                        refNo: c.challanNo,
                        source: 'CHALLAN',
                        debit: amt,
                        credit: 0,
                        balance: 0,
                        drCr: 'Dr',
                    });
                });
            }
            else if (Number(c.itemsAmount || 0) > 0) {
                acc.entries.push({
                    id: `${c.id}-goods`,
                    date: dateStr,
                    sortKey: `${dateStr}T01-${ts}`,
                    particulars: `Ch. #${c.challanNo}${vehicleNo ? ` • ${vehicleNo}` : ''} • Goods Dispatched`,
                    refNo: c.challanNo,
                    source: 'CHALLAN',
                    debit: Number(c.itemsAmount),
                    credit: 0,
                    balance: 0,
                    drCr: 'Dr',
                });
            }
            const logistics = Number(c.truckRent || 0) +
                Number(c.loadingCharges || 0) +
                Number(c.transportCharges || 0) +
                Number(c.unloadingCharges || 0);
            if (logistics > 0) {
                acc.entries.push({
                    id: `${c.id}-logistics`,
                    date: dateStr,
                    sortKey: `${dateStr}T02-${ts}`,
                    particulars: `ट्रैक्टर भाड़ा / लोडिंग / अनलोडिंग (Ch. #${c.challanNo})`,
                    refNo: c.challanNo,
                    source: 'CHALLAN',
                    debit: logistics,
                    credit: 0,
                    balance: 0,
                    drCr: 'Dr',
                });
            }
            const gstAmt = Number(c.gstAmount || 0);
            if (gstAmt > 0) {
                acc.entries.push({
                    id: `${c.id}-gst`,
                    date: dateStr,
                    sortKey: `${dateStr}T03-${ts}`,
                    particulars: `GST ${Number(c.gstRate || 0)}% (Ch. #${c.challanNo})`,
                    refNo: c.challanNo,
                    source: 'CHALLAN',
                    debit: gstAmt,
                    credit: 0,
                    balance: 0,
                    drCr: 'Dr',
                });
            }
            // Credit hired tractor/transport owner if tractorOwnerName & freight/transport charges exist
            const tractorOwner = (c.tractorOwnerName || '').trim();
            const transportPayable = Number(c.truckRent || 0) + Number(c.transportCharges || 0);
            if (tractorOwner && transportPayable > 0) {
                const tAcc = getOrCreateAccount({
                    name: tractorOwner,
                    partyType: 'TRANSPORT',
                });
                tAcc.entries.push({
                    id: `${c.id}-tractor-hire`,
                    date: dateStr,
                    sortKey: `${dateStr}T03b-${ts}`,
                    particulars: `Tractor / Transport Hire (Ch. #${c.challanNo}${vehicleNo ? ` • ${vehicleNo}` : ''})`,
                    subText: c.party?.name ? `Party: ${c.party.name}` : undefined,
                    refNo: c.challanNo,
                    source: 'CHALLAN',
                    debit: 0,
                    credit: transportPayable,
                    balance: 0,
                    drCr: 'Cr',
                });
            }
            if (c.paymentMode === 'CASH' && Number(c.totalAmount || 0) > 0) {
                acc.entries.push({
                    id: `${c.id}-cash`,
                    date: dateStr,
                    sortKey: `${dateStr}T04-${ts}`,
                    particulars: `Cash Received against Ch. #${c.challanNo}`,
                    refNo: c.challanNo,
                    source: 'CHALLAN',
                    debit: 0,
                    credit: Number(c.totalAmount),
                    balance: 0,
                    drCr: 'Cr',
                });
            }
        }
        // 2. Material Inward Entries (Supplier Credit)
        for (const m of materialEntries) {
            if (!m.supplier)
                continue;
            const amt = Number(m.amount || 0);
            if (amt <= 0)
                continue;
            const acc = getOrCreateAccount({
                partyId: m.supplier.id,
                name: m.supplier.name,
                nameHindi: m.supplier.nameHindi,
                partyType: m.supplier.type || 'SUPPLIER',
                phone: m.supplier.phone,
                address: m.supplier.address,
                gstin: m.supplier.gstin,
            });
            const dateStr = m.entryDate.toISOString().split('T')[0];
            acc.entries.push({
                id: `inward-${m.id}`,
                date: dateStr,
                sortKey: `${dateStr}T05-${m.createdAt.toISOString()}`,
                particulars: `Inward${m.challanNo ? ` #${m.challanNo}` : ''} • ${m.rawMaterial?.name || 'Raw Material'}`,
                subText: m.vehicleNumber ? `Vehicle: ${m.vehicleNumber}` : undefined,
                rateQty: `${Number(m.quantity || 0)} ${m.rawMaterial?.unit || ''} × ₹${Number(m.rate || 0)}`,
                refNo: m.challanNo || undefined,
                source: 'INWARD',
                debit: 0,
                credit: amt,
                balance: 0,
                drCr: 'Cr',
            });
        }
        // 3. Sub-Contractor Ledger
        for (const s of subContractors) {
            if (!s.subContractor)
                continue;
            const acc = getOrCreateAccount({
                partyId: s.subContractor.id,
                name: s.subContractor.name,
                nameHindi: s.subContractor.nameHindi,
                partyType: s.subContractor.type || 'SUB_CONTRACTOR',
                phone: s.subContractor.phone,
                address: s.subContractor.address,
                gstin: s.subContractor.gstin,
            });
            const actualDateStr = s.date.toISOString().split('T')[0];
            const settleDateStr = s.settlementDate ? s.settlementDate.toISOString().split('T')[0] : '';
            const dateStr = settleDateStr || actualDateStr;
            const ts = s.createdAt.toISOString();
            const workAmt = Number(s.workAmount || 0);
            const paidAmt = Number(s.paidAmount || 0);
            if (workAmt > 0) {
                acc.entries.push({
                    id: `sub-work-${s.id}`,
                    date: actualDateStr,
                    sortKey: `${actualDateStr}T06-${ts}`,
                    particulars: `Work: ${s.itemWork}`,
                    subText: s.remarks || undefined,
                    rateQty: `${Number(s.quantity || 0)} × ₹${Number(s.rate || 0)}`,
                    source: 'CONTRACTOR',
                    debit: 0,
                    credit: workAmt,
                    balance: 0,
                    drCr: 'Cr',
                });
            }
            if (paidAmt > 0) {
                const adjNote = settleDateStr && settleDateStr !== actualDateStr
                    ? `Paid on ${actualDateStr} • Adjusted in ${settleDateStr}`
                    : undefined;
                acc.entries.push({
                    id: `sub-paid-${s.id}`,
                    date: dateStr,
                    sortKey: `${dateStr}T07-${ts}`,
                    particulars: `Paid to Contractor (${s.paymentMode}) • ${s.itemWork}`,
                    subText: adjNote,
                    source: 'CONTRACTOR',
                    debit: paidAmt,
                    credit: 0,
                    balance: 0,
                    drCr: 'Dr',
                });
            }
        }
        // 4. Purchase Bills
        for (const b of purchaseBills) {
            const amt = Number(b.totalAmount || 0);
            if (amt <= 0)
                continue;
            const acc = getOrCreateAccount({
                partyId: b.partyId,
                name: b.partyName,
                partyType: 'SUPPLIER',
            });
            const dateStr = b.billDate.toISOString().split('T')[0];
            acc.entries.push({
                id: `bill-${b.id}`,
                date: dateStr,
                sortKey: `${dateStr}T08-${b.createdAt.toISOString()}`,
                particulars: `Purchase Bill${b.billNumber ? ` #${b.billNumber}` : ''}`,
                subText: b.remarks || undefined,
                refNo: b.billNumber || undefined,
                source: 'PURCHASE_BILL',
                debit: 0,
                credit: amt,
                balance: 0,
                drCr: 'Cr',
            });
        }
        // 5. Payment Transactions (Receipts = Credit, Payments Given = Debit)
        for (const tx of paymentTx) {
            const amt = Number(tx.amount || 0);
            if (amt <= 0)
                continue;
            const acc = getOrCreateAccount({
                name: tx.partyName,
                partyType: tx.category || 'PAYMENT',
            });
            const actualDateStr = tx.date.toISOString().split('T')[0];
            const settleDateStr = tx.settlementDate ? tx.settlementDate.toISOString().split('T')[0] : '';
            const dateStr = settleDateStr || actualDateStr;
            const adjNote = settleDateStr && settleDateStr !== actualDateStr
                ? `Paid on ${actualDateStr} • Adjusted in ${settleDateStr}`
                : '';
            const isReceipt = tx.type === 'INWARD_RECEIPT' || tx.type === 'ADVANCE_RECEIVED';
            acc.entries.push({
                id: `tx-${tx.id}`,
                date: dateStr,
                sortKey: `${dateStr}T09-${tx.createdAt.toISOString()}`,
                particulars: `${isReceipt ? 'Payment Received' : 'Payment Paid'} (${tx.paymentMode})${tx.referenceNo ? ` • Ref: ${tx.referenceNo}` : ''}`,
                subText: [adjNote, tx.remarks || tx.category.replace(/_/g, ' ')].filter(Boolean).join(' | '),
                refNo: tx.referenceNo || undefined,
                source: 'PAYMENT',
                debit: isReceipt ? 0 : amt,
                credit: isReceipt ? amt : 0,
                balance: 0,
                drCr: isReceipt ? 'Cr' : 'Dr',
            });
        }
        // 6. Daily Expense Sheet entries matching any known Party or Transport/Tractor Owner account
        for (const exp of dailyExpenses) {
            if ((exp.remarks || '').includes('[SubContractor:'))
                continue;
            const amt = Number(exp.amount || 0);
            if (amt <= 0)
                continue;
            const headLower = (exp.expenseHead || '').trim().toLowerCase();
            const remarksLower = (exp.remarks || '').trim().toLowerCase();
            const matchedParty = (exp.partyId ? parties.find((p) => p.id === exp.partyId) : undefined) ||
                parties.find((p) => {
                    const pName = p.name.trim().toLowerCase();
                    return pName && (headLower.includes(pName) || remarksLower.includes(pName));
                });
            const matchedAcc = !matchedParty
                ? Array.from(accountMap.values()).find((a) => {
                    const aName = (a.partyName || '').trim().toLowerCase();
                    return aName.length >= 3 && (headLower.includes(aName) || remarksLower.includes(aName));
                })
                : undefined;
            if (!matchedParty && !matchedAcc)
                continue;
            const acc = matchedParty
                ? getOrCreateAccount({
                    partyId: matchedParty.id,
                    name: matchedParty.name,
                    nameHindi: matchedParty.nameHindi,
                    partyType: matchedParty.type,
                    phone: matchedParty.phone,
                    address: matchedParty.address,
                    gstin: matchedParty.gstin,
                })
                : matchedAcc;
            const actualDateStr = exp.expenseDate.toISOString().split('T')[0];
            const settleDateStr = exp.settlementDate ? exp.settlementDate.toISOString().split('T')[0] : '';
            const dateStr = settleDateStr || actualDateStr;
            const adjNote = settleDateStr && settleDateStr !== actualDateStr
                ? `Paid on ${actualDateStr} • Adjusted in ${settleDateStr}`
                : '';
            acc.entries.push({
                id: `exp-${exp.id}`,
                date: dateStr,
                sortKey: `${dateStr}T10-${exp.createdAt.toISOString()}`,
                particulars: `Daily Expense (${exp.paymentMode}) • ${exp.expenseHead}`,
                subText: [adjNote, exp.remarks || `Paid by ${exp.paidBy}`].filter(Boolean).join(' | '),
                source: 'PAYMENT',
                debit: amt,
                credit: 0,
                balance: 0,
                drCr: 'Dr',
            });
        }
        // 7. Cash Inward receipts from known Parties (Credit / जमा)
        for (const cg of cashGivens) {
            const amt = Number(cg.amount || 0);
            if (amt <= 0)
                continue;
            const srcLower = (cg.personName || '').trim().toLowerCase();
            const matchedParty = parties.find((p) => {
                const pName = p.name.trim().toLowerCase();
                return pName && (srcLower.includes(pName) || pName.includes(srcLower));
            });
            if (!matchedParty)
                continue;
            const acc = getOrCreateAccount({
                partyId: matchedParty.id,
                name: matchedParty.name,
                nameHindi: matchedParty.nameHindi,
                partyType: matchedParty.type,
                phone: matchedParty.phone,
                address: matchedParty.address,
                gstin: matchedParty.gstin,
            });
            const dateStr = cg.givenDate.toISOString().split('T')[0];
            acc.entries.push({
                id: `cg-${cg.id}`,
                date: dateStr,
                sortKey: `${dateStr}T11-${cg.createdAt.toISOString()}`,
                particulars: `Cash Inward Receipt • ${cg.personName}`,
                subText: cg.remarks || 'Cashbook Inward',
                source: 'PAYMENT',
                debit: 0,
                credit: amt,
                balance: 0,
                drCr: 'Cr',
            });
        }
        // Sort chronologically, filter by date range if provided, and compute running balance
        const accounts = [];
        for (const acc of accountMap.values()) {
            if (acc.entries.length === 0)
                continue;
            acc.entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
            let running = 0;
            let priorBalance = 0;
            let hasPrior = false;
            const filteredRows = [];
            for (const row of acc.entries) {
                running += row.debit - row.credit;
                if (startIso && row.date < startIso) {
                    priorBalance = running;
                    hasPrior = true;
                    continue;
                }
                if (endIso && row.date > endIso)
                    continue;
                if (startIso && hasPrior && filteredRows.length === 0 && Math.abs(priorBalance) > 0.001) {
                    filteredRows.push({
                        id: `bf-${acc.key}`,
                        date: startIso,
                        sortKey: `${startIso}T00`,
                        particulars: 'Previous Balance (पिछला बकाया B/F)',
                        source: 'PAYMENT',
                        debit: priorBalance > 0 ? priorBalance : 0,
                        credit: priorBalance < 0 ? Math.abs(priorBalance) : 0,
                        balance: Math.abs(priorBalance),
                        drCr: priorBalance >= 0 ? 'Dr' : 'Cr',
                    });
                }
                filteredRows.push({
                    ...row,
                    balance: Math.abs(running),
                    drCr: running >= 0 ? 'Dr' : 'Cr',
                });
            }
            if (filteredRows.length === 0 && startIso && hasPrior && Math.abs(priorBalance) > 0.001) {
                filteredRows.push({
                    id: `bf-${acc.key}`,
                    date: startIso,
                    sortKey: `${startIso}T00`,
                    particulars: 'Previous Balance (पिछला बकाया B/F)',
                    source: 'PAYMENT',
                    debit: priorBalance > 0 ? priorBalance : 0,
                    credit: priorBalance < 0 ? Math.abs(priorBalance) : 0,
                    balance: Math.abs(priorBalance),
                    drCr: priorBalance >= 0 ? 'Dr' : 'Cr',
                });
            }
            if (filteredRows.length === 0)
                continue;
            const totalDebit = filteredRows.reduce((s, r) => s + r.debit, 0);
            const totalCredit = filteredRows.reduce((s, r) => s + r.credit, 0);
            const lastRow = filteredRows[filteredRows.length - 1];
            accounts.push({
                ...acc,
                entries: filteredRows,
                totalDebit,
                totalCredit,
                closingBalance: lastRow.balance,
                drCr: lastRow.drCr,
                lastDate: lastRow.date,
            });
        }
        accounts.sort((a, b) => b.closingBalance - a.closingBalance || b.lastDate.localeCompare(a.lastDate));
        return res.json({
            success: true,
            data: accounts,
        });
    }
    catch (error) {
        console.error('Error building party ledgers:', error);
        return res.status(500).json({ success: false, message: error.message || 'Failed to load ledgers' });
    }
});
// GET /api/payments - List paginated payment transactions + summary aggregates
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const { category, type, paymentMode, startDate, endDate } = req.query;
        const where = { deletedAt: null };
        if (category && category !== 'ALL')
            where.category = String(category);
        if (type && type !== 'ALL')
            where.type = String(type);
        if (paymentMode && paymentMode !== 'ALL')
            where.paymentMode = String(paymentMode);
        if (startDate || endDate) {
            where.date = {};
            if (startDate)
                where.date.gte = new Date(String(startDate));
            if (endDate)
                where.date.lte = new Date(`${String(endDate).slice(0, 10)}T23:59:59.999Z`);
        }
        if (search) {
            where.OR = [
                { partyName: { contains: search } },
                { referenceNo: { contains: search } },
                { quotationRef: { contains: search } },
                { orderRef: { contains: search } },
                { remarks: { contains: search } },
            ];
        }
        const [rows, total] = await Promise.all([
            prisma_1.default.paymentTransaction.findMany({
                where,
                orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
                skip,
                take: limit,
            }),
            prisma_1.default.paymentTransaction.count({ where }),
        ]);
        return res.json({
            success: true,
            data: rows.map((r) => ({
                ...r,
                amount: Number(r.amount),
                rateExFactory: r.rateExFactory !== null ? Number(r.rateExFactory) : undefined,
                transportCharges: r.transportCharges !== null ? Number(r.transportCharges) : undefined,
                gstAmount: r.gstAmount !== null ? Number(r.gstAmount) : undefined,
                date: r.date.toISOString().split('T')[0],
            })),
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to load payments' });
    }
});
// POST /api/payments - Record new payment transaction
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = paymentSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, message: parsed.error.issues[0]?.message || 'Invalid input' });
        }
        const d = parsed.data;
        if (!Number.isFinite(d.amount) || d.amount <= 0) {
            return res.status(400).json({ success: false, message: 'Amount must be greater than zero' });
        }
        const created = await prisma_1.default.paymentTransaction.create({
            data: {
                date: new Date(d.date),
                partyName: d.partyName.trim(),
                type: d.type,
                category: d.category,
                amount: d.amount,
                paymentMode: d.paymentMode,
                referenceNo: d.referenceNo || null,
                quotationRef: d.quotationRef || null,
                orderRef: d.orderRef || null,
                rateExFactory: d.rateExFactory !== undefined && d.rateExFactory !== null && d.rateExFactory !== '' ? Number(d.rateExFactory) : null,
                transportCharges: d.transportCharges !== undefined && d.transportCharges !== null && d.transportCharges !== '' ? Number(d.transportCharges) : null,
                gstAmount: d.gstAmount !== undefined && d.gstAmount !== null && d.gstAmount !== '' ? Number(d.gstAmount) : null,
                photoUrl: d.photoUrl || null,
                remarks: d.remarks || null,
                status: d.status || 'COMPLETED',
                settlementDate: d.settlementDate ? new Date(d.settlementDate) : null,
                createdBy: req.user?.id || null,
            },
        });
        return res.status(201).json({
            success: true,
            data: { ...created, amount: Number(created.amount), date: created.date.toISOString().split('T')[0] },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to save payment' });
    }
});
// PUT /api/payments/:id - Update payment transaction
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const existing = await prisma_1.default.paymentTransaction.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Payment transaction not found' });
        }
        const parsed = paymentSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, message: parsed.error.issues[0]?.message || 'Invalid input' });
        }
        const d = parsed.data;
        if (!Number.isFinite(d.amount) || d.amount <= 0) {
            return res.status(400).json({ success: false, message: 'Amount must be greater than zero' });
        }
        const updated = await prisma_1.default.paymentTransaction.update({
            where: { id: existing.id },
            data: {
                date: new Date(d.date),
                partyName: d.partyName.trim(),
                type: d.type,
                category: d.category,
                amount: d.amount,
                paymentMode: d.paymentMode,
                referenceNo: d.referenceNo || null,
                quotationRef: d.quotationRef || null,
                orderRef: d.orderRef || null,
                rateExFactory: d.rateExFactory !== undefined && d.rateExFactory !== null && d.rateExFactory !== '' ? Number(d.rateExFactory) : null,
                transportCharges: d.transportCharges !== undefined && d.transportCharges !== null && d.transportCharges !== '' ? Number(d.transportCharges) : null,
                gstAmount: d.gstAmount !== undefined && d.gstAmount !== null && d.gstAmount !== '' ? Number(d.gstAmount) : null,
                photoUrl: d.photoUrl || null,
                remarks: d.remarks || null,
                status: d.status || existing.status,
                ...(d.settlementDate !== undefined
                    ? { settlementDate: d.settlementDate ? new Date(d.settlementDate) : null }
                    : {}),
            },
        });
        return res.json({
            success: true,
            data: { ...updated, amount: Number(updated.amount), date: updated.date.toISOString().split('T')[0] },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to update payment' });
    }
});
// DELETE /api/payments/:id - Soft delete payment transaction
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const existing = await prisma_1.default.paymentTransaction.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Payment transaction not found' });
        }
        await prisma_1.default.paymentTransaction.delete({
            where: { id: existing.id },
        });
        return res.json({ success: true, message: 'Payment transaction deleted' });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to delete payment' });
    }
});
exports.default = router;
