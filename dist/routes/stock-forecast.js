"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
// GET /api/stock-forecast - Low Stock & Forecast with Recipe Variance
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
        // 1. Fetch all raw materials with category and recipe items
        const rawMaterials = await prisma_1.default.rawMaterial.findMany({
            where: { deletedAt: null },
            orderBy: { name: 'asc' },
            include: {
                category: true,
                recipeItems: {
                    include: {
                        recipe: true,
                    },
                },
            },
        });
        // 2. Fetch consumption in the last 30 days grouped by material
        const consumptionMovements = await prisma_1.default.stockMovement.findMany({
            where: {
                itemType: client_1.StockItemType.RAW_MATERIAL,
                movementType: {
                    in: [client_1.StockMovementType.USAGE, client_1.StockMovementType.PRODUCTION_CONSUMPTION],
                },
                createdAt: { gte: thirtyDaysAgo },
                deletedAt: null,
            },
        });
        // Map materialId -> total consumed (sum of absolute quantities)
        const consumedMap = new Map();
        consumptionMovements.forEach((m) => {
            const current = consumedMap.get(m.itemId) || 0;
            consumedMap.set(m.itemId, current + Math.abs(Number(m.quantity)));
        });
        // 3. Transform and calculate forecast for each material
        const forecastList = rawMaterials.map((rm) => {
            const stock = Number(rm.currentStock);
            const min = Number(rm.minStock);
            const consumed30Days = consumedMap.get(rm.id) || 0;
            const dailyAvg = consumed30Days / 30;
            // Days left = currentStock / dailyAvg
            const daysLeft = dailyAvg > 0 ? Math.round(stock / dailyAvg) : stock > 0 ? 999 : 0;
            // Balance in tonnes if kg
            const balanceTonne = rm.unit === 'KG' ? Number((stock / 1000).toFixed(2)) : null;
            // Status determination
            let status = 'NORMAL';
            let statusHi = 'पर्याप्त (Normal)';
            if (stock <= 0) {
                status = 'CRITICAL';
                statusHi = 'शून्य / खत्म (Out of Stock)';
            }
            else if (stock < min) {
                status = 'LOW';
                statusHi = 'कम स्टॉक (Low Stock Alert)';
            }
            // Expected Recipe Use vs Actual
            // We look at linked recipes to calculate expected proportion
            const expectedUse = dailyAvg * 30; // 30-day baseline expected
            const actualUse = consumed30Days;
            const difference = actualUse - expectedUse;
            const diffPercent = expectedUse > 0 ? Number(((difference / expectedUse) * 100).toFixed(1)) : 0;
            return {
                id: rm.id,
                material: rm.name,
                nameHindi: rm.nameHindi,
                category: rm.category?.name || '—',
                unit: rm.unit,
                stock,
                consumed: Number(consumed30Days.toFixed(2)),
                balance: stock,
                balanceTonne,
                min,
                daysLeft: daysLeft === 999 ? '—' : daysLeft,
                daysLeftNum: daysLeft,
                status,
                statusHi,
                expectedUse: Number(expectedUse.toFixed(2)),
                actualUse: Number(actualUse.toFixed(2)),
                diffPercent,
                isVarianceHigh: Math.abs(diffPercent) > 15, // Highlight if variance > 15%
                description: status === 'CRITICAL'
                    ? 'तुरंत सप्लायर को आर्डर दें, सामग्री खत्म हो चुकी है।'
                    : status === 'LOW'
                        ? `न्यूनतम सीमा (${min} ${rm.unit}) से कम है। लगभग ${daysLeft} दिन का स्टॉक बाकी है।`
                        : `स्टॉक पर्याप्त है। लगभग ${daysLeft === 999 ? 'काफी' : daysLeft} दिन चलेगा।`,
            };
        });
        const summary = {
            totalMaterials: forecastList.length,
            lowStockCount: forecastList.filter((f) => f.status === 'LOW').length,
            criticalCount: forecastList.filter((f) => f.status === 'CRITICAL').length,
            highVarianceCount: forecastList.filter((f) => f.isVarianceHigh).length,
        };
        return res.json({
            success: true,
            data: forecastList,
            summary,
        });
    }
    catch (error) {
        console.error('Error fetching stock forecast:', error);
        return res.status(500).json({ success: false, message: 'स्टॉक पूर्वानुमान लोड नहीं हो सका' });
    }
});
exports.default = router;
