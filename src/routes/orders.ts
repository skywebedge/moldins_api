import express, { Request, Response } from 'express';
import { z } from 'zod';
import { OrderStatus, AuditAction, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { getLatestProductionGradeMap, applyGradeMapToLineItems } from '../utils/productGradeSync';
import { archiveUniqueValue, isForeignKeyError, isUniqueConstraintError } from '../utils/deleteHelper';
import { logAuditNonBlocking } from '../utils/auditHelper';
import { invalidateFactoryDashboardCache } from './factory-dashboard';
import { invalidateCapacityKpisCache } from './production-capacity';

const router = express.Router();

router.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    res.on('finish', () => {
      if (res.statusCode < 400) {
        invalidateFactoryDashboardCache();
        invalidateCapacityKpisCache();
      }
    });
  }
  next();
});

const orderItemSchema = z.object({
  productId: z.string().min(1, 'उत्पाद चुनना आवश्यक है (Product is required)'),
  orderedQty: z.union([z.number(), z.string()]).refine((v) => Number(v) > 0, {
    message: 'ऑर्डर मात्रा शून्य से अधिक होनी चाहिए',
  }),
  rate: z.union([z.number(), z.string()]).refine((v) => Number(v) >= 0, {
    message: 'दर अमान्य है',
  }),
});

const orderSchema = z.object({
  orderNo: z.string().min(1, 'ऑर्डर नंबर आवश्यक है (Order number is required)'), // e.g. PO-118
  partyId: z.string().min(1, 'पार्टी चुनना आवश्यक है (Party is required)'),
  quotationId: z.string().optional().nullable(),
  orderDate: z.string().optional(),
  status: z.nativeEnum(OrderStatus).default(OrderStatus.PENDING),
  items: z.array(orderItemSchema).min(1, 'कम से कम एक आइटम आवश्यक है'),
});

// GET /api/orders - List paginated orders with delivery summary
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { partyId, status, startDate, endDate } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const where: Prisma.OrderWhereInput = {
        deletedAt: null,
        ...(partyId ? { partyId: String(partyId) } : {}),
        ...(status ? { status: status as OrderStatus } : {}),
        ...(startDate || endDate
          ? {
              orderDate: {
                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
              },
            }
          : {}),
        ...(search
          ? {
              OR: [
                { orderNo: { contains: search } },
                { party: { name: { contains: search } } },
              ],
            }
          : {}),
      };

      const [orders, total] = await Promise.all([
        prisma.order.findMany({
          where,
          orderBy: { orderDate: 'desc' },
          skip,
          take: limit,
          include: {
            party: {
              select: { id: true, name: true, nameHindi: true, phone: true, address: true },
            },
            quotation: {
              select: { id: true, quotationNo: true },
            },
            items: {
              include: {
                product: {
                  select: { id: true, name: true, code: true, unit: true, size: true, grade: true, currentStock: true },
                },
              },
            },
            challans: {
              where: { deletedAt: null },
              select: { id: true, challanNo: true, date: true, totalAmount: true },
            },
          },
        }),
        prisma.order.count({ where }),
      ]);

      const gradeMap = await getLatestProductionGradeMap(
        orders.flatMap((o) => o.items.map((it) => it.productId))
      );
      const syncedOrders = orders.map((o) => ({
        ...o,
        items: applyGradeMapToLineItems(o.items, gradeMap),
      }));

      return res.json({
        success: true,
        data: syncedOrders,
        total,
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      console.error('Error fetching orders:', error);
      return res.status(500).json({
        success: false,
        error: 'ऑर्डर्स लोड करने में त्रुटि (Error fetching orders)',
        details: error.message,
      });
    }
  }
);

