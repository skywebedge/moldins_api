import express, { Request, Response } from 'express';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';

const router = express.Router();

// GET /api/factory-reports/all - Aggregated factory reports data
router.get(
  '/all',
  requireAuth,
  requirePermission('canViewReports'),
  async (_req: Request, res: Response) => {
    try {
      const [
        productions,
        products,
        rawMaterials,
        breakages,
        electricity,
        subContracts,
        challans,
        parties,
      ] = await Promise.all([
        prisma.dailyProduction.findMany({
          where: { deletedAt: null },
          include: { product: true },
          orderBy: { productionDate: 'desc' },
          take: 50,
        }),
        prisma.product.findMany({
          where: { deletedAt: null },
          orderBy: { name: 'asc' },
        }),
        prisma.rawMaterial.findMany({
          where: { deletedAt: null },
          orderBy: { name: 'asc' },
        }),
        prisma.mouldBreakage.findMany({
          where: { deletedAt: null },
          orderBy: { breakageDate: 'desc' },
          take: 50,
        }),
        prisma.electricityReading.findMany({
          where: { deletedAt: null },
          orderBy: { readingDate: 'desc' },
          take: 50,
        }),
        prisma.subContractorLedger.findMany({
          where: { deletedAt: null },
          include: { subContractor: true },
          orderBy: { date: 'desc' },
          take: 50,
        }),
        prisma.deliveryChallan.findMany({
          where: { deletedAt: null },
          include: { party: true, items: { include: { product: true } }, vehicles: true },
          orderBy: { date: 'desc' },
          take: 50,
        }),
        prisma.party.findMany({
          where: { deletedAt: null },
          orderBy: { name: 'asc' },
        }),
      ]);

      return res.json({
        success: true,
        data: {
          productions,
          products,
          rawMaterials,
          breakages,
          electricity,
          subContracts,
          challans,
          parties,
        },
      });
    } catch (error: any) {
      console.error('Error fetching factory reports:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
