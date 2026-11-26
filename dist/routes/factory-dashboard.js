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
        // Execute all dashboard queries concurrently in parallel
        const [todayProductions, todayChallans, todayBreakages, rawMaterials, weekProductions, weekChallans,] = await Promise.all([
            prisma_1.default.dailyProduction.findMany({
                where: {
                    deletedAt: null,
                    productionDate: { gte: todayStart, lte: todayEnd },
                },
            }),
            prisma_1.default.deliveryChallan.findMany({
                where: {
                    deletedAt: null,
                    date: { gte: todayStart, lte: todayEnd },
                },
                include: { items: true },
            }),
            prisma_1.default.mouldBreakage.findMany({
                where: {
                    deletedAt: null,
                    breakageDate: { gte: todayStart, lte: todayEnd },
                },
            }),
            prisma_1.default.rawMaterial.findMany({
                where: { deletedAt: null },
                include: { category: true },
                orderBy: { currentStock: 'asc' },
            }),
            prisma_1.default.dailyProduction.findMany({
                where: {
                    deletedAt: null,
                    productionDate: { gte: sevenDaysAgo },
                },
            }),
            prisma_1.default.deliveryChallan.findMany({
                where: {
                    deletedAt: null,
                    date: { gte: sevenDaysAgo },
                },
                include: { items: true },
            }),
        ]);
        // 1. Production Calculations
        const productionToday = todayProductions.reduce((sum, p) => sum + Number(p.piecesProduced || 0), 0);
        const targetBalance = todayProductions.reduce((sum, p) => sum + Number(p.balanceProduction || 0), 0);
        // 2. Dispatch Calculations
        const dispatchToday = todayChallans.reduce((sum, ch) => {
            const itPcs = ch.items.reduce((s, it) => s + Number(it.pieces || 0), 0);
            return sum + itPcs;
        }, 0);
        // 3. Mould Breakage Calculations
        const breakageToday = todayBreakages.reduce((sum, b) => sum + Number(b.piecesBroken || 0), 0);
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
                targetBalance,
                dispatchToday,
                breakageToday,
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
