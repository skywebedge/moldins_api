import express, { Request, Response } from 'express';
import { z } from 'zod';
import { QuotationStatus, OrderStatus, AuditAction, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { getLatestProductionGradeMap, applyGradeMapToLineItems } from '../utils/productGradeSync';
import { archiveUniqueValue, isForeignKeyError, isUniqueConstraintError, nextSequentialNumber } from '../utils/deleteHelper';
import { logAuditNonBlocking } from '../utils/auditHelper';

const router = express.Router();

const quotationItemSchema = z.object({
  productId: z.string().min(1, 'उत्पाद चुनना आवश्यक है (Product is required)'),
  quantity: z.union([z.number(), z.string()]).refine((v) => Number(v) > 0, {
    message: 'मात्रा शून्य से अधिक होनी चाहिए (Quantity must be > 0)',
  }),
  rate: z.union([z.number(), z.string()]).refine((v) => Number(v) >= 0, {
    message: 'दर अमान्य है (Rate must be >= 0)',
  }),
});

const quotationSchema = z.object({
  quotationNo: z.string().optional(),
  partyId: z.string().min(1, 'पार्टी चुनना आवश्यक है (Party is required)'),
  date: z.string().optional(),
  status: z.nativeEnum(QuotationStatus).default(QuotationStatus.DRAFT),
  gstNo: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  advanceAmount: z.union([z.number(), z.string()]).default(0),
  gstAmount: z.union([z.number(), z.string()]).default(0),
  terms: z.string().optional().nullable(),
  items: z.array(quotationItemSchema).min(1, 'कम से कम एक आइटम आवश्यक है (At least 1 item required)'),
});

// Helper: Generate unique Quotation number
async function generateQuotationNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `QT-${year}-`;
  const existing = await prisma.quotation.findMany({
    where: { quotationNo: { startsWith: prefix } },
    select: { quotationNo: true },
  });
  return nextSequentialNumber(
    prefix,
    existing.map((q) => q.quotationNo),
    4,
    0
  );
}

// GET /api/quotations - List paginated quotations
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { partyId, status, startDate, endDate } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const where: Prisma.QuotationWhereInput = {
        deletedAt: null,
        ...(partyId ? { partyId: String(partyId) } : {}),
        ...(status ? { status: status as QuotationStatus } : {}),
        ...(startDate || endDate
          ? {
              date: {
                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
              },
            }
          : {}),
        ...(search
          ? {
              OR: [
                { quotationNo: { contains: search } },
                { party: { name: { contains: search } } },
              ],
            }
          : {}),
      };

      const [quotations, total] = await Promise.all([
        prisma.quotation.findMany({
          where,
          orderBy: { date: 'desc' },
          skip,
          take: limit,
          include: {
            party: {
              select: { id: true, name: true, nameHindi: true, phone: true, address: true, gstin: true },
            },
            items: {
              include: {
                product: {
                  select: { id: true, name: true, code: true, unit: true, size: true, grade: true },
                },
              },
            },
          },
        }),
        prisma.quotation.count({ where }),
      ]);

      const gradeMap = await getLatestProductionGradeMap(
        quotations.flatMap((q) => q.items.map((it) => it.productId))
      );
      const syncedQuotations = quotations.map((q) => ({
        ...q,
        items: applyGradeMapToLineItems(q.items, gradeMap),
      }));

      return res.json({
        success: true,
        data: syncedQuotations,
        total,
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      console.error('Error fetching quotations:', error);
      return res.status(500).json({
        success: false,
        error: 'कोटेशन सूची लोड करने में त्रुटि (Error fetching quotations)',
        details: error.message,
      });
    }
  }
);

