"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const productGradeSync_1 = require("../utils/productGradeSync");
const openingStockHelper_1 = require("../utils/openingStockHelper");
const router = express_1.default.Router();
// Helper: Calculate date range based on period param
function normalizeName(str) {
    return (str || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .replace(/mm/g, 'm')
        .replace(/pavor/g, 'paver')
        .replace(/pavar/g, 'paver');
}
function getDateRange(period, startDate, endDate) {
    const now = new Date();
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);
    let start = new Date(now);
    start.setHours(0, 0, 0, 0);
    if (period === '7days') {
        start.setDate(start.getDate() - 6);
    }
    else if (period === '30days') {
        start.setDate(start.getDate() - 29);
    }
    else if (period === 'all') {
        return { start: null, end: null };
    }
    else if (period === 'custom' && startDate && endDate) {
        const customStart = new Date(startDate);
        customStart.setHours(0, 0, 0, 0);
        const customEnd = new Date(endDate);
        customEnd.setHours(23, 59, 59, 999);
        return { start: customStart, end: customEnd };
    }
    return { start, end };
}
// GET /api/production-yield/summary - Comprehensive Product Yield & Raw Material Analysis
router.get('/summary', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const period = String(req.query.period || '7days');
        const { start, end } = getDateRange(period, req.query.startDate, req.query.endDate);
        const typeFilter = req.query.type;
        const gradeFilter = req.query.grade;
        const search = req.query.search;
        // 1. Fetch Inward Material Entries within date range
        const entryWhere = {
            deletedAt: null,
            entryType: client_1.MaterialEntryType.INWARD,
            ...(start && end
                ? {
                    entryDate: {
                        gte: start,
                        lte: end,
                    },
                }
                : {}),
        };
        const inwardEntries = await prisma_1.default.materialEntry.findMany({
            where: entryWhere,
            include: {
                rawMaterial: {
                    select: { id: true, name: true, nameHindi: true, unit: true },
                },
                supplier: {
                    select: { id: true, name: true, nameHindi: true },
                },
            },
            orderBy: { entryDate: 'desc' },
        });
        // Sum inward quantity by rawMaterialId
        const inwardMap = new Map();
        inwardEntries.forEach((entry) => {
            const matId = entry.rawMaterialId;
            const current = inwardMap.get(matId) || { totalQty: 0, entriesCount: 0 };
            current.totalQty += Number(entry.quantity) || 0;
            current.entriesCount += 1;
            inwardMap.set(matId, current);
        });
        // 2. Fetch Actual Daily Productions within date range
        const prodWhere = {
            deletedAt: null,
            ...(start && end
                ? {
                    productionDate: {
                        gte: start,
                        lte: end,
                    },
                }
                : {}),
        };
        const dailyProductions = await prisma_1.default.dailyProduction.findMany({
            where: prodWhere,
            include: {
                product: {
                    select: { id: true, name: true },
                },
            },
        });
        // Sum actual pieces produced by productId
        const producedMap = new Map();
        dailyProductions.forEach((prod) => {
            const pId = prod.productId;
            const current = producedMap.get(pId) || 0;
            producedMap.set(pId, current + (Number(prod.piecesProduced) || 0));
        });
        // 3. Fetch All Active Products & All Recipes
        const productWhere = {
            deletedAt: null,
            ...(typeFilter && typeFilter !== 'ALL' ? { type: { contains: typeFilter } } : {}),
            ...(search
                ? {
                    OR: [
                        { name: { contains: search } },
                        { code: { contains: search } },
                        { designName: { contains: search } },
                        { size: { contains: search } },
                    ],
                }
                : {}),
        };
        const [products, allRecipes, rawMaterials] = await Promise.all([
            prisma_1.default.product.findMany({
                where: productWhere,
                orderBy: { name: 'asc' },
                include: {
                    recipes: {
                        where: { deletedAt: null },
                        include: {
                            items: {
                                include: {
                                    rawMaterial: {
                                        select: {
                                            id: true,
                                            name: true,
                                            nameHindi: true,
                                            unit: true,
                                            currentStock: true,
                                            avgPurchaseRate: true,
                                            kgConversionFactor: true,
                                            category: { select: { name: true } },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            }),
            prisma_1.default.recipe.findMany({
                where: { deletedAt: null },
                include: {
                    items: {
                        include: {
                            rawMaterial: {
                                select: {
                                    id: true,
                                    name: true,
                                    nameHindi: true,
                                    unit: true,
                                    currentStock: true,
                                    avgPurchaseRate: true,
                                    kgConversionFactor: true,
                                    category: { select: { name: true } },
                                },
                            },
                        },
                    },
                },
            }),
            prisma_1.default.rawMaterial.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    nameHindi: true,
                    unit: true,
                    currentStock: true,
                    avgPurchaseRate: true,
                    kgConversionFactor: true,
                    category: { select: { name: true } },
                },
            }),
        ]);
        // Map raw materials by id
        const rawMaterialMap = new Map(rawMaterials.map((rm) => [rm.id, rm]));
        const latestGradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)(products.map((p) => p.id));
        // 4. Compute Product-wise Yield & Expectations
        let totalExpectedPiecesOverall = 0;
        let totalActualPiecesOverall = 0;
        const filteredProducts = gradeFilter && gradeFilter !== 'ALL'
            ? products.filter((p) => (latestGradeMap.get(p.id) || p.grade).toLowerCase().includes(gradeFilter.toLowerCase()))
            : products;
        const productYieldList = filteredProducts.map((product) => {
            // Strict recipe lookup: only recipes explicitly linked to this product
            const recipe = (product.recipes && product.recipes.length > 0 ? product.recipes[0] : null) ||
                allRecipes.find((r) => r.productId === product.id) ||
                null;
            const hasRecipe = Boolean(recipe && recipe.items && recipe.items.length > 0);
            const targetUnit = recipe ? Number(recipe.targetUnit) || 1 : 1;
            let expectedFromInwardMin = hasRecipe ? Infinity : 0;
            let expectedFromStockMin = hasRecipe ? Infinity : 0;
            let expectedFromTotalMin = hasRecipe ? Infinity : 0;
            let cementYieldInward = 0;
            let cementYieldStock = 0;
            // Cost per target unit
            let totalMaterialCostPerPiece = 0;
            const materialsBreakdown = (recipe?.items || []).map((item) => {
                const rm = rawMaterialMap.get(item.rawMaterialId) || item.rawMaterial;
                const rmUnit = rm?.unit || item.unit || 'KG';
                const kgFactor = Number(rm?.kgConversionFactor || 0);
                const normalizedBatchQty = (0, openingStockHelper_1.normalizeMovementQty)(Number(item.quantity) || 0, item.unit, rmUnit, kgFactor);
                const consumptionPerPiece = normalizedBatchQty / targetUnit;
                const currentStock = Number(rm?.currentStock) || 0;
                const positiveStock = Math.max(0, currentStock);
                const inwardInfo = inwardMap.get(item.rawMaterialId) || { totalQty: 0, entriesCount: 0 };
                const inwardQty = Math.max(0, inwardInfo.totalQty);
                const totalQty = Math.max(0, currentStock + inwardQty);
                const rate = Number(rm?.avgPurchaseRate) || 0;
                totalMaterialCostPerPiece += consumptionPerPiece * rate;
                const piecesFromInward = consumptionPerPiece > 0 ? Math.max(0, Math.floor(inwardQty / consumptionPerPiece)) : 0;
                const piecesFromStock = consumptionPerPiece > 0 ? Math.max(0, Math.floor(positiveStock / consumptionPerPiece)) : 0;
                const piecesFromTotal = consumptionPerPiece > 0 ? Math.max(0, Math.floor(totalQty / consumptionPerPiece)) : 0;
                if (piecesFromInward < expectedFromInwardMin) {
                    expectedFromInwardMin = piecesFromInward;
                }
                if (piecesFromStock < expectedFromStockMin) {
                    expectedFromStockMin = piecesFromStock;
                }
                if (piecesFromTotal < expectedFromTotalMin) {
                    expectedFromTotalMin = piecesFromTotal;
                }
                const catName = (rm?.category?.name || '').toLowerCase();
                const isCement = (rm?.name || '').toLowerCase().includes('cement') ||
                    (rm?.name || '').toLowerCase().includes('opc') ||
                    (rm?.nameHindi || '').includes('सीमेंट') ||
                    catName.includes('cement');
                if (isCement) {
                    cementYieldInward = piecesFromInward;
                    cementYieldStock = piecesFromStock;
                }
                return {
                    rawMaterialId: item.rawMaterialId,
                    materialName: rm?.name || 'Unknown',
                    materialNameHindi: rm?.nameHindi || null,
                    unit: rm?.unit || item.unit || 'kg',
                    currentStock,
                    inwardQuantity: inwardQty,
                    totalAvailable: totalQty,
                    consumptionPerPiece,
                    avgPurchaseRate: rate,
                    piecesFromStock,
                    piecesFromInward,
                    piecesFromTotal,
                    isCement,
                };
            });
            if (expectedFromInwardMin === Infinity)
                expectedFromInwardMin = 0;
            if (expectedFromStockMin === Infinity)
                expectedFromStockMin = 0;
            if (expectedFromTotalMin === Infinity)
                expectedFromTotalMin = 0;
            // Bottleneck calculation based on limiting raw material in current stock
            let minStockFound = Infinity;
            let bottleneckMaterialName = '—';
            materialsBreakdown.forEach((m) => {
                if (m.consumptionPerPiece > 0 && m.piecesFromStock < minStockFound) {
                    minStockFound = m.piecesFromStock;
                    bottleneckMaterialName = m.materialName;
                }
            });
            const actualPiecesProduced = producedMap.get(product.id) || 0;
            // Benchmark calculation: limiting ingredient across the full recipe
            const stockBenchmark = expectedFromStockMin;
            const inwardBenchmark = expectedFromInwardMin;
            // If period is 'all', benchmark is the total available / current warehouse stock
            // For 'today', '7days', '30days': if inward delivery arrived, use inward benchmark;
            // if no inward arrived in that period, show pieces possible from current stock so it's workable!
            const expectedPiecesBenchmark = period === 'all'
                ? (stockBenchmark > 0 ? stockBenchmark : inwardBenchmark)
                : (inwardBenchmark > 0 ? inwardBenchmark : stockBenchmark);
            const variance = actualPiecesProduced - expectedPiecesBenchmark;
            const yieldPercentage = expectedPiecesBenchmark > 0
                ? Number(((actualPiecesProduced / expectedPiecesBenchmark) * 100).toFixed(1))
                : actualPiecesProduced > 0
                    ? 100
                    : 0;
            totalExpectedPiecesOverall += expectedPiecesBenchmark;
            totalActualPiecesOverall += actualPiecesProduced;
            return {
                id: product.id,
                name: product.name,
                code: product.code,
                type: product.type,
                size: product.size,
                grade: latestGradeMap.get(product.id) || product.grade,
                unit: product.unit,
                currentStock: Number(product.currentStock) || 0,
                sellingPrice: Number(product.sellingPrice) || 0,
                hasRecipe,
                recipeId: recipe?.id || null,
                recipeName: recipe?.name || null,
                targetUnit,
                costPerPiece: Number(totalMaterialCostPerPiece.toFixed(2)),
                materialsBreakdown,
                expectedPiecesInward: expectedFromInwardMin,
                expectedPiecesStock: expectedFromStockMin,
                expectedPiecesTotal: expectedFromTotalMin,
                cementYieldInward,
                cementYieldStock,
                benchmarkExpectedPieces: expectedPiecesBenchmark,
                actualPiecesProduced,
                variance,
                yieldPercentage,
                bottleneckMaterial: bottleneckMaterialName,
            };
        });
        // 5. Recent Inward Material Entries with Yield Estimates for Popular Products
        const recentInwardBatches = inwardEntries.slice(0, 15).map((entry) => {
            const mat = entry.rawMaterial;
            const qty = Number(entry.quantity) || 0;
            // Find products that genuinely have a locked recipe and use this raw material
            const applicableProducts = productYieldList
                .filter((p) => p.hasRecipe &&
                p.materialsBreakdown.some((m) => m.rawMaterialId === entry.rawMaterialId && m.consumptionPerPiece > 0))
                .map((p) => {
                const item = p.materialsBreakdown.find((m) => m.rawMaterialId === entry.rawMaterialId);
                const piecesFromThisEntry = item && item.consumptionPerPiece > 0 ? Math.floor(qty / item.consumptionPerPiece) : 0;
                const companionNeeds = p.materialsBreakdown.map((m) => {
                    const reqQty = Number((m.consumptionPerPiece * piecesFromThisEntry).toFixed(1));
                    const isShort = m.currentStock < reqQty;
                    return {
                        rawMaterialId: m.rawMaterialId,
                        materialName: m.materialName,
                        unit: m.unit,
                        consumptionPerPiece: m.consumptionPerPiece,
                        requiredQty: reqQty,
                        currentStock: m.currentStock,
                        isShortage: isShort,
                        shortageQty: Math.max(0, Number((reqQty - m.currentStock).toFixed(1))),
                    };
                });
                return {
                    productId: p.id,
                    productName: p.name,
                    consumptionPerPiece: item?.consumptionPerPiece || 0,
                    unit: item?.unit || 'KG',
                    expectedPieces: piecesFromThisEntry,
                    companionNeeds,
                };
            });
            return {
                id: entry.id,
                entryDate: entry.entryDate,
                challanNo: entry.challanNo,
                supplierName: entry.supplier?.name || '—',
                materialName: mat?.name || '—',
                materialNameHindi: mat?.nameHindi || null,
                quantity: qty,
                unit: mat?.unit || 'KG',
                rate: Number(entry.rate) || 0,
                vehicleNumber: entry.vehicleNumber,
                applicableProducts: applicableProducts.slice(0, 4),
            };
        });
        const overallEfficiency = totalExpectedPiecesOverall > 0
            ? Number(((totalActualPiecesOverall / totalExpectedPiecesOverall) * 100).toFixed(1))
            : totalActualPiecesOverall > 0
                ? 100
                : 0;
        return res.json({
            success: true,
            period,
            startDate: start,
            endDate: end,
            kpi: {
                totalProducts: filteredProducts.length,
                productsWithRecipe: filteredProducts.filter((p) => p.recipes.length > 0).length,
                totalExpectedPieces: totalExpectedPiecesOverall,
                totalActualPieces: totalActualPiecesOverall,
                overallVariance: totalActualPiecesOverall - totalExpectedPiecesOverall,
                overallEfficiency,
                totalInwardEntries: inwardEntries.length,
            },
            products: productYieldList,
            recentInwardBatches,
        });
    }
    catch (error) {
        console.error('Error fetching production yield summary:', error);
        return res.status(500).json({
            success: false,
            message: 'Failed to load production yield summary',
            error: error.message,
        });
    }
});
// POST /api/production-yield/simulate - Live Inward-to-Pieces Simulator
router.post('/simulate', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const simulateSchema = zod_1.z.object({
            productId: zod_1.z.string().min(1, 'Product selection is required'),
            rawMaterialId: zod_1.z.string().min(1, 'Raw material selection is required'),
            quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
                message: 'Quantity must be greater than zero',
            }),
        });
        const parsed = simulateSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Invalid input data',
            });
        }
        const { productId, rawMaterialId, quantity } = parsed.data;
        const inputQty = Number(quantity);
        // Fetch product and recipe
        const product = await prisma_1.default.product.findFirst({
            where: { id: productId, deletedAt: null },
            include: {
                recipes: {
                    where: { deletedAt: null },
                    include: {
                        items: {
                            include: {
                                rawMaterial: true,
                            },
                        },
                    },
                },
            },
        });
        if (!product) {
            return res.status(404).json({ success: false, message: 'Product not found' });
        }
        const simGradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)([product.id]);
        const resolvedProdGrade = simGradeMap.get(product.id) || product.grade;
        const recipe = product.recipes[0] || null;
        if (!recipe || !recipe.items || recipe.items.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No recipe formula is configured for this product. Please create a recipe first.',
            });
        }
        const targetUnit = Number(recipe.targetUnit) || 1;
        const primaryItem = recipe.items.find((item) => item.rawMaterialId === rawMaterialId);
        if (!primaryItem || Number(primaryItem.quantity) <= 0) {
            return res.status(400).json({
                success: false,
                message: 'Selected raw material is not an ingredient in this product recipe.',
            });
        }
        const primaryNormalizedBatch = (0, openingStockHelper_1.normalizeMovementQty)(Number(primaryItem.quantity) || 0, primaryItem.unit, primaryItem.rawMaterial.unit, Number(primaryItem.rawMaterial.kgConversionFactor || 0));
        const primaryConsumptionPerPiece = primaryNormalizedBatch / targetUnit;
        const expectedPieces = primaryConsumptionPerPiece > 0 ? Math.floor(inputQty / primaryConsumptionPerPiece) : 0;
        // Calculate companion materials needed for these expected pieces
        let totalBatchCost = 0;
        const companionMaterials = recipe.items.map((item) => {
            const normalizedBatch = (0, openingStockHelper_1.normalizeMovementQty)(Number(item.quantity) || 0, item.unit, item.rawMaterial.unit, Number(item.rawMaterial.kgConversionFactor || 0));
            const consumptionPerPiece = normalizedBatch / targetUnit;
            const requiredTotalQty = Number((expectedPieces * consumptionPerPiece).toFixed(2));
            const rate = Number(item.rawMaterial.avgPurchaseRate) || 0;
            const itemCost = Number((requiredTotalQty * rate).toFixed(2));
            totalBatchCost += itemCost;
            const currentStock = Number(item.rawMaterial.currentStock) || 0;
            const stockShortage = Math.max(0, requiredTotalQty - currentStock);
            return {
                rawMaterialId: item.rawMaterialId,
                materialName: item.rawMaterial.name,
                materialNameHindi: item.rawMaterial.nameHindi,
                unit: item.rawMaterial.unit,
                consumptionPerPiece: Number(consumptionPerPiece.toFixed(4)),
                requiredTotalQty,
                currentStock,
                stockShortage: Number(stockShortage.toFixed(2)),
                isPrimary: item.rawMaterialId === rawMaterialId,
                avgRate: rate,
                estimatedCost: itemCost,
            };
        });
        const sellingPrice = Number(product.sellingPrice) || 0;
        const estimatedRevenue = Number((expectedPieces * sellingPrice).toFixed(2));
        const grossMargin = Number((estimatedRevenue - totalBatchCost).toFixed(2));
        const costPerPiece = expectedPieces > 0 ? Number((totalBatchCost / expectedPieces).toFixed(2)) : 0;
        const marginPercentage = estimatedRevenue > 0 ? Number(((grossMargin / estimatedRevenue) * 100).toFixed(1)) : 0;
        return res.json({
            success: true,
            simulation: {
                product: {
                    id: product.id,
                    name: product.name,
                    code: product.code,
                    size: product.size,
                    grade: resolvedProdGrade,
                    sellingPrice,
                },
                primaryMaterial: {
                    rawMaterialId,
                    name: primaryItem.rawMaterial.name,
                    nameHindi: primaryItem.rawMaterial.nameHindi,
                    unit: primaryItem.rawMaterial.unit,
                    inputQuantity: inputQty,
                    consumptionPerPiece: primaryConsumptionPerPiece,
                },
                expectedPieces,
                companionMaterials,
                financials: {
                    totalBatchCost,
                    costPerPiece,
                    estimatedRevenue,
                    grossMargin,
                    marginPercentage,
                },
            },
        });
    }
    catch (error) {
        console.error('Error in yield simulation:', error);
        return res.status(500).json({
            success: false,
            message: 'Calculation error occurred during yield simulation',
            error: error.message,
        });
    }
});
exports.default = router;
