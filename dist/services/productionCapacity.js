"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.calculateProductionCapacity = calculateProductionCapacity;
const prisma_1 = __importDefault(require("../prisma"));
const productGradeSync_1 = require("../utils/productGradeSync");
function normalizeName(str) {
    return (str || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .replace(/mm/g, 'm')
        .replace(/pavor/g, 'paver')
        .replace(/pavar/g, 'paver');
}
/**
 * Universal Production Capacity Calculation Engine
 * Reused by the Capacity Screen, Owner Dashboard, and API Endpoints
 */
async function calculateProductionCapacity(productId, targetPieces = 0, overrideGrade) {
    const product = await prisma_1.default.product.findUnique({
        where: { id: productId },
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
        throw new Error('Product not found');
    }
    const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)([product.id]);
    const authoritativeProductGrade = gradeMap.get(product.id) || product.grade;
    // Find linked recipe or fallback by product name or grade
    let recipe = product.recipes[0];
    if (!recipe) {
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
        const normProd = normalizeName(product.name);
        recipe =
            allRecipes.find((r) => {
                if (r.productId === product.id)
                    return true;
                const normRec = normalizeName(r.name);
                return ((normProd && normRec && (normRec.includes(normProd) || normProd.includes(normRec))) ||
                    (normProd.includes('ishape60') && normRec.includes('ishape60')) ||
                    (normProd.includes('ishape80') && normRec.includes('ishape80')));
            });
        if (!recipe) {
            const gradeToUse = (overrideGrade || authoritativeProductGrade);
            recipe = (await prisma_1.default.recipe.findFirst({
                where: { grade: gradeToUse, deletedAt: null },
                include: {
                    items: {
                        include: {
                            rawMaterial: true,
                        },
                    },
                },
            }));
        }
    }
    const effectiveGrade = overrideGrade || authoritativeProductGrade || recipe?.grade || 'M30';
    if (!recipe || !recipe.items || recipe.items.length === 0) {
        return {
            productId: product.id,
            productName: product.name,
            productCode: product.code,
            grade: effectiveGrade,
            targetPieces,
            possiblePieces: 0,
            limitingMaterial: null,
            hasRecipe: false,
            materials: [],
            shortageList: [],
            summaryText: 'No recipe formula configured for this product/grade.',
            targetSummaryText: 'Configure recipe in Recipe Master to forecast capacity.',
        };
    }
    const targetUnit = Number(recipe.targetUnit) || 1;
    const wastagePct = recipe.wastagePct !== undefined ? Number(recipe.wastagePct) : 3.0;
    let minPossible = Infinity;
    let limitingMat = null;
    const materials = [];
    for (const item of recipe.items) {
        const rm = item.rawMaterial;
        if (!rm || rm.deletedAt)
            continue;
        const currentStock = Math.max(0, Number(rm.currentStock || 0));
        // Normalize per piece consumption based on recipe targetUnit (batch size)
        const baseRecipeQty = Number(item.quantity || 0) / targetUnit;
        // Effective qty per piece = Recipe qty x (1 + wastage% / 100)
        const effectiveQtyPerPiece = baseRecipeQty * (1 + wastagePct / 100);
        if (effectiveQtyPerPiece <= 0)
            continue;
        // Possible pieces per material = Current stock / Effective qty per piece
        const piecesPossible = Math.floor(currentStock / effectiveQtyPerPiece);
        if (piecesPossible < minPossible ||
            (piecesPossible === minPossible &&
                limitingMat &&
                effectiveQtyPerPiece >
                    (materials.find((m) => m.materialId === limitingMat.id)?.effectiveQtyPerPiece || 0))) {
            minPossible = piecesPossible;
            limitingMat = {
                id: rm.id,
                name: rm.name,
                nameHindi: rm.nameHindi,
            };
        }
        // Required material for target pieces = Target pieces x Effective qty per piece
        const neededForTarget = Number((targetPieces * effectiveQtyPerPiece).toFixed(2));
        // Shortage = max(0, Required - Current stock)
        const shortage = Math.max(0, Number((neededForTarget - currentStock).toFixed(2)));
        materials.push({
            materialId: rm.id,
            materialName: rm.name,
            materialNameHindi: rm.nameHindi,
            unit: rm.unit,
            currentStock,
            recipeQty: baseRecipeQty,
            wastagePct,
            effectiveQtyPerPiece: Number(effectiveQtyPerPiece.toFixed(4)),
            piecesPossible,
            neededForTarget,
            shortage,
            status: shortage > 0 ? 'SHORT' : 'OK',
            isLimiting: false,
        });
    }
    const possiblePieces = minPossible === Infinity ? 0 : minPossible;
    // Mark limiting material in materials list
    if (limitingMat) {
        materials.forEach((m) => {
            if (m.materialId === limitingMat.id) {
                m.isLimiting = true;
            }
        });
    }
    const shortageList = materials
        .filter((m) => m.shortage > 0)
        .map((m) => ({
        materialName: m.materialName,
        shortageQty: m.shortage,
        unit: m.unit,
    }));
    const summaryText = limitingMat
        ? `With current stock you can make ${possiblePieces.toLocaleString('en-IN')} pieces. Limiting material: ${limitingMat.name}.`
        : `No raw material constraints identified.`;
    const targetSummaryText = shortageList.length > 0
        ? `For ${targetPieces.toLocaleString('en-IN')} pieces arrange: ${shortageList
            .map((s) => `${s.materialName} (${s.shortageQty.toLocaleString('en-IN')} ${s.unit})`)
            .join(', ')}.`
        : targetPieces > 0
            ? `Current raw material stock is sufficient to produce all ${targetPieces.toLocaleString('en-IN')} pieces.`
            : `Enter a target piece quantity above to compute material shortage.`;
    return {
        productId: product.id,
        productName: product.name,
        productCode: product.code,
        grade: effectiveGrade,
        targetPieces,
        possiblePieces,
        limitingMaterial: limitingMat,
        hasRecipe: true,
        recipeName: recipe.name,
        materials,
        shortageList,
        summaryText,
        targetSummaryText,
    };
}
