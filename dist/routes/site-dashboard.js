"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.invalidateSiteDashboardCache = invalidateSiteDashboardCache;
const express_1 = __importDefault(require("express"));
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
// High-speed In-Memory Cache for Site Dashboard (60 seconds TTL)
const siteStatsCache = new Map();
const CACHE_TTL_MS = 60 * 1000;
function invalidateSiteDashboardCache() {
    siteStatsCache.clear();
}
// GET /api/site-dashboard/stats - Real-time Site KPIs, site-wise rollup & contractor drilldown
router.get('/stats', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const user = req.user;
        const requestedSiteId = req.query.siteId;
        const cacheKey = `${user?.id || 'anon'}:${requestedSiteId || 'ALL'}`;
        const cached = siteStatsCache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
            return res.json({
                success: true,
                data: cached.data,
                cached: true,
            });
        }
        // Site Supervisor isolation check
        let siteFilter = { deletedAt: null };
        if (user.role === 'SITE_SUPERVISOR' && user.assignedSiteId) {
            siteFilter.id = user.assignedSiteId;
        }
        else if (requestedSiteId && requestedSiteId !== 'ALL') {
            siteFilter.id = requestedSiteId;
        }
        // Fetch sites matching filter (narrow select)
        const sites = await prisma_1.default.site.findMany({
            where: siteFilter,
            select: {
                id: true,
                name: true,
                workOrderNo: true,
                department: true,
                orderValue: true,
                status: true,
                location: true,
                milestones: { where: { deletedAt: null }, select: { status: true } },
            },
            orderBy: { createdAt: 'desc' },
        });
        const siteIds = sites.map((s) => s.id);
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
        sevenDaysAgo.setHours(0, 0, 0, 0);
        // Fetch aggregated rollups + 7-day chart rows concurrently (zero SELECT * full scans)
        const [purchasesBySite, paymentsBySite, rentalsBySite, maintenancesBySite, expensesBySite, tankersBySite, transfersBySite, vehicleDieselAgg, machineDieselAgg, runningBillsAgg, contractors, measurementsByContractor, paymentsByContractor, weekMeasurements, weekPurchases, weekExpenses,] = await Promise.all([
            siteIds.length ? prisma_1.default.sitePurchase.groupBy({ by: ['siteId'], where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { totalAmount: true } }) : [],
            siteIds.length ? prisma_1.default.sitePayment.groupBy({ by: ['siteId'], where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { totalAmount: true } }) : [],
            siteIds.length ? prisma_1.default.siteRental.groupBy({ by: ['siteId'], where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { totalAmount: true } }) : [],
            siteIds.length ? prisma_1.default.siteMaintenance.groupBy({ by: ['siteId'], where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { amount: true } }) : [],
            siteIds.length ? prisma_1.default.siteExpense.groupBy({ by: ['siteId'], where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { amount: true } }) : [],
            siteIds.length ? prisma_1.default.waterTanker.groupBy({ by: ['siteId'], where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { totalAmount: true } }) : [],
            siteIds.length ? prisma_1.default.siteTransfer.groupBy({ by: ['toSiteId'], where: { toSiteId: { in: siteIds }, deletedAt: null }, _sum: { amount: true } }) : [],
            siteIds.length ? prisma_1.default.vehicleLog.aggregate({ where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { dieselUsed: true } }) : { _sum: { dieselUsed: 0 } },
            prisma_1.default.machineDieselLog.aggregate({ where: { deletedAt: null }, _sum: { dieselUsed: true } }),
            siteIds.length ? prisma_1.default.runningBill.aggregate({ where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { billedAmount: true } }) : { _sum: { billedAmount: 0 } },
            prisma_1.default.contractor.findMany({
                where: { deletedAt: null },
                select: { id: true, name: true, nameHindi: true, type: true, phone: true },
            }),
            siteIds.length ? prisma_1.default.measurement.groupBy({ by: ['contractorId'], where: { siteId: { in: siteIds }, deletedAt: null }, _sum: { amount: true }, _count: { id: true } }) : [],
            siteIds.length ? prisma_1.default.sitePayment.groupBy({ by: ['contractorId'], where: { siteId: { in: siteIds }, deletedAt: null, contractorId: { not: null } }, _sum: { totalAmount: true }, _count: { id: true } }) : [],
            siteIds.length ? prisma_1.default.measurement.findMany({ where: { siteId: { in: siteIds }, deletedAt: null, date: { gte: sevenDaysAgo } }, select: { date: true, amount: true } }) : [],
            siteIds.length ? prisma_1.default.sitePurchase.findMany({ where: { siteId: { in: siteIds }, deletedAt: null, date: { gte: sevenDaysAgo } }, select: { date: true, totalAmount: true } }) : [],
            siteIds.length ? prisma_1.default.siteExpense.findMany({ where: { siteId: { in: siteIds }, deletedAt: null, date: { gte: sevenDaysAgo } }, select: { date: true, amount: true } }) : [],
        ]);
        const toSiteSumMap = (rows, key = 'siteId', field = 'totalAmount') => {
            const m = new Map();
            rows.forEach((r) => m.set(String(r[key]), Number(r._sum?.[field] || 0)));
            return m;
        };
        const mPurch = toSiteSumMap(purchasesBySite, 'siteId', 'totalAmount');
        const mPay = toSiteSumMap(paymentsBySite, 'siteId', 'totalAmount');
        const mRent = toSiteSumMap(rentalsBySite, 'siteId', 'totalAmount');
        const mMaint = toSiteSumMap(maintenancesBySite, 'siteId', 'amount');
        const mExp = toSiteSumMap(expensesBySite, 'siteId', 'amount');
        const mTank = toSiteSumMap(tankersBySite, 'siteId', 'totalAmount');
        const mTrans = toSiteSumMap(transfersBySite, 'toSiteId', 'amount');
        const sumMap = (m) => Array.from(m.values()).reduce((a, b) => a + b, 0);
        const totalPurchases = sumMap(mPurch);
        const totalPayments = sumMap(mPay);
        const totalRentals = sumMap(mRent);
        const totalMaintenances = sumMap(mMaint);
        const totalExpenses = sumMap(mExp);
        const totalTankers = sumMap(mTank);
        const totalTransfers = sumMap(mTrans);
        const totalExpense = totalPurchases +
            totalPayments +
            totalRentals +
            totalMaintenances +
            totalExpenses +
            totalTankers +
            totalTransfers;
        const cMeasMap = new Map();
        measurementsByContractor.forEach((r) => {
            cMeasMap.set(r.contractorId, { sum: Number(r._sum?.amount || 0), count: Number(r._count?.id || 0) });
        });
        const cPayMap = new Map();
        paymentsByContractor.forEach((r) => {
            if (r.contractorId)
                cPayMap.set(r.contractorId, { sum: Number(r._sum?.totalAmount || 0), count: Number(r._count?.id || 0) });
        });
        let contractorPayable = 0;
        let subContractorPayable = 0;
        contractors.forEach((c) => {
            const measured = cMeasMap.get(c.id)?.sum || 0;
            const paid = cPayMap.get(c.id)?.sum || 0;
            const bal = Math.max(0, measured - paid);
            if (c.type === 'SUB_CONTRACTOR') {
                subContractorPayable += bal;
            }
            else {
                contractorPayable += bal;
            }
        });
        // Diesel Consumed in Litres
        const vehicleDiesel = Number(vehicleDieselAgg._sum?.dieselUsed || 0);
        const machineDiesel = Number(machineDieselAgg._sum?.dieselUsed || 0);
        const dieselConsumed = vehicleDiesel + machineDiesel;
        // Active sites count
        const activeSitesCount = sites.filter((s) => s.status === 'ACTIVE').length;
        const totalOrderValue = sites.reduce((sum, s) => sum + Number(s.orderValue || 0), 0);
        const overallExpenseUsedPct = totalOrderValue > 0 ? (totalExpense / totalOrderValue) * 100 : 0;
        // Site-wise Rollup with Progressive Bar metrics
        const siteRollup = sites.map((site) => {
            const sTotalExpense = (mPurch.get(site.id) || 0) +
                (mPay.get(site.id) || 0) +
                (mRent.get(site.id) || 0) +
                (mMaint.get(site.id) || 0) +
                (mExp.get(site.id) || 0) +
                (mTank.get(site.id) || 0) +
                (mTrans.get(site.id) || 0);
            const sOrderValue = Number(site.orderValue || 0);
            const sUsedPct = sOrderValue > 0 ? (sTotalExpense / sOrderValue) * 100 : 0;
            let progressBarColor = 'bg-emerald-500';
            let statusLevel = 'NORMAL';
            if (sUsedPct > 90) {
                progressBarColor = 'bg-rose-500';
                statusLevel = 'CRITICAL';
            }
            else if (sUsedPct >= 70) {
                progressBarColor = 'bg-amber-500';
                statusLevel = 'WARNING';
            }
            const completedMilestones = site.milestones.filter((m) => m.status === 'COMPLETED').length;
            return {
                id: site.id,
                name: site.name,
                workOrderNo: site.workOrderNo,
                department: site.department,
                orderValue: sOrderValue,
                expense: sTotalExpense,
                usedPct: Number(sUsedPct.toFixed(2)),
                progressBarColor,
                statusLevel,
                status: site.status,
                milestonesTotal: site.milestones.length,
                milestonesCompleted: completedMilestones,
                location: site.location,
            };
        });
        // Contractor Drilldown
        const contractorDrilldown = contractors.map((c) => {
            const mInfo = cMeasMap.get(c.id) || { sum: 0, count: 0 };
            const pInfo = cPayMap.get(c.id) || { sum: 0, count: 0 };
            return {
                id: c.id,
                name: c.name,
                nameHindi: c.nameHindi,
                type: c.type,
                phone: c.phone,
                measured: mInfo.sum,
                paid: pInfo.sum,
                balance: mInfo.sum - pInfo.sum,
                measurementsCount: mInfo.count,
                paymentsCount: pInfo.count,
            };
        });
        // RA Billing Summary
        const totalBilled = Number(runningBillsAgg._sum?.billedAmount || 0);
        const billingBalance = Math.max(0, totalOrderValue - totalBilled);
        // Real 7-Day Trend of Certified Work (M-Book) vs Site Spending (zero fake baselines)
        const daysOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const daysOfWeekHi = ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'];
        const now = new Date();
        const chartData = [];
        for (let i = 6; i >= 0; i--) {
            const d = new Date(now);
            d.setDate(d.getDate() - i);
            const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
            const dayEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
            const dayIdx = dayStart.getDay();
            const dayMeasured = weekMeasurements
                .filter((m) => {
                const mDate = new Date(m.date);
                return mDate >= dayStart && mDate <= dayEnd;
            })
                .reduce((sum, m) => sum + Number(m.amount || 0), 0);
            const dayPurchases = weekPurchases
                .filter((p) => {
                const pDate = new Date(p.date);
                return pDate >= dayStart && pDate <= dayEnd;
            })
                .reduce((sum, p) => sum + Number(p.totalAmount || 0), 0);
            const dayExpenses = weekExpenses
                .filter((e) => {
                const eDate = new Date(e.date);
                return eDate >= dayStart && eDate <= dayEnd;
            })
                .reduce((sum, e) => sum + Number(e.amount || 0), 0);
            chartData.push({
                day: daysOfWeek[dayIdx],
                dayEn: daysOfWeek[dayIdx],
                dayHi: daysOfWeekHi[dayIdx],
                measured: dayMeasured,
                spending: dayPurchases + dayExpenses,
            });
        }
        const payload = {
            success: true,
            data: {
                kpis: {
                    activeSitesCount,
                    totalSites: sites.length,
                    totalExpense,
                    contractorPayable,
                    subContractorPayable,
                    dieselConsumed,
                    totalOrderValue,
                    overallExpenseUsedPct: Number(overallExpenseUsedPct.toFixed(2)),
                    totalBilled,
                    billingBalance,
                },
                chartData,
                siteRollup,
                contractorDrilldown,
                spendingBreakdown: {
                    purchases: totalPurchases,
                    contractorPayments: totalPayments,
                    rentals: totalRentals,
                    maintenances: totalMaintenances,
                    expenses: totalExpenses,
                    waterTankers: totalTankers,
                    transfers: totalTransfers,
                },
            },
        };
        siteStatsCache.set(cacheKey, {
            data: payload.data,
            timestamp: Date.now(),
        });
        return res.json(payload);
    }
    catch (error) {
        console.error('Error fetching site dashboard stats:', error);
        return res.status(500).json({
            success: false,
            message: 'साइट डैशबोर्ड आंकड़े लोड करने में त्रुटि',
            error: error.message,
        });
    }
});
exports.default = router;
