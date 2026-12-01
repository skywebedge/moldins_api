import express, { Request, Response } from 'express';
import { z } from 'zod';
import { UserRole, ConcreteGrade, AuditAction, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission, requireRole } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { getLatestProductionGradeMap } from '../utils/productGradeSync';
import { invalidateFactoryDashboardCache } from './factory-dashboard';
import { invalidateCapacityKpisCache } from './production-capacity';

const router = express.Router();

const productSchema = z.object({
  name: z.string().min(2, 'Product ka naam kam se kam 2 akshar ka hona chahiye'),
  code: z.string().optional().nullable(),
  type: z.string().min(1, 'Product Type likhna zaroori hai (e.g. Tile, Paver, Block, Kerbstone)'),
  designName: z.string().optional().nullable(),
  colour: z.string().optional().nullable(),
  size: z.string().optional().nullable(),
  length: z.union([z.number(), z.string()]).optional().nullable(),
  width: z.union([z.number(), z.string()]).optional().nullable(),
  height: z.union([z.number(), z.string()]).optional().nullable(),
  thickness: z.union([z.number(), z.string()]).optional().nullable(),
  grade: z.string().min(1, 'Concrete Grade likhna zaroori hai (e.g. M30, M40, M25)'),
  unit: z.string().default('nos'),
  sellingPrice: z.union([z.number(), z.string()]).default(0),
  minStock: z.union([z.number(), z.string()]).default(0),
  weightKg: z.union([z.number(), z.string()]).optional().nullable(),
  isFactoryProduct: z.boolean().default(false),
  imageUrl: z.string().optional().nullable(),
});

// GET /api/products - List paginated products with server-side filters
router.get('/', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const { type, grade } = req.query;
    const { page, limit, skip, search } = parsePagination(req.query);

    const where: Prisma.ProductWhereInput = {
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
      prisma.product.findMany({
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
      prisma.product.count({ where }),
    ]);

    const gradeMap = await getLatestProductionGradeMap(products.map((p) => p.id));
    const syncedProducts = products.map((p) => {
      const effectiveGrade = gradeMap.get(p.id) || p.grade;
      return {
        ...p,
        grade: effectiveGrade,
        recipes: p.recipes.map((r) => ({
          ...r,
          grade: (gradeMap.get(p.id) || r.grade) as any,
        })),
      };
    });

    return res.json({
      success: true,
      data: syncedProducts,
      total,
      pagination: buildPaginationMeta(page, limit, total),
    });
  } catch (error: any) {
    console.error('Error fetching products:', error);
    return res.status(500).json({ success: false, message: 'Products load nahi ho paye' });
  }
});

// GET /api/products/:id - Single product details
router.get('/:id', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const product = await prisma.product.findUnique({
      where: { id: req.params.id },
      include: {
        recipes: {
          where: { deletedAt: null },
          select: { id: true, name: true, grade: true },
        },
      },
    });

    if (!product || product.deletedAt) {
      return res.status(404).json({ success: false, message: 'उत्पाद नहीं मिला (Product not found)' });
    }

    const gradeMap = await getLatestProductionGradeMap([product.id]);
    const effectiveGrade = gradeMap.get(product.id) || product.grade;

    return res.json({
      success: true,
      data: {
        ...product,
        grade: effectiveGrade,
        recipes: product.recipes.map((r) => ({
          ...r,
          grade: (gradeMap.get(product.id) || r.grade) as any,
        })),
      },
    });
  } catch (error: any) {
    console.error('Error fetching product:', error);
    return res.status(500).json({ success: false, message: 'Product load nahi ho paya' });
  }
});

