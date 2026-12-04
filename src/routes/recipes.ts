import express, { Request, Response } from 'express';
import { z } from 'zod';
import { UserRole, ConcreteGrade, AuditAction, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission, requireRole } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { getLatestProductionGradeMap } from '../utils/productGradeSync';
import { invalidateFactoryDashboardCache } from './factory-dashboard';
import { invalidateCapacityKpisCache } from './production-capacity';
import { isForeignKeyError } from '../utils/deleteHelper';
import { logAuditNonBlocking } from '../utils/auditHelper';

const router = express.Router();

const recipeItemSchema = z.object({
  rawMaterialId: z.string().min(1, 'Raw material chunna zaroori hai'),
  quantity: z.union([z.number(), z.string()]),
  unit: z.string().default('kg'),
});

const recipeSchema = z.object({
  name: z.string().min(2, 'Recipe name must be at least 2 characters'),
  grade: z.string().min(1, 'Grade is required'),
  productId: z.string().optional().nullable(),
  targetUnit: z.union([z.number(), z.string()]).default(1),
  description: z.string().optional().nullable(),
  isLocked: z.boolean().default(true),
  variants: z.any().optional().nullable(),
  items: z.array(recipeItemSchema).min(1, 'Recipe must have at least one raw material'),
});

// GET /api/recipes - List paginated recipes with items
router.get('/', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const { page, limit, skip, search } = parsePagination(req.query);
    const where: Prisma.RecipeWhereInput = {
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
      prisma.recipe.findMany({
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
      prisma.recipe.count({ where }),
    ]);

    const linkedProdIds = recipes.map((r) => r.productId).filter((id): id is string => Boolean(id));
    const gradeMap = await getLatestProductionGradeMap(linkedProdIds);
    const syncedRecipes = recipes.map((r) => {
      const prodGrade = r.productId ? gradeMap.get(r.productId) || r.product?.grade : undefined;
      return {
        ...r,
        grade: (prodGrade || r.grade) as any,
        product: r.product
          ? { ...r.product, grade: prodGrade || r.product.grade }
          : r.product,
      };
    });

    return res.json({
      success: true,
      data: syncedRecipes,
      total,
      pagination: buildPaginationMeta(page, limit, total),
    });
  } catch (error: any) {
    console.error('Error fetching recipes:', error);
    return res.status(500).json({ success: false, message: 'Recipes load nahi ho payi' });
  }
});

