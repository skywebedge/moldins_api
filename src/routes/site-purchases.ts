import express, { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

const router = express.Router();

const purchaseItemSchema = z.object({
  itemName: z.string().min(1, 'सामग्री/उपकरण का नाम आवश्यक है (Item name is required)'),
  quantity: z.number().positive('मात्रा 0 से अधिक होनी चाहिए (Quantity must be > 0)'),
  unit: z.string().default('nos'),
  rate: z.number().min(0, 'दर 0 या अधिक होनी चाहिए (Rate must be >= 0)'),
});

const sitePurchaseSchema = z.object({
  siteId: z.string().min(1, 'साइट चयन आवश्यक है (Site is required)'),
  challanNo: z.string().min(1, 'आवक चालान नंबर आवश्यक है (Challan number is required)'),
  date: z.string().optional(),
  supplierId: z.string().optional(),
  supplierName: z.string().optional(),
  gstNo: z.string().optional(),
  address: z.string().optional(),
  paymentMode: z.enum(['CASH', 'CREDIT', 'BANK', 'ONLINE']).default('CASH'),
  loadingCharges: z.number().min(0).default(0),
  items: z.array(purchaseItemSchema).min(1, 'कम से कम एक सामग्री दर्ज करें (At least 1 item required)'),
  photoUrl: z.string().optional(),
  isGpsMissing: z.boolean().default(false),
});

// GET /api/site-purchases - List paginated purchases (with optional siteId / search filter)
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);
      const user = req.user!;
      const whereClause: Prisma.SitePurchaseWhereInput = {
        deletedAt: null,
        ...(siteId ? { siteId: String(siteId) } : {}),
        ...(search
          ? {
              OR: [
                { challanNo: { contains: search } },
                { supplierName: { contains: search } },
                { site: { name: { contains: search } } },
                { items: { some: { itemName: { contains: search } } } },
              ],
            }
          : {}),
      };

      if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
        whereClause.siteId = { in: user.assignedSiteIds };
      }

      const [purchases, agg] = await Promise.all([
        prisma.sitePurchase.findMany({
          where: whereClause,
          skip,
          take: limit,
          select: {
            id: true,
            siteId: true,
            challanNo: true,
            date: true,
            supplierName: true,
            gstNo: true,
            address: true,
            paymentMode: true,
            loadingCharges: true,
            itemsAmount: true,
            totalAmount: true,
            photoUrl: true,
            isGpsMissing: true,
            site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
            items: {
              select: { id: true, itemName: true, quantity: true, unit: true, rate: true, amount: true },
            },
          },
          orderBy: { date: 'desc' },
        }),
        prisma.sitePurchase.aggregate({
          where: whereClause,
          _sum: { totalAmount: true },
          _count: { id: true },
        }),
      ]);

      const total = agg._count.id;

      return res.json({
        success: true,
        data: purchases,
        total,
        pagination: buildPaginationMeta(page, limit, total),
        summary: {
          totalCount: total,
          totalPurchasedAmount: Number(agg._sum.totalAmount || 0),
        },
      });
    } catch (error: any) {
      console.error('Error fetching site purchases:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/site-purchases/inventory/:siteId - List paginated inventory of a specific site (or ALL)
router.get(
  '/inventory/:siteId',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId } = req.params;
      const { page, limit, skip, search } = parsePagination(req.query);
      const user = req.user!;

      const whereClause: Prisma.SiteInventoryWhereInput = {
        deletedAt: null,
        ...(siteId && siteId !== 'ALL' ? { siteId } : {}),
        ...(search
          ? {
              OR: [
                { itemName: { contains: search } },
                { category: { contains: search } },
              ],
            }
          : {}),
      };

      if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
        whereClause.siteId = { in: user.assignedSiteIds };
      }

      const [inventories, agg] = await Promise.all([
        prisma.siteInventory.findMany({
          where: whereClause,
          skip,
          take: limit,
          select: {
            id: true,
            siteId: true,
            itemName: true,
            category: true,
            currentStock: true,
            unit: true,
            minStock: true,
            lastPurchasedAt: true,
            site: { select: { id: true, name: true, nameHindi: true } },
          },
          orderBy: { itemName: 'asc' },
        }),
        prisma.siteInventory.aggregate({
          where: whereClause,
          _sum: { currentStock: true },
          _count: { id: true },
        }),
      ]);

      const total = agg._count.id;

      return res.json({
        success: true,
        data: inventories,
        total,
        pagination: buildPaginationMeta(page, limit, total),
        summary: {
          totalItems: total,
          totalStockCount: Number(agg._sum.currentStock || 0),
        },
      });
    } catch (error: any) {
      console.error('Error fetching site inventory:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/site-purchases/:id - Get specific purchase details
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const purchase = await prisma.sitePurchase.findFirst({
        where: { id, deletedAt: null },
        include: {
          site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true, department: true, location: true } },
          items: { select: { id: true, itemName: true, quantity: true, unit: true, rate: true, amount: true } },
        },
      });

      if (!purchase) {
        return res.status(404).json({ success: false, error: 'चालान नहीं मिला (Purchase not found)' });
      }

      return res.json({ success: true, data: purchase });
    } catch (error: any) {
      console.error('Error fetching site purchase:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-purchases - Record Purchase Challan + AUTO Calculate + AUTO Create/Update SiteInventory
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const parsed = sitePurchaseSchema.parse(req.body);

      // Site Supervisor site isolation check
      if (req.user?.permissions.isRestrictedToAssignedSites && req.user.assignedSiteIds?.length > 0) {
        if (!req.user.assignedSiteIds.includes(parsed.siteId)) {
          return res.status(403).json({
            success: false,
            message: 'केवल अपनी आवंटित साइट के लिए खरीद चालान दर्ज करने की अनुमति है (Restricted to assigned site)',
            code: 'FORBIDDEN_SITE_ISOLATION',
          });
        }
      }

      // Verify site exists
      const site = await prisma.site.findFirst({
        where: { id: parsed.siteId, deletedAt: null },
      });
      if (!site) {
        return res.status(404).json({ success: false, error: 'साइट नहीं मिली (Site not found)' });
      }

      // Calculate itemsAmount and totalAmount
      let itemsAmount = 0;
      const calculatedItems = parsed.items.map((it) => {
        const amt = it.quantity * it.rate;
        itemsAmount += amt;
        return {
          itemName: it.itemName.trim(),
          quantity: new Prisma.Decimal(it.quantity),
          unit: it.unit || 'nos',
          rate: new Prisma.Decimal(it.rate),
          amount: new Prisma.Decimal(amt.toFixed(2)),
        };
      });

      const loadingCharges = parsed.loadingCharges || 0;
      const totalAmount = itemsAmount + loadingCharges;
      const purchaseDate = parsed.date ? new Date(parsed.date) : new Date();

      const createdPurchase = await prisma.$transaction(async (tx) => {
        // 1. Create SitePurchase record
        const purchase = await tx.sitePurchase.create({
          data: {
            siteId: parsed.siteId,
            challanNo: parsed.challanNo,
            date: purchaseDate,
            supplierId: parsed.supplierId,
            supplierName: parsed.supplierName,
            gstNo: parsed.gstNo,
            address: parsed.address,
            paymentMode: parsed.paymentMode,
            loadingCharges: new Prisma.Decimal(loadingCharges.toFixed(2)),
            itemsAmount: new Prisma.Decimal(itemsAmount.toFixed(2)),
            totalAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
            photoUrl: parsed.photoUrl,
            isGpsMissing: parsed.isGpsMissing,
            createdBy: req.user?.id,
            items: {
              create: calculatedItems,
            },
          },
          include: { items: true },
        });

        // 2. Automatically update or create SiteInventory for each item
        for (const it of parsed.items) {
          const itemTrimmed = it.itemName.trim();
          const existingInv = await tx.siteInventory.findUnique({
            where: {
              siteId_itemName: {
                siteId: parsed.siteId,
                itemName: itemTrimmed,
              },
            },
          });

          if (existingInv) {
            await tx.siteInventory.update({
              where: { id: existingInv.id },
              data: {
                currentStock: {
                  increment: new Prisma.Decimal(it.quantity),
                },
                lastPurchasedAt: purchaseDate,
                unit: it.unit || existingInv.unit,
              },
            });
          } else {
            await tx.siteInventory.create({
              data: {
                siteId: parsed.siteId,
                itemName: itemTrimmed,
                unit: it.unit || 'nos',
                currentStock: new Prisma.Decimal(it.quantity),
                minStock: new Prisma.Decimal(0),
                lastPurchasedAt: purchaseDate,
                createdBy: req.user?.id,
              },
            });
          }

          // 3. Immutable Stock Movement
          await tx.stockMovement.create({
            data: {
              itemType: 'RAW_MATERIAL',
              itemId: purchase.id,
              movementType: 'INWARD',
              quantity: new Prisma.Decimal(it.quantity),
              unit: it.unit || 'nos',
              rate: new Prisma.Decimal(it.rate),
              referenceType: 'SITE_PURCHASE',
              referenceId: purchase.id,
              notes: `साइट इनवर्ड खरीद चालान #${parsed.challanNo}: ${itemTrimmed}`,
              createdBy: req.user?.id,
            },
          });
        }

        // 4. Audit Log
        await tx.auditLog.create({
          data: {
            entityType: 'SITE_PURCHASE',
            entityId: purchase.id,
            action: 'CREATE',
            userId: req.user?.id || 'system',
            userPhone: req.user?.phone || 'unknown',
            userRole: req.user?.role || 'SUPERVISOR',
            newValues: JSON.stringify({
              siteId: parsed.siteId,
              challanNo: parsed.challanNo,
              totalAmount,
              itemCount: parsed.items.length,
            }),
          },
        });

        return purchase;
      });

      return res.status(201).json({
        success: true,
        message: 'साइट आवक चालान दर्ज हुआ एवं साइट इन्वेंट्री स्टॉक स्वचालित अपडेट किया गया',
        data: createdPurchase,
      });
    } catch (error: any) {
      console.error('Error recording site purchase:', error);
      return res.status(400).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/site-purchases/:id - Edit site purchase
router.put(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.sitePurchase.update({
        where: { id },
        data: {
          ...(b.supplierName !== undefined ? { supplierName: b.supplierName } : {}),
          ...(b.challanNo !== undefined ? { challanNo: b.challanNo } : {}),
          ...(b.gstNo !== undefined ? { gstNo: b.gstNo || null } : {}),
          ...(b.address !== undefined ? { address: b.address || null } : {}),
          ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
          ...(b.loadingCharges !== undefined ? { loadingCharges: Number(b.loadingCharges) } : {}),
          ...(b.totalAmount !== undefined ? { totalAmount: Number(b.totalAmount) } : {}),
          ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
        },
      });
      return res.json({ success: true, data: updated, message: 'खरीद चालान सफलतापूर्वक संशोधित किया गया' });
    } catch (error: any) {
      console.error('Error updating site purchase:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/site-purchases/:id - Soft delete
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.sitePurchase.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'खरीद चालान सफलतापूर्वक हटाया गया' });
    } catch (error: any) {
      console.error('Error deleting site purchase:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
