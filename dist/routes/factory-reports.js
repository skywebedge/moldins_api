"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const productGradeSync_1 = require("../utils/productGradeSync");
const router = express_1.default.Router();
// GET /api/factory-reports/all - Aggregated factory reports data
router.get('/all', auth_1.requireAuth, (0, auth_1.requirePermission)('canViewReports'), async (_req, res) => {
    try {
        // Execute in 3 controlled batches to prevent connection pool starvation (max 3 connections at once)
        const [products, rawMaterials, parties] = await Promise.all([
            prisma_1.default.product.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    code: true,
                    grade: true,
                    currentStock: true,
                    minStock: true,
                    unit: true,
                    sellingPrice: true,
                },
                orderBy: { name: 'asc' },
                take: 1000,
            }),
            prisma_1.default.rawMaterial.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    nameHindi: true,
                    category: true,
                    currentStock: true,
                    minStock: true,
                    unit: true,
                    avgPurchaseRate: true,
                },
                orderBy: { name: 'asc' },
                take: 1000,
            }),
            prisma_1.default.party.findMany({
                where: { deletedAt: null },
                select: { id: true, name: true, type: true, phone: true },
                orderBy: { name: 'asc' },
                take: 1000,
            }),
        ]);
        const [productions, breakages, electricity] = await Promise.all([
            prisma_1.default.dailyProduction.findMany({
                where: { deletedAt: null },
                include: {
                    product: {
                        select: { id: true, name: true, code: true, grade: true },
                    },
                },
                orderBy: { productionDate: 'desc' },
                take: 5000,
            }),
            prisma_1.default.mouldBreakage.findMany({
                where: { deletedAt: null },
                orderBy: { breakageDate: 'desc' },
                take: 5000,
            }),
            prisma_1.default.electricityReading.findMany({
                where: { deletedAt: null },
                orderBy: { readingDate: 'desc' },
                take: 5000,
            }),
        ]);
        const [subContracts, challans] = await Promise.all([
            prisma_1.default.subContractorLedger.findMany({
                where: { deletedAt: null },
                include: {
                    subContractor: {
                        select: { id: true, name: true },
                    },
                },
                orderBy: { date: 'desc' },
                take: 5000,
            }),
            prisma_1.default.deliveryChallan.findMany({
                where: { deletedAt: null },
                include: {
                    party: {
                        select: { id: true, name: true },
                    },
                    items: {
                        include: {
                            product: {
                                select: { id: true, name: true, code: true, grade: true },
                            },
                        },
                    },
                    vehicles: true,
                },
                orderBy: { date: 'desc' },
                take: 5000,
            }),
        ]);
        const allProductIds = [
            ...products.map((p) => p.id),
            ...productions.map((p) => p.productId),
            ...challans.flatMap((c) => c.items.map((it) => it.productId)),
        ];
        const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)(allProductIds);
        const prodIds = productions.map((p) => p.id);
        const rawMovements = prodIds.length
            ? await prisma_1.default.stockMovement.findMany({
                where: {
                    itemType: client_1.StockItemType.RAW_MATERIAL,
                    referenceType: 'DAILY_PRODUCTION',
                    referenceId: { in: prodIds },
                    deletedAt: null,
                },
                select: {
                    itemId: true,
                    quantity: true,
                    unit: true,
                    referenceId: true,
                },
            })
            : [];
        const rmMap = new Map(rawMaterials.map((r) => [r.id, r]));
        const prodMaterialsMap = new Map();
        for (const mov of rawMovements) {
            if (!mov.referenceId)
                continue;
            const rm = rmMap.get(mov.itemId);
            const arr = prodMaterialsMap.get(mov.referenceId) || [];
            arr.push({
                rawMaterialId: mov.itemId,
                rawMaterialName: rm?.name || 'Raw Material',
                rawMaterialNameHindi: rm?.nameHindi || null,
                quantity: Math.abs(Number(mov.quantity) || 0),
                unit: mov.unit || rm?.unit || 'KG',
            });
            prodMaterialsMap.set(mov.referenceId, arr);
        }
        const syncedProducts = products.map((p) => ({
            ...p,
            grade: gradeMap.get(p.id) || p.grade,
        }));
        const syncedProductions = productions.map((p) => ({
            ...p,
            materials: prodMaterialsMap.get(p.id) || [],
            product: p.product
                ? { ...p.product, grade: gradeMap.get(p.product.id) || p.product.grade }
                : p.product,
        }));
        const syncedChallans = challans.map((c) => ({
            ...c,
            items: c.items.map((it) => ({
                ...it,
                product: it.product
                    ? { ...it.product, grade: gradeMap.get(it.product.id) || it.product.grade }
                    : it.product,
            })),
        }));
        return res.status(200).json({
            success: true,
            data: {
                productions: syncedProductions,
                products: syncedProducts,
                rawMaterials,
                breakages,
                electricity,
                subContracts,
                challans: syncedChallans,
                parties,
            },
        });
    }
    catch (error) {
        console.error('Error fetching factory reports:', error);
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch factory reports',
            error: error.message,
        });
    }
});
exports.default = router;
