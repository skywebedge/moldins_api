"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.syncProductGradeFromProduction = syncProductGradeFromProduction;
exports.getLatestProductionGradeMap = getLatestProductionGradeMap;
exports.applyGradeMapToLineItems = applyGradeMapToLineItems;
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const VALID_CONCRETE_GRADES = new Set(Object.values(client_1.ConcreteGrade));
/**
 * Keeps Product.grade and any linked Recipe.grade in sync whenever
 * a DailyProduction record is created, updated, or deleted.
 */
async function syncProductGradeFromProduction(tx, productId, grade) {
    const cleanGrade = String(grade || '').trim();
    if (!productId || !cleanGrade)
        return;
    await tx.product.updateMany({
        where: { id: productId, deletedAt: null },
        data: { grade: cleanGrade },
    });
    if (VALID_CONCRETE_GRADES.has(cleanGrade)) {
        await tx.recipe.updateMany({
            where: { productId, deletedAt: null },
            data: { grade: cleanGrade },
        });
    }
}
/**
 * Fetches the latest active DailyProduction concrete grade for each product ID.
 * If a product has been produced, its production grade is authoritative everywhere.
 */
async function getLatestProductionGradeMap(productIds) {
    const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
    const gradeMap = new Map();
    if (uniqueIds.length === 0)
        return gradeMap;
    const latestProductions = await prisma_1.default.dailyProduction.findMany({
        where: {
            productId: { in: uniqueIds },
            deletedAt: null,
        },
        orderBy: [{ productionDate: 'desc' }, { createdAt: 'desc' }],
        select: { productId: true, grade: true },
    });
    for (const row of latestProductions) {
        if (row.productId && row.grade && !gradeMap.has(row.productId)) {
            gradeMap.set(row.productId, row.grade);
        }
    }
    return gradeMap;
}
/**
 * Applies authoritative production grades onto line items that include `{ productId, product }`.
 */
function applyGradeMapToLineItems(items, gradeMap) {
    return items.map((it) => {
        const pId = it.product?.id || it.productId;
        const syncedGrade = pId ? gradeMap.get(pId) : undefined;
        if (!it.product || !syncedGrade)
            return it;
        return {
            ...it,
            product: {
                ...it.product,
                grade: syncedGrade,
            },
        };
    });
}
