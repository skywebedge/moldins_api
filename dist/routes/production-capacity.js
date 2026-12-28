"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.invalidateCapacityKpisCache = invalidateCapacityKpisCache;
const express_1 = __importDefault(require("express"));
const auth_1 = require("../middleware/auth");
const prisma_1 = __importDefault(require("../prisma"));
const productionCapacity_1 = require("../services/productionCapacity");
const productGradeSync_1 = require("../utils/productGradeSync");
const router = express_1.default.Router();
let cachedKpis = null;
const KPIS_CACHE_TTL_MS = 60 * 1000;
function invalidateCapacityKpisCache() {
    cachedKpis = null;
}
// GET /api/production-capacity/calculate
router.get('/calculate', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const productId = req.query.productId;
        const targetPieces = req.query.targetPieces ? parseInt(req.query.targetPieces, 10) : 0;
        const grade = req.query.grade;
        if (!productId) {
            return res.status(400).json({ success: false, error: 'Product ID is required' });
        }
        const result = await (0, productionCapacity_1.calculateProductionCapacity)(productId, targetPieces, grade);
        return res.json({ success: true, data: result });
    }
    catch (err) {
        console.error('Error calculating production capacity:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});
// GET /api/production-capacity/dashboard-kpis - Multi-product summary for Owner Dashboard
router.get('/dashboard-kpis', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (_req, res) => {
    try {
        const now = Date.now();
        if (cachedKpis && now - cachedKpis.timestamp < KPIS_CACHE_TTL_MS) {
            return res.json({
                success: true,
                data: cachedKpis.data,
                cached: true,
            });
        }
        const products = await prisma_1.default.product.findMany({
            where: { deletedAt: null },
            orderBy: { name: 'asc' },
        });
        // Calculate pending orders per product: (Total Ordered - Total Dispatched)
        const orders = await prisma_1.default.order.findMany({
            where: { deletedAt: null },
            include: { items: true },
        });
        const challans = await prisma_1.default.deliveryChallan.findMany({
            where: { deletedAt: null },
            include: { items: true },
        });
        const productOrderMap = new Map();
        orders.forEach((o) => {
            o.items.forEach((it) => {
                const current = productOrderMap.get(it.productId) || 0;
                productOrderMap.set(it.productId, current + Number(it.orderedQty || 0));
            });
        });
        const productDispatchMap = new Map();
        challans.forEach((c) => {
            c.items.forEach((it) => {
                const current = productDispatchMap.get(it.productId) || 0;
                productDispatchMap.set(it.productId, current + Number(it.pieces || 0));
            });
        });
        const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)(products.map((p) => p.id));
        const capResults = await Promise.all(products.map(async (prod) => {
            const ordered = productOrderMap.get(prod.id) || 0;
            const dispatched = productDispatchMap.get(prod.id) || 0;
            const pendingOrder = Math.max(0, ordered - dispatched);
            let cap = null;
            try {
                cap = await (0, productionCapacity_1.calculateProductionCapacity)(prod.id, pendingOrder);
            }
            catch {
                cap = null;
            }
            return { prod, pendingOrder, cap };
        }));
        let totalAlerts = 0;
        const productRows = capResults.map(({ prod, pendingOrder, cap }) => {
            const canMake = cap?.possiblePieces || 0;
            const stockInRegister = Number(prod.currentStock || 0);
            const shortBy = Math.max(0, pendingOrder - canMake);
            const hasAlert = pendingOrder > canMake;
            if (hasAlert)
                totalAlerts++;
            return {
                productId: prod.id,
                productName: prod.name,
                grade: gradeMap.get(prod.id) || prod.grade,
                size: prod.size,
                pendingOrder,
                canMake,
                stockInRegister,
                shortBy,
                hasAlert,
                hasRecipe: cap?.hasRecipe ?? false,
                limitingMaterial: cap?.limitingMaterial?.name || '—',
                shortageList: cap?.shortageList || [],
            };
        });
        const responseData = {
            products: productRows,
            totalAlerts,
            hasRedAlert: totalAlerts > 0,
        };
        cachedKpis = { data: responseData, timestamp: Date.now() };
        return res.json({
            success: true,
            data: responseData,
        });
    }
    catch (err) {
        console.error('Error fetching capacity dashboard KPIs:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});
exports.default = router;