// GET /api/quotations/:id - Get single quotation
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      const quotation = await prisma.quotation.findFirst({
        where: {
          OR: [{ id }, { quotationNo: id }],
          deletedAt: null,
        },
        include: {
          party: true,
          items: {
            include: {
              product: true,
            },
          },
          orders: {
            select: { id: true, orderNo: true, status: true, totalOrderedPcs: true, pendingPcs: true },
          },
        },
      });

      if (!quotation) {
        return res.status(404).json({
          success: false,
          error: 'कोटेशन नहीं मिला (Quotation not found)',
        });
      }

      const gradeMap = await getLatestProductionGradeMap(
        quotation.items.map((it) => it.productId)
      );

      return res.json({
        success: true,
        data: {
          ...quotation,
          items: applyGradeMapToLineItems(quotation.items, gradeMap),
        },
      });
    } catch (error: any) {
      console.error('Error fetching quotation:', error);
      return res.status(500).json({
        success: false,
        error: 'कोटेशन विवरण लोड करने में त्रुटि (Error fetching quotation details)',
        details: error.message,
      });
    }
  }
);

// POST /api/quotations - Create quotation with AUTO calculations
router.post(
  '/',
  requireAuth,
  requirePermission('canManageSales'),
  async (req: Request, res: Response) => {
    try {
      const parsed = quotationSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          error: parsed.error.issues[0]?.message || 'मान्य डेटा दर्ज करें',
          details: parsed.error.issues,
        });
      }

      const data = parsed.data;

      // Verify Party
      const party = await prisma.party.findUnique({ where: { id: data.partyId } });
      if (!party) {
        return res.status(404).json({
          success: false,
          error: 'पार्टी नहीं मिली (Party not found)',
        });
      }

      // Compute AUTO Amounts for Items
      let subTotal = new Prisma.Decimal(0);
      const calculatedItems = data.items.map((item) => {
        const qty = new Prisma.Decimal(item.quantity);
        const rate = new Prisma.Decimal(item.rate);
        const amount = qty.mul(rate);
        subTotal = subTotal.add(amount);

        return {
          productId: item.productId,
          quantity: qty,
          rate,
          amount,
        };
      });

      // AUTO: totalAmount = subTotal + gstAmount
      const gstAmount = new Prisma.Decimal(data.gstAmount || 0);
      const totalAmount = subTotal.add(gstAmount);

      // AUTO: balanceAmount = totalAmount - advanceAmount
      const advanceAmount = new Prisma.Decimal(data.advanceAmount || 0);
      const balanceAmount = totalAmount.sub(advanceAmount);

      const quotationNo = data.quotationNo || (await generateQuotationNumber());
      if (data.quotationNo) {
        const dupQuote = await prisma.quotation.findUnique({ where: { quotationNo } });
        if (dupQuote) {
          if (!dupQuote.deletedAt) {
            return res.status(400).json({
              success: false,
              error: `कोटेशन नंबर ${quotationNo} पहले से मौजूद है (Quotation number already exists)`,
            });
          }
          await prisma.quotation.delete({ where: { id: dupQuote.id } });
        }
      }

      const quotation = await prisma.$transaction(async (tx) => {
        const quote = await tx.quotation.create({
          data: {
            quotationNo,
            partyId: data.partyId,
            date: data.date ? new Date(data.date) : new Date(),
            status: data.status,
            gstNo: data.gstNo || party.gstin,
            address: data.address || party.address,
            subTotal,
            gstAmount,
            totalAmount,
            advanceAmount,
            balanceAmount,
            terms: data.terms || 'भुगतान: 50% एडवांस, शेष डिलीवरी पर। वैधता: 15 दिन।',
            createdBy: (req as any).user?.name || 'Sales Operator',
            items: {
              create: calculatedItems,
            },
          },
          include: {
            party: true,
            items: {
              include: { product: true },
            },
          },
        });

        await tx.auditLog.create({
          data: {
            entityType: 'QUOTATION',
            entityId: quote.id,
            action: AuditAction.CREATE,
            userId: (req as any).user?.id,
            userPhone: (req as any).user?.phone,
            userRole: (req as any).user?.role,
            newValues: {
              quotationNo: quote.quotationNo,
              party: party.name,
              totalAmount: Number(totalAmount),
              itemsCount: calculatedItems.length,
            },
          },
        });

        return quote;
      });

      return res.status(201).json({
        success: true,
        message: 'कोटेशन सफलतापूर्वक बनाया गया (Quotation created successfully)',
        data: quotation,
      });
    } catch (error: any) {
      console.error('Error creating quotation:', error);
      return res.status(500).json({
        success: false,
        error: 'कोटेशन बनाने में त्रुटि (Failed to create quotation)',
        details: error.message,
      });
    }
  }
);

