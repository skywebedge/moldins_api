"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
// GET /api/factory-reports/all - Aggregated factory reports data
router.get('/all', auth_1.requireAuth, (0, auth_1.requirePermission)('canViewReports'), async (_req, res) => {
    try {
        const [productions, products, rawMaterials, breakages, electricity, subContracts, challans, parties,] = await Promise.all([
            prisma_1.default.dailyProduction.findMany({
                where: { deletedAt: null },
                include: { product: true },
                orderBy: { productionDate: 'desc' },
                take: 50,
            }),
            prisma_1.default.product.findMany({
                where: { deletedAt: null },
                orderBy: { name: 'asc' },
            }),
            prisma_1.default.rawMaterial.findMany({
                where: { deletedAt: null },
                orderBy: { name: 'asc' },
            }),
            prisma_1.default.mouldBreakage.findMany({
                where: { deletedAt: null },
                orderBy: { breakageDate: 'desc' },
                take: 50,
            }),
            prisma_1.default.electricityReading.findMany({
                where: { deletedAt: null },
                orderBy: { readingDate: 'desc' },
                take: 50,
            }),
            prisma_1.default.subContractorLedger.findMany({
                where: { deletedAt: null },
                include: { subContractor: true },
                orderBy: { date: 'desc' },
                take: 50,
            }),
            prisma_1.default.deliveryChallan.findMany({
                where: { deletedAt: null },
                include: { party: true, items: { include: { product: true } }, vehicles: true },
                orderBy: { date: 'desc' },
                take: 50,
            }),
            prisma_1.default.party.findMany({
                where: { deletedAt: null },
                orderBy: { name: 'asc' },
            }),
        ]);
        return res.json({
            success: true,
            data: {
                productions,
                products,
                rawMaterials,
                breakages,
                electricity,
                subContracts,
                challans,
                parties,
            },
        });
    }
    catch (error) {
        console.error('Error fetching factory reports:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