// GET /api/orders/:id - Get single order details
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      const order = await prisma.order.findFirst({
        where: {
          OR: [{ id }, { orderNo: id }],
          deletedAt: null,
        },
        include: {
          party: true,
          quotation: true,
          items: {
            include: {
              product: true,
            },
          },
          challans: {
            where: { deletedAt: null },
            include: {
              vehicles: true,
              items: { include: { product: true } },
            },
          },
        },
      });

      if (!order) {
        return res.status(404).json({
          success: false,
          error: 'ऑर्डर नहीं मिला (Order not found)',
        });
      }

      const gradeMap = await getLatestProductionGradeMap([
        ...order.items.map((it) => it.productId),
        ...order.challans.flatMap((c) => c.items.map((it) => it.productId)),
      ]);

      return res.json({
        success: true,
        data: {
          ...order,
          items: applyGradeMapToLineItems(order.items, gradeMap),
          challans: order.challans.map((c) => ({
            ...c,
            items: applyGradeMapToLineItems(c.items, gradeMap),
          })),
        },
      });
    } catch (error: any) {
      console.error('Error fetching order details:', error);
      return res.status(500).json({
        success: false,
        error: 'ऑर्डर विवरण लोड करने में त्रुटि',
        details: error.message,
      });
    }
  }
);

// POST /api/orders - Create direct order (PO)
router.post(
  '/',
  requireAuth,
  requirePermission('canManageSales'),
  async (req: Request, res: Response) => {
    try {
      const parsed = orderSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          error: parsed.error.issues[0]?.message || 'मान्य डेटा दर्ज करें',
          details: parsed.error.issues,
        });
      }

      const data = parsed.data;

      // Check unique orderNo (clean up legacy soft-deleted order if present)
      const existingOrder = await prisma.order.findUnique({ where: { orderNo: data.orderNo } });
      if (existingOrder) {
        if (!existingOrder.deletedAt) {
          return res.status(400).json({
            success: false,
            error: `ऑर्डर नंबर ${data.orderNo} पहले से मौजूद है (Order number already exists)`,
          });
        }
        await prisma.order.delete({ where: { id: existingOrder.id } });
      }

      // Compute AUTO fields
      let totalOrderedPcs = new Prisma.Decimal(0);
      let totalAmount = new Prisma.Decimal(0);

      const itemsData = data.items.map((item) => {
        const qty = new Prisma.Decimal(item.orderedQty);
        const rate = new Prisma.Decimal(item.rate);
        const amount = qty.mul(rate);

        totalOrderedPcs = totalOrderedPcs.add(qty);
        totalAmount = totalAmount.add(amount);

        return {
          productId: item.productId,
          orderedQty: qty,
          deliveredQty: new Prisma.Decimal(0),
          pendingQty: qty, // AUTO: pending = ordered - 0
          rate,
          amount,
        };
      });

      const order = await prisma.$transaction(async (tx) => {
        const createdOrder = await tx.order.create({
          data: {
            orderNo: data.orderNo,
            partyId: data.partyId,
            quotationId: data.quotationId,
            orderDate: data.orderDate ? new Date(data.orderDate) : new Date(),
            status: data.status,
            totalOrderedPcs,
            totalDeliveredPcs: new Prisma.Decimal(0),
            pendingPcs: totalOrderedPcs,
            totalAmount,
            createdBy: (req as any).user?.name || 'Sales Operator',
            items: {
              create: itemsData,
            },
          },
          include: {
            party: true,
            items: { include: { product: true } },
          },
        });

        await tx.auditLog.create({
          data: {
            entityType: 'ORDER',
            entityId: createdOrder.id,
            action: AuditAction.CREATE,
            userId: (req as any).user?.id,
            userPhone: (req as any).user?.phone,
            userRole: (req as any).user?.role,
            newValues: {
              orderNo: createdOrder.orderNo,
              totalOrderedPcs: Number(totalOrderedPcs),
              totalAmount: Number(totalAmount),
            },
          },
        });

        return createdOrder;
      });

      return res.status(201).json({
        success: true,
        message: 'ऑर्डर (PO) सफलतापूर्वक दर्ज हुआ (Order recorded successfully)',
        data: order,
      });
    } catch (error: any) {
      console.error('Error creating order:', error);
      return res.status(500).json({
        success: false,
        error: 'ऑर्डर दर्ज करने में त्रुटि (Failed to record order)',
      });
    }
  }
);