// PUT or POST /api/quotations/:id/convert-to-order - Convert quotation into purchase order (PO)
const convertToOrderHandler = async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { orderNo } = req.body;

      const quotation = await prisma.quotation.findFirst({
        where: {
          OR: [{ id }, { quotationNo: id }],
          deletedAt: null,
        },
        include: { items: true, party: true },
      });

      if (!quotation) {
        return res.status(404).json({
          success: false,
          error: 'कोटेशन नहीं मिला (Quotation not found)',
        });
      }

      const quotationId = quotation.id;

      // Generate order number if not passed (e.g. PO-118)
      let finalOrderNo = orderNo;
      if (!finalOrderNo) {
        const existingOrders = await prisma.order.findMany({
          where: { orderNo: { startsWith: 'PO-' } },
          select: { orderNo: true },
        });
        finalOrderNo = nextSequentialNumber(
          'PO-',
          existingOrders.map((o) => o.orderNo),
          0,
          100
        );
      } else {
        const dupOrder = await prisma.order.findUnique({ where: { orderNo: finalOrderNo } });
        if (dupOrder) {
          if (!dupOrder.deletedAt) {
            return res.status(400).json({
              success: false,
              error: `ऑर्डर नंबर ${finalOrderNo} पहले से मौजूद है (Order number already exists)`,
            });
          }
          await prisma.order.update({
            where: { id: dupOrder.id },
            data: { orderNo: archiveUniqueValue(dupOrder.orderNo, dupOrder.id) },
          });
        }
      }

      const result = await prisma.$transaction(async (tx) => {
        // 1. Update quotation status
        await tx.quotation.update({
          where: { id: quotationId },
          data: { status: QuotationStatus.CONVERTED_TO_ORDER },
        });

        // 2. Compute order totals
        let totalOrderedPcs = new Prisma.Decimal(0);
        let totalAmount = new Prisma.Decimal(0);

        const orderItemsData = quotation.items.map((item) => {
          totalOrderedPcs = totalOrderedPcs.add(item.quantity);
          totalAmount = totalAmount.add(item.amount);

          return {
            productId: item.productId,
            orderedQty: item.quantity,
            deliveredQty: new Prisma.Decimal(0),
            pendingQty: item.quantity, // AUTO: pending = ordered - 0
            rate: item.rate,
            amount: item.amount,
          };
        });

        // 3. Create Order
        const order = await tx.order.create({
          data: {
            orderNo: finalOrderNo,
            partyId: quotation.partyId,
            quotationId: quotation.id,
            status: OrderStatus.PENDING,
            totalOrderedPcs,
            totalDeliveredPcs: new Prisma.Decimal(0),
            pendingPcs: totalOrderedPcs,
            totalAmount,
            createdBy: (req as any).user?.name || 'Sales Operator',
            items: {
              create: orderItemsData,
            },
          },
          include: {
            items: { include: { product: true } },
            party: true,
          },
        });

        // 4. Audit Log
        await tx.auditLog.create({
          data: {
            entityType: 'ORDER',
            entityId: order.id,
            action: AuditAction.CREATE,
            userId: (req as any).user?.id,
            userPhone: (req as any).user?.phone,
            userRole: (req as any).user?.role,
            newValues: {
              orderNo: order.orderNo,
              quotationNo: quotation.quotationNo,
              totalOrderedPcs: Number(totalOrderedPcs),
              totalAmount: Number(totalAmount),
            },
          },
        });

        return order;
      });

      return res.json({
        success: true,
        message: `कोटेशन को ऑर्डर #${result.orderNo} में बदल दिया गया (Converted to Order successfully)`,
        data: result,
        order: result,
      });
    } catch (error: any) {
      console.error('Error converting quotation to order:', error);
      return res.status(500).json({
        success: false,
        error: 'ऑर्डर में बदलने में त्रुटि (Failed to convert quotation to order)',
        details: error.message,
      });
    }
};