// GET /api/recipes/:id - Single recipe
router.get('/:id', requireAuth, requirePermission('canAccessFactory'), async (req: Request, res: Response) => {
  try {
    const recipe = await prisma.recipe.findFirst({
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
      const gradeMap = await getLatestProductionGradeMap([recipe.productId]);
      const prodGrade = gradeMap.get(recipe.productId) || recipe.product?.grade;
      if (prodGrade) {
        syncedRecipe = {
          ...recipe,
          grade: prodGrade as any,
          product: recipe.product ? { ...recipe.product, grade: prodGrade } : recipe.product,
        };
      }
    }

    return res.json({ success: true, data: syncedRecipe });
  } catch (error: any) {
    console.error('Error fetching recipe:', error);
    return res.status(500).json({ success: false, message: 'Recipe load nahi ho payi' });
  }
});

// POST /api/recipes - Create recipe (🔒 STRICTLY OWNER ONLY)
router.post(
  '/',
  requireAuth,
  requireRole([UserRole.OWNER]), // Locked: Only Owner can create/edit recipe
  async (req: Request, res: Response) => {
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
      const existingRecipe = await prisma.recipe.findFirst({
        where: {
          deletedAt: null,
          OR: [
            ...(productId ? [{ productId, grade: grade as any }] : []),
            { name: { equals: name.trim() } },
          ],
        },
      });

      const recipe = await prisma.$transaction(async (tx) => {
        let recipeRecordId: string;

        if (existingRecipe) {
          // Manage inside single record instead of creating duplicate
          await tx.recipe.update({
            where: { id: existingRecipe.id },
            data: {
              name,
              grade: grade as any,
              productId: productId || null,
              targetUnit: new Prisma.Decimal(targetUnit || 1),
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
        } else {
          const createdRecipe = await tx.recipe.create({
            data: {
              name,
              grade: grade as any,
              productId: productId || null,
              targetUnit: new Prisma.Decimal(targetUnit || 1),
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
              quantity: new Prisma.Decimal(item.quantity),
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

      await logAuditNonBlocking({
        entityType: 'RECIPE',
        entityId: recipe!.id,
        action: AuditAction.CREATE,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        newValues: recipe,
        reason: `Nayi recipe banayi (Owner Locked): ${recipe!.name}`,
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.status(201).json({
        success: true,
        data: recipe,
        message: 'Recipe safaltapoorvak ban gayi (Recipe created successfully)',
      });
    } catch (error: any) {
      console.error('Error creating recipe:', error);
      return res.status(500).json({ success: false, message: 'Recipe save nahi ho payi: ' + error.message });
    }
  }
);

// PUT /api/recipes/:id - Update recipe (🔒 STRICTLY OWNER ONLY)
router.put(
  '/:id',
  requireAuth,
  requireRole([UserRole.OWNER]), // Locked: Only Owner can create/edit recipe
  async (req: Request, res: Response) => {
    try {
      const existing = await prisma.recipe.findFirst({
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

      const updated = await prisma.$transaction(async (tx) => {
        // Update recipe details
        await tx.recipe.update({
          where: { id: req.params.id },
          data: {
            ...(name !== undefined ? { name } : {}),
            ...(grade !== undefined ? { grade: grade as any } : {}),
            ...(productId !== undefined ? { productId: productId || null } : {}),
            ...(targetUnit !== undefined ? { targetUnit: new Prisma.Decimal(targetUnit) } : {}),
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
                quantity: new Prisma.Decimal(item.quantity),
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

      await logAuditNonBlocking({
        entityType: 'RECIPE',
        entityId: updated!.id,
        action: AuditAction.UPDATE,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        previousValues: existing,
        newValues: updated,
        reason: `Recipe update ki gayi (Owner Locked): ${updated!.name}`,
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.json({
        success: true,
        data: updated,
        message: 'Recipe update ho gayi (Recipe updated successfully)',
      });
    } catch (error: any) {
      console.error('Error updating recipe:', error);
      return res.status(500).json({ success: false, message: 'Recipe update nahi ho payi: ' + error.message });
    }
  }
);

// DELETE /api/recipes/:id - Permanently delete recipe (🔒 STRICTLY OWNER ONLY)
router.delete(
  '/:id',
  requireAuth,
  requireRole([UserRole.OWNER]),
  async (req: Request, res: Response) => {
    try {
      const existing = await prisma.recipe.findFirst({
        where: { id: req.params.id, deletedAt: null },
      });

      if (!existing) {
        return res.status(404).json({ success: false, message: 'Recipe nahi mili' });
      }

      let action: AuditAction = AuditAction.DELETE;
      try {
        await prisma.recipe.delete({
          where: { id: req.params.id },
        });
      } catch (err) {
        if (!isForeignKeyError(err)) throw err;
        action = AuditAction.SOFT_DELETE;
        await prisma.recipe.update({
          where: { id: req.params.id },
          data: { deletedAt: new Date() },
        });
      }

      await logAuditNonBlocking({
        entityType: 'RECIPE',
        entityId: existing.id,
        action,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        previousValues: existing,
        reason: `Recipe hatayi gayi (Owner Locked): ${existing.name}`,
      });

      invalidateFactoryDashboardCache();
      invalidateCapacityKpisCache();

      return res.json({
        success: true,
        message: 'Recipe hata di gayi (Recipe deleted successfully)',
      });
    } catch (error: any) {
      console.error('Error deleting recipe:', error);
      return res.status(500).json({ success: false, message: 'Recipe hatayi nahi ja saki' });
    }
  }
);

export default router;
