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
const productSchema = zod_1.z.object({
    name: zod_1.z.string().min(2, 'Product ka naam kam se kam 2 akshar ka hona chahiye'),
    code: zod_1.z.string().optional().nullable(),
    type: zod_1.z.string().min(1, 'Product Type likhna zaroori hai (e.g. Tile, Paver, Block, Kerbstone)'),
    designName: zod_1.z.string().optional().nullable(),
    colour: zod_1.z.string().optional().nullable(),
    size: zod_1.z.string().optional().nullable(),
    length: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    width: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    height: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    thickness: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    grade: zod_1.z.string().min(1, 'Concrete Grade likhna zaroori hai (e.g. M30, M40, M25)'),
    unit: zod_1.z.string().default('nos'),
    sellingPrice: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    minStock: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
});
// GET /api/products - List all products
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { type, grade, search } = req.query;
        const where = {
            deletedAt: null,
            ...(type && type !== 'ALL' ? { type: { contains: String(type) } } : {}),
            ...(grade && grade !== 'ALL' ? { grade: { contains: String(grade) } } : {}),
            ...(search
                ? {
                    OR: [
                        { name: { contains: String(search) } },
                        { designName: { contains: String(search) } },
                        { colour: { contains: String(search) } },
                        { size: { contains: String(search) } },
                    ],
                }
                : {}),
        };
        const products = await prisma_1.default.product.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            include: {
                recipes: {
                    where: { deletedAt: null },
                    select: { id: true, name: true, grade: true, isLocked: true },
                },
            },
        });
        return res.json({
            success: true,
            data: products,
            total: products.length,
        });
    }
    catch (error) {
        console.error('Error fetching products:', error);
        return res.status(500).json({ success: false, message: 'Products load nahi ho paye' });
    }
});
// GET /api/products/:id - Single product details
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const product = await prisma_1.default.product.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: {
                recipes: {
                    where: { deletedAt: null },
                    include: {
                        items: {
                            include: { rawMaterial: true },
                        },
                    },
                },
            },
        });
        if (!product) {
            return res.status(404).json({ success: false, message: 'Product nahi mila' });
        }
        return res.json({ success: true, data: product });
    }
    catch (error) {
        console.error('Error fetching product:', error);
        return res.status(500).json({ success: false, message: 'Product load nahi ho paya' });
    }
});
// POST /api/products - Create product (Owner or Factory Manager)
router.post('/', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER]), async (req, res) => {
    try {
        const parsed = productSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Data sahi nahi hai',
                errors: parsed.error.errors,
            });
        }
        const { name, code, type, designName, colour, size, length, width, height, thickness, grade, unit, sellingPrice, minStock, } = parsed.data;
        const computedSize = size?.trim() || (length && width ? `${length} x ${width}` : 'Standard');
        let finalCode = (code || `PROD-${Date.now().toString().slice(-6)}`).trim();
        const existingProduct = await prisma_1.default.product.findFirst({
            where: { code: finalCode },
        });
        if (existingProduct) {
            finalCode = `${finalCode}-${Date.now().toString().slice(-4)}`;
        }
        const product = await prisma_1.default.product.create({
            data: {
                name,
                code: finalCode,
                type,
                designName: designName || null,
                colour: colour || null,
                size: computedSize,
                length: length ? new client_1.Prisma.Decimal(length) : null,
                width: width ? new client_1.Prisma.Decimal(width) : null,
                height: height ? new client_1.Prisma.Decimal(height) : null,
                thickness: thickness ? new client_1.Prisma.Decimal(thickness) : null,
                grade,
                unit: unit || 'nos',
                sellingPrice: new client_1.Prisma.Decimal(sellingPrice || 0),
                minStock: new client_1.Prisma.Decimal(minStock || 0),
                createdBy: req.user?.id,
            },
        });
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'PRODUCT',
                entityId: product.id,
                action: client_1.AuditAction.CREATE,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                newValues: product,
                reason: `Naya product joda gaya: ${product.name}`,
            },
        });
        return res.status(201).json({
            success: true,
            data: product,
            message: 'Product safaltapoorvak jod diya gaya (Product created successfully)',
        });
    }
    catch (error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            return res.status(400).json({
                success: false,
                message: 'इस कोड (Product Code) का उत्पाद पहले से मौजूद है। (Product with this code already exists)',
            });
        }
        console.error('Error creating product:', error);
        return res.status(500).json({ success: false, message: 'Product save nahi ho paya: ' + error.message });
    }
});
// PUT /api/products/:id - Update product (Owner or Factory Manager)
router.put('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER]), async (req, res) => {
    try {
        const existing = await prisma_1.default.product.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Product nahi mila' });
        }
        const parsed = productSchema.partial().safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Data sahi nahi hai',
                errors: parsed.error.errors,
            });
        }
        const { name, code, type, designName, colour, size, length, width, height, thickness, grade, unit, sellingPrice, minStock, } = parsed.data;
        const updated = await prisma_1.default.product.update({
            where: { id: req.params.id },
            data: {
                ...(name !== undefined ? { name } : {}),
                ...(code !== undefined ? { code: code || null } : {}),
                ...(type !== undefined ? { type } : {}),
                ...(designName !== undefined ? { designName: designName || null } : {}),
                ...(colour !== undefined ? { colour: colour || null } : {}),
                ...(size !== undefined ? { size } : {}),
                ...(length !== undefined ? { length: length ? new client_1.Prisma.Decimal(length) : null } : {}),
                ...(width !== undefined ? { width: width ? new client_1.Prisma.Decimal(width) : null } : {}),
                ...(height !== undefined ? { height: height ? new client_1.Prisma.Decimal(height) : null } : {}),
                ...(thickness !== undefined ? { thickness: thickness ? new client_1.Prisma.Decimal(thickness) : null } : {}),
                ...(grade !== undefined ? { grade } : {}),
                ...(unit !== undefined ? { unit } : {}),
                ...(sellingPrice !== undefined ? { sellingPrice: new client_1.Prisma.Decimal(sellingPrice) } : {}),
                ...(minStock !== undefined ? { minStock: new client_1.Prisma.Decimal(minStock) } : {}),
            },
        });
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'PRODUCT',
                entityId: updated.id,
                action: client_1.AuditAction.UPDATE,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                previousValues: existing,
                newValues: updated,
                reason: `Product badla gaya: ${updated.name}`,
            },
        });
        return res.json({
            success: true,
            data: updated,
            message: 'Product update ho gaya (Product updated successfully)',
        });
    }
    catch (error) {
        console.error('Error updating product:', error);
        return res.status(500).json({ success: false, message: 'Product update nahi ho paya' });
    }
});
// DELETE /api/products/:id - Soft delete product (Owner or Factory Manager)
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER]), async (req, res) => {
    try {
        const existing = await prisma_1.default.product.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Product nahi mila' });
        }
        await prisma_1.default.product.update({
            where: { id: req.params.id },
            data: { deletedAt: new Date() },
        });
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'PRODUCT',
                entityId: existing.id,
                action: client_1.AuditAction.SOFT_DELETE,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                previousValues: existing,
                reason: `Product hataya gaya (Soft Deleted): ${existing.name}`,
            },
        });
        return res.json({
            success: true,
            message: 'Product hata diya gaya (Product deleted successfully)',
        });
    }
    catch (error) {
        console.error('Error deleting product:', error);
        return res.status(500).json({ success: false, message: 'Product hataya nahi ja saka' });
    }
});
exports.default = router;