// PUT /api/quotations/:id - Update quotation metadata/status and items
router.put(
  '/:id',
  requireAuth,
  requirePermission('canManageSales'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;

      const existing = await prisma.quotation.findFirst({
        where: {
          OR: [{ id }, { quotationNo: id }],
          deletedAt: null,
        },
      });

      if (!existing) {
        return res.status(404).json({ success: false, error: 'Quotation not found' });
      }

      const quotationId = existing.id;

      const combinedTerms =
        b.terms !== undefined
          ? b.terms || null
          : b.paymentTerms !== undefined || b.deliveryTerms !== undefined || b.notes !== undefined
          ? [b.paymentTerms, b.deliveryTerms, b.notes].filter(Boolean).join(' | ') || null
          : undefined;

      const updated = await prisma.quotation.update({
        where: { id: quotationId },
        data: {
          ...(b.status ? { status: b.status } : {}),
          ...(b.partyId ? { partyId: b.partyId } : {}),
          ...(b.date ? { date: new Date(b.date) } : {}),
          ...(b.gstNo !== undefined ? { gstNo: b.gstNo || null } : {}),
          ...(b.address !== undefined ? { address: b.address || null } : {}),
          ...(combinedTerms !== undefined ? { terms: combinedTerms } : {}),
          ...(b.totalAmount !== undefined ? { totalAmount: new Prisma.Decimal(Number(b.totalAmount) || 0) } : {}),
        },
        include: { party: true, items: { include: { product: true } } },
      });

      // Update item if provided
      if (b.items && Array.isArray(b.items) && b.items.length > 0) {
        const item = b.items[0];
        if (item.productId) {
          await prisma.quotationItem.deleteMany({ where: { quotationId: quotationId } });
          await prisma.quotationItem.create({
            data: {
              quotationId: quotationId,
              productId: item.productId,
              quantity: Number(item.quantityPcs || item.quantity || 1),
              rate: Number(item.rate || 0),
              amount: Number(item.amount || Number(item.quantityPcs || item.quantity || 1) * Number(item.rate || 0)),
            },
          });
        }
      }

      const refreshed = await prisma.quotation.findUnique({
        where: { id: quotationId },
        include: { party: true, items: { include: { product: true } } },
      });

      return res.json({ success: true, data: refreshed, message: 'Quotation updated successfully' });
    } catch (error: any) {
      console.error('Error updating quotation:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put('/:id/convert-to-order', requireAuth, requirePermission('canManageSales'), convertToOrderHandler);
router.post('/:id/convert-to-order', requireAuth, requirePermission('canManageSales'), convertToOrderHandler);
router.put('/:id/convert', requireAuth, requirePermission('canManageSales'), convertToOrderHandler);
router.post('/:id/convert', requireAuth, requirePermission('canManageSales'), convertToOrderHandler);

// DELETE /api/quotations/:id - Permanently delete quotation
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canManageSales'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      const existing = await prisma.quotation.findUnique({ where: { id } });
      if (!existing || existing.deletedAt) {
        return res.status(404).json({
          success: false,
          error: 'कोटेशन नहीं मिला (Quotation not found)',
        });
      }

      let action: AuditAction = AuditAction.DELETE;
      try {
        await prisma.quotation.delete({
          where: { id },
        });
      } catch (err) {
        if (!isForeignKeyError(err)) throw err;
        action = AuditAction.SOFT_DELETE;
        await prisma.quotation.update({
          where: { id },
          data: {
            deletedAt: new Date(),
            quotationNo: archiveUniqueValue(existing.quotationNo, id),
          },
        });
      }

      await logAuditNonBlocking({
        entityType: 'QUOTATION',
        entityId: id,
        action,
        userId: (req as any).user?.id,
        userPhone: (req as any).user?.phone,
        userRole: (req as any).user?.role,
        previousValues: existing,
      });

      return res.json({
        success: true,
        message: 'कोटेशन हटा दिया गया (Quotation deleted)',
      });
    } catch (error: any) {
      console.error('Error deleting quotation:', error);
      return res.status(500).json({
        success: false,
        error: 'कोटेशन हटाने में त्रुटि (Failed to delete quotation)',
        details: error.message,
      });
    }
  }
);

export default router;
