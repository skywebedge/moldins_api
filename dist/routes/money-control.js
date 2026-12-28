"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
// GET /api/money-control or /api/money-control/audit - Owner Automated Red-Flag Audit Engine
router.get(['/', '/audit'], auth_1.requireAuth, (0, auth_1.requirePermission)('canViewMoneyControl'), // Owner only
async (_req, res) => {
    try {
        const redFlags = [];
        let moneyAtRiskTotal = 0;
        // 1. Where the money went (Spending breakdown by head)
        const [inwardEntries, subContractWorks, maintenances, rentals, electricityExpenses, dailyExpenses, dailyProductions, contractorParties,] = await Promise.all([
            prisma_1.default.materialEntry.findMany({ where: { deletedAt: null } }),
            prisma_1.default.subContractorLedger.findMany({ where: { deletedAt: null } }),
            prisma_1.default.factoryMaintenance.findMany({ where: { deletedAt: null } }),
            prisma_1.default.factoryRental.findMany({ where: { deletedAt: null } }),
            prisma_1.default.electricityReading.findMany({ where: { deletedAt: null } }),
            prisma_1.default.dailyExpense.findMany({ where: { deletedAt: null } }),
            prisma_1.default.dailyProduction.findMany({
                where: { deletedAt: null, subContractLabour: { not: null } },
                select: { labourAmount: true },
            }),
            prisma_1.default.party.findMany({
                where: { deletedAt: null, type: 'SUB_CONTRACTOR' },
                select: { name: true },
            }),
        ]);
        const rawMaterialSpent = inwardEntries.reduce((s, m) => s + Number(m.amount || 0), 0);
        // Sub-Contractor total = SubContractorLedger work/paid + Daily Expense contractor payments + Daily Production labour
        const subLedgerWork = subContractWorks.reduce((s, c) => s + Number(c.workAmount || 0), 0);
        const subLedgerPaid = subContractWorks.reduce((s, c) => s + Number(c.paidAmount || 0), 0);
        const prodLabourTotal = dailyProductions.reduce((s, p) => s + Number(p.labourAmount || 0), 0);
        const contractorNames = contractorParties.map((c) => c.name.trim().toLowerCase()).filter(Boolean);
        const subExpensePaid = dailyExpenses
            .filter((d) => {
            if ((d.remarks || '').includes('[SubContractor:'))
                return false;
            const txt = `${d.expenseHead || ''} ${d.remarks || ''}`.toLowerCase();
            return contractorNames.some((n) => txt.includes(n));
        })
            .reduce((s, d) => s + Number(d.amount || 0), 0);
        const subContractSpent = Math.max(subLedgerWork, subLedgerPaid) + prodLabourTotal + subExpensePaid;
        // Machine Maintenance = FactoryMaintenance + DailyExpense maintenance/repair/spare rows (excluding diesel)
        const maintDirect = maintenances.reduce((s, m) => s + Number(m.totalAmount || 0), 0);
        const maintExpenses = dailyExpenses
            .filter((d) => {
            const txt = `${d.expenseHead || ''} ${d.remarks || ''}`;
            if (/diesel|डीजल/i.test(txt))
                return false;
            return /maint|repair|spare|मरम्मत/i.test(txt);
        })
            .reduce((s, d) => s + Number(d.amount || 0), 0);
        const maintenanceSpent = maintDirect + maintExpenses;
        const rentalSpent = rentals.reduce((s, r) => s + Number(r.totalAmount || 0), 0);
        const electricitySpent = electricityExpenses.reduce((s, e) => s + Number(e.billExpense || 0), 0);
        const pettyExpensesSpent = dailyExpenses.reduce((s, d) => s + Number(d.amount || 0), 0);
        const totalSpent = rawMaterialSpent +
            subContractSpent +
            maintenanceSpent +
            rentalSpent +
            electricitySpent +
            pettyExpensesSpent;
        const spendingByHead = [
            { head: 'Raw Materials Procurement', headHi: 'कच्चा माल खरीद', amount: rawMaterialSpent, color: '#3B82F6' },
            { head: 'Sub-Contract Labour', headHi: 'सब-ठेकेदार मजदूरी', amount: subContractSpent, color: '#8B5CF6' },
            { head: 'Machine Maintenance', headHi: 'मशीन मरम्मत', amount: maintenanceSpent, color: '#EF4444' },
            { head: 'Factory Leases & Rentals', headHi: 'फैक्ट्री किराया', amount: rentalSpent, color: '#F59E0B' },
            { head: 'Electricity & Utilities', headHi: 'बिजली खर्च', amount: electricitySpent, color: '#10B981' },
            { head: 'Petty Cash & Running Expenses', headHi: 'दैनिक पेटी कैश खर्चे', amount: pettyExpensesSpent, color: '#EC4899' },
        ];
        // -------------------------------------------------------------
        // AUDIT CHECK 1: Material Used vs Recipe Variance
        // -------------------------------------------------------------
        const productions = await prisma_1.default.dailyProduction.findMany({
            where: { deletedAt: null },
            take: 10,
            orderBy: { productionDate: 'desc' },
            include: {
                product: {
                    include: {
                        recipes: {
                            where: { deletedAt: null },
                            include: { items: { include: { rawMaterial: true } } },
                        },
                    },
                },
            },
        });
        for (const prod of productions) {
            const pcs = Number(prod.piecesProduced || 0);
            const actualCement = Number(prod.cementUsedKg || 0);
            // Find cement consumption per piece dynamically from recipe
            let cementPerPieceBenchmark = 0.35; // Default standard paver benchmark (~0.30 - 0.35 kg)
            const recipe = prod.product?.recipes?.[0];
            if (recipe && recipe.items && recipe.items.length > 0) {
                const targetUnit = Number(recipe.targetUnit) || 1;
                const cementItem = recipe.items.find((i) => (i.rawMaterial?.name || '').toLowerCase().includes('cement'));
                if (cementItem) {
                    cementPerPieceBenchmark = Number(cementItem.quantity) / targetUnit;
                }
            }
            const expectedCement = pcs * cementPerPieceBenchmark;
            if (pcs > 0 && actualCement > expectedCement * 1.08) {
                const excessKg = actualCement - expectedCement;
                const excessCost = Math.round(excessKg * 7.20); // ~Rs 7.20/kg cement
                moneyAtRiskTotal += excessCost;
                redFlags.push({
                    id: `RF-RECIPE-${prod.id}`,
                    category: 'RECIPE_VARIANCE',
                    check: 'Recipe Consumption Variance (>8%)',
                    checkHi: 'रेसिपी अनुसार सीमेंट खपत विचलन',
                    whatWasFound: `Batch #${prod.id.slice(-6)} (${prod.product?.name || 'Product'}) consumed ${actualCement} kg cement for ${pcs} pcs (benchmark expected ${expectedCement.toFixed(1)} kg; ${excessKg.toFixed(1)} kg excess used)`,
                    whatWasFoundHi: `बैच #${prod.id.slice(-6)} में ${pcs} नग में ${actualCement} kg सीमेंट लगा (रेसिपी अनुसार ${expectedCement.toFixed(1)} kg होना चाहिए था, ${excessKg.toFixed(1)} kg अधिक खर्च हुआ)`,
                    moneyAtRisk: excessCost,
                    level: 'HIGH',
                    action: 'Inspect mixer dosing ratio and calibrate operator batch scale',
                    actionHi: 'प्लांट मिक्सर ऑपरेटर खुराक अनुपात की जांच करें',
                });
            }
        }
        // -------------------------------------------------------------
        // AUDIT CHECK 2: Cash Balance with Each Person (Petty Cash Alert)
        // -------------------------------------------------------------
        const cashGivenList = await prisma_1.default.cashGiven.findMany({ where: { deletedAt: null } });
        const cashExpenses = await prisma_1.default.dailyExpense.findMany({
            where: { deletedAt: null, paymentMode: 'CASH' },
        });
        const personCashMap = {};
        for (const cg of cashGivenList) {
            const p = cg.personName.trim();
            if (!personCashMap[p])
                personCashMap[p] = { given: 0, spent: 0 };
            personCashMap[p].given += Number(cg.amount);
        }
        for (const ce of cashExpenses) {
            const p = ce.paidBy.trim();
            if (!personCashMap[p])
                personCashMap[p] = { given: 0, spent: 0 };
            personCashMap[p].spent += Number(ce.amount);
        }
        for (const [person, data] of Object.entries(personCashMap)) {
            const balance = data.given - data.spent;
            if (balance > 5000) {
                moneyAtRiskTotal += balance;
                redFlags.push({
                    id: `RF-CASH-${person.replace(/\s+/g, '_')}`,
                    category: 'CASH_BALANCE',
                    check: 'Excessive Unadjusted Cash in Hand (>₹5,000)',
                    checkHi: 'कर्मचारी के पास अत्यधिक नकद बकाया',
                    whatWasFound: `${person} holds ₹${balance.toLocaleString('en-IN')} in unadjusted petty cash advance without submitted expense receipts`,
                    whatWasFoundHi: `${person} के पास ₹${balance.toLocaleString('en-IN')} पेटी कैश नकद शेष है जिसके खर्चे वाउचर अभी तक जमा नहीं हुए हैं`,
                    moneyAtRisk: balance,
                    level: 'HIGH',
                    action: 'Reconcile expense vouchers and settle remaining cash with staff',
                    actionHi: 'स्टाफ से तत्काल खर्च वाउचर व नकद का मिलान करें',
                });
            }
        }
        // -------------------------------------------------------------
        // AUDIT CHECK 3: Issued Items Not Returned (Overdue Tools)
        // -------------------------------------------------------------
        const overdueIssues = await prisma_1.default.itemIssue.findMany({
            where: {
                deletedAt: null,
                status: 'ISSUED',
                returnDate: { lt: new Date() },
            },
        });
        for (const iss of overdueIssues) {
            const estimatedToolValue = 3500; // Average tool cost
            moneyAtRiskTotal += estimatedToolValue;
            redFlags.push({
                id: `RF-TOOL-${iss.id}`,
                category: 'UNRETURNED_TOOL',
                check: 'Overdue Equipment & Tool Return',
                checkHi: 'उपकरण / टूल वापसी समय बीता',
                whatWasFound: `"${iss.item}" issued to ${iss.issuedTo} was due on ${iss.returnDate?.toISOString().split('T')[0]} and has not been returned to store`,
                whatWasFoundHi: `"${iss.item}" ${iss.issuedTo} को दिया गया था, जिसकी वापसी तारीख ${iss.returnDate?.toISOString().split('T')[0]} को बीत चुकी है`,
                moneyAtRisk: estimatedToolValue,
                level: 'MEDIUM',
                action: 'Retrieve equipment and certify condition in warehouse register',
                actionHi: 'स्टोर में टूल तुरंत जमा करवाएं',
            });
        }
        // -------------------------------------------------------------
        // AUDIT CHECK 4: Missing GPS Photos in Challans / Inward
        // -------------------------------------------------------------
        const missingGpsChallans = await prisma_1.default.deliveryChallan.findMany({
            where: {
                deletedAt: null,
                OR: [{ isGpsMissing: true }, { photoUrl: null }],
            },
        });
        for (const ch of missingGpsChallans) {
            const challanAmount = Number(ch.totalAmount || 0);
            moneyAtRiskTotal += challanAmount;
            redFlags.push({
                id: `RF-GPS-${ch.id}`,
                category: 'MISSING_GPS',
                check: 'Challan Dispatched Without GPS Proof',
                checkHi: 'डिलीवरी चालान में बिना GPS फोटो',
                whatWasFound: `Challan #${ch.challanNo} (Value: ₹${challanAmount.toLocaleString('en-IN')}) was dispatched without verified destination geo-tagged photos`,
                whatWasFoundHi: `चालान #${ch.challanNo} (राशि: ₹${challanAmount.toLocaleString('en-IN')}) बिना सत्यापित GPS कैमरा फोटो के डिस्पैच किया गया`,
                moneyAtRisk: challanAmount,
                level: 'HIGH',
                action: 'Require signed site delivery receipt and driver unloading proof',
                actionHi: 'ड्राइवर व साइट सुपरवाइजर से साइट डिलीवरी पावती मांगें',
            });
        }
        // -------------------------------------------------------------
        // AUDIT CHECK 5: Pay vs Attendance Mismatches
        // -------------------------------------------------------------
        const suspiciousAttendances = await prisma_1.default.attendance.findMany({
            where: {
                deletedAt: null,
                status: 'ABSENT',
                paidAmount: { gt: 0 },
            },
            include: { staff: true },
        });
        for (const att of suspiciousAttendances) {
            const paid = Number(att.paidAmount);
            moneyAtRiskTotal += paid;
            redFlags.push({
                id: `RF-PAY-${att.id}`,
                category: 'PAY_MISMATCH',
                check: 'Wage Disbursed on Marked Absence',
                checkHi: 'अनुपस्थित रहने पर भी मजदूरी भुगतान',
                whatWasFound: `${att.staff.name} received ₹${paid} wage payout on ${att.date.toISOString().split('T')[0]} despite marked absence`,
                whatWasFoundHi: `${att.staff.name} को दिनांक ${att.date.toISOString().split('T')[0]} को अनुपस्थित होने पर भी ₹${paid} भुगतान किया गया`,
                moneyAtRisk: paid,
                level: 'MEDIUM',
                action: 'Audit biometric / attendance sheet against wage ledger',
                actionHi: 'हाजिरी रजिस्टर व वेतन भुगतान की समीक्षा करें',
            });
        }
        const highAlertsCount = redFlags.filter((r) => r.level === 'HIGH').length;
        const mediumAlertsCount = redFlags.filter((r) => r.level === 'MEDIUM').length;
        return res.json({
            success: true,
            data: {
                kpis: {
                    totalSpent,
                    moneyAtRisk: moneyAtRiskTotal,
                    redFlagsCount: redFlags.length,
                    highAlertsCount,
                    mediumAlertsCount,
                },
                spendingByHead,
                redFlags,
            },
        });
    }
    catch (error) {
        console.error('Error running owner money control audit:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