// POST /api/products - Create product (Owner or Factory Manager)
router.post(
  '/',
  requireAuth,
  requireRole([UserRole.OWNER, UserRole.FACTORY_MANAGER]),
  async (req: Request, res: Response) => {
    try {
      const parsed = productSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          message: parsed.error.errors[0]?.message || 'Data sahi nahi hai',
          errors: parsed.error.errors,
        });
      }

      const {
        name,
        code,
        type,
        designName,
        colour,
        size,
        length,
        width,
        height,
        thickness,
        grade,
        unit,
        sellingPrice,
        minStock,
        weightKg,
        isFactoryProduct,
        imageUrl,
      } = parsed.data;

      const computedSize = size?.trim() || (length && width ? `${length} x ${width}` : 'Standard');

      let finalCode = (code || `PROD-${Date.now().toString().slice(-6)}`).trim();
      const existingProduct = await prisma.product.findFirst({
        where: { code: finalCode },
      });
      if (existingProduct) {
        finalCode = `${finalCode}-${Date.now().toString().slice(-4)}`;
      }

      const product = await prisma.product.create({
        data: {
          name,
          code: finalCode,
          type,
          designName: designName || null,
          colour: colour || null,
          size: computedSize,
          length: length ? new Prisma.Decimal(length) : null,
          width: width ? new Prisma.Decimal(width) : null,
          height: height ? new Prisma.Decimal(height) : null,
          thickness: thickness ? new Prisma.Decimal(thickness) : null,
          grade,
          unit: unit || 'nos',
          sellingPrice: new Prisma.Decimal(sellingPrice || 0),
          minStock: new Prisma.Decimal(minStock || 0),
          weightKg: weightKg ? new Prisma.Decimal(weightKg) : new Prisma.Decimal(0),
          isFactoryProduct: Boolean(isFactoryProduct),
          imageUrl: imageUrl || null,
          createdBy: req.user?.id,
        },
      });

      // Audit Log
      await prisma.auditLog.create({
        data: {
          entityType: 'PRODUCT',
          entityId: product.id,
          action: AuditAction.CREATE,
          userId: req.user?.id,
          userPhone: req.user?.phone,
          userRole: req.user?.role,
          newValues: product as any,
          reason: `Naya product joda gaya: ${product.name}`,
        },
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.status(201).json({
        success: true,
        data: product,
        message: 'Product safaltapoorvak jod diya gaya (Product created successfully)',
      });
    } catch (error: any) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return res.status(400).json({
          success: false,
          message: 'इस कोड (Product Code) का उत्पाद पहले से मौजूद है। (Product with this code already exists)',
        });
      }
      console.error('Error creating product:', error);
      return res.status(500).json({ success: false, message: 'Product save nahi ho paya: ' + error.message });
    }
  }
);

