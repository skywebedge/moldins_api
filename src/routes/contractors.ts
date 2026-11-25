import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';

const router = express.Router();

const contractorSchema = z.object({
  name: z.string().min(1, 'ठेकेदार / मजदूर का नाम आवश्यक है (Name is required)'),
  nameHindi: z.string().optional(),
  type: z.enum(['CONTRACTOR', 'LABOUR', 'SUB_CONTRACTOR']).default('CONTRACTOR'),
  phone: z.string().optional(),
  address: z.string().optional(),
  pan: z.string().optional(),
  gstin: z.string().optional(),
  defaultRate: z.number().min(0).default(0),
});

// GET /api/contractors - List all contractors
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { type } = req.query;
      const contractors = await prisma.contractor.findMany({
        where: {
          deletedAt: null,
          ...(type ? { type: String(type) as any } : {}),
        },
        orderBy: { name: 'asc' },
      });

      return res.json({ success: true, data: contractors });
    } catch (error: any) {
      console.error('Error fetching contractors:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/contractors/:id - Get contractor details with measurements and payment history
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const contractor = await prisma.contractor.findFirst({
        where: { id, deletedAt: null },
        include: {
          measurements: {
            where: { deletedAt: null },
            include: { site: { select: { id: true, name: true, nameHindi: true } } },
            orderBy: { date: 'desc' },
            take: 20,
          },
          payments: {
            where: { deletedAt: null },
            include: { site: { select: { id: true, name: true, nameHindi: true } } },
            orderBy: { createdAt: 'desc' },
            take: 20,
          },
        },
      });

      if (!contractor) {
        return res.status(404).json({ success: false, error: 'ठेकेदार नहीं मिला' });
      }

      return res.json({ success: true, data: contractor });
    } catch (error: any) {
      console.error('Error fetching contractor details:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/contractors - Create new contractor
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const parsed = contractorSchema.parse(req.body);

      const contractor = await prisma.contractor.create({
        data: {
          name: parsed.name,
          nameHindi: parsed.nameHindi || parsed.name,
          type: parsed.type,
          phone: parsed.phone,
          address: parsed.address,
          pan: parsed.pan,
          gstin: parsed.gstin,
          defaultRate: new Prisma.Decimal(parsed.defaultRate),
          totalMeasured: new Prisma.Decimal(0),
          totalPaid: new Prisma.Decimal(0),
          currentBalance: new Prisma.Decimal(0),
          createdBy: req.user?.id,
        },
      });

      return res.status(201).json({
        success: true,
        message: 'ठेकेदार / लेबर खाता सफलतापूर्वक बनाया गया',
        data: contractor,
      });
    } catch (error: any) {
      console.error('Error creating contractor:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/contractors/:id
router.put(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const parsed = contractorSchema.partial().parse(req.body);

      const updated = await prisma.contractor.update({
        where: { id },
        data: {
          ...(parsed.name ? { name: parsed.name } : {}),
          ...(parsed.nameHindi ? { nameHindi: parsed.nameHindi } : {}),
          ...(parsed.type ? { type: parsed.type } : {}),
          ...(parsed.phone !== undefined ? { phone: parsed.phone } : {}),
          ...(parsed.address !== undefined ? { address: parsed.address } : {}),
          ...(parsed.defaultRate !== undefined
            ? { defaultRate: new Prisma.Decimal(parsed.defaultRate) }
            : {}),
        },
      });

      return res.json({ success: true, message: 'ठेकेदार विवरण अपडेट हुआ', data: updated });
    } catch (error: any) {
      console.error('Error updating contractor:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/contractors/:id - Soft delete contractor
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const contractor = await prisma.contractor.findFirst({
        where: { id, deletedAt: null },
      });
      if (!contractor) {
        return res.status(404).json({ success: false, error: 'ठेकेदार नहीं मिला' });
      }

      await prisma.contractor.update({
        where: { id },
        data: { deletedAt: new Date() },
      });

      return res.json({ success: true, message: 'ठेकेदार सफलतापूर्वक हटाया गया' });
    } catch (error: any) {
      console.error('Error deleting contractor:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
