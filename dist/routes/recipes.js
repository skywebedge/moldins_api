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
const router = express_1.default.Router();
const recipeItemSchema = zod_1.z.object({
    rawMaterialId: zod_1.z.string().min(1, 'Raw material chunna zaroori hai'),
    quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]),
    unit: zod_1.z.string().default('kg'),
});
const recipeSchema = zod_1.z.object({
    name: zod_1.z.string().min(2, 'Recipe ka naam kam se kam 2 akshar ka ho'),
    grade: zod_1.z.string().min(1, 'Grade chunein'),
    productId: zod_1.z.string().optional().nullable(),
    targetUnit: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(1),
    description: zod_1.z.string().optional().nullable(),
    isLocked: zod_1.z.boolean().default(true),
    items: zod_1.z.array(recipeItemSchema).min(1, 'Recipe me kam se kam ek raw material hona chahiye'),
});
// GET /api/recipes - List all recipes with items (All factory users can view)
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (_req, res) => {
    try {
        const recipes = await prisma_1.default.recipe.findMany({
            where: { deletedAt: null },
            orderBy: { grade: 'asc' },
            include: {
                product: {
                    select: { id: true, name: true, size: true, type: true },
                },
                items: {
                    include: {
                        rawMaterial: {
                            select: { id: true, name: true, nameHindi: true, unit: true, currentStock: true },
                        },
                    },
                },
            },
        });
        return res.json({
            success: true,
            data: recipes,
            total: recipes.length,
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
        return res.json({ success: true, data: recipe });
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
        const { name, grade, productId, targetUnit, description, isLocked, items } = parsed.data;
        const recipe = await prisma_1.default.$transaction(async (tx) => {
            const createdRecipe = await tx.recipe.create({
                data: {
                    name,
                    grade: grade,
                    productId: productId || null,
                    targetUnit: new client_1.Prisma.Decimal(targetUnit || 1),
                    description: description || null,
                    isLocked: isLocked !== undefined ? isLocked : true,
                    createdBy: req.user?.id,
                },
            });
            // Insert recipe items
            for (const item of items) {
                await tx.recipeItem.create({
                    data: {
                        recipeId: createdRecipe.id,
                        rawMaterialId: item.rawMaterialId,
                        quantity: new client_1.Prisma.Decimal(item.quantity),
                        unit: item.unit || 'kg',
                    },
                });
            }
            return tx.recipe.findUnique({
                where: { id: createdRecipe.id },
                include: {
                    items: { include: { rawMaterial: true } },
                    product: true,
                },
            });
        });
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'RECIPE',
                entityId: recipe.id,
                action: client_1.AuditAction.CREATE,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                newValues: recipe,
                reason: `Nayi recipe banayi (Owner Locked): ${recipe.name}`,
            },
        });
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
        const { name, grade, productId, targetUnit, description, isLocked, items } = parsed.data;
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
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'RECIPE',
                entityId: updated.id,
                action: client_1.AuditAction.UPDATE,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                previousValues: existing,
                newValues: updated,
                reason: `Recipe update ki gayi (Owner Locked): ${updated.name}`,
            },
        });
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
// DELETE /api/recipes/:id - Soft delete recipe (🔒 STRICTLY OWNER ONLY)
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER]), async (req, res) => {
    try {
        const existing = await prisma_1.default.recipe.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Recipe nahi mili' });
        }
        await prisma_1.default.recipe.update({
            where: { id: req.params.id },
            data: { deletedAt: new Date() },
        });
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'RECIPE',
                entityId: existing.id,
                action: client_1.AuditAction.SOFT_DELETE,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                previousValues: existing,
                reason: `Recipe hatayi gayi (Owner Locked): ${existing.name}`,
            },
        });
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