// PUT /api/products/:id - Update product (Owner or Factory Manager)
router.put(
  '/:id',
  requireAuth,
  requireRole([UserRole.OWNER, UserRole.FACTORY_MANAGER]),
  async (req: Request, res: Response) => {
    try {
      const existing = await prisma.product.findFirst({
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

      const {
        name,
        code,
        type,
        designName,
        colour,
        size,
        length,
        width,
        height,
        thickness,
        grade,
        unit,
        sellingPrice,
        minStock,
        weightKg,
        isFactoryProduct,
        imageUrl,
      } = parsed.data;

      const updated = await prisma.product.update({
        where: { id: req.params.id },
        data: {
          ...(name !== undefined ? { name } : {}),
          ...(code !== undefined ? { code: code || null } : {}),
          ...(type !== undefined ? { type } : {}),
          ...(designName !== undefined ? { designName: designName || null } : {}),
          ...(colour !== undefined ? { colour: colour || null } : {}),
          ...(size !== undefined ? { size } : {}),
          ...(length !== undefined ? { length: length ? new Prisma.Decimal(length) : null } : {}),
          ...(width !== undefined ? { width: width ? new Prisma.Decimal(width) : null } : {}),
          ...(height !== undefined ? { height: height ? new Prisma.Decimal(height) : null } : {}),
          ...(thickness !== undefined ? { thickness: thickness ? new Prisma.Decimal(thickness) : null } : {}),
          ...(grade !== undefined ? { grade } : {}),
          ...(unit !== undefined ? { unit } : {}),
          ...(sellingPrice !== undefined ? { sellingPrice: new Prisma.Decimal(sellingPrice) } : {}),
          ...(minStock !== undefined ? { minStock: new Prisma.Decimal(minStock) } : {}),
          ...(weightKg !== undefined ? { weightKg: weightKg ? new Prisma.Decimal(weightKg) : new Prisma.Decimal(0) } : {}),
          ...(isFactoryProduct !== undefined ? { isFactoryProduct: Boolean(isFactoryProduct) } : {}),
          ...(imageUrl !== undefined ? { imageUrl: imageUrl || null } : {}),
        },
      });

      // Audit Log
      await prisma.auditLog.create({
        data: {
          entityType: 'PRODUCT',
          entityId: updated.id,
          action: AuditAction.UPDATE,
          userId: req.user?.id,
          userPhone: req.user?.phone,
          userRole: req.user?.role,
          previousValues: existing as any,
          newValues: updated as any,
          reason: `Product badla gaya: ${updated.name}`,
        },
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.json({
        success: true,
        data: updated,
        message: 'Product update ho gaya (Product updated successfully)',
      });
    } catch (error: any) {
      console.error('Error updating product:', error);
      return res.status(500).json({ success: false, message: 'Product update nahi ho paya' });
    }
  }
);

// PATCH /api/products/:id/weight - Update product weight independently
router.patch(
  '/:id/weight',
  requireAuth,
  requireRole([UserRole.OWNER, UserRole.FACTORY_MANAGER]),
  async (req: Request, res: Response) => {
    try {
      const { weightKg } = req.body;
      if (weightKg === undefined || weightKg === null || isNaN(Number(weightKg)) || Number(weightKg) < 0) {
        return res.status(400).json({
          success: false,
          message: 'Valid positive weight in kg is required',
        });
      }

      const existing = await prisma.product.findFirst({
        where: { id: req.params.id, deletedAt: null },
      });

      if (!existing) {
        return res.status(404).json({ success: false, message: 'Product not found' });
      }

      const updated = await prisma.product.update({
        where: { id: req.params.id },
        data: { weightKg: new Prisma.Decimal(weightKg) },
      });

      return res.json({
        success: true,
        data: updated,
        message: 'Product weight updated successfully',
      });
    } catch (error: any) {
      console.error('Error updating product weight:', error);
      return res.status(500).json({ success: false, message: 'Failed to update weight' });
    }
  }
);

// DELETE /api/products/:id - Soft delete product (Owner or Factory Manager)
router.delete(
  '/:id',
  requireAuth,
  requireRole([UserRole.OWNER, UserRole.FACTORY_MANAGER]),
  async (req: Request, res: Response) => {
    try {
      const existing = await prisma.product.findUnique({
        where: { id: req.params.id },
      });

      if (!existing || existing.deletedAt) {
        return res.status(404).json({ success: false, message: 'उत्पाद नहीं मिला (Product not found)' });
      }

      await prisma.product.update({
        where: { id: req.params.id },
        data: { deletedAt: new Date() },
      });

      // Audit Log
      await prisma.auditLog.create({
        data: {
          entityType: 'PRODUCT',
          entityId: existing.id,
          action: AuditAction.SOFT_DELETE,
          userId: req.user?.id,
          userPhone: req.user?.phone,
          userRole: req.user?.role,
          previousValues: existing as any,
          reason: `Product hataya gaya (Soft Deleted): ${existing.name}`,
        },
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.json({
        success: true,
        message: 'Product hata diya gaya (Product deleted successfully)',
      });
    } catch (error: any) {
      console.error('Error deleting product:', error);
      return res.status(500).json({ success: false, message: 'Product hataya nahi ja saka' });
    }
  }
);

export default router;
