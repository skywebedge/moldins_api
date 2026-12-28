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
const openingStockHelper_1 = require("../utils/openingStockHelper");
const nameCheck_1 = require("../utils/nameCheck");
const router = express_1.default.Router();
function toDecimalOrNull(val) {
    if (val === undefined || val === null || val === '')
        return null;
    const num = Number(val);
    return Number.isFinite(num) ? new client_1.Prisma.Decimal(num) : null;
}
function toDecimalOrZero(val) {
    return toDecimalOrNull(val) ?? new client_1.Prisma.Decimal(0);
}
const productSchema = zod_1.z.object({
    name: zod_1.z.string().min(2, 'Product name must be at least 2 characters.'),
    code: zod_1.z.string().optional().nullable(),
    type: zod_1.z.string().min(1, 'Product type is required.'),
    designName: zod_1.z.string().optional().nullable(),
    colour: zod_1.z.string().optional().nullable(),
    size: zod_1.z.string().optional().nullable(),
    length: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    width: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    height: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    thickness: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    grade: zod_1.z.string().min(1, 'Concrete grade is required.'),
    unit: zod_1.z.string().default('nos'),
    sellingPrice: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    labourRate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable().default(0),
    minStock: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    openingStock: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    weightKg: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    isFactoryProduct: zod_1.z.boolean().default(false),
    imageUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/products - List paginated products with server-side filters
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { type, grade } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(type && type !== 'ALL' ? { type: { contains: String(type) } } : {}),
            ...(grade && grade !== 'ALL' ? { grade: { contains: String(grade) } } : {}),
            ...(search
                ? {
                    OR: [
                        { name: { contains: search } },
                        { designName: { contains: search } },
                        { colour: { contains: search } },
                        { size: { contains: search } },
                    ],
                }
                : {}),
        };
        const [products, total] = await Promise.all([
            prisma_1.default.product.findMany({
                where,
                orderBy: { createdAt: 'desc' },
                skip,
                take: limit,
                include: {
                    recipes: {
                        where: { deletedAt: null },
                        select: { id: true, name: true, grade: true, isLocked: true },
                    },
                },
            }),
            prisma_1.default.product.count({ where }),
        ]);
        const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)(products.map((p) => p.id));
        const syncedProducts = products.map((p) => {
            const effectiveGrade = gradeMap.get(p.id) || p.grade;
            return {
                ...p,
                grade: effectiveGrade,
                recipes: p.recipes.map((r) => ({
                    ...r,
                    grade: (gradeMap.get(p.id) || r.grade),
                })),
            };
        });
        return res.json({
            success: true,
            data: syncedProducts,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching products:', error);
        return res.status(500).json({ success: false, message: 'Failed to load products.' });
    }
});
// GET /api/products/:id - Single product details
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const product = await prisma_1.default.product.findUnique({
            where: { id: req.params.id },
            include: {
                recipes: {
                    where: { deletedAt: null },
                    select: { id: true, name: true, grade: true },
                },
            },
        });
        if (!product || product.deletedAt) {
            return res.status(404).json({ success: false, message: 'Product not found.' });
        }
        const [gradeMap, openingStock] = await Promise.all([
            (0, productGradeSync_1.getLatestProductionGradeMap)([product.id]),
            (0, openingStockHelper_1.getOpeningStockBalance)(client_1.StockItemType.FINISHED_PRODUCT, product.id),
        ]);
        const effectiveGrade = gradeMap.get(product.id) || product.grade;
        return res.json({
            success: true,
            data: {
                ...product,
                openingStock,
                grade: effectiveGrade,
                recipes: product.recipes.map((r) => ({
                    ...r,
                    grade: (gradeMap.get(product.id) || r.grade),
                })),
            },
        });
    }
    catch (error) {
        console.error('Error fetching product:', error);
        return res.status(500).json({ success: false, message: 'Failed to load product.' });
    }
});
// POST /api/products - Create product (Owner or Factory Manager)
router.post('/', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER]), async (req, res) => {
    try {
        const parsed = productSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Invalid product details.',
                errors: parsed.error.errors,
            });
        }
        const { name, code, type, designName, colour, size, length, width, height, thickness, grade, unit, sellingPrice, labourRate, minStock, openingStock, weightKg, isFactoryProduct, imageUrl, } = parsed.data;
        const computedSize = size?.trim() || (length && width ? `${length} x ${width}` : 'Standard');
        const existingProducts = await prisma_1.default.product.findMany({
            where: { deletedAt: null },
            select: { id: true, name: true },
        });
        const dupProd = (0, nameCheck_1.findDuplicateName)(name, existingProducts);
        if (dupProd) {
            return res.status(409).json({
                success: false,
                message: `इस नाम से उत्पाद पहले से मौजूद है: "${dupProd.name}" (Duplicate product not allowed)`,
            });
        }
        let finalCode = (code || `PROD-${Date.now().toString().slice(-6)}`).trim();
        const existingProduct = await prisma_1.default.product.findFirst({
            where: { code: finalCode },
        });
        if (existingProduct) {
            if (existingProduct.deletedAt) {
                await prisma_1.default.product.update({
                    where: { id: existingProduct.id },
                    data: { code: (0, deleteHelper_1.archiveUniqueValue)(finalCode, existingProduct.id) },
                });
            }
            else {
                finalCode = `${finalCode}-${Date.now().toString().slice(-4)}`;
            }
        }
        const openingNum = Number(openingStock) || 0;
        const product = await prisma_1.default.$transaction(async (tx) => {
            const created = await tx.product.create({
                data: {
                    name,
                    code: finalCode,
                    type,
                    designName: designName || null,
                    colour: colour || null,
                    size: computedSize,
                    length: toDecimalOrNull(length),
                    width: toDecimalOrNull(width),
                    height: toDecimalOrNull(height),
                    thickness: toDecimalOrNull(thickness),
                    grade,
                    unit: unit || 'nos',
                    sellingPrice: toDecimalOrZero(sellingPrice),
                    labourRate: toDecimalOrZero(labourRate),
                    minStock: toDecimalOrZero(minStock),
                    weightKg: toDecimalOrZero(weightKg),
                    isFactoryProduct: Boolean(isFactoryProduct),
                    imageUrl: imageUrl || null,
                    createdBy: req.user?.id,
                },
            });
            if (openingNum > 0) {
                await (0, openingStockHelper_1.setOpeningStockMovement)(tx, {
                    itemType: client_1.StockItemType.FINISHED_PRODUCT,
                    itemId: created.id,
                    openingQty: openingNum,
                    unit: created.unit || 'nos',
                    createdBy: req.user?.name,
                });
            }
            return tx.product.findUniqueOrThrow({ where: { id: created.id } });
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'PRODUCT',
            entityId: product.id,
            action: client_1.AuditAction.CREATE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            newValues: product,
            reason: `Naya product joda gaya: ${product.name}`,
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.status(201).json({
            success: true,
            data: product,
            message: 'Product saved.',
        });
    }
    catch (error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            return res.status(400).json({
                success: false,
                message: 'Product code already exists.',
            });
        }
        console.error('Error creating product:', error);
        return res.status(500).json({ success: false, message: 'Failed to save product.' });
    }
});
// PUT /api/products/:id - Update product (Owner or Factory Manager)
router.put('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER]), async (req, res) => {
    try {
        const existing = await prisma_1.default.product.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Product not found.' });
        }
        const parsed = productSchema.partial().safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Invalid product details.',
                errors: parsed.error.errors,
            });
        }
        const { name, code, type, designName, colour, size, length, width, height, thickness, grade, unit, sellingPrice, labourRate, minStock, openingStock, weightKg, isFactoryProduct, imageUrl, } = parsed.data;
        const cleanCode = code !== undefined ? (code ? code.trim() : null) : undefined;
        if (cleanCode) {
            const dupCode = await prisma_1.default.product.findFirst({
                where: { code: cleanCode, id: { not: req.params.id } },
            });
            if (dupCode) {
                if (!dupCode.deletedAt) {
                    return res.status(400).json({
                        success: false,
                        message: 'Product code already exists.',
                    });
                }
                await prisma_1.default.product.update({
                    where: { id: dupCode.id },
                    data: { code: (0, deleteHelper_1.archiveUniqueValue)(cleanCode, dupCode.id) },
                });
            }
        }
        const shouldUpdateOpening = openingStock !== undefined && openingStock !== null && openingStock !== '' && Number.isFinite(Number(openingStock));
        const openingNum = shouldUpdateOpening ? Math.max(0, Number(openingStock)) : undefined;
        const updated = await prisma_1.default.$transaction(async (tx) => {
            const saved = await tx.product.update({
                where: { id: req.params.id },
                data: {
                    ...(name !== undefined ? { name } : {}),
                    ...(cleanCode !== undefined ? { code: cleanCode } : {}),
                    ...(type !== undefined ? { type } : {}),
                    ...(designName !== undefined ? { designName: designName || null } : {}),
                    ...(colour !== undefined ? { colour: colour || null } : {}),
                    ...(size !== undefined ? { size } : {}),
                    ...(length !== undefined ? { length: toDecimalOrNull(length) } : {}),
                    ...(width !== undefined ? { width: toDecimalOrNull(width) } : {}),
                    ...(height !== undefined ? { height: toDecimalOrNull(height) } : {}),
                    ...(thickness !== undefined ? { thickness: toDecimalOrNull(thickness) } : {}),
                    ...(grade !== undefined ? { grade } : {}),
                    ...(unit !== undefined ? { unit } : {}),
                    ...(sellingPrice !== undefined ? { sellingPrice: toDecimalOrZero(sellingPrice) } : {}),
                    ...(labourRate !== undefined ? { labourRate: toDecimalOrZero(labourRate) } : {}),
                    ...(minStock !== undefined ? { minStock: toDecimalOrZero(minStock) } : {}),
                    ...(weightKg !== undefined ? { weightKg: toDecimalOrZero(weightKg) } : {}),
                    ...(isFactoryProduct !== undefined ? { isFactoryProduct: Boolean(isFactoryProduct) } : {}),
                    ...(imageUrl !== undefined ? { imageUrl: imageUrl || null } : {}),
                },
            });
            if (openingNum !== undefined) {
                await (0, openingStockHelper_1.setOpeningStockMovement)(tx, {
                    itemType: client_1.StockItemType.FINISHED_PRODUCT,
                    itemId: saved.id,
                    openingQty: openingNum,
                    unit: saved.unit || 'nos',
                    createdBy: req.user?.name,
                });
                return tx.product.findUniqueOrThrow({ where: { id: saved.id } });
            }
            return saved;
        });
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'PRODUCT',
            entityId: updated.id,
            action: client_1.AuditAction.UPDATE,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
            newValues: updated,
            reason: `Product badla gaya: ${updated.name}`,
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.json({
            success: true,
            data: updated,
            message: 'Product updated.',
        });
    }
    catch (error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            return res.status(400).json({
                success: false,
                message: 'Product code already exists.',
            });
        }
        console.error('Error updating product:', error);
        return res.status(500).json({ success: false, message: 'Failed to update product.' });
    }
});
// PATCH /api/products/:id/weight - Update product weight independently
router.patch('/:id/weight', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER]), async (req, res) => {
    try {
        const { weightKg } = req.body;
        if (weightKg === undefined || weightKg === null || isNaN(Number(weightKg)) || Number(weightKg) < 0) {
            return res.status(400).json({
                success: false,
                message: 'Valid positive weight in kg is required',
            });
        }
        const existing = await prisma_1.default.product.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Product not found' });
        }
        const updated = await prisma_1.default.product.update({
            where: { id: req.params.id },
            data: { weightKg: new client_1.Prisma.Decimal(weightKg) },
        });
        return res.json({
            success: true,
            data: updated,
            message: 'Product weight updated successfully',
        });
    }
    catch (error) {
        console.error('Error updating product weight:', error);
        return res.status(500).json({ success: false, message: 'Failed to update weight' });
    }
});
// DELETE /api/products/:id - Permanently delete product (fallback to soft delete if referenced)
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER]), async (req, res) => {
    try {
        const existing = await prisma_1.default.product.findUnique({
            where: { id: req.params.id },
        });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({ success: false, message: 'Product not found.' });
        }
        let action = client_1.AuditAction.DELETE;
        try {
            await prisma_1.default.product.delete({
                where: { id: req.params.id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            action = client_1.AuditAction.SOFT_DELETE;
            await prisma_1.default.product.update({
                where: { id: req.params.id },
                data: {
                    deletedAt: new Date(),
                    ...(existing.code ? { code: (0, deleteHelper_1.archiveUniqueValue)(existing.code, existing.id) } : {}),
                },
            });
        }
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'PRODUCT',
            entityId: existing.id,
            action,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
            reason: `Product hataya gaya: ${existing.name}`,
        });
        (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
        (0, production_capacity_1.invalidateCapacityKpisCache)();
        return res.json({
            success: true,
            message: 'Product deleted.',
        });
    }
    catch (error) {
        console.error('Error deleting product:', error);
        return res.status(500).json({ success: false, message: 'Failed to delete product.' });
    }
});
exports.default = router;
