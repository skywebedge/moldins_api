import express, { Request, Response } from 'express';
import { requireAuth, requirePermission } from '../middleware/auth';
import prisma from '../prisma';
import { calculateProductionCapacity } from '../services/productionCapacity';
import { getLatestProductionGradeMap } from '../utils/productGradeSync';

const router = express.Router();

let cachedKpis: { data: any; timestamp: number } | null = null;
const KPIS_CACHE_TTL_MS = 60 * 1000;

export function invalidateCapacityKpisCache() {
  cachedKpis = null;
}

// GET /api/production-capacity/calculate
router.get(
  '/calculate',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const productId = req.query.productId as string;
      const targetPieces = req.query.targetPieces ? parseInt(req.query.targetPieces as string, 10) : 0;
      const grade = req.query.grade as string | undefined;

      if (!productId) {
        return res.status(400).json({ success: false, error: 'Product ID is required' });
      }

      const result = await calculateProductionCapacity(productId, targetPieces, grade);
      return res.json({ success: true, data: result });
    } catch (err: any) {
      console.error('Error calculating production capacity:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  }
);

// GET /api/production-capacity/dashboard-kpis - Multi-product summary for Owner Dashboard
router.get(
  '/dashboard-kpis',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (_req: Request, res: Response) => {
    try {
      const now = Date.now();
      if (cachedKpis && now - cachedKpis.timestamp < KPIS_CACHE_TTL_MS) {
        return res.json({
          success: true,
          data: cachedKpis.data,
          cached: true,
        });
      }

      const products = await prisma.product.findMany({
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
      });

      // Calculate pending orders per product: (Total Ordered - Total Dispatched)
      const orders = await prisma.order.findMany({
        where: { deletedAt: null },
        include: { items: true },
      });

      const challans = await prisma.deliveryChallan.findMany({
        where: { deletedAt: null },
        include: { items: true },
      });

      const productOrderMap = new Map<string, number>();
      orders.forEach((o) => {
        o.items.forEach((it) => {
          const current = productOrderMap.get(it.productId) || 0;
          productOrderMap.set(it.productId, current + Number(it.orderedQty || 0));
        });
      });

      const productDispatchMap = new Map<string, number>();
      challans.forEach((c) => {
        c.items.forEach((it) => {
          const current = productDispatchMap.get(it.productId) || 0;
          productDispatchMap.set(it.productId, current + Number(it.pieces || 0));
        });
      });

      const gradeMap = await getLatestProductionGradeMap(products.map((p) => p.id));

      const capResults = await Promise.all(
        products.map(async (prod) => {
          const ordered = productOrderMap.get(prod.id) || 0;
          const dispatched = productDispatchMap.get(prod.id) || 0;
          const pendingOrder = Math.max(0, ordered - dispatched);
          let cap = null;
          try {
            cap = await calculateProductionCapacity(prod.id, pendingOrder);
          } catch {
            cap = null;
          }
          return { prod, pendingOrder, cap };
        })
      );

      let totalAlerts = 0;
      const productRows = capResults.map(({ prod, pendingOrder, cap }) => {
        const canMake = cap?.possiblePieces || 0;
        const stockInRegister = Number(prod.currentStock || 0);
        const shortBy = Math.max(0, pendingOrder - canMake);
        const hasAlert = pendingOrder > canMake;
        if (hasAlert) totalAlerts++;

        return {
          productId: prod.id,
          productName: prod.name,
          grade: gradeMap.get(prod.id) || prod.grade,
          size: prod.size,
          pendingOrder,
          canMake,
          stockInRegister,
          shortBy,
          hasAlert,
          hasRecipe: cap?.hasRecipe ?? false,
          limitingMaterial: cap?.limitingMaterial?.name || '—',
          shortageList: cap?.shortageList || [],
        };
      });

      const responseData = {
        products: productRows,
        totalAlerts,
        hasRedAlert: totalAlerts > 0,
      };
      cachedKpis = { data: responseData, timestamp: Date.now() };

      return res.json({
        success: true,
        data: responseData,
      });
    } catch (err: any) {
      console.error('Error fetching capacity dashboard KPIs:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  }
);

export default router;
