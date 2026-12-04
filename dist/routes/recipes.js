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
const pagination_1 = require("../utils/pagination");
const productGradeSync_1 = require("../utils/productGradeSync");
const factory_dashboard_1 = require("./factory-dashboard");
const production_capacity_1 = require("./production-capacity");
const deleteHelper_1 = require("../utils/deleteHelper");
const auditHelper_1 = require("../utils/auditHelper");
const router = express_1.default.Router();
const recipeItemSchema = zod_1.z.object({
    rawMaterialId: zod_1.z.string().min(1, 'Raw material chunna zaroori hai'),
    quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]),
    unit: zod_1.z.string().default('kg'),
});
const recipeSchema = zod_1.z.object({
    name: zod_1.z.string().min(2, 'Recipe name must be at least 2 characters'),
    grade: zod_1.z.string().min(1, 'Grade is required'),
    productId: zod_1.z.string().optional().nullable(),
    targetUnit: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(1),
    description: zod_1.z.string().optional().nullable(),
    isLocked: zod_1.z.boolean().default(true),
    variants: zod_1.z.any().optional().nullable(),
    items: zod_1.z.array(recipeItemSchema).min(1, 'Recipe must have at least one raw material'),
});
// GET /api/recipes - List paginated recipes with items
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(search
                ? {
                    OR: [
                        { name: { contains: search } },
                        { description: { contains: search } },
                        { product: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [recipes, total] = await Promise.all([
            prisma_1.default.recipe.findMany({
                where,
                orderBy: { grade: 'asc' },
                skip,
                take: limit,
                include: {
                    product: {
                        select: { id: true, name: true, size: true, type: true, grade: true },
                    },
                    items: {
                        include: {
                            rawMaterial: {
                                select: { id: true, name: true, nameHindi: true, unit: true, currentStock: true },
                            },
                        },
                    },
                },
            }),
            prisma_1.default.recipe.count({ where }),
        ]);
        const linkedProdIds = recipes.map((r) => r.productId).filter((id) => Boolean(id));
        const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)(linkedProdIds);
        const syncedRecipes = recipes.map((r) => {
            const prodGrade = r.productId ? gradeMap.get(r.productId) || r.product?.grade : undefined;
            return {
                ...r,
                grade: (prodGrade || r.grade),
                product: r.product
                    ? { ...r.product, grade: prodGrade || r.product.grade }
                    : r.product,
            };
        });
        return res.json({
            success: true,
            data: syncedRecipes,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching recipes:', error);
        return res.status(500).json({ success: false, message: 'Recipes load nahi ho payi' });
    }
});
// GET /api/recipes/:id - Single recipe
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const recipe = await prisma_1.default.recipe.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: {
                product: true,
                items: {
                    include: {
                        rawMaterial: true,
                    },
                },
            },
        });
        if (!recipe) {
            return res.status(404).json({ success: false, message: 'Recipe nahi mili' });
        }
        let syncedRecipe = recipe;
        if (recipe.productId) {
            const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)([recipe.productId]);
            const prodGrade = gradeMap.get(recipe.productId) || recipe.product?.grade;
            if (prodGrade) {
                syncedRecipe = {
                    ...recipe,
                    grade: prodGrade,
                    product: recipe.product ? { ...recipe.product, grade: prodGrade } : recipe.product,
                };
            }
        }
        return res.json({ success: true, data: syncedRecipe });
    }
    catch (error) {
        console.error('Error fetching recipe:', error);
        return res.status(500).json({ success: false, message: 'Recipe load nahi ho payi' });
    }
});
// POST /api/recipes - Create recipe (🔒 STRICTLY OWNER ONLY)
router.post('/', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER]), // Locked: Only Owner can create/edit recipe
async (req, res) => {
    try {
        const parsed = recipeSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Data sahi nahi hai',
                errors: parsed.error.errors,
            });
        }
        const { name, grade, productId, targetUnit, description, isLocked, variants, items } = parsed.data;
        // Check if an active recipe already exists for this product or name to avoid duplicate files/records
        const existingRecipe = await prisma_1.default.recipe.findFirst({
            where: {
                deletedAt: null,
                OR: [
                    ...(productId ? [{ productId, grade: grade }] : []),
                    { name: { equals: name.trim() } },
                ],
            },
        });
        const recipe = await prisma_1.default.$transaction(async (tx) => {
            let recipeRecordId;
            if (existingRecipe) {
                // Manage inside single record instead of creating duplicate
                await tx.recipe.update({
                    where: { id: existingRecipe.id },
                    data: {
                        name,
                        grade: grade,
                        productId: productId || null,
                        targetUnit: new client_1.Prisma.Decimal(targetUnit || 1),
                        description: description || null,
                        isLocked: isLocked !== undefined ? isLocked : true,
                        variants: variants ? variants : undefined,
                    },
                });
                recipeRecordId = existingRecipe.id;
                // Clear existing items to replace with updated formulation
                await tx.recipeItem.deleteMany({
                    where: { recipeId: recipeRecordId },
                });
            }
            else {
                const createdRecipe = await tx.recipe.create({
                    data: {
                        name,
                        grade: grade,
                        productId: productId || null,
                        targetUnit: new client_1.Prisma.Decimal(targetUnit || 1),
                        description: description || null,
                        isLocked: isLocked !== undefined ? isLocked : true,
                        variants: variants ? variants : undefined,
                        createdBy: req.user?.id,
                    },
                });
                recipeRecordId = createdRecipe.id;
            }
            // Insert recipe items
            for (const item of items) {
                await tx.recipeItem.create({
                    data: {
                        recipeId: recipeRecordId,
                        rawMaterialId: item.rawMaterialId,
                        quantity: new client_1.Prisma.Decimal(item.quantity),
                        unit: item.unit || 'kg',
                    },
                });
            }
            return tx.recipe.findUnique({
                where: { id: recipeRecordId },
                include: {
                    items: { include: { rawMaterial: true } },
                    product: true,
                },
            });
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'RECIPE',
            entityId: recipe.id,
            action: client_1.AuditAction.CREATE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            newValues: recipe,
            reason: `Nayi recipe banayi (Owner Locked): ${recipe.name}`,
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.status(201).json({
            success: true,
            data: recipe,
            message: 'Recipe safaltapoorvak ban gayi (Recipe created successfully)',
        });
    }
    catch (error) {
        console.error('Error creating recipe:', error);
        return res.status(500).json({ success: false, message: 'Recipe save nahi ho payi: ' + error.message });
    }
});
// PUT /api/recipes/:id - Update recipe (🔒 STRICTLY OWNER ONLY)
router.put('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER]), // Locked: Only Owner can create/edit recipe
async (req, res) => {
    try {
        const existing = await prisma_1.default.recipe.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: { items: true },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Recipe nahi mili' });
        }
        const parsed = recipeSchema.partial().safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Data sahi nahi hai',
                errors: parsed.error.errors,
            });
        }
        const { name, grade, productId, targetUnit, description, isLocked, variants, items } = parsed.data;
        const updated = await prisma_1.default.$transaction(async (tx) => {
            // Update recipe details
            await tx.recipe.update({
                where: { id: req.params.id },
                data: {
                    ...(name !== undefined ? { name } : {}),
                    ...(grade !== undefined ? { grade: grade } : {}),
                    ...(productId !== undefined ? { productId: productId || null } : {}),
                    ...(targetUnit !== undefined ? { targetUnit: new client_1.Prisma.Decimal(targetUnit) } : {}),
                    ...(description !== undefined ? { description: description || null } : {}),
                    ...(isLocked !== undefined ? { isLocked } : {}),
                    ...(variants !== undefined ? { variants } : {}),
                },
            });
            // If items are provided, replace them
            if (items && items.length > 0) {
                await tx.recipeItem.deleteMany({
                    where: { recipeId: req.params.id },
                });
                for (const item of items) {
                    await tx.recipeItem.create({
                        data: {
                            recipeId: req.params.id,
                            rawMaterialId: item.rawMaterialId,
                            quantity: new client_1.Prisma.Decimal(item.quantity),
                            unit: item.unit || 'kg',
                        },
                    });
                }
            }
            return tx.recipe.findUnique({
                where: { id: req.params.id },
                include: {
                    items: { include: { rawMaterial: true } },
                    product: true,
                },
            });
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'RECIPE',
            entityId: updated.id,
            action: client_1.AuditAction.UPDATE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
            newValues: updated,
            reason: `Recipe update ki gayi (Owner Locked): ${updated.name}`,
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.json({
            success: true,
            data: updated,
            message: 'Recipe update ho gayi (Recipe updated successfully)',
        });
    }
    catch (error) {
        console.error('Error updating recipe:', error);
        return res.status(500).json({ success: false, message: 'Recipe update nahi ho payi: ' + error.message });
    }
});
// DELETE /api/recipes/:id - Permanently delete recipe (🔒 STRICTLY OWNER ONLY)
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER]), async (req, res) => {
    try {
        const existing = await prisma_1.default.recipe.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Recipe nahi mili' });
        }
        let action = client_1.AuditAction.DELETE;
        try {
            await prisma_1.default.recipe.delete({
                where: { id: req.params.id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            action = client_1.AuditAction.SOFT_DELETE;
            await prisma_1.default.recipe.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() },
            });
        }
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'RECIPE',
            entityId: existing.id,
            action,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
            reason: `Recipe hatayi gayi (Owner Locked): ${existing.name}`,
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.json({
            success: true,
            message: 'Recipe hata di gayi (Recipe deleted successfully)',
        });
    }
    catch (error) {
        console.error('Error deleting recipe:', error);
        return res.status(500).json({ success: false, message: 'Recipe hatayi nahi ja saki' });
    }
});
exports.default = router;
