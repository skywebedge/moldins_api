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
const deleteHelper_1 = require("../utils/deleteHelper");
const auditHelper_1 = require("../utils/auditHelper");
const openingStockHelper_1 = require("../utils/openingStockHelper");
const nameCheck_1 = require("../utils/nameCheck");
const factory_dashboard_1 = require("./factory-dashboard");
const production_capacity_1 = require("./production-capacity");
const router = express_1.default.Router();
router.use((req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        res.on('finish', () => {
            if (res.statusCode < 400) {
                (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
                (0, production_capacity_1.invalidateCapacityKpisCache)();
            }
        });
    }
    next();
});
const rawMaterialSchema = zod_1.z.object({
    name: zod_1.z.string().min(2, 'Material ka naam kam se kam 2 akshar ka hona chahiye'),
    nameHindi: zod_1.z.string().optional().nullable(),
    categoryId: zod_1.z.string().min(1, 'Category chunna zaroori hai'),
    unit: zod_1.z.nativeEnum(client_1.MaterialUnit, {
        errorMap: () => ({ message: 'मान्य Unit chunein (KG, CFT, NOS, GRAM, TONNE, LITRE)' }),
    }),
    minStock: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    openingStock: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    avgPurchaseRate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    imageUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/raw-materials/categories - List all categories
router.get('/categories', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (_req, res) => {
    try {
        const categories = await prisma_1.default.materialCategory.findMany({
            where: { deletedAt: null },
            orderBy: { name: 'asc' },
            include: {
                _count: {
                    select: { rawMaterials: { where: { deletedAt: null } } },
                },
            },
        });
        return res.json({ success: true, data: categories });
    }
    catch (error) {
        console.error('Error fetching categories:', error);
        return res.status(500).json({ success: false, message: 'Failed to load material categories.' });
    }
});
// POST /api/raw-materials/categories - Add new category
router.post('/categories', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER, client_1.UserRole.STORE_KEEPER]), async (req, res) => {
    try {
        const { name } = req.body;
        if (!name || typeof name !== 'string' || name.trim().length < 2) {
            return res.status(400).json({ success: false, message: 'Category name must be at least 2 characters long.' });
        }
        const cleanName = name.trim();
        const existing = await prisma_1.default.materialCategory.findFirst({
            where: { name: cleanName },
        });
        if (existing && !existing.deletedAt) {
            return res.status(409).json({ success: false, message: 'A category with this name already exists.' });
        }
        const includeCounts = {
            _count: {
                select: { rawMaterials: { where: { deletedAt: null } } },
            },
        };
        const category = existing
            ? await prisma_1.default.materialCategory.update({
                where: { id: existing.id },
                data: {
                    name: cleanName,
                    nameHindi: null,
                    deletedAt: null,
                    createdBy: req.user?.id,
                },
                include: includeCounts,
            })
            : await prisma_1.default.materialCategory.create({
                data: {
                    name: cleanName,
                    nameHindi: null,
                    createdBy: req.user?.id,
                },
                include: includeCounts,
            });
        return res.status(201).json({
            success: true,
            data: category,
            message: 'Category created successfully.',
        });
    }
    catch (error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            return res.status(409).json({ success: false, message: 'A category with this name already exists.' });
        }
        console.error('Error creating category:', error);
        return res.status(500).json({ success: false, message: 'Failed to save material category.' });
    }
});
// PUT /api/raw-materials/categories/:id - Update category
router.put('/categories/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER, client_1.UserRole.STORE_KEEPER]), async (req, res) => {
    try {
        const { id } = req.params;
        const { name } = req.body;
        if (!name || typeof name !== 'string' || name.trim().length < 2) {
            return res.status(400).json({ success: false, message: 'Category name must be at least 2 characters long.' });
        }
        const cleanName = name.trim();
        const existing = await prisma_1.default.materialCategory.findUnique({
            where: { id },
        });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({ success: false, message: 'Category not found.' });
        }
        const duplicate = await prisma_1.default.materialCategory.findFirst({
            where: {
                name: cleanName,
                id: { not: id },
            },
        });
        if (duplicate && !duplicate.deletedAt) {
            return res.status(409).json({ success: false, message: 'Another category with this name already exists.' });
        }
        const updated = await prisma_1.default.$transaction(async (tx) => {
            if (duplicate && duplicate.deletedAt) {
                // Release unique name constraint held by soft-deleted record before renaming
                await tx.materialCategory.update({
                    where: { id: duplicate.id },
                    data: { name: `${duplicate.name.slice(0, 140)}__deleted_${duplicate.id}` },
                });
            }
            return tx.materialCategory.update({
                where: { id },
                data: {
                    name: cleanName,
                    nameHindi: null,
                },
                include: {
                    _count: {
                        select: { rawMaterials: { where: { deletedAt: null } } },
                    },
                },
            });
        });
        return res.json({
            success: true,
            data: updated,
            message: 'Category updated successfully.',
        });
    }
    catch (error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            return res.status(409).json({ success: false, message: 'Another category with this name already exists.' });
        }
        console.error('Error updating category:', error);
        return res.status(500).json({ success: false, message: 'Failed to update material category.' });
    }
});
// DELETE /api/raw-materials/categories/:id - Permanently delete category (with safe FK fallback)
router.delete('/categories/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER, client_1.UserRole.STORE_KEEPER]), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.materialCategory.findUnique({
            where: { id },
            include: {
                _count: {
                    select: { rawMaterials: { where: { deletedAt: null } } },
                },
            },
        });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({ success: false, message: 'Category not found.' });
        }
        if (existing._count.rawMaterials > 0) {
            return res.status(400).json({
                success: false,
                message: `Cannot delete category: ${existing._count.rawMaterials} raw material(s) are assigned to it. Please reassign or delete those materials first.`,
            });
        }
        // Remove any unreferenced soft-deleted materials in this category so physical delete succeeds
        await prisma_1.default.rawMaterial.deleteMany({
            where: {
                categoryId: id,
                deletedAt: { not: null },
                recipeItems: { none: {} },
                materialEntries: { none: {} },
            },
        });
        try {
            await prisma_1.default.materialCategory.delete({
                where: { id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            // Historical soft-deleted raw materials still have ledger/recipe references
            await prisma_1.default.materialCategory.update({
                where: { id },
                data: {
                    deletedAt: new Date(),
                    name: (0, deleteHelper_1.archiveUniqueValue)(existing.name, id),
                },
            });
        }
        return res.json({
            success: true,
            message: 'Category deleted successfully.',
        });
    }
    catch (error) {
        console.error('Error deleting category:', error);
        return res.status(500).json({ success: false, message: 'Failed to delete material category.' });
    }
});
let didMergeDuplicateRawMaterials = false;
async function mergeDuplicateRawMaterialsOnce() {
    if (didMergeDuplicateRawMaterials)
        return;
    didMergeDuplicateRawMaterials = true;
    try {
        const all = await prisma_1.default.rawMaterial.findMany({
            where: { deletedAt: null },
            orderBy: [{ minStock: 'desc' }, { createdAt: 'asc' }],
        });
        const groups = new Map();
        for (const m of all) {
            const key = (0, nameCheck_1.normalizeEntityName)(m.name);
            if (!key || key.length < 2)
                continue;
            if (!groups.has(key))
                groups.set(key, []);
            groups.get(key).push(m);
        }
        for (const group of groups.values()) {
            if (group.length <= 1)
                continue;
            const primary = group[0];
            let pStock = Number(primary.currentStock || 0);
            let pRate = Number(primary.avgPurchaseRate || 0);
            for (const dup of group.slice(1)) {
                const dStock = Number(dup.currentStock || 0);
                const dRate = Number(dup.avgPurchaseRate || 0);
                const totalStock = pStock + dStock;
                const weightedRate = totalStock > 0
                    ? (pStock * pRate + dStock * dRate) / totalStock
                    : pRate || dRate;
                await prisma_1.default.$transaction(async (tx) => {
                    await tx.materialEntry.updateMany({
                        where: { rawMaterialId: dup.id },
                        data: { rawMaterialId: primary.id },
                    });
                    await tx.stockMovement.updateMany({
                        where: { itemType: client_1.StockItemType.RAW_MATERIAL, itemId: dup.id },
                        data: { itemId: primary.id },
                    });
                    const dupRecipeItems = await tx.recipeItem.findMany({
                        where: { rawMaterialId: dup.id },
                    });
                    for (const ri of dupRecipeItems) {
                        const existsInRecipe = await tx.recipeItem.findFirst({
                            where: { recipeId: ri.recipeId, rawMaterialId: primary.id },
                        });
                        if (existsInRecipe) {
                            await tx.recipeItem.delete({ where: { id: ri.id } });
                        }
                        else {
                            await tx.recipeItem.update({
                                where: { id: ri.id },
                                data: { rawMaterialId: primary.id },
                            });
                        }
                    }
                    await tx.rawMaterial.update({
                        where: { id: primary.id },
                        data: {
                            currentStock: new client_1.Prisma.Decimal(totalStock.toFixed(2)),
                            avgPurchaseRate: new client_1.Prisma.Decimal(weightedRate.toFixed(2)),
                        },
                    });
                    await tx.rawMaterial.update({
                        where: { id: dup.id },
                        data: {
                            deletedAt: new Date(),
                            currentStock: new client_1.Prisma.Decimal(0),
                            name: (0, deleteHelper_1.archiveUniqueValue)(dup.name, dup.id),
                        },
                    });
                });
                pStock = totalStock;
                pRate = weightedRate;
            }
        }
    }
    catch (err) {
        didMergeDuplicateRawMaterials = false;
        console.error('Error auto-merging duplicate raw materials:', err);
    }
}
// GET /api/raw-materials - List paginated raw materials
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        await mergeDuplicateRawMaterialsOnce();
        const { categoryId, lowStock } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(categoryId ? { categoryId: String(categoryId) } : {}),
            ...(search
                ? {
                    OR: [
                        { name: { contains: search } },
                        { nameHindi: { contains: search } },
                    ],
                }
                : {}),
        };
        if (lowStock === 'true') {
            const materials = await prisma_1.default.rawMaterial.findMany({
                where,
                orderBy: { name: 'asc' },
                include: { category: { select: { id: true, name: true, nameHindi: true } } },
            });
            const transformed = materials
                .map((m) => {
                const current = Number(m.currentStock);
                const min = Number(m.minStock);
                return { ...m, isLowStock: current < min, currentStockNum: current, minStockNum: min };
            })
                .filter((m) => m.isLowStock);
            const total = transformed.length;
            const paged = transformed.slice(skip, skip + limit);
            return res.json({
                success: true,
                data: paged,
                total,
                lowStockCount: total,
                pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
            });
        }
        const [materials, total] = await Promise.all([
            prisma_1.default.rawMaterial.findMany({
                where,
                orderBy: { name: 'asc' },
                skip,
                take: limit,
                include: {
                    category: {
                        select: { id: true, name: true, nameHindi: true },
                    },
                },
            }),
            prisma_1.default.rawMaterial.count({ where }),
        ]);
        const transformed = materials.map((m) => {
            const current = Number(m.currentStock);
            const min = Number(m.minStock);
            return {
                ...m,
                isLowStock: current < min,
                currentStockNum: current,
                minStockNum: min,
            };
        });
        return res.json({
            success: true,
            data: transformed,
            total,
            lowStockCount: transformed.filter((m) => m.isLowStock).length,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching raw materials:', error);
        return res.status(500).json({ success: false, message: 'Raw materials load nahi ho paye' });
    }
});
// GET /api/raw-materials/:id - Single raw material
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const material = await prisma_1.default.rawMaterial.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: {
                category: true,
                recipeItems: {
                    include: {
                        recipe: {
                            select: { id: true, name: true, grade: true },
                        },
                    },
                },
            },
        });
        if (!material) {
            return res.status(404).json({ success: false, message: 'Raw material nahi mila' });
        }
        const openingStock = await (0, openingStockHelper_1.getOpeningStockBalance)(client_1.StockItemType.RAW_MATERIAL, material.id);
        return res.json({ success: true, data: { ...material, openingStock } });
    }
    catch (error) {
        console.error('Error fetching raw material:', error);
        return res.status(500).json({ success: false, message: 'Material load nahi ho paya' });
    }
});
// POST /api/raw-materials - Create raw material
router.post('/', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER, client_1.UserRole.STORE_KEEPER]), async (req, res) => {
    try {
        const parsed = rawMaterialSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Data sahi nahi hai',
                errors: parsed.error.errors,
            });
        }
        const { name, nameHindi, categoryId, unit, minStock, openingStock, avgPurchaseRate, imageUrl } = parsed.data;
        const existingMaterials = await prisma_1.default.rawMaterial.findMany({
            where: { deletedAt: null },
            select: { id: true, name: true },
        });
        const dupMat = (0, nameCheck_1.findDuplicateName)(name, existingMaterials);
        if (dupMat) {
            return res.status(409).json({
                success: false,
                message: `इस नाम से कच्चा माल पहले से मौजूद है: "${dupMat.name}" (Duplicate name not allowed)`,
            });
        }
        const openingNum = Math.max(0, Number(openingStock) || 0);
        const material = await prisma_1.default.$transaction(async (tx) => {
            const created = await tx.rawMaterial.create({
                data: {
                    name,
                    nameHindi: nameHindi || null,
                    categoryId,
                    unit,
                    minStock: new client_1.Prisma.Decimal(minStock || 0),
                    avgPurchaseRate: avgPurchaseRate ? new client_1.Prisma.Decimal(avgPurchaseRate) : new client_1.Prisma.Decimal(0),
                    imageUrl: imageUrl || null,
                    createdBy: req.user?.id,
                },
                include: {
                    category: true,
                },
            });
            if (openingNum > 0) {
                await (0, openingStockHelper_1.setOpeningStockMovement)(tx, {
                    itemType: client_1.StockItemType.RAW_MATERIAL,
                    itemId: created.id,
                    openingQty: openingNum,
                    unit: created.unit,
                    createdBy: req.user?.name,
                });
                return tx.rawMaterial.findUniqueOrThrow({
                    where: { id: created.id },
                    include: { category: true },
                });
            }
            return created;
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'RAW_MATERIAL',
            entityId: material.id,
            action: client_1.AuditAction.CREATE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            newValues: material,
            reason: `Naya raw material joda: ${material.name}`,
        });
        return res.status(201).json({
            success: true,
            data: material,
            message: 'Raw material safaltapoorvak jud gaya (Material added successfully)',
        });
    }
    catch (error) {
        console.error('Error creating raw material:', error);
        return res.status(500).json({ success: false, message: 'Raw material save nahi ho paya' });
    }
});
// PUT /api/raw-materials/:id - Update raw material
router.put('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER, client_1.UserRole.STORE_KEEPER]), async (req, res) => {
    try {
        const existing = await prisma_1.default.rawMaterial.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Raw material nahi mila' });
        }
        const parsed = rawMaterialSchema.partial().safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Data sahi nahi hai',
                errors: parsed.error.errors,
            });
        }
        const { name, nameHindi, categoryId, unit, minStock, openingStock, avgPurchaseRate, imageUrl } = parsed.data;
        const shouldUpdateOpening = openingStock !== undefined && openingStock !== null && openingStock !== '' && Number.isFinite(Number(openingStock));
        const openingNum = shouldUpdateOpening ? Math.max(0, Number(openingStock)) : undefined;
        const updated = await prisma_1.default.$transaction(async (tx) => {
            const saved = await tx.rawMaterial.update({
                where: { id: req.params.id },
                data: {
                    ...(name !== undefined ? { name } : {}),
                    ...(nameHindi !== undefined ? { nameHindi: nameHindi || null } : {}),
                    ...(categoryId !== undefined ? { categoryId } : {}),
                    ...(unit !== undefined ? { unit } : {}),
                    ...(minStock !== undefined && minStock !== '' && !isNaN(Number(minStock))
                        ? { minStock: new client_1.Prisma.Decimal(Number(minStock) || 0) }
                        : {}),
                    ...(avgPurchaseRate !== undefined && avgPurchaseRate !== '' && !isNaN(Number(avgPurchaseRate))
                        ? { avgPurchaseRate: new client_1.Prisma.Decimal(Number(avgPurchaseRate) || 0) }
                        : {}),
                    ...(imageUrl !== undefined ? { imageUrl: imageUrl || null } : {}),
                },
                include: {
                    category: true,
                },
            });
            if (openingNum !== undefined) {
                await (0, openingStockHelper_1.setOpeningStockMovement)(tx, {
                    itemType: client_1.StockItemType.RAW_MATERIAL,
                    itemId: saved.id,
                    openingQty: openingNum,
                    unit: saved.unit,
                    createdBy: req.user?.name,
                });
                return tx.rawMaterial.findUniqueOrThrow({
                    where: { id: saved.id },
                    include: { category: true },
                });
            }
            return saved;
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'RAW_MATERIAL',
            entityId: updated.id,
            action: client_1.AuditAction.UPDATE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
            newValues: updated,
            reason: `Raw material badla gaya: ${updated.name}`,
        });
        return res.json({
            success: true,
            data: updated,
            message: 'Raw material update ho gaya (Material updated successfully)',
        });
    }
    catch (error) {
        console.error('Error updating raw material:', error);
        return res.status(500).json({ success: false, message: 'Raw material update nahi ho paya' });
    }
});
// DELETE /api/raw-materials/:id - Permanently delete raw material (fallback to soft delete if referenced)
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER, client_1.UserRole.STORE_KEEPER]), async (req, res) => {
    try {
        const existing = await prisma_1.default.rawMaterial.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Raw material nahi mila' });
        }
        let action = client_1.AuditAction.DELETE;
        try {
            await prisma_1.default.rawMaterial.delete({
                where: { id: req.params.id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            action = client_1.AuditAction.SOFT_DELETE;
            await prisma_1.default.rawMaterial.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() },
            });
        }
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'RAW_MATERIAL',
            entityId: existing.id,
            action,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
            reason: `Raw material hataya gaya: ${existing.name}`,
        });
        return res.json({
            success: true,
            message: 'Raw material hata diya gaya (Material deleted successfully)',
        });
    }
    catch (error) {
        console.error('Error deleting raw material:', error);
        return res.status(500).json({ success: false, message: 'Material hataya nahi ja saka' });
    }
});
exports.default = router;
