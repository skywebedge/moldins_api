"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.invalidateFactoryDashboardCache = invalidateFactoryDashboardCache;
const express_1 = __importDefault(require("express"));
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
// High-speed In-Memory Cache for Factory Dashboard (60 seconds TTL)
let cachedStats = null;
const CACHE_TTL_MS = 60 * 1000;
function invalidateFactoryDashboardCache() {
    cachedStats = null;
}
// GET /api/factory-dashboard/stats - Real-time factory KPI counters, chart data & low stock
router.get('/stats', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (_req, res) => {
    try {
        const now = Date.now();
        if (cachedStats && now - cachedStats.timestamp < CACHE_TTL_MS) {
            return res.json({
                success: true,
                data: cachedStats.data,
                cached: true,
            });
        }
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const todayEnd = new Date();
        todayEnd.setHours(23, 59, 59, 999);
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
        sevenDaysAgo.setHours(0, 0, 0, 0);
        const monthStart = new Date();
        monthStart.setDate(1);
        monthStart.setHours(0, 0, 0, 0);
        // Execute all dashboard queries concurrently in parallel with narrow column selects
        const [todayProdAgg, monthProdAgg, todayChallans, monthChallans, todayBreakageAgg, monthBreakageAgg, rawMaterials, weekProductions, weekChallans,] = await Promise.all([
            prisma_1.default.dailyProduction.aggregate({
                where: {
                    deletedAt: null,
                    productionDate: { gte: todayStart, lte: todayEnd },
                },
                _sum: { piecesProduced: true, balanceProduction: true },
            }),
            prisma_1.default.dailyProduction.aggregate({
                where: {
                    deletedAt: null,
                    productionDate: { gte: monthStart, lte: todayEnd },
                },
                _sum: { piecesProduced: true },
            }),
            prisma_1.default.deliveryChallan.findMany({
                where: {
                    deletedAt: null,
                    date: { gte: todayStart, lte: todayEnd },
                },
                select: { id: true, items: { select: { pieces: true } } },
            }),
            prisma_1.default.deliveryChallan.findMany({
                where: {
                    deletedAt: null,
                    date: { gte: monthStart, lte: todayEnd },
                },
                select: { id: true, items: { select: { pieces: true } } },
            }),
            prisma_1.default.mouldBreakage.aggregate({
                where: {
                    deletedAt: null,
                    breakageDate: { gte: todayStart, lte: todayEnd },
                },
                _sum: { piecesBroken: true },
            }),
            prisma_1.default.mouldBreakage.aggregate({
                where: {
                    deletedAt: null,
                    breakageDate: { gte: monthStart, lte: todayEnd },
                },
                _sum: { piecesBroken: true },
            }),
            prisma_1.default.rawMaterial.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    nameHindi: true,
                    unit: true,
                    currentStock: true,
                    minStock: true,
                    category: { select: { name: true } },
                },
                orderBy: { currentStock: 'asc' },
            }),
            prisma_1.default.dailyProduction.findMany({
                where: {
                    deletedAt: null,
                    productionDate: { gte: sevenDaysAgo },
                },
                select: { productionDate: true, piecesProduced: true },
            }),
            prisma_1.default.deliveryChallan.findMany({
                where: {
                    deletedAt: null,
                    date: { gte: sevenDaysAgo },
                },
                select: { date: true, items: { select: { pieces: true } } },
            }),
        ]);
        // 1. Production Calculations
        const productionToday = Number(todayProdAgg._sum.piecesProduced || 0);
        const monthlyProduction = Number(monthProdAgg._sum.piecesProduced || 0);
        const targetBalance = Number(todayProdAgg._sum.balanceProduction || 0);
        // 2. Dispatch Calculations
        const dispatchToday = todayChallans.reduce((sum, ch) => {
            const itPcs = ch.items.reduce((s, it) => s + Number(it.pieces || 0), 0);
            return sum + itPcs;
        }, 0);
        const monthlyDispatch = monthChallans.reduce((sum, ch) => {
            const itPcs = ch.items.reduce((s, it) => s + Number(it.pieces || 0), 0);
            return sum + itPcs;
        }, 0);
        // 3. Mould Breakage Calculations
        const breakageToday = Number(todayBreakageAgg._sum.piecesBroken || 0);
        const monthlyBreakage = Number(monthBreakageAgg._sum.piecesBroken || 0);
        // 4. Low Stock Raw Materials
        const lowStockMaterials = rawMaterials.map((rm) => {
            const current = Number(rm.currentStock);
            const min = Number(rm.minStock);
            const isLow = current < min;
            const deficit = Math.max(0, min - current);
            return {
                id: rm.id,
                name: rm.name,
                nameHindi: rm.nameHindi,
                category: rm.category?.name || '—',
                unit: rm.unit,
                currentStock: current,
                minStock: min,
                deficit,
                isLow,
                status: isLow ? 'CRITICAL' : current <= min * 1.2 ? 'WARNING' : 'ADEQUATE',
            };
        });
        // 5. Dynamic 7-Day Chart Data (Production vs Dispatch)
        const daysEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const daysHi = ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'];
        const chartData = [];
        for (let i = 6; i >= 0; i--) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            const dateStr = d.toISOString().split('T')[0];
            const dayIdx = d.getDay();
            const dayProd = weekProductions
                .filter((p) => p.productionDate.toISOString().split('T')[0] === dateStr)
                .reduce((sum, p) => sum + Number(p.piecesProduced || 0), 0);
            const dayDispatch = weekChallans
                .filter((c) => c.date.toISOString().split('T')[0] === dateStr)
                .reduce((sum, c) => sum + c.items.reduce((s, it) => s + Number(it.pieces || 0), 0), 0);
            chartData.push({
                day: daysEn[dayIdx],
                dayEn: daysEn[dayIdx],
                dayHi: daysHi[dayIdx],
                production: dayProd,
                dispatch: dayDispatch,
            });
        }
        const responsePayload = {
            kpis: {
                productionToday,
                monthlyProduction,
                targetBalance,
                dispatchToday,
                monthlyDispatch,
                breakageToday,
                monthlyBreakage,
            },
            chartData,
            lowStockMaterials: lowStockMaterials.filter((m) => m.isLow || m.status === 'WARNING'),
            allMaterialsCount: rawMaterials.length,
        };
        // Store in memory cache
        cachedStats = {
            data: responsePayload,
            timestamp: Date.now(),
        };
        return res.json({
            success: true,
            data: responsePayload,
        });
    }
    catch (error) {
        console.error('Error fetching factory dashboard stats:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
