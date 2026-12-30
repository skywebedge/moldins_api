"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.syncProductStock = syncProductStock;
const express_1 = __importDefault(require("express"));
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const material_entries_1 = require("./material-entries");
const pagination_1 = require("../utils/pagination");
const productGradeSync_1 = require("../utils/productGradeSync");
const factory_dashboard_1 = require("./factory-dashboard");
const production_capacity_1 = require("./production-capacity");
const openingStockHelper_1 = require("../utils/openingStockHelper");
const router = express_1.default.Router();
// Helper: Recompute finished product current stock from StockMovement ledger
async function syncProductStock(tx, productId) {
    const totalStock = await (0, openingStockHelper_1.computeSyncedStock)(tx, client_1.StockItemType.FINISHED_PRODUCT, productId);
    await tx.product.update({
        where: { id: productId },
        data: { currentStock: totalStock },
    });
    return totalStock;
}
const dailyProductionSchema = zod_1.z.object({
    productionDate: zod_1.z.string().optional(),
    productId: zod_1.z.string().min(1, 'उत्पाद चुनना आवश्यक है (Product is required)'),
    grade: zod_1.z.string().default('M30'),
    piecesProduced: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
        message: 'उत्पादित नग शून्य से अधिक होना चाहिए (Pieces produced must be > 0)',
    }),
    subContractLabour: zod_1.z.string().optional().nullable(),
    perUnitPrice: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    targetPcs: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    cementUsedKg: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    hardenerUsedGram: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    aggregate20mm: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    aggregate10mm: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    crusherSand: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    glovesUsed: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    materials: zod_1.z
        .array(zod_1.z.object({
        rawMaterialId: zod_1.z.string(),
        quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]),
        unit: zod_1.z.string().optional(),
    }))
        .optional(),
});
// Helper: Find applicable recipe for product and grade
async function findApplicableRecipe(productId, grade) {
    // 1. First check specific product recipe matching this grade
    if (productId && grade) {
        const exactRecipe = await prisma_1.default.recipe.findFirst({
            where: {
                productId,
                grade,
                deletedAt: null,
            },
            include: {
                items: {
                    include: {
                        rawMaterial: true,
                    },
                },
            },
        });
        if (exactRecipe)
            return exactRecipe;
    }
    // 2. If product specifically has its own recipe with another grade, prioritize the product's recipe!
    if (productId) {
        const productRecipe = await prisma_1.default.recipe.findFirst({
            where: {
                productId,
                deletedAt: null,
            },
            include: {
                items: {
                    include: {
                        rawMaterial: true,
                    },
                },
            },
        });
        if (productRecipe)
            return productRecipe;
    }
    // 3. If not found, match by normalized product name (consistent with production capacity & UI)
    if (productId) {
        const product = await prisma_1.default.product.findUnique({
            where: { id: productId },
            select: { name: true },
        });
        if (product?.name) {
            const normalize = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/mm/g, 'm').replace(/pavor|pavar/g, 'paver');
            const pNorm = normalize(product.name);
            if (pNorm.length >= 4) {
                const allRecipes = await prisma_1.default.recipe.findMany({
                    where: { deletedAt: null },
                    include: {
                        items: {
                            include: {
                                rawMaterial: true,
                            },
                        },
                    },
                });
                const nameMatched = allRecipes.find((r) => {
                    const rNorm = normalize(r.name);
                    return rNorm === pNorm || (rNorm.length >= 4 && (rNorm.includes(pNorm) || pNorm.includes(rNorm)));
                });
                if (nameMatched)
                    return nameMatched;
            }
        }
    }
    // 4. If not found, check generic recipe (unlinked to any specific product) for this grade
    if (grade) {
        const gradeRecipe = await prisma_1.default.recipe.findFirst({
            where: {
                productId: null,
                grade,
                deletedAt: null,
            },
            include: {
                items: {
                    include: {
                        rawMaterial: true,
                    },
                },
            },
        });
        if (gradeRecipe)
            return gradeRecipe;
    }
    // 5. Do not fall back to another product's recipe
    return null;
}
// GET /api/daily-production/recipe-estimate - Calculate recipe consumption estimate
router.get('/recipe-estimate', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { productId, grade, piecesProduced } = req.query;
        if (!productId && !grade) {
            return res.status(400).json({
                success: false,
                error: 'उत्पाद या ग्रेड आवश्यक है (ProductId or grade is required)',
            });
        }
        const pieces = Number(piecesProduced) || 0;
        const concreteGrade = grade ? grade : undefined;
        const recipe = await findApplicableRecipe(productId ? String(productId) : undefined, concreteGrade);
        if (!recipe) {
            return res.json({
                success: true,
                hasRecipe: false,
                recipeName: null,
                items: [],
                estimate: {
                    cementUsedKg: 0,
                    hardenerUsedGram: 0,
                    aggregate20mm: 0,
                    aggregate10mm: 0,
                    crusherSand: 0,
                    glovesUsed: 0,
                },
            });
        }
        const targetUnit = Number(recipe.targetUnit) || 1;
        // If pieces is 0, calculate for 1 standard batch (targetUnit) so materials are properly loaded
        const effectivePieces = pieces > 0 ? pieces : targetUnit;
        const ratio = effectivePieces / targetUnit;
        const estimate = {
            cementUsedKg: 0,
            hardenerUsedGram: 0,
            aggregate20mm: 0,
            aggregate10mm: 0,
            crusherSand: 0,
            glovesUsed: 0,
        };
        const calculatedItems = recipe.items.map((item) => {
            const itemQtyPerUnit = Number(item.quantity);
            const totalQty = itemQtyPerUnit * ratio;
            const matName = item.rawMaterial.name.toLowerCase();
            if (matName.includes('cement')) {
                estimate.cementUsedKg = Number(totalQty.toFixed(2));
            }
            else if (matName.includes('hardener')) {
                estimate.hardenerUsedGram = Number(totalQty.toFixed(2));
            }
            else if (matName.includes('20mm')) {
                estimate.aggregate20mm = Number(totalQty.toFixed(2));
            }
            else if (matName.includes('10mm')) {
                estimate.aggregate10mm = Number(totalQty.toFixed(2));
            }
            else if (matName.includes('crusher') || matName.includes('sand')) {
                estimate.crusherSand = Number(totalQty.toFixed(2));
            }
            else if (matName.includes('glove')) {
                estimate.glovesUsed = Number(totalQty.toFixed(2));
            }
            return {
                rawMaterialId: item.rawMaterialId,
                rawMaterialName: item.rawMaterial.name,
                rawMaterialNameHindi: item.rawMaterial.nameHindi,
                unit: item.unit,
                qtyPerUnit: itemQtyPerUnit,
                totalQty: Number(totalQty.toFixed(4)),
            };
        });
        return res.json({
            success: true,
            hasRecipe: true,
            recipeId: recipe.id,
            recipeName: recipe.name,
            recipeGrade: recipe.grade,
            targetUnit: targetUnit,
            items: calculatedItems,
            estimate,
        });
    }
    catch (error) {
        console.error('Error fetching recipe estimate:', error);
        return res.status(500).json({
            success: false,
            error: 'रेसिपी अनुमान प्राप्त करने में विफल (Failed to get recipe estimate)',
            details: error.message,
        });
    }
});
// GET /api/daily-production/:id - Single production record details
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const production = await prisma_1.default.dailyProduction.findFirst({
            where: { id, deletedAt: null },
            include: { product: true },
        });
        if (!production) {
            return res.status(404).json({
                success: false,
                error: 'उत्पादन रिकॉर्ड नहीं मिला (Production record not found)',
            });
        }
        // Fetch linked raw material stock movements
        const rawMovements = await prisma_1.default.stockMovement.findMany({
            where: {
                referenceType: 'DAILY_PRODUCTION',
                referenceId: id,
                itemType: client_1.StockItemType.RAW_MATERIAL,
                deletedAt: null,
            },
        });
        const matIds = rawMovements.map((m) => m.itemId);
        const rawMaterials = await prisma_1.default.rawMaterial.findMany({
            where: { id: { in: matIds } },
        });
        let materials = rawMovements.map((m) => {
            const mat = rawMaterials.find((r) => r.id === m.itemId);
            return {
                rawMaterialId: m.itemId,
                rawMaterialName: mat?.name || 'Raw Material',
                rawMaterialNameHindi: mat?.nameHindi,
                quantity: Math.abs(Number(m.quantity)),
                unit: m.unit || mat?.unit || 'KG',
            };
        });
        // If no stock movements existed, reconstruct from columns
        if (materials.length === 0) {
            const allMats = await prisma_1.default.rawMaterial.findMany({ where: { deletedAt: null } });
            const findMat = (keywords) => allMats.find((m) => keywords.some((k) => m.name.toLowerCase().includes(k.toLowerCase())));
            if (Number(production.cementUsedKg) > 0) {
                const mat = findMat(['cement']);
                if (mat) {
                    materials.push({
                        rawMaterialId: mat.id,
                        rawMaterialName: mat.name,
                        rawMaterialNameHindi: mat.nameHindi,
                        quantity: Number(production.cementUsedKg),
                        unit: 'KG',
                    });
                }
            }
            if (Number(production.aggregate10mm) > 0) {
                const mat = findMat(['10mm']);
                if (mat) {
                    materials.push({
                        rawMaterialId: mat.id,
                        rawMaterialName: mat.name,
                        rawMaterialNameHindi: mat.nameHindi,
                        quantity: Number(production.aggregate10mm),
                        unit: 'KG',
                    });
                }
            }
            if (Number(production.aggregate20mm) > 0) {
                const mat = findMat(['20mm']);
                if (mat) {
                    materials.push({
                        rawMaterialId: mat.id,
                        rawMaterialName: mat.name,
                        rawMaterialNameHindi: mat.nameHindi,
                        quantity: Number(production.aggregate20mm),
                        unit: 'KG',
                    });
                }
            }
            if (Number(production.crusherSand) > 0) {
                const mat = findMat(['crusher', 'sand', 'dust']);
                if (mat) {
                    materials.push({
                        rawMaterialId: mat.id,
                        rawMaterialName: mat.name,
                        rawMaterialNameHindi: mat.nameHindi,
                        quantity: Number(production.crusherSand),
                        unit: 'KG',
                    });
                }
            }
            if (Number(production.hardenerUsedGram) > 0) {
                const mat = findMat(['hardener', 'chemical']);
                if (mat) {
                    materials.push({
                        rawMaterialId: mat.id,
                        rawMaterialName: mat.name,
                        rawMaterialNameHindi: mat.nameHindi,
                        quantity: Number(production.hardenerUsedGram),
                        unit: 'GRAM',
                    });
                }
            }
            if (Number(production.glovesUsed) > 0) {
                const mat = findMat(['glove']);
                if (mat) {
                    materials.push({
                        rawMaterialId: mat.id,
                        rawMaterialName: mat.name,
                        rawMaterialNameHindi: mat.nameHindi,
                        quantity: Number(production.glovesUsed),
                        unit: 'NOS',
                    });
                }
            }
        }
        return res.json({
            success: true,
            data: {
                ...production,
                materials,
            },
        });
    }
    catch (error) {
        console.error('Error fetching production record:', error);
        return res.status(500).json({
            success: false,
            error: 'उत्पादन रिकॉर्ड लोड नहीं हो सका',
            details: error.message,
        });
    }
});
// GET /api/daily-production - List paginated daily productions
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { productId, grade, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(productId ? { productId: String(productId) } : {}),
            ...(grade ? { grade: grade } : {}),
            ...(startDate || endDate
                ? {
                    productionDate: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
            ...(search
                ? {
                    OR: [
                        { subContractLabour: { contains: search } },
                        { product: { name: { contains: search } } },
                        { product: { code: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [productions, total] = await Promise.all([
            prisma_1.default.dailyProduction.findMany({
                where,
                orderBy: { productionDate: 'desc' },
                skip,
                take: limit,
                include: {
                    product: {
                        select: {
                            id: true,
                            name: true,
                            code: true,
                            grade: true,
                            unit: true,
                            sellingPrice: true,
                            currentStock: true,
                            weightKg: true,
                        },
                    },
                },
            }),
            prisma_1.default.dailyProduction.count({ where }),
        ]);
        // Enrich with materials from stock movements (only for returned page of productions)
        const productionIds = productions.map((p) => p.id);
        const [rawMovements, allMaterials] = await Promise.all([
            productionIds.length
                ? prisma_1.default.stockMovement.findMany({
                    where: {
                        referenceType: 'DAILY_PRODUCTION',
                        referenceId: { in: productionIds },
                        itemType: client_1.StockItemType.RAW_MATERIAL,
                        deletedAt: null,
                    },
                    select: { referenceId: true, itemId: true, quantity: true, unit: true },
                })
                : [],
            productionIds.length
                ? prisma_1.default.rawMaterial.findMany({
                    where: { deletedAt: null },
                    select: { id: true, name: true, nameHindi: true, unit: true },
                })
                : [],
        ]);
        const matMap = new Map(allMaterials.map((m) => [m.id, m]));
        const movementsByRef = new Map();
        for (const m of rawMovements) {
            if (!m.referenceId)
                continue;
            const list = movementsByRef.get(m.referenceId) || [];
            list.push(m);
            movementsByRef.set(m.referenceId, list);
        }
        const enriched = productions.map((p) => {
            const moves = movementsByRef.get(p.id) || [];
            let materials = [];
            if (moves.length > 0) {
                materials = moves.map((m) => {
                    const raw = matMap.get(m.itemId);
                    return {
                        rawMaterialId: m.itemId,
                        rawMaterialName: raw?.name || 'Raw Material',
                        rawMaterialNameHindi: raw?.nameHindi,
                        quantity: Math.abs(Number(m.quantity)),
                        unit: m.unit || raw?.unit || 'KG',
                    };
                });
            }
            else {
                const findMat = (keywords) => allMaterials.find((m) => keywords.some((k) => m.name.toLowerCase().includes(k.toLowerCase())));
                if (Number(p.cementUsedKg) > 0) {
                    const m = findMat(['cement']);
                    materials.push({
                        rawMaterialId: m?.id || 'cement',
                        rawMaterialName: m?.name || 'Cement',
                        rawMaterialNameHindi: m?.nameHindi,
                        quantity: Number(p.cementUsedKg),
                        unit: 'KG',
                    });
                }
                if (Number(p.aggregate10mm) > 0) {
                    const m = findMat(['10mm']);
                    materials.push({
                        rawMaterialId: m?.id || 'agg10',
                        rawMaterialName: m?.name || 'Aggregate 10mm',
                        rawMaterialNameHindi: m?.nameHindi,
                        quantity: Number(p.aggregate10mm),
                        unit: 'KG',
                    });
                }
                if (Number(p.aggregate20mm) > 0) {
                    const m = findMat(['20mm']);
                    materials.push({
                        rawMaterialId: m?.id || 'agg20',
                        rawMaterialName: m?.name || 'Aggregate 20mm',
                        rawMaterialNameHindi: m?.nameHindi,
                        quantity: Number(p.aggregate20mm),
                        unit: 'KG',
                    });
                }
                if (Number(p.crusherSand) > 0) {
                    const m = findMat(['crusher', 'sand', 'dust']);
                    materials.push({
                        rawMaterialId: m?.id || 'sand',
                        rawMaterialName: m?.name || 'Crusher Sand',
                        rawMaterialNameHindi: m?.nameHindi,
                        quantity: Number(p.crusherSand),
                        unit: 'KG',
                    });
                }
                if (Number(p.hardenerUsedGram) > 0) {
                    const m = findMat(['hardener', 'chemical']);
                    materials.push({
                        rawMaterialId: m?.id || 'hardener',
                        rawMaterialName: m?.name || 'Hardener Chemical',
                        rawMaterialNameHindi: m?.nameHindi,
                        quantity: Number(p.hardenerUsedGram),
                        unit: 'GRAM',
                    });
                }
                if (Number(p.glovesUsed) > 0) {
                    const m = findMat(['glove']);
                    materials.push({
                        rawMaterialId: m?.id || 'gloves',
                        rawMaterialName: m?.name || 'Hand Gloves',
                        rawMaterialNameHindi: m?.nameHindi,
                        quantity: Number(p.glovesUsed),
                        unit: 'NOS',
                    });
                }
            }
            const totalWeightKg = materials.reduce((sum, m) => {
                const u = m.unit.toLowerCase();
                if (u === 'gram' || u === 'g') {
                    return sum + m.quantity / 1000;
                }
                if (u === 'kg' || u === 'litre' || u === 'l') {
                    return sum + m.quantity;
                }
                return sum;
            }, 0);
            return {
                ...p,
                materials,
                materialsCount: materials.length,
                totalWeightKg: Number(totalWeightKg.toFixed(2)),
            };
        });
        return res.json({
            success: true,
            data: enriched,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching daily productions:', error);
        return res.status(500).json({
            success: false,
            error: 'उत्पादन रिकॉर्ड लोड करने में त्रुटि (Error fetching production records)',
            details: error.message,
        });
    }
});
// POST /api/daily-production - Record daily production with auto stock ledger deduction
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageProduction'), async (req, res) => {
    try {
        const parsed = dailyProductionSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                error: parsed.error.issues[0]?.message || 'मान्य डेटा दर्ज करें',
                details: parsed.error.issues,
            });
        }
        const data = parsed.data;
        const piecesProduced = new client_1.Prisma.Decimal(data.piecesProduced);
        const perUnitPrice = new client_1.Prisma.Decimal(data.perUnitPrice || 0);
        const targetPcs = new client_1.Prisma.Decimal(data.targetPcs || 0);
        // Server-side AUTO calculations
        // 1. Labour amount = Pieces produced x Per-unit price
        const labourAmount = piecesProduced.mul(perUnitPrice);
        // 2. Balance production = Target pcs - Pieces produced
        const balanceProduction = targetPcs.sub(piecesProduced);
        // 3. Prediction ratio = (Pieces produced / Target pcs) * 100
        let predictionRatio = new client_1.Prisma.Decimal(0);
        if (Number(targetPcs) > 0) {
            predictionRatio = piecesProduced.div(targetPcs).mul(100);
        }
        // Check product exists
        const product = await prisma_1.default.product.findUnique({
            where: { id: data.productId },
        });
        if (!product) {
            return res.status(404).json({
                success: false,
                error: 'उत्पाद नहीं मिला (Product not found)',
            });
        }
        // Determine raw material consumptions
        let cementUsedKg = Number(data.cementUsedKg) || 0;
        let hardenerUsedGram = Number(data.hardenerUsedGram) || 0;
        let aggregate20mm = Number(data.aggregate20mm) || 0;
        let aggregate10mm = Number(data.aggregate10mm) || 0;
        let crusherSand = Number(data.crusherSand) || 0;
        let glovesUsed = Number(data.glovesUsed) || 0;
        // Look up recipe
        const recipe = await findApplicableRecipe(data.productId, data.grade);
        const rawMaterialDeductions = [];
        // Fetch all raw materials for matching
        const allMaterials = await prisma_1.default.rawMaterial.findMany({
            where: { deletedAt: null },
        });
        const findMatId = (keywords) => {
            const found = allMaterials.find((m) => keywords.some((k) => m.name.toLowerCase().includes(k.toLowerCase())));
            return found ? found.id : null;
        };
        const cementId = findMatId(['cement']);
        const hardenerId = findMatId(['hardener']);
        const agg20Id = findMatId(['20mm']);
        const agg10Id = findMatId(['10mm']);
        const crusherSandId = findMatId(['crusher sand', 'crusher', 'm-sand']);
        const glovesId = findMatId(['hand gloves', 'gloves']);
        // Add to deduction list from explicit materials or recipe fallback
        if (data.materials && data.materials.length > 0) {
            for (const m of data.materials) {
                const qty = Number(m.quantity) || 0;
                if (qty > 0 && m.rawMaterialId) {
                    rawMaterialDeductions.push({
                        rawMaterialId: m.rawMaterialId,
                        quantity: qty,
                        unit: m.unit || 'KG',
                    });
                    // Map to legacy columns if names match
                    const mat = allMaterials.find((item) => item.id === m.rawMaterialId);
                    if (mat) {
                        const n = mat.name.toLowerCase();
                        if (n.includes('cement'))
                            cementUsedKg = qty;
                        else if (n.includes('hardener'))
                            hardenerUsedGram = qty;
                        else if (n.includes('20mm'))
                            aggregate20mm = qty;
                        else if (n.includes('10mm'))
                            aggregate10mm = qty;
                        else if (n.includes('crusher') || n.includes('sand'))
                            crusherSand = qty;
                        else if (n.includes('glove'))
                            glovesUsed = qty;
                    }
                }
            }
        }
        else {
            // If user provided values are 0 but recipe exists, compute ALL recipe items (cement, aggregate, color, chemical, etc.)
            const addedMatIds = new Set();
            if (recipe && recipe.items.length > 0) {
                const targetUnit = Number(recipe.targetUnit) || 1;
                const ratio = Number(piecesProduced) / targetUnit;
                for (const item of recipe.items) {
                    const recipeConsumption = Number(item.quantity) * ratio;
                    if (recipeConsumption <= 0 || !item.rawMaterialId)
                        continue;
                    const matName = item.rawMaterial.name.toLowerCase();
                    if (matName.includes('cement')) {
                        if (cementUsedKg === 0)
                            cementUsedKg = recipeConsumption;
                    }
                    else if (matName.includes('hardener')) {
                        if (hardenerUsedGram === 0)
                            hardenerUsedGram = recipeConsumption;
                    }
                    else if (matName.includes('20mm')) {
                        if (aggregate20mm === 0)
                            aggregate20mm = recipeConsumption;
                    }
                    else if (matName.includes('10mm')) {
                        if (aggregate10mm === 0)
                            aggregate10mm = recipeConsumption;
                    }
                    else if (matName.includes('crusher') || matName.includes('sand')) {
                        if (crusherSand === 0)
                            crusherSand = recipeConsumption;
                    }
                    else if (matName.includes('glove')) {
                        if (glovesUsed === 0)
                            glovesUsed = recipeConsumption;
                    }
                    if (!addedMatIds.has(item.rawMaterialId)) {
                        addedMatIds.add(item.rawMaterialId);
                        rawMaterialDeductions.push({
                            rawMaterialId: item.rawMaterialId,
                            quantity: recipeConsumption,
                            unit: item.unit || item.rawMaterial.unit || 'KG',
                        });
                    }
                }
            }
            // Also include any manually-entered legacy column quantities not already covered by recipe
            if (cementId && cementUsedKg > 0 && !addedMatIds.has(cementId)) {
                rawMaterialDeductions.push({ rawMaterialId: cementId, quantity: cementUsedKg, unit: 'KG' });
            }
            if (hardenerId && hardenerUsedGram > 0 && !addedMatIds.has(hardenerId)) {
                rawMaterialDeductions.push({ rawMaterialId: hardenerId, quantity: hardenerUsedGram, unit: 'GRAM' });
            }
            if (agg20Id && aggregate20mm > 0 && !addedMatIds.has(agg20Id)) {
                rawMaterialDeductions.push({ rawMaterialId: agg20Id, quantity: aggregate20mm, unit: 'KG' });
            }
            if (agg10Id && aggregate10mm > 0 && !addedMatIds.has(agg10Id)) {
                rawMaterialDeductions.push({ rawMaterialId: agg10Id, quantity: aggregate10mm, unit: 'KG' });
            }
            if (crusherSandId && crusherSand > 0 && !addedMatIds.has(crusherSandId)) {
                rawMaterialDeductions.push({ rawMaterialId: crusherSandId, quantity: crusherSand, unit: 'KG' });
            }
            if (glovesId && glovesUsed > 0 && !addedMatIds.has(glovesId)) {
                rawMaterialDeductions.push({ rawMaterialId: glovesId, quantity: glovesUsed, unit: 'NOS' });
            }
        }
        // Execute transaction: create record, create stock movements, update stocks, audit log
        const result = await prisma_1.default.$transaction(async (tx) => {
            // 1. Create DailyProduction record
            const production = await tx.dailyProduction.create({
                data: {
                    productionDate: data.productionDate ? new Date(data.productionDate) : new Date(),
                    productId: data.productId,
                    grade: data.grade,
                    piecesProduced,
                    subContractLabour: data.subContractLabour,
                    perUnitPrice,
                    labourAmount,
                    targetPcs,
                    balanceProduction,
                    predictionRatio,
                    cementUsedKg: new client_1.Prisma.Decimal(cementUsedKg),
                    hardenerUsedGram: new client_1.Prisma.Decimal(hardenerUsedGram),
                    aggregate20mm: new client_1.Prisma.Decimal(aggregate20mm),
                    aggregate10mm: new client_1.Prisma.Decimal(aggregate10mm),
                    crusherSand: new client_1.Prisma.Decimal(crusherSand),
                    glovesUsed: new client_1.Prisma.Decimal(glovesUsed),
                    createdBy: req.user?.name || 'Factory Manager',
                },
            });
            // 2. Finished Product Stock Movement (PRODUCTION_ADD)
            await tx.stockMovement.create({
                data: {
                    itemType: client_1.StockItemType.FINISHED_PRODUCT,
                    itemId: data.productId,
                    movementType: client_1.StockMovementType.PRODUCTION_ADD,
                    quantity: piecesProduced,
                    unit: product.unit || 'nos',
                    referenceType: 'DAILY_PRODUCTION',
                    referenceId: production.id,
                    notes: `उत्पादन जोड़ा गया: ${piecesProduced} नग (${data.grade})`,
                    createdBy: req.user?.name || 'Factory Manager',
                },
            });
            // 3. Raw Materials Stock Movements (PRODUCTION_CONSUMPTION)
            for (const rm of rawMaterialDeductions) {
                await tx.stockMovement.create({
                    data: {
                        itemType: client_1.StockItemType.RAW_MATERIAL,
                        itemId: rm.rawMaterialId,
                        movementType: client_1.StockMovementType.PRODUCTION_CONSUMPTION,
                        quantity: new client_1.Prisma.Decimal(-Math.abs(rm.quantity)),
                        unit: rm.unit,
                        referenceType: 'DAILY_PRODUCTION',
                        referenceId: production.id,
                        notes: `उत्पादन खपत (खुराक): ${rm.quantity} ${rm.unit}`,
                        createdBy: req.user?.name || 'Factory Manager',
                    },
                });
                // Sync raw material stock ledger
                await (0, material_entries_1.syncRawMaterialStock)(tx, rm.rawMaterialId);
            }
            // 4. Sync product stock ledger & authoritative product concrete grade
            const updatedProductStock = await syncProductStock(tx, data.productId);
            await (0, productGradeSync_1.syncProductGradeFromProduction)(tx, data.productId, data.grade);
            // 5. Audit Log
            await tx.auditLog.create({
                data: {
                    entityType: 'DAILY_PRODUCTION',
                    entityId: production.id,
                    action: client_1.AuditAction.CREATE,
                    userId: req.user?.id,
                    userPhone: req.user?.phone,
                    userRole: req.user?.role,
                    newValues: {
                        productId: data.productId,
                        productName: product.name,
                        piecesProduced: Number(piecesProduced),
                        labourAmount: Number(labourAmount),
                        cementUsedKg,
                        hardenerUsedGram,
                    },
                },
            });
            return { production, updatedProductStock };
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.status(201).json({
            success: true,
            message: 'दैनिक उत्पादन सफलतापूर्वक दर्ज हुआ (Daily production recorded successfully)',
            data: result.production,
            productStock: result.updatedProductStock,
        });
    }
    catch (error) {
        console.error('Error creating daily production:', error);
        return res.status(500).json({
            success: false,
            error: 'उत्पादन दर्ज करने में त्रुटि (Failed to record daily production)',
            details: error.message,
        });
    }
});
// DELETE /api/daily-production/:id - Soft delete daily production and reverse stock
// PUT /api/daily-production/:id - Update production record
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageProduction'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const existing = await prisma_1.default.dailyProduction.findUnique({
            where: { id },
        });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({
                success: false,
                error: 'उत्पादन रिकॉर्ड नहीं मिला (Production record not found)',
            });
        }
        const pieces = b.piecesProduced !== undefined ? Number(b.piecesProduced) : Number(existing.piecesProduced);
        const rate = b.perUnitPrice !== undefined ? Number(b.perUnitPrice) : (b.labourRatePerUnit !== undefined ? Number(b.labourRatePerUnit) : Number(existing.perUnitPrice));
        const totalLabour = pieces * rate;
        const updated = await prisma_1.default.$transaction(async (tx) => {
            const prod = await tx.dailyProduction.update({
                where: { id },
                data: {
                    ...(b.productionDate ? { productionDate: new Date(b.productionDate) } : {}),
                    ...(b.productId ? { productId: b.productId } : {}),
                    ...(b.grade ? { grade: b.grade } : {}),
                    ...(b.piecesProduced !== undefined ? { piecesProduced: new client_1.Prisma.Decimal(pieces) } : {}),
                    ...(b.subContractLabour !== undefined ? { subContractLabour: b.subContractLabour } : {}),
                    perUnitPrice: new client_1.Prisma.Decimal(rate),
                    labourAmount: new client_1.Prisma.Decimal(totalLabour),
                    ...(b.targetPcs !== undefined ? { targetPcs: new client_1.Prisma.Decimal(b.targetPcs) } : {}),
                    ...(b.cementUsedKg !== undefined ? { cementUsedKg: new client_1.Prisma.Decimal(b.cementUsedKg) } : {}),
                    ...(b.hardenerUsedGram !== undefined ? { hardenerUsedGram: new client_1.Prisma.Decimal(b.hardenerUsedGram) } : {}),
                    ...(b.aggregate20mm !== undefined ? { aggregate20mm: new client_1.Prisma.Decimal(b.aggregate20mm) } : {}),
                    ...(b.aggregate10mm !== undefined ? { aggregate10mm: new client_1.Prisma.Decimal(b.aggregate10mm) } : {}),
                    ...(b.crusherSand !== undefined ? { crusherSand: new client_1.Prisma.Decimal(b.crusherSand) } : {}),
                    ...(b.glovesUsed !== undefined ? { glovesUsed: new client_1.Prisma.Decimal(b.glovesUsed) } : {}),
                },
                include: { product: true },
            });
            // If pieces or product changed, update product StockMovement
            const targetProductId = b.productId || existing.productId;
            if (b.piecesProduced !== undefined || b.productId !== undefined) {
                await tx.stockMovement.updateMany({
                    where: {
                        referenceType: 'DAILY_PRODUCTION',
                        referenceId: id,
                        itemType: client_1.StockItemType.FINISHED_PRODUCT,
                        deletedAt: null,
                    },
                    data: {
                        itemId: targetProductId,
                        quantity: new client_1.Prisma.Decimal(pieces),
                    },
                });
                await syncProductStock(tx, existing.productId);
                if (targetProductId !== existing.productId) {
                    await syncProductStock(tx, targetProductId);
                }
            }
            // If dynamic materials array provided, update raw material stock movements
            if (Array.isArray(b.materials)) {
                const oldMovements = await tx.stockMovement.findMany({
                    where: {
                        referenceType: 'DAILY_PRODUCTION',
                        referenceId: id,
                        itemType: client_1.StockItemType.RAW_MATERIAL,
                        deletedAt: null,
                    },
                });
                await tx.stockMovement.deleteMany({
                    where: {
                        referenceType: 'DAILY_PRODUCTION',
                        referenceId: id,
                        itemType: client_1.StockItemType.RAW_MATERIAL,
                    },
                });
                for (const m of b.materials) {
                    const qty = Number(m.quantity) || 0;
                    if (qty > 0 && m.rawMaterialId) {
                        await tx.stockMovement.create({
                            data: {
                                itemType: client_1.StockItemType.RAW_MATERIAL,
                                itemId: m.rawMaterialId,
                                movementType: client_1.StockMovementType.PRODUCTION_CONSUMPTION,
                                quantity: new client_1.Prisma.Decimal(-Math.abs(qty)),
                                unit: m.unit || 'KG',
                                referenceType: 'DAILY_PRODUCTION',
                                referenceId: id,
                                notes: `उत्पादन खपत (संशोधित): ${qty} ${m.unit || 'KG'}`,
                                createdBy: req.user?.name || 'Factory Manager',
                            },
                        });
                    }
                }
                const affectedMatIds = new Set([
                    ...oldMovements.map((m) => m.itemId),
                    ...b.materials.map((m) => m.rawMaterialId).filter(Boolean),
                ]);
                for (const matId of affectedMatIds) {
                    await (0, material_entries_1.syncRawMaterialStock)(tx, matId);
                }
            }
            else if (b.piecesProduced !== undefined &&
                Number(existing.piecesProduced) > 0 &&
                pieces !== Number(existing.piecesProduced)) {
                // Proportionally scale existing raw material consumption movements when pieces change without explicit materials array
                const scaleRatio = pieces / Number(existing.piecesProduced);
                const oldMovements = await tx.stockMovement.findMany({
                    where: {
                        referenceType: 'DAILY_PRODUCTION',
                        referenceId: id,
                        itemType: client_1.StockItemType.RAW_MATERIAL,
                        deletedAt: null,
                    },
                });
                for (const mov of oldMovements) {
                    const newQty = Number(mov.quantity) * scaleRatio;
                    await tx.stockMovement.update({
                        where: { id: mov.id },
                        data: { quantity: new client_1.Prisma.Decimal(Number(newQty.toFixed(4))) },
                    });
                    await (0, material_entries_1.syncRawMaterialStock)(tx, mov.itemId);
                }
            }
            const syncedGrade = String(b.grade || prod.grade || existing.grade);
            await (0, productGradeSync_1.syncProductGradeFromProduction)(tx, targetProductId, syncedGrade);
            return prod;
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.json({
            success: true,
            data: updated,
            message: 'उत्पादन रिकॉर्ड सफलतापूर्वक संशोधित किया गया',
        });
    }
    catch (error) {
        console.error('Error updating daily production:', error);
        return res.status(500).json({
            success: false,
            error: 'उत्पादन अपडेट करने में त्रुटि',
            details: error.message,
        });
    }
});
router.delete('/contractor-name', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageProduction'), async (req, res) => {
    try {
        const name = String(req.query.name || req.body?.name || '').trim();
        if (!name) {
            return res.status(400).json({ success: false, message: 'Contractor name is required.' });
        }
        const result = await prisma_1.default.dailyProduction.updateMany({
            where: { subContractLabour: name },
            data: { subContractLabour: null },
        });
        return res.json({
            success: true,
            message: 'Contractor name removed from production records.',
            updatedCount: result.count,
        });
    }
    catch (error) {
        console.error('Error removing contractor name from production:', error);
        return res.status(500).json({ success: false, message: 'Failed to remove contractor name.' });
    }
});
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageProduction'), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.dailyProduction.findUnique({
            where: { id },
        });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({
                success: false,
                error: 'उत्पादन रिकॉर्ड नहीं मिला (Production record not found)',
            });
        }
        await prisma_1.default.$transaction(async (tx) => {
            // 1. Find and permanently delete all linked stock movements
            const linkedMovements = await tx.stockMovement.findMany({
                where: {
                    referenceType: 'DAILY_PRODUCTION',
                    referenceId: id,
                    deletedAt: null,
                },
            });
            await tx.stockMovement.deleteMany({
                where: {
                    referenceType: 'DAILY_PRODUCTION',
                    referenceId: id,
                },
            });
            // 2. Permanently delete production record
            await tx.dailyProduction.delete({
                where: { id },
            });
            // 3. Re-sync product stock & latest active production grade
            await syncProductStock(tx, existing.productId);
            const latestRemainingProd = await tx.dailyProduction.findFirst({
                where: { productId: existing.productId, deletedAt: null },
                orderBy: [{ productionDate: 'desc' }, { createdAt: 'desc' }],
                select: { grade: true },
            });
            if (latestRemainingProd?.grade) {
                await (0, productGradeSync_1.syncProductGradeFromProduction)(tx, existing.productId, latestRemainingProd.grade);
            }
            // 4. Re-sync raw materials stock
            for (const mov of linkedMovements) {
                if (mov.itemType === client_1.StockItemType.RAW_MATERIAL) {
                    await (0, material_entries_1.syncRawMaterialStock)(tx, mov.itemId);
                }
            }
            // 5. Audit log
            await tx.auditLog.create({
                data: {
                    entityType: 'DAILY_PRODUCTION',
                    entityId: id,
                    action: client_1.AuditAction.DELETE,
                    userId: req.user?.id,
                    userPhone: req.user?.phone,
                    userRole: req.user?.role,
                    previousValues: existing,
                },
            });
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.json({
            success: true,
            message: 'उत्पादन रिकॉर्ड हटा दिया गया और स्टॉक रीसेट हुआ (Production record deleted and stock reversed)',
        });
    }
    catch (error) {
        console.error('Error deleting daily production:', error);
        return res.status(500).json({
            success: false,
            error: 'उत्पादन हटाने में त्रुटि (Failed to delete daily production)',
            details: error.message,
        });
    }
});
exports.default = router;
