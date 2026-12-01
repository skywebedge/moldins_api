"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
// Short-lived in-memory cache (30s) for Money Control Audit
const auditCache = new Map();
const AUDIT_CACHE_TTL_MS = 30 * 1000;
// GET /api/site-money-control or /api/site-money-control/audit - Owner Automated Red-Flag Audit Engine for Site Division
router.get(['/', '/audit'], auth_1.requireAuth, (0, auth_1.requirePermission)('canViewMoneyControl'), // Strictly Owner locked
async (_req, res) => {
    try {
        const cached = auditCache.get('SITE_AUDIT');
        if (cached && Date.now() - cached.timestamp < AUDIT_CACHE_TTL_MS) {
            return res.json({ success: true, data: cached.data, cached: true });
        }
        const redFlags = [];
        let moneyAtRiskTotal = 0;
        // 1. Fetch site operational data in 3 controlled batches with narrow select (no SELECT *)
        const [sites, purchases, payments, contractors] = await Promise.all([
            prisma_1.default.site.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    orderValue: true,
                    milestones: {
                        where: { deletedAt: null },
                        select: { status: true, amount: true },
                    },
                },
            }),
            prisma_1.default.sitePurchase.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    siteId: true,
                    totalAmount: true,
                    photoUrl: true,
                    isGpsMissing: true,
                    site: { select: { name: true } },
                    items: { select: { itemName: true, rate: true, quantity: true } },
                },
            }),
            prisma_1.default.sitePayment.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    siteId: true,
                    paymentMode: true,
                    personName: true,
                    totalAmount: true,
                },
            }),
            prisma_1.default.contractor.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    type: true,
                    measurements: { where: { deletedAt: null }, select: { amount: true } },
                    payments: { where: { deletedAt: null }, select: { totalAmount: true } },
                },
            }),
        ]);
        const [measurements, vehicleLogs, machineDieselLogs, unreturnedIssues] = await Promise.all([
            prisma_1.default.measurement.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    amount: true,
                    photoUrl: true,
                    latitude: true,
                    isGpsMissing: true,
                },
            }),
            prisma_1.default.vehicleLog.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    readingType: true,
                    runTotal: true,
                    dieselUsed: true,
                    petrolAmount: true,
                    vehicle: { select: { vehicleNumber: true } },
                },
            }),
            prisma_1.default.machineDieselLog.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    machineName: true,
                    operatingHours: true,
                    dieselUsed: true,
                },
            }),
            prisma_1.default.siteIssue.findMany({
                where: { deletedAt: null, status: 'ISSUED' },
                select: {
                    id: true,
                    item: true,
                    issuedTo: true,
                    returnDate: true,
                },
            }),
        ]);
        const [rentalsAgg, maintenancesAgg, expenses, waterTankersAgg, transfersAgg] = await Promise.all([
            prisma_1.default.siteRental.groupBy({
                by: ['siteId'],
                where: { deletedAt: null },
                _sum: { totalAmount: true },
            }),
            prisma_1.default.siteMaintenance.aggregate({
                where: { deletedAt: null },
                _sum: { amount: true },
            }),
            prisma_1.default.siteExpense.findMany({
                where: { deletedAt: null },
                select: { amount: true, description: true },
            }),
            prisma_1.default.waterTanker.aggregate({
                where: { deletedAt: null },
                _sum: { totalAmount: true },
            }),
            prisma_1.default.siteTransfer.aggregate({
                where: { deletedAt: null },
                _sum: { amount: true },
            }),
        ]);
        const rentals = rentalsAgg.map((r) => ({
            siteId: r.siteId,
            totalAmount: Number(r._sum.totalAmount || 0),
        }));
        // Spending breakdown by head
        const purchaseSpent = purchases.reduce((s, p) => s + Number(p.totalAmount || 0), 0);
        const contractorSpent = payments.reduce((s, p) => s + Number(p.totalAmount || 0), 0);
        const vehiclePetrolSpent = vehicleLogs.reduce((s, v) => s + Number(v.petrolAmount || 0), 0);
        const rentalSpent = rentals.reduce((s, r) => s + r.totalAmount, 0);
        const maintenanceSpent = Number(maintenancesAgg._sum.amount || 0);
        const yardAndFoodSpent = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
        const tankerSpent = Number(waterTankersAgg._sum.totalAmount || 0);
        const transferSpent = Number(transfersAgg._sum.amount || 0);
        const totalSpent = purchaseSpent +
            contractorSpent +
            vehiclePetrolSpent +
            rentalSpent +
            maintenanceSpent +
            yardAndFoodSpent +
            tankerSpent +
            transferSpent;
        const spendingByHead = [
            { head: 'साइट सामग्री खरीद (Purchases)', amount: purchaseSpent, color: '#3B82F6' },
            { head: 'ठेकेदार व लेबर भुगतान (Contractor Payments)', amount: contractorSpent, color: '#8B5CF6' },
            { head: 'मशीन व उपकरण किराया (Rentals)', amount: rentalSpent, color: '#F59E0B' },
            { head: 'साइट मशीन मरम्मत (Maintenance)', amount: maintenanceSpent, color: '#EF4444' },
            { head: 'स्थान किराया व भोजन खर्च (Rent & Food)', amount: yardAndFoodSpent, color: '#EC4899' },
            { head: 'पानी टैंकर खर्च (Water Tankers)', amount: tankerSpent, color: '#06B6D4' },
            { head: 'साइट शिफ्टिंग व पेट्रोल (Shifting & Fuel)', amount: transferSpent + vehiclePetrolSpent, color: '#10B981' },
        ];
        // -----------------------------------------------------------------
        // AUDIT CHECK 1: Diesel per hour vs normal (excess diesel consumption)
        // -----------------------------------------------------------------
        // Standard benchmark for JCB / excavator is ~10-12 Ltr/Hr. Flag if > 14 Ltr/Hr
        for (const log of machineDieselLogs) {
            const hrs = Number(log.operatingHours || 0);
            const diesel = Number(log.dieselUsed || 0);
            if (hrs > 0 && diesel > 0) {
                const ltrPerHour = diesel / hrs;
                if (ltrPerHour > 14) {
                    const expectedLtr = hrs * 12; // normal 12 L/hr
                    const excessLtr = Math.max(0, diesel - expectedLtr);
                    const excessCost = Math.round(excessLtr * 95); // ₹95/Ltr diesel
                    moneyAtRiskTotal += excessCost;
                    redFlags.push({
                        id: `RF-DIESEL-${log.id}`,
                        category: 'DIESEL_EFFICIENCY',
                        check: 'प्रति घंटा अत्यधिक डीजल खपत (Diesel per Hour > 14 L/Hr)',
                        whatWasFound: `${log.machineName} ने ${hrs} घंटे कार्य में ${diesel} लीटर डीजल खपाया (${ltrPerHour.toFixed(1)} L/Hr, मानक 12 L/Hr से ${excessLtr.toFixed(0)} Ltr अधिक)`,
                        moneyAtRisk: excessCost,
                        level: 'HIGH',
                        action: 'मशीन ऑपरेटर कार्य लॉग और डीजल चोरी की तत्काल जांच करें',
                    });
                }
            }
        }
        // Check Vehicle KM/Ltr for transport vehicles
        for (const vLog of vehicleLogs) {
            const run = Number(vLog.runTotal || 0);
            const diesel = Number(vLog.dieselUsed || 0);
            if (vLog.readingType === 'KM' && run > 20 && diesel > 0) {
                const kmPerLtr = run / diesel;
                if (kmPerLtr < 2.5) {
                    const excessLtr = Math.max(0, diesel - run / 3.5);
                    const excessCost = Math.round(excessLtr * 95);
                    moneyAtRiskTotal += excessCost;
                    redFlags.push({
                        id: `RF-VEHICLE-${vLog.id}`,
                        category: 'DIESEL_EFFICIENCY',
                        check: 'वाहन अत्यधिक डीजल खपत / कम माइलेज (Mileage < 2.5 Km/L)',
                        whatWasFound: `${vLog.vehicle?.vehicleNumber || 'वाहन'} ने ${run} किमी में ${diesel} लीटर डीजल लिया (केवल ${kmPerLtr.toFixed(1)} किमी/ली, सामान्य 3.5 किमी/ली)`,
                        moneyAtRisk: excessCost,
                        level: 'MEDIUM',
                        action: 'वाहन माइलेज, लोड वजन और ड्राइवर रूट की पुष्टि करें',
                    });
                }
            }
        }
        // -----------------------------------------------------------------
        // AUDIT CHECK 2: Sub-contractor / Contractor paid vs measured work
        // -----------------------------------------------------------------
        for (const cont of contractors) {
            const measured = cont.measurements.reduce((sum, m) => sum + Number(m.amount || 0), 0);
            const paid = cont.payments.reduce((sum, p) => sum + Number(p.totalAmount || 0), 0);
            if (paid > measured + 500) {
                const overpaid = paid - measured;
                moneyAtRiskTotal += overpaid;
                redFlags.push({
                    id: `RF-OVERPAY-${cont.id}`,
                    category: 'OVERPAYMENT_RISK',
                    check: 'माप से अधिक ठेकेदार भुगतान (Paid > Measured Work)',
                    whatWasFound: `${cont.name} (${cont.type === 'SUB_CONTRACTOR' ? 'पेटी ठेकेदार' : 'ठेकेदार'}) को माप ₹${measured.toLocaleString('en-IN')} के विरुद्ध ₹${paid.toLocaleString('en-IN')} भुगतान किया गया (अग्रिम अतिरेक: ₹${overpaid.toLocaleString('en-IN')})`,
                    moneyAtRisk: overpaid,
                    level: 'HIGH',
                    action: 'अगले माप बिल तक ठेकेदार के सभी आगामी भुगतान रोकें',
                });
            }
        }
        // -----------------------------------------------------------------
        // AUDIT CHECK 3: Cash balance with supervisor / site manager (> ₹5,000)
        // -----------------------------------------------------------------
        // Calculate cash payments given to supervisors without petty expense clearance
        const supervisorCashGroup = {};
        payments
            .filter((p) => p.paymentMode === 'CASH' && p.personName)
            .forEach((p) => {
            const name = p.personName.trim();
            if (!supervisorCashGroup[name])
                supervisorCashGroup[name] = { given: 0, settled: 0 };
            supervisorCashGroup[name].given += Number(p.totalAmount || 0);
        });
        expenses.forEach((e) => {
            // Any expense recorded by supervisor
            const desc = e.description || '';
            for (const sup of Object.keys(supervisorCashGroup)) {
                if (desc.toLowerCase().includes(sup.toLowerCase())) {
                    supervisorCashGroup[sup].settled += Number(e.amount || 0);
                }
            }
        });
        for (const [person, data] of Object.entries(supervisorCashGroup)) {
            const cashHeld = data.given - data.settled;
            if (cashHeld > 5000) {
                moneyAtRiskTotal += cashHeld;
                redFlags.push({
                    id: `RF-CASH-${person.replace(/\s+/g, '_')}`,
                    category: 'CASH_IN_HAND_RISK',
                    check: 'साइट सुपरवाइजर के पास अत्यधिक नकद शेष (Cash in Hand > ₹5,000)',
                    whatWasFound: `${person} के पास ₹${cashHeld.toLocaleString('en-IN')} नकद शेष बिना बिल समायोजन के बकाया है (सीमा ₹5,000)`,
                    moneyAtRisk: cashHeld,
                    level: 'MEDIUM',
                    action: 'सुपरवाइजर से मूल नकद बिल और शेष नकद राशि तुरंत जमा कराएं',
                });
            }
        }
        // -----------------------------------------------------------------
        // AUDIT CHECK 4: Same item, different purchase rates across sites
        // -----------------------------------------------------------------
        const itemPurchases = {};
        purchases.forEach((p) => {
            p.items.forEach((item) => {
                const key = item.itemName.trim().toLowerCase();
                if (!itemPurchases[key])
                    itemPurchases[key] = [];
                itemPurchases[key].push({
                    site: p.site?.name || 'Site',
                    rate: Number(item.rate || 0),
                    qty: Number(item.quantity || 0),
                    purchaseId: p.id,
                });
            });
        });
        for (const [itemName, records] of Object.entries(itemPurchases)) {
            if (records.length >= 2) {
                const rates = records.map((r) => r.rate);
                const minRate = Math.min(...rates);
                const maxRate = Math.max(...rates);
                if (minRate > 0 && maxRate > minRate * 1.15) {
                    const highRecord = records.find((r) => r.rate === maxRate);
                    const lowRecord = records.find((r) => r.rate === minRate);
                    const varianceAmount = Math.round((maxRate - minRate) * highRecord.qty);
                    moneyAtRiskTotal += varianceAmount;
                    redFlags.push({
                        id: `RF-PRICE-VAR-${itemName.replace(/\s+/g, '_')}`,
                        category: 'PRICE_DISCREPANCY',
                        check: 'अलग-अलग साइट्स पर एक ही सामग्री की खरीद दर में बड़ा अंतर (>15%)',
                        whatWasFound: `सामग्री '${itemName}' को '${highRecord.site}' पर ₹${maxRate} में खरीदा गया, जबकि '${lowRecord.site}' पर ₹${minRate} की दर थी (अंतर: ${(((maxRate - minRate) / minRate) * 100).toFixed(0)}%)`,
                        moneyAtRisk: varianceAmount,
                        level: 'HIGH',
                        action: 'सप्लायर बिल और दर स्वीकृति कोटेशन का ऑडिट करें',
                    });
                }
            }
        }
        // -----------------------------------------------------------------
        // AUDIT CHECK 5: Cost used vs milestone done (Cost Overrun)
        // -----------------------------------------------------------------
        for (const site of sites) {
            const orderVal = Number(site.orderValue || 0);
            if (orderVal > 0) {
                const sitePurchasesAmt = purchases
                    .filter((p) => p.siteId === site.id)
                    .reduce((s, p) => s + Number(p.totalAmount || 0), 0);
                const sitePaymentsAmt = payments
                    .filter((p) => p.siteId === site.id)
                    .reduce((s, p) => s + Number(p.totalAmount || 0), 0);
                const siteRentalsAmt = rentals
                    .filter((r) => r.siteId === site.id)
                    .reduce((s, r) => s + Number(r.totalAmount || 0), 0);
                const siteTotalCost = sitePurchasesAmt + sitePaymentsAmt + siteRentalsAmt;
                const pctUsed = (siteTotalCost / orderVal) * 100;
                const completedMilestones = site.milestones.filter((m) => m.status === 'COMPLETED');
                const completedAmt = completedMilestones.reduce((s, m) => s + Number(m.amount || 0), 0);
                const pctMilestoneDone = (completedAmt / orderVal) * 100;
                if (pctUsed > pctMilestoneDone + 25 && pctUsed > 40) {
                    const excessCost = Math.round(siteTotalCost - completedAmt);
                    moneyAtRiskTotal += excessCost;
                    redFlags.push({
                        id: `RF-OVERRUN-${site.id}`,
                        category: 'COST_OVERRUN',
                        check: 'माइलस्टोन प्रगति की तुलना में अत्यधिक बजट खर्च (Cost Overrun)',
                        whatWasFound: `साइट '${site.name}' पर ऑर्डर मूल्य का ${pctUsed.toFixed(1)}% खर्च हो चुका है (₹${siteTotalCost.toLocaleString('en-IN')}), जबकि केवल ${pctMilestoneDone.toFixed(1)}% माइलस्टोन प्रमाणित हुआ है`,
                        moneyAtRisk: excessCost,
                        level: 'HIGH',
                        action: 'साइट इंजीनियर से बजट विचलन और आगामी माइलस्टोन का स्पष्टीकरण मांगें',
                    });
                }
            }
        }
        // -----------------------------------------------------------------
        // AUDIT CHECK 6: Issued items not returned past due date
        // -----------------------------------------------------------------
        const now = new Date();
        for (const issue of unreturnedIssues) {
            if (!issue.returnDate)
                continue;
            const returnDate = new Date(issue.returnDate);
            if (returnDate < now) {
                const daysOverdue = Math.ceil((now.getTime() - returnDate.getTime()) / (1000 * 60 * 60 * 24));
                // Estimated risk: ₹35,000 default tool value
                const estimatedCost = 35000;
                moneyAtRiskTotal += estimatedCost;
                redFlags.push({
                    id: `RF-UNRETURNED-${issue.id}`,
                    category: 'UNRETURNED_EQUIPMENT',
                    check: 'उपकरण वापसी तिथि बीतने के बाद भी जमा नहीं (Unreturned Tool)',
                    whatWasFound: `'${issue.item}' को ${issue.issuedTo} ने लिया था, वापसी तिथि ${returnDate.toLocaleDateString('en-IN')} थी (${daysOverdue} दिन विलंब)`,
                    moneyAtRisk: estimatedCost,
                    level: 'HIGH',
                    action: 'उपकरण तुरंत साइट स्टोर में जमा कराएं अथवा वेतन से कटौती दर्ज करें',
                });
            }
        }
        // -----------------------------------------------------------------
        // AUDIT CHECK 7: Missing GPS photos in measurement & purchase
        // -----------------------------------------------------------------
        const unverifiedPurchases = purchases.filter((p) => p.isGpsMissing || !p.photoUrl);
        const unverifiedMeasurements = measurements.filter((m) => m.isGpsMissing || !m.photoUrl || !m.latitude);
        if (unverifiedPurchases.length > 0 || unverifiedMeasurements.length > 0) {
            const unverifiedAmt = unverifiedPurchases.reduce((s, p) => s + Number(p.totalAmount || 0), 0) +
                unverifiedMeasurements.reduce((s, m) => s + Number(m.amount || 0), 0);
            moneyAtRiskTotal += unverifiedAmt;
            redFlags.push({
                id: `RF-MISSING-GPS`,
                category: 'MISSING_GPS_EVIDENCE',
                check: 'माप व खरीद चालान में जीपीएस फोटो प्रमाण अनुपस्थित (Missing GPS)',
                whatWasFound: `${unverifiedMeasurements.length} माप रिकॉर्ड और ${unverifiedPurchases.length} खरीद चालान में लोकेशन/कैमरा फोटो दर्ज नहीं है (कुल राशि: ₹${unverifiedAmt.toLocaleString('en-IN')})`,
                moneyAtRisk: unverifiedAmt,
                level: 'MEDIUM',
                action: 'सुपरवाइजर से साइट पर जाकर पुनः लाइव जीपीएस फोटो लेने का निर्देश दें',
            });
        }
        const highAlertsCount = redFlags.filter((r) => r.level === 'HIGH').length;
        const payload = {
            kpis: {
                totalSpent,
                moneyAtRisk: moneyAtRiskTotal,
                redFlagsCount: redFlags.length,
                highAlertsCount,
            },
            spendingByHead,
            redFlags,
        };
        auditCache.set('SITE_AUDIT', { data: payload, timestamp: Date.now() });
        return res.json({
            success: true,
            data: payload,
        });
    }
    catch (error) {
        console.error('Error running site money control audit:', error);
        return res.status(500).json({
            success: false,
            message: 'मनी कंट्रोल ऑडिट गणना में त्रुटि',
            error: error.message,
        });
    }
});
exports.default = router;
