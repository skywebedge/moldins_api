import express, { Request, Response } from 'express';
import { z } from 'zod';
import { UserRole, ConcreteGrade, AuditAction, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission, requireRole } from '../middleware/auth';

const router = express.Router();

const recipeItemSchema = z.object({
  rawMaterialId: z.string().min(1, 'Raw material chunna zaroori hai'),
  quantity: z.union([z.number(), z.string()]),
  unit: z.string().default('kg'),
});

const recipeSchema = z.object({
  name: z.string().min(2, 'Recipe ka naam kam se kam 2 akshar ka ho'),
  grade: z.string().min(1, 'Grade chunein'),
  productId: z.string().optional().nullable(),
  targetUnit: z.union([z.number(), z.string()]).default(1),
  description: z.string().optional().nullable(),
  isLocked: z.boolean().default(true),
  items: z.array(recipeItemSchema).min(1, 'Recipe me kam se kam ek raw material hona chahiye'),
});

// GET /api/recipes - List all recipes with items (All factory users can view)
router.get('/', requireAuth, requirePermission('canAccessFactory'), async (_req: Request, res: Response) => {
  try {
    const recipes = await prisma.recipe.findMany({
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

    return res.json({ success: true, data: recipe });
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

      const { name, grade, productId, targetUnit, description, isLocked, items } = parsed.data;

      const recipe = await prisma.$transaction(async (tx) => {
        const createdRecipe = await tx.recipe.create({
          data: {
            name,
            grade: grade as any,
            productId: productId || null,
            targetUnit: new Prisma.Decimal(targetUnit || 1),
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
              quantity: new Prisma.Decimal(item.quantity),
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
      await prisma.auditLog.create({
        data: {
          entityType: 'RECIPE',
          entityId: recipe!.id,
          action: AuditAction.CREATE,
          userId: req.user?.id,
          userPhone: req.user?.phone,
          userRole: req.user?.role,
          newValues: recipe as any,
          reason: `Nayi recipe banayi (Owner Locked): ${recipe!.name}`,
        },
      });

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

      const { name, grade, productId, targetUnit, description, isLocked, items } = parsed.data;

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

      // Audit Log
      await prisma.auditLog.create({
        data: {
          entityType: 'RECIPE',
          entityId: updated!.id,
          action: AuditAction.UPDATE,
          userId: req.user?.id,
          userPhone: req.user?.phone,
          userRole: req.user?.role,
          previousValues: existing as any,
          newValues: updated as any,
          reason: `Recipe update ki gayi (Owner Locked): ${updated!.name}`,
        },
      });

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

// DELETE /api/recipes/:id - Soft delete recipe (🔒 STRICTLY OWNER ONLY)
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

      await prisma.recipe.update({
        where: { id: req.params.id },
        data: { deletedAt: new Date() },
      });

      // Audit Log
      await prisma.auditLog.create({
        data: {
          entityType: 'RECIPE',
          entityId: existing.id,
          action: AuditAction.SOFT_DELETE,
          userId: req.user?.id,
          userPhone: req.user?.phone,
          userRole: req.user?.role,
          previousValues: existing as any,
          reason: `Recipe hatayi gayi (Owner Locked): ${existing.name}`,
        },
      });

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