// PUT /api/orders/:id and PUT /api/orders/:id/status - Update order status or details
router.put(
  ['/:id', '/:id/status'],
  requireAuth,
  requirePermission('canManageSales'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;

      const existing = await prisma.order.findFirst({
        where: {
          OR: [{ id }, { orderNo: id }],
          deletedAt: null,
        },
      });

      if (!existing) {
        return res.status(404).json({
          success: false,
          error: 'ऑर्डर नहीं मिला (Order not found)',
        });
      }

      const orderId = existing.id;

      if (b.orderNo && b.orderNo !== existing.orderNo) {
        const dupOrder = await prisma.order.findFirst({
          where: { orderNo: b.orderNo, id: { not: orderId } },
        });
        if (dupOrder) {
          if (!dupOrder.deletedAt) {
            return res.status(400).json({
              success: false,
              error: `ऑर्डर नंबर ${b.orderNo} पहले से मौजूद है (Order number already exists)`,
            });
          }
          await prisma.order.update({
            where: { id: dupOrder.id },
            data: { orderNo: archiveUniqueValue(dupOrder.orderNo, dupOrder.id) },
          });
        }
      }

      const updated = await prisma.order.update({
        where: { id: orderId },
        data: {
          ...(b.status ? { status: b.status } : {}),
          ...(b.orderNo ? { orderNo: b.orderNo } : {}),
          ...(b.partyId ? { partyId: b.partyId } : {}),
          ...(b.orderDate ? { orderDate: new Date(b.orderDate) } : {}),
          ...(b.totalOrderedPcs !== undefined ? { totalOrderedPcs: new Prisma.Decimal(Number(b.totalOrderedPcs) || 0) } : {}),
          ...(b.pendingPcs !== undefined ? { pendingPcs: new Prisma.Decimal(Number(b.pendingPcs) || 0) } : {}),
          ...(b.totalAmount !== undefined ? { totalAmount: new Prisma.Decimal(Number(b.totalAmount) || 0) } : {}),
        },
        include: { party: true, items: { include: { product: true } } },
      });

      // Update primary item if provided
      if (b.items && Array.isArray(b.items) && b.items.length > 0) {
        const item = b.items[0];
        if (item.productId) {
          await prisma.orderItem.deleteMany({ where: { orderId: orderId } });
          await prisma.orderItem.create({
            data: {
              orderId: orderId,
              productId: item.productId,
              orderedQty: Number(item.quantityPcs || item.orderedQty || b.totalOrderedPcs || 1),
              deliveredQty: 0,
              pendingQty: Number(item.quantityPcs || item.orderedQty || b.totalOrderedPcs || 1),
              rate: Number(item.rate || 0),
              amount: Number(item.amount || Number(item.quantityPcs || item.orderedQty || b.totalOrderedPcs || 1) * Number(item.rate || 0)),
            },
          });
        }
      }

      const refreshed = await prisma.order.findUnique({
        where: { id: orderId },
        include: { party: true, items: { include: { product: true } } },
      });

      return res.json({
        success: true,
        message: 'Order updated successfully',
        data: refreshed,
      });
    } catch (error: any) {
      if (isUniqueConstraintError(error)) {
        return res.status(400).json({
          success: false,
          error: 'ऑर्डर नंबर पहले से मौजूद है (Order number already exists)',
        });
      }
      console.error('Error updating order:', error);
      return res.status(500).json({
        success: false,
        error: 'ऑर्डर अपडेट करने में त्रुटि',
        details: error.message,
      });
    }
  }
);

// DELETE /api/orders/:id - Permanently delete order
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canManageSales'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      const existing = await prisma.order.findUnique({ where: { id } });
      if (!existing || existing.deletedAt) {
        return res.status(404).json({
          success: false,
          error: 'ऑर्डर नहीं मिला (Order not found)',
        });
      }

      let action: AuditAction = AuditAction.DELETE;
      try {
        await prisma.order.delete({
          where: { id },
        });
      } catch (err) {
        if (!isForeignKeyError(err)) throw err;
        action = AuditAction.SOFT_DELETE;
        await prisma.order.update({
          where: { id },
          data: {
            deletedAt: new Date(),
            orderNo: archiveUniqueValue(existing.orderNo, id),
          },
        });
      }

      await logAuditNonBlocking({
        entityType: 'ORDER',
        entityId: id,
        action,
        userId: (req as any).user?.id,
        userPhone: (req as any).user?.phone,
        userRole: (req as any).user?.role,
        previousValues: existing,
      });

      return res.json({
        success: true,
        message: 'ऑर्डर हटा दिया गया (Order deleted)',
      });
    } catch (error: any) {
      console.error('Error deleting order:', error);
      return res.status(500).json({
        success: false,
        error: 'ऑर्डर हटाने में त्रुटि',
        details: error.message,
      });
    }
  }
);

export default router;
