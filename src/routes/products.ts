import express, { Request, Response } from 'express';
import { z } from 'zod';
import { UserRole, ConcreteGrade, AuditAction, StockItemType, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission, requireRole } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { getLatestProductionGradeMap } from '../utils/productGradeSync';
import { invalidateFactoryDashboardCache } from './factory-dashboard';
import { invalidateCapacityKpisCache } from './production-capacity';
import { archiveUniqueValue, isForeignKeyError } from '../utils/deleteHelper';
import { logAuditNonBlocking } from '../utils/auditHelper';
import { getOpeningStockBalance, setOpeningStockMovement } from '../utils/openingStockHelper';
import { findDuplicateName } from '../utils/nameCheck';

const router = express.Router();

function toDecimalOrNull(val: unknown): Prisma.Decimal | null {
  if (val === undefined || val === null || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? new Prisma.Decimal(num) : null;
}

function toDecimalOrZero(val: unknown): Prisma.Decimal {
  return toDecimalOrNull(val) ?? new Prisma.Decimal(0);
}

const productSchema = z.object({
  name: z.string().min(2, 'Product name must be at least 2 characters.'),
  code: z.string().optional().nullable(),
  type: z.string().min(1, 'Product type is required.'),
  designName: z.string().optional().nullable(),
  colour: z.string().optional().nullable(),
  size: z.string().optional().nullable(),
  length: z.union([z.number(), z.string()]).optional().nullable(),
  width: z.union([z.number(), z.string()]).optional().nullable(),
  height: z.union([z.number(), z.string()]).optional().nullable(),
  thickness: z.union([z.number(), z.string()]).optional().nullable(),
  grade: z.string().min(1, 'Concrete grade is required.'),
  unit: z.string().default('nos'),
  sellingPrice: z.union([z.number(), z.string()]).default(0),
  labourRate: z.union([z.number(), z.string()]).optional().nullable().default(0),
  minStock: z.union([z.number(), z.string()]).default(0),
  openingStock: z.union([z.number(), z.string()]).optional().nullable(),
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
    return res.status(500).json({ success: false, message: 'Failed to load products.' });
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
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    const [gradeMap, openingStock] = await Promise.all([
      getLatestProductionGradeMap([product.id]),
      getOpeningStockBalance(StockItemType.FINISHED_PRODUCT, product.id),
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
          grade: (gradeMap.get(product.id) || r.grade) as any,
        })),
      },
    });
  } catch (error: any) {
    console.error('Error fetching product:', error);
    return res.status(500).json({ success: false, message: 'Failed to load product.' });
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
          message: parsed.error.errors[0]?.message || 'Invalid product details.',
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
        labourRate,
        minStock,
        openingStock,
        weightKg,
        isFactoryProduct,
        imageUrl,
      } = parsed.data;

      const computedSize = size?.trim() || (length && width ? `${length} x ${width}` : 'Standard');

      const existingProducts = await prisma.product.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true },
      });
      const dupProd = findDuplicateName(name, existingProducts);
      if (dupProd) {
        return res.status(409).json({
          success: false,
          message: `इस नाम से उत्पाद पहले से मौजूद है: "${dupProd.name}" (Duplicate product not allowed)`,
        });
      }

      let finalCode = (code || `PROD-${Date.now().toString().slice(-6)}`).trim();
      const existingProduct = await prisma.product.findFirst({
        where: { code: finalCode },
      });
      if (existingProduct) {
        if (existingProduct.deletedAt) {
          await prisma.product.update({
            where: { id: existingProduct.id },
            data: { code: archiveUniqueValue(finalCode, existingProduct.id) },
          });
        } else {
          finalCode = `${finalCode}-${Date.now().toString().slice(-4)}`;
        }
      }

      const openingNum = Number(openingStock) || 0;
      const product = await prisma.$transaction(async (tx) => {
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
          await setOpeningStockMovement(tx, {
            itemType: StockItemType.FINISHED_PRODUCT,
            itemId: created.id,
            openingQty: openingNum,
            unit: created.unit || 'nos',
            createdBy: req.user?.name,
          });
        }

        return tx.product.findUniqueOrThrow({ where: { id: created.id } });
      });

      await logAuditNonBlocking({
        entityType: 'PRODUCT',
        entityId: product.id,
        action: AuditAction.CREATE,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        newValues: product,
        reason: `Naya product joda gaya: ${product.name}`,
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.status(201).json({
        success: true,
        data: product,
        message: 'Product saved.',
      });
    } catch (error: any) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return res.status(400).json({
          success: false,
          message: 'Product code already exists.',
        });
      }
      console.error('Error creating product:', error);
      return res.status(500).json({ success: false, message: 'Failed to save product.' });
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
        labourRate,
        minStock,
        openingStock,
        weightKg,
        isFactoryProduct,
        imageUrl,
      } = parsed.data;

      const cleanCode = code !== undefined ? (code ? code.trim() : null) : undefined;
      if (cleanCode) {
        const dupCode = await prisma.product.findFirst({
          where: { code: cleanCode, id: { not: req.params.id } },
        });
        if (dupCode) {
          if (!dupCode.deletedAt) {
            return res.status(400).json({
              success: false,
              message: 'Product code already exists.',
            });
          }
          await prisma.product.update({
            where: { id: dupCode.id },
            data: { code: archiveUniqueValue(cleanCode, dupCode.id) },
          });
        }
      }

      const shouldUpdateOpening =
        openingStock !== undefined && openingStock !== null && openingStock !== '' && Number.isFinite(Number(openingStock));
      const openingNum = shouldUpdateOpening ? Math.max(0, Number(openingStock)) : undefined;

      const updated = await prisma.$transaction(async (tx) => {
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
          await setOpeningStockMovement(tx, {
            itemType: StockItemType.FINISHED_PRODUCT,
            itemId: saved.id,
            openingQty: openingNum,
            unit: saved.unit || 'nos',
            createdBy: req.user?.name,
          });
          return tx.product.findUniqueOrThrow({ where: { id: saved.id } });
        }

        return saved;
      });

      await logAuditNonBlocking({
        entityType: 'PRODUCT',
        entityId: updated.id,
        action: AuditAction.UPDATE,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        previousValues: existing,
        newValues: updated,
        reason: `Product badla gaya: ${updated.name}`,
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.json({
        success: true,
        data: updated,
        message: 'Product updated.',
      });
    } catch (error: any) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return res.status(400).json({
          success: false,
          message: 'Product code already exists.',
        });
      }
      console.error('Error updating product:', error);
      return res.status(500).json({ success: false, message: 'Failed to update product.' });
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

// DELETE /api/products/:id - Permanently delete product (fallback to soft delete if referenced)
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
        return res.status(404).json({ success: false, message: 'Product not found.' });
      }

      let action: AuditAction = AuditAction.DELETE;
      try {
        await prisma.product.delete({
          where: { id: req.params.id },
        });
      } catch (err) {
        if (!isForeignKeyError(err)) throw err;
        action = AuditAction.SOFT_DELETE;
        await prisma.product.update({
          where: { id: req.params.id },
          data: {
            deletedAt: new Date(),
            ...(existing.code ? { code: archiveUniqueValue(existing.code, existing.id) } : {}),
          },
        });
      }

      await logAuditNonBlocking({
        entityType: 'PRODUCT',
        entityId: existing.id,
        action,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        previousValues: existing,
        reason: `Product hataya gaya: ${existing.name}`,
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.json({
        success: true,
        message: 'Product deleted.',
      });
    } catch (error: any) {
      console.error('Error deleting product:', error);
      return res.status(500).json({ success: false, message: 'Failed to delete product.' });
    }
  }
);

export default router;
