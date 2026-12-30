"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.invalidateFactoryDashboardCache = invalidateFactoryDashboardCache;
const express_1 = __importDefault(require("express"));
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const openingStockHelper_1 = require("../utils/openingStockHelper");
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
        const [todayProdAgg, monthProdAgg, todayChallans, monthChallans, todayBreakageAgg, monthBreakageAgg, rawMaterials, weekProductions, weekChallans, monthProdsForConsumption, monthEntriesForConsumption, rawConsumptionMovements,] = await Promise.all([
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
                    kgConversionFactor: true,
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
            prisma_1.default.dailyProduction.findMany({
                where: {
                    deletedAt: null,
                    productionDate: { gte: monthStart, lte: todayEnd },
                },
                select: { id: true, productionDate: true },
            }),
            prisma_1.default.materialEntry.findMany({
                where: {
                    deletedAt: null,
                    entryType: 'USAGE',
                    entryDate: { gte: monthStart, lte: todayEnd },
                },
                select: { id: true, entryDate: true },
            }),
            prisma_1.default.stockMovement.findMany({
                where: {
                    deletedAt: null,
                    itemType: client_1.StockItemType.RAW_MATERIAL,
                    movementType: { in: [client_1.StockMovementType.PRODUCTION_CONSUMPTION, client_1.StockMovementType.USAGE] },
                    createdAt: { gte: new Date(monthStart.getTime() - 7 * 24 * 60 * 60 * 1000) },
                },
                select: {
                    itemId: true,
                    quantity: true,
                    unit: true,
                    referenceType: true,
                    referenceId: true,
                    createdAt: true,
                },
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
        // 6. Today & Monthly Raw Material Consumption (from production + usage stock movements)
        const todayKey = new Date().toISOString().slice(0, 10);
        const monthStartKey = monthStart.toISOString().slice(0, 10);
        const prodDateMap = new Map(monthProdsForConsumption.map((p) => [p.id, p.productionDate.toISOString().slice(0, 10)]));
        const entryDateMap = new Map(monthEntriesForConsumption.map((e) => [e.id, e.entryDate.toISOString().slice(0, 10)]));
        const rmLookup = new Map(rawMaterials.map((rm) => [rm.id, rm]));
        const consumptionStats = new Map();
        for (const mov of rawConsumptionMovements) {
            const rm = rmLookup.get(mov.itemId);
            if (!rm)
                continue;
            let dateKey = mov.createdAt.toISOString().slice(0, 10);
            if ((mov.referenceType === 'DAILY_PRODUCTION' || mov.referenceType === 'PRODUCTION') && mov.referenceId) {
                const pd = prodDateMap.get(mov.referenceId);
                if (!pd)
                    continue; // outside current month or deleted
                dateKey = pd;
            }
            else if (mov.referenceType === 'MATERIAL_ENTRY' && mov.referenceId) {
                const ed = entryDateMap.get(mov.referenceId);
                if (!ed)
                    continue;
                dateKey = ed;
            }
            else if (dateKey < monthStartKey) {
                continue;
            }
            const absNorm = Math.abs((0, openingStockHelper_1.normalizeMovementQty)(Number(mov.quantity) || 0, mov.unit, rm.unit, Number(rm.kgConversionFactor || 0)));
            if (absNorm <= 0)
                continue;
            const cur = consumptionStats.get(rm.id) || { todayQty: 0, monthQty: 0 };
            cur.monthQty += absNorm;
            if (dateKey === todayKey) {
                cur.todayQty += absNorm;
            }
            consumptionStats.set(rm.id, cur);
        }
        const materialConsumption = rawMaterials
            .map((rm) => {
            const st = consumptionStats.get(rm.id) || { todayQty: 0, monthQty: 0 };
            return {
                id: rm.id,
                name: rm.name,
                nameHindi: rm.nameHindi,
                category: rm.category?.name || '—',
                unit: rm.unit,
                todayQty: Math.round((st.todayQty + Number.EPSILON) * 100) / 100,
                monthQty: Math.round((st.monthQty + Number.EPSILON) * 100) / 100,
                currentStock: Math.round((Number(rm.currentStock || 0) + Number.EPSILON) * 100) / 100,
            };
        })
            .sort((a, b) => b.todayQty - a.todayQty || b.monthQty - a.monthQty || a.name.localeCompare(b.name));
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
            materialConsumption,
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
