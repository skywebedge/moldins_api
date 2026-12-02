import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { isForeignKeyError } from '../utils/deleteHelper';

const router = express.Router();

const contractorSchema = z.object({
  name: z.string().min(1, 'Sub Contractor / Labour name is required'),
  nameHindi: z.string().optional().nullable(),
  type: z.enum(['CONTRACTOR', 'LABOUR', 'SUB_CONTRACTOR']).default('SUB_CONTRACTOR'),
  phone: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  pan: z.string().optional().nullable(),
  panPhotoUrl: z.string().optional().nullable(),
  aadharNumber: z.string().optional().nullable(),
  aadharPhotoUrl: z.string().optional().nullable(),
  bankPassbookPhotoUrl: z.string().optional().nullable(),
  bankName: z.string().optional().nullable(),
  accountNumber: z.string().optional().nullable(),
  ifscCode: z.string().optional().nullable(),
  gstin: z.string().optional().nullable(),
  defaultRate: z.number().min(0).default(0),
});

// GET /api/contractors - List paginated sub contractors
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { type } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);
      const where: Prisma.ContractorWhereInput = {
        deletedAt: null,
        ...(type ? { type: String(type) as any } : {}),
        ...(search
          ? {
              OR: [
                { name: { contains: search } },
                { nameHindi: { contains: search } },
                { phone: { contains: search } },
              ],
            }
          : {}),
      };

      const [contractors, total] = await Promise.all([
        prisma.contractor.findMany({
          where,
          orderBy: { name: 'asc' },
          skip,
          take: limit,
        }),
        prisma.contractor.count({ where }),
      ]);

      return res.json({
        success: true,
        data: contractors,
        total,
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      console.error('Error fetching sub contractors:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/contractors/:id - Get sub contractor details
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
        return res.status(404).json({ success: false, error: 'Sub Contractor not found' });
      }

      return res.json({ success: true, data: contractor });
    } catch (error: any) {
      console.error('Error fetching sub contractor details:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/contractors - Create new sub contractor / labour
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
          phone: parsed.phone || null,
          address: parsed.address || null,
          pan: parsed.pan || null,
          panPhotoUrl: parsed.panPhotoUrl || null,
          aadharNumber: parsed.aadharNumber || null,
          aadharPhotoUrl: parsed.aadharPhotoUrl || null,
          bankPassbookPhotoUrl: parsed.bankPassbookPhotoUrl || null,
          bankName: parsed.bankName || null,
          accountNumber: parsed.accountNumber || null,
          ifscCode: parsed.ifscCode || null,
          gstin: parsed.gstin || null,
          defaultRate: new Prisma.Decimal(parsed.defaultRate || 0),
          totalMeasured: new Prisma.Decimal(0),
          totalPaid: new Prisma.Decimal(0),
          currentBalance: new Prisma.Decimal(0),
          createdBy: req.user?.id,
        },
      });

      return res.status(201).json({
        success: true,
        message: 'Sub Contractor profile created successfully',
        data: contractor,
      });
    } catch (error: any) {
      console.error('Error creating sub contractor:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/contractors/:id - Update sub contractor profile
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
          ...(parsed.pan !== undefined ? { pan: parsed.pan } : {}),
          ...(parsed.panPhotoUrl !== undefined ? { panPhotoUrl: parsed.panPhotoUrl } : {}),
          ...(parsed.aadharNumber !== undefined ? { aadharNumber: parsed.aadharNumber } : {}),
          ...(parsed.aadharPhotoUrl !== undefined ? { aadharPhotoUrl: parsed.aadharPhotoUrl } : {}),
          ...(parsed.bankPassbookPhotoUrl !== undefined ? { bankPassbookPhotoUrl: parsed.bankPassbookPhotoUrl } : {}),
          ...(parsed.bankName !== undefined ? { bankName: parsed.bankName } : {}),
          ...(parsed.accountNumber !== undefined ? { accountNumber: parsed.accountNumber } : {}),
          ...(parsed.ifscCode !== undefined ? { ifscCode: parsed.ifscCode } : {}),
          ...(parsed.gstin !== undefined ? { gstin: parsed.gstin } : {}),
          ...(parsed.defaultRate !== undefined
            ? { defaultRate: new Prisma.Decimal(parsed.defaultRate) }
            : {}),
        },
      });

      return res.json({ success: true, message: 'Sub Contractor profile updated successfully', data: updated });
    } catch (error: any) {
      console.error('Error updating sub contractor:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/contractors/:id - Soft delete sub contractor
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
        return res.status(404).json({ success: false, error: 'Sub Contractor not found' });
      }

      try {
        await prisma.contractor.delete({
          where: { id },
        });
      } catch (err) {
        if (!isForeignKeyError(err)) throw err;
        await prisma.contractor.update({
          where: { id },
          data: { deletedAt: new Date() },
        });
      }

      return res.json({ success: true, message: 'Sub Contractor deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting sub contractor:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
