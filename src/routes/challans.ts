import express, { Request, Response } from 'express';
import { z } from 'zod';
import {
  PaymentMode,
  StockMovementType,
  StockItemType,
  OrderStatus,
  AuditAction,
  Prisma,
} from '@prisma/client';
import prisma from '../prisma';
import { paymentModeField } from '../utils/paymentMode';
import { requireAuth, requirePermission } from '../middleware/auth';
import { syncProductStock } from './daily-production';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { getLatestProductionGradeMap, applyGradeMapToLineItems } from '../utils/productGradeSync';
import { nextSequentialNumber } from '../utils/deleteHelper';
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

const challanVehicleSchema = z.object({
  vehicleType: z.string().default('Tractor'),
  vehicleNumber: z.string().optional().default(''),
  grossWeight: z.union([z.number(), z.string()]).default(0),
  emptyTrolley: z.union([z.number(), z.string()]).default(0),
});

const challanItemSchema = z.object({
  productId: z.string().min(1, 'उत्पाद चुनना आवश्यक है (Product is required)'),
  pieces: z.union([z.number(), z.string()]).refine((v) => Number(v) > 0, {
    message: 'नग शून्य से अधिक होने चाहिए (Pieces must be > 0)',
  }),
  rate: z.union([z.number(), z.string()]).refine((v) => Number(v) >= 0, {
    message: 'दर अमान्य है',
  }),
});

const deliveryChallanSchema = z.object({
  challanNo: z.string().optional(),
  date: z.string().optional(),
  partyId: z.string().min(1, 'पार्टी चुनना आवश्यक है (Party is required)'),
  orderId: z.string().optional().nullable(),
  gstDetails: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  mobileNo: z.string().optional().nullable(),
  paymentMode: paymentModeField(PaymentMode.CREDIT),
  tractorOwnerName: z.string().optional().nullable(),
  siteSupervisorName: z.string().optional().nullable(),
  siteSupervisorMobile: z.string().optional().nullable(),
  truckRent: z.union([z.number(), z.string()]).default(0),
  loadingCharges: z.union([z.number(), z.string()]).default(0),
  loadingPerson: z.string().optional().nullable(),
  transportCharges: z.union([z.number(), z.string()]).default(0),
  transportPerson: z.string().optional().nullable(),
  unloadingCharges: z.union([z.number(), z.string()]).default(0),
  unloadingPerson: z.string().optional().nullable(),
  gstRate: z.union([z.number(), z.string()]).default(0),
  photoUrl: z.string().optional().nullable(),
  isGpsMissing: z.boolean().default(false),
  latitude: z.union([z.number(), z.string()]).optional().nullable(),
  longitude: z.union([z.number(), z.string()]).optional().nullable(),
  accuracy: z.union([z.number(), z.string()]).optional().nullable(),
  vehicles: z.array(challanVehicleSchema).optional().default([]),
  items: z.array(challanItemSchema).min(1, 'कम से कम एक आइटम आवश्यक है (At least 1 item required)'),
});

// Helper: Generate unique delivery challan number
async function generateChallanNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `DC-${year}-`;
  const existing = await prisma.deliveryChallan.findMany({
    where: { challanNo: { startsWith: prefix } },
    select: { challanNo: true },
  });
  return nextSequentialNumber(
    prefix,
    existing.map((c) => c.challanNo),
    4,
    0
  );
}

// GET /api/challans - List paginated delivery challans
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { partyId, orderId, startDate, endDate } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const where: Prisma.DeliveryChallanWhereInput = {
        deletedAt: null,
        ...(partyId ? { partyId: String(partyId) } : {}),
        ...(orderId ? { orderId: String(orderId) } : {}),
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
                { challanNo: { contains: search } },
                { party: { name: { contains: search } } },
                { tractorOwnerName: { contains: search } },
                { siteSupervisorName: { contains: search } },
              ],
            }
          : {}),
      };

      const [challans, total] = await Promise.all([
        prisma.deliveryChallan.findMany({
          where,
          orderBy: { date: 'desc' },
          skip,
          take: limit,
          include: {
            party: {
              select: { id: true, name: true, nameHindi: true, phone: true, address: true, gstin: true },
            },
            order: {
              select: { id: true, orderNo: true, status: true, totalOrderedPcs: true, pendingPcs: true },
            },
            vehicles: true,
            items: {
              include: {
                product: {
                  select: { id: true, name: true, code: true, unit: true, size: true, grade: true },
                },
              },
            },
          },
        }),
        prisma.deliveryChallan.count({ where }),
      ]);

      const gradeMap = await getLatestProductionGradeMap(
        challans.flatMap((c) => c.items.map((it) => it.productId))
      );

      // Compute FIFO paymentStatus (PAID / PARTIAL / CREDIT) for CREDIT challans from PaymentTransaction receipts
      const partyIds = Array.from(new Set(challans.map((c) => c.partyId).filter(Boolean)));
      const partyNames = Array.from(
        new Set(challans.map((c) => (c.party?.name || '').trim()).filter(Boolean))
      );
      const statusMap = new Map<string, { status: 'PAID' | 'PARTIAL' | 'CREDIT'; paidAmount: number }>();

      if (partyIds.length > 0 && partyNames.length > 0) {
        const [allCreditChallans, allReceipts, allCashInwards] = await Promise.all([
          prisma.deliveryChallan.findMany({
            where: { deletedAt: null, partyId: { in: partyIds }, paymentMode: 'CREDIT' },
            select: { id: true, partyId: true, totalAmount: true, date: true, createdAt: true, party: { select: { name: true } } },
            orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
          }),
          prisma.paymentTransaction.findMany({
            where: {
              deletedAt: null,
              type: { in: ['INWARD_RECEIPT', 'ADVANCE_RECEIVED'] },
            },
            select: { partyName: true, amount: true },
          }),
          prisma.cashGiven.findMany({
            where: { deletedAt: null },
            select: { personName: true, amount: true },
          }),
        ]);

        const receivedByParty = new Map<string, number>();
        for (const r of allReceipts) {
          const key = (r.partyName || '').trim().toLowerCase();
          if (!key) continue;
          receivedByParty.set(key, (receivedByParty.get(key) || 0) + Number(r.amount || 0));
        }
        for (const cg of allCashInwards) {
          const key = (cg.personName || '').trim().toLowerCase();
          if (!key) continue;
          receivedByParty.set(key, (receivedByParty.get(key) || 0) + Number(cg.amount || 0));
        }

        const remainingByParty = new Map<string, number>(receivedByParty);
        for (const cc of allCreditChallans) {
          const key = (cc.party?.name || '').trim().toLowerCase();
          const avail = remainingByParty.get(key) || 0;
          const totalAmt = Number(cc.totalAmount || 0);
          if (avail >= totalAmt && totalAmt > 0) {
            statusMap.set(cc.id, { status: 'PAID', paidAmount: totalAmt });
            remainingByParty.set(key, avail - totalAmt);
          } else if (avail > 0) {
            statusMap.set(cc.id, { status: 'PARTIAL', paidAmount: avail });
            remainingByParty.set(key, 0);
          } else {
            statusMap.set(cc.id, { status: 'CREDIT', paidAmount: 0 });
          }
        }
      }

      const syncedChallans = challans.map((c) => {
        const st =
          c.paymentMode === 'CREDIT'
            ? statusMap.get(c.id) || { status: 'CREDIT' as const, paidAmount: 0 }
            : { status: 'PAID' as const, paidAmount: Number(c.totalAmount || 0) };
        return {
          ...c,
          paymentStatus: st.status,
          paidAgainstChallan: st.paidAmount,
          items: applyGradeMapToLineItems(c.items, gradeMap),
        };
      });

      return res.json({
        success: true,
        data: syncedChallans,
        total,
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      console.error('Error fetching delivery challans:', error);
      return res.status(500).json({
        success: false,
        error: 'डिलीवरी चालान सूची लोड करने में त्रुटि',
        details: error.message,
      });
    }
  }
);

// GET /api/challans/:id - Get single delivery challan
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      const challan = await prisma.deliveryChallan.findFirst({
        where: {
          OR: [{ id }, { challanNo: id }],
          deletedAt: null,
        },
        include: {
          party: true,
          order: {
            include: { items: { include: { product: true } } },
          },
          vehicles: true,
          items: {
            include: { product: true },
          },
        },
      });

      if (!challan) {
        return res.status(404).json({
          success: false,
          error: 'डिलीवरी चालान नहीं मिला',
        });
      }

      const gradeMap = await getLatestProductionGradeMap([
        ...challan.items.map((it) => it.productId),
        ...(challan.order?.items.map((it) => it.productId) || []),
      ]);

      return res.json({
        success: true,
        data: {
          ...challan,
          items: applyGradeMapToLineItems(challan.items, gradeMap),
          order: challan.order
            ? {
                ...challan.order,
                items: applyGradeMapToLineItems(challan.order.items, gradeMap),
              }
            : challan.order,
        },
      });
    } catch (error: any) {
      console.error('Error fetching delivery challan:', error);
      return res.status(500).json({
        success: false,
        error: 'चालान विवरण लोड करने में त्रुटि',
        details: error.message,
      });
    }
  }
);

// POST /api/challans - Create Delivery Challan with weighbridge, inventory deduction & order update
router.post(
  '/',
  requireAuth,
  requirePermission('canManageChallan'),
  async (req: Request, res: Response) => {
    try {
      const parsed = deliveryChallanSchema.safeParse(req.body);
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

      // Check linked order if provided
      let linkedOrder = null;
      if (data.orderId) {
        linkedOrder = await prisma.order.findUnique({
          where: { id: data.orderId },
          include: { items: true },
        });
        if (!linkedOrder || linkedOrder.deletedAt) {
          return res.status(404).json({
            success: false,
            error: 'लिंक्ड ऑर्डर नहीं मिला (Linked order not found)',
          });
        }
      }

      // 1. Process Vehicles: Calculate Net Weight = Gross - Empty
      const vehiclesData = data.vehicles.map((v) => {
        const gross = new Prisma.Decimal(v.grossWeight || 0);
        const empty = new Prisma.Decimal(v.emptyTrolley || 0);
        const netWeight = gross.sub(empty);

        return {
          vehicleType: v.vehicleType || 'Tractor',
          vehicleNumber: v.vehicleNumber,
          grossWeight: gross,
          emptyTrolley: empty,
          netWeight,
        };
      });

      // 2. Process Items: Calculate Amount = Pieces * Rate
      let itemsAmount = new Prisma.Decimal(0);
      let totalDispatchedPcs = new Prisma.Decimal(0);

      const itemsData = data.items.map((item) => {
        const pcs = new Prisma.Decimal(item.pieces);
        const rate = new Prisma.Decimal(item.rate);
        const amount = pcs.mul(rate);

        itemsAmount = itemsAmount.add(amount);
        totalDispatchedPcs = totalDispatchedPcs.add(pcs);

        return {
          productId: item.productId,
          pieces: pcs,
          rate,
          amount,
        };
      });

      // 3. Process Freight Charges, GST & Total Amount
      // Total = Items Amount + Logistics (Truck Rent + Loading + Transport + Unloading) + GST
      const truckRent = new Prisma.Decimal(data.truckRent || 0);
      const loadingCharges = new Prisma.Decimal(data.loadingCharges || 0);
      const transportCharges = new Prisma.Decimal(data.transportCharges || 0);
      const unloadingCharges = new Prisma.Decimal(data.unloadingCharges || 0);
      const gstRate = new Prisma.Decimal(data.gstRate || 0);

      const taxableAmount = itemsAmount
        .add(truckRent)
        .add(loadingCharges)
        .add(transportCharges)
        .add(unloadingCharges);
      const gstAmount = gstRate.gt(0)
        ? taxableAmount.mul(gstRate).div(100)
        : new Prisma.Decimal(0);

      const totalAmount = taxableAmount.add(gstAmount);

      const challanNo = data.challanNo || (await generateChallanNumber());
      if (data.challanNo) {
        const dupChallan = await prisma.deliveryChallan.findUnique({ where: { challanNo } });
        if (dupChallan) {
          if (!dupChallan.deletedAt) {
            return res.status(400).json({
              success: false,
              error: `चालान नंबर ${challanNo} पहले से मौजूद है (Challan number already exists)`,
            });
          }
          await prisma.deliveryChallan.delete({ where: { id: dupChallan.id } });
        }
      }

      // Execute Transaction
      const result = await prisma.$transaction(async (tx) => {
        // A. Create Delivery Challan
        const challan = await tx.deliveryChallan.create({
          data: {
            challanNo,
            date: data.date ? new Date(data.date) : new Date(),
            partyId: data.partyId,
            orderId: data.orderId,
            gstDetails: data.gstDetails || party.gstin,
            address: data.address || party.address,
            mobileNo: data.mobileNo || party.phone,
            paymentMode: data.paymentMode,
            tractorOwnerName: data.tractorOwnerName || data.transportPerson || null,
            siteSupervisorName: data.siteSupervisorName || data.loadingPerson || data.unloadingPerson || null,
            siteSupervisorMobile: data.siteSupervisorMobile,
            truckRent,
            loadingCharges,
            transportCharges,
            unloadingCharges,
            gstRate,
            gstAmount,
            itemsAmount,
            totalAmount,
            photoUrl: data.photoUrl,
            isGpsMissing: data.isGpsMissing,
            createdBy: (req as any).user?.name || 'Dispatch Operator',
            vehicles: {
              create: vehiclesData,
            },
            items: {
              create: itemsData,
            },
          },
          include: {
            vehicles: true,
            items: { include: { product: true } },
            party: true,
          },
        });

        // B. Finished Product Stock Deductions (DISPATCH_OUT)
        for (const item of itemsData) {
          const product = await tx.product.findUnique({ where: { id: item.productId } });
          await tx.stockMovement.create({
            data: {
              itemType: StockItemType.FINISHED_PRODUCT,
              itemId: item.productId,
              movementType: StockMovementType.DISPATCH_OUT,
              quantity: new Prisma.Decimal(-Math.abs(Number(item.pieces))),
              unit: product?.unit || 'nos',
              referenceType: 'DELIVERY_CHALLAN',
              referenceId: challan.id,
              notes: `चालान #${challan.challanNo} डिस्पैच: ${item.pieces} नग`,
              createdBy: (req as any).user?.name || 'Dispatch Operator',
            },
          });

          // Re-sync finished product stock
          await syncProductStock(tx, item.productId);
        }

        // B2. Auto-link Loading / Unloading charges to Sub-Contractor Ledger (kept separate from Production)
        const logLegs = [
          { kind: 'Loading', amt: Number(data.loadingCharges || 0), person: (data.loadingPerson || '').trim() },
          { kind: 'Unloading', amt: Number(data.unloadingCharges || 0), person: (data.unloadingPerson || '').trim() },
        ];
        for (const leg of logLegs) {
          if (leg.amt <= 0 || !leg.person || leg.person.toLowerCase() === 'market labour') continue;
          const contractor = await tx.party.findFirst({
            where: {
              deletedAt: null,
              type: 'SUB_CONTRACTOR',
              name: { equals: leg.person },
            },
          });
          if (contractor) {
            await tx.subContractorLedger.create({
              data: {
                subContractorId: contractor.id,
                date: challan.date,
                itemWork: `${leg.kind} - ${challan.challanNo}`,
                quantity: new Prisma.Decimal(1),
                rate: new Prisma.Decimal(leg.amt),
                workAmount: new Prisma.Decimal(leg.amt),
                paidAmount: new Prisma.Decimal(0),
                balanceAmount: new Prisma.Decimal(leg.amt),
                paymentMode: PaymentMode.CREDIT,
                remarks: `Auto-linked from Delivery Challan ${challan.challanNo}`,
                createdBy: (req as any).user?.name || 'Dispatch Operator',
              },
            });
          }
        }

        // C. Update Linked Order (if applicable)
        // Pending = Ordered - Delivered
        if (linkedOrder) {
          for (const item of itemsData) {
            const orderItem = linkedOrder.items.find((oi) => oi.productId === item.productId);
            if (orderItem) {
              const newDelivered = new Prisma.Decimal(orderItem.deliveredQty).add(item.pieces);
              const newPending = new Prisma.Decimal(orderItem.orderedQty).sub(newDelivered);

              await tx.orderItem.update({
                where: { id: orderItem.id },
                data: {
                  deliveredQty: newDelivered,
                  pendingQty: newPending,
                },
              });
            }
          }

          const newTotalDelivered = new Prisma.Decimal(linkedOrder.totalDeliveredPcs).add(totalDispatchedPcs);
          const newTotalPending = new Prisma.Decimal(linkedOrder.totalOrderedPcs).sub(newTotalDelivered);
          const newStatus =
            Number(newTotalPending) <= 0
              ? OrderStatus.COMPLETED
              : Number(newTotalDelivered) > 0
              ? OrderStatus.PARTIAL
              : OrderStatus.PENDING;

          await tx.order.update({
            where: { id: linkedOrder.id },
            data: {
              totalDeliveredPcs: newTotalDelivered,
              pendingPcs: newTotalPending,
              status: newStatus,
            },
          });
        }

        // D. Update Party Current Balance
        await tx.party.update({
          where: { id: data.partyId },
          data: {
            currentBalance: {
              increment: totalAmount,
            },
          },
        });

        // E. Audit Log
        await tx.auditLog.create({
          data: {
            entityType: 'DELIVERY_CHALLAN',
            entityId: challan.id,
            action: AuditAction.CREATE,
            userId: (req as any).user?.id,
            userPhone: (req as any).user?.phone,
            userRole: (req as any).user?.role,
            newValues: {
              challanNo: challan.challanNo,
              party: party.name,
              totalAmount: Number(totalAmount),
              itemsCount: itemsData.length,
              vehiclesCount: vehiclesData.length,
            },
          },
        });

        return challan;
      });

      return res.status(201).json({
        success: true,
        message: 'डिलीवरी चालान सफलतापूर्वक बनाया गया (Delivery challan created successfully)',
        data: result,
      });
    } catch (error: any) {
      console.error('Error creating delivery challan:', error);
      return res.status(500).json({
        success: false,
        error: 'डिलीवरी चालान दर्ज करने में त्रुटि (Failed to create delivery challan)',
        details: error.message,
      });
    }
  }
);

// PUT /api/challans/:id - Update challan metadata
router.put(
  '/:id',
  requireAuth,
  requirePermission('canManageChallan'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;

      const existing = await prisma.deliveryChallan.findFirst({
        where: {
          OR: [{ id }, { challanNo: id }],
          deletedAt: null,
        },
        include: { items: true },
      });

      if (!existing) {
        return res.status(404).json({ success: false, error: 'डिलीवरी चालान नहीं मिला' });
      }

      const challanId = existing.id;

      const resolvedAddress =
        b.address !== undefined
          ? b.address || null
          : b.deliveryLocation !== undefined || b.siteName !== undefined
          ? [b.siteName, b.deliveryLocation].filter(Boolean).join(', ') || null
          : undefined;
      const resolvedSupervisor =
        b.siteSupervisorName !== undefined
          ? b.siteSupervisorName || null
          : b.siteSupervisor !== undefined
          ? b.siteSupervisor || null
          : undefined;

      const updated = await prisma.deliveryChallan.update({
        where: { id: challanId },
        data: {
          ...(b.date || b.dispatchDate ? { date: new Date(b.date || b.dispatchDate) } : {}),
          ...(b.partyId ? { partyId: b.partyId } : {}),
          ...(resolvedAddress !== undefined ? { address: resolvedAddress } : {}),
          ...(b.mobileNo !== undefined ? { mobileNo: b.mobileNo || null } : {}),
          ...(b.tractorOwnerName !== undefined ? { tractorOwnerName: b.tractorOwnerName || null } : {}),
          ...(resolvedSupervisor !== undefined ? { siteSupervisorName: resolvedSupervisor } : {}),
          ...(b.siteSupervisorMobile !== undefined ? { siteSupervisorMobile: b.siteSupervisorMobile || null } : {}),
          ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
          ...(b.truckRent !== undefined ? { truckRent: new Prisma.Decimal(Number(b.truckRent) || 0) } : {}),
          ...(b.loadingCharges !== undefined ? { loadingCharges: new Prisma.Decimal(Number(b.loadingCharges) || 0) } : {}),
          ...(b.transportCharges !== undefined ? { transportCharges: new Prisma.Decimal(Number(b.transportCharges) || 0) } : {}),
          ...(b.unloadingCharges !== undefined ? { unloadingCharges: new Prisma.Decimal(Number(b.unloadingCharges) || 0) } : {}),
          ...(b.gstRate !== undefined ? { gstRate: new Prisma.Decimal(Number(b.gstRate) || 0) } : {}),
          ...(b.gstAmount !== undefined ? { gstAmount: new Prisma.Decimal(Number(b.gstAmount) || 0) } : {}),
          ...(b.itemsAmount !== undefined ? { itemsAmount: new Prisma.Decimal(Number(b.itemsAmount) || 0) } : {}),
          ...(b.totalAmount !== undefined ? { totalAmount: new Prisma.Decimal(Number(b.totalAmount) || 0) } : {}),
          ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
        },
        include: { party: true, vehicles: true, items: { include: { product: true } } },
      });

      // Update primary vehicle metadata if provided
      if (b.vehicleNo !== undefined || b.grossWeightKg !== undefined || b.tareWeightKg !== undefined) {
        const primaryVehicle = updated.vehicles?.[0];
        const gross = Number(b.grossWeightKg ?? primaryVehicle?.grossWeight ?? 0);
        const tare = Number(b.tareWeightKg ?? primaryVehicle?.emptyTrolley ?? 0);
        const net = Number(b.netWeightKg ?? Math.max(0, gross - tare));
        if (primaryVehicle) {
          await prisma.challanVehicle.update({
            where: { id: primaryVehicle.id },
            data: {
              ...(b.vehicleNo ? { vehicleNumber: String(b.vehicleNo) } : {}),
              grossWeight: new Prisma.Decimal(gross),
              emptyTrolley: new Prisma.Decimal(tare),
              netWeight: new Prisma.Decimal(net),
            },
          });
        } else if (b.vehicleNo) {
          await prisma.challanVehicle.create({
            data: {
              challanId,
              vehicleType: 'Tractor',
              vehicleNumber: String(b.vehicleNo),
              grossWeight: new Prisma.Decimal(gross),
              emptyTrolley: new Prisma.Decimal(tare),
              netWeight: new Prisma.Decimal(net),
            },
          });
        }
      }

      // Update primary challan item + resync StockMovement & Product.currentStock
      if (b.items && Array.isArray(b.items) && b.items.length > 0) {
        const item = b.items[0];
        if (item.productId) {
          const oldProductIds = existing.items.map((it) => it.productId);
          const newPieces = Number(item.pieces || item.dispatchedPcs || item.quantityPcs || 1);
          const newRate = Number(item.rate || b.rate || 0);
          const newAmount = Number(item.amount || newPieces * newRate);

          await prisma.$transaction(async (tx) => {
            await tx.challanItem.deleteMany({ where: { challanId } });
            await tx.challanItem.create({
              data: {
                challanId,
                productId: item.productId,
                pieces: newPieces,
                rate: newRate,
                amount: newAmount,
              },
            });

            await tx.stockMovement.deleteMany({
              where: {
                referenceType: 'DELIVERY_CHALLAN',
                referenceId: challanId,
              },
            });

            const prod = await tx.product.findUnique({ where: { id: item.productId } });
            await tx.stockMovement.create({
              data: {
                itemType: StockItemType.FINISHED_PRODUCT,
                itemId: item.productId,
                movementType: StockMovementType.DISPATCH_OUT,
                quantity: new Prisma.Decimal(-Math.abs(newPieces)),
                unit: prod?.unit || 'nos',
                rate: new Prisma.Decimal(newRate),
                referenceType: 'DELIVERY_CHALLAN',
                referenceId: challanId,
                notes: `डिलीवरी चालान ${existing.challanNo} डिस्पैच (अपडेटेड)`,
                createdBy: (req as any).user?.name || 'Dispatch Operator',
              },
            });

            const affectedIds = new Set([...oldProductIds, item.productId]);
            for (const pid of affectedIds) {
              await syncProductStock(tx, pid);
            }
          });
        }
      }

      const refreshed = await prisma.deliveryChallan.findUnique({
        where: { id: challanId },
        include: { party: true, items: { include: { product: true } } },
      });

      return res.json({ success: true, data: refreshed, message: 'Delivery challan updated successfully' });
    } catch (error: any) {
      console.error('Error updating challan:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/challans/:id - Permanently delete delivery challan, reverse stock & restore order
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canManageChallan'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      const existing = await prisma.deliveryChallan.findUnique({
        where: { id },
        include: { items: true, order: { include: { items: true } } },
      });

      if (!existing || existing.deletedAt) {
        return res.status(404).json({
          success: false,
          error: 'डिलीवरी चालान नहीं मिला (Delivery challan not found)',
        });
      }

      await prisma.$transaction(async (tx) => {
        // 1. Permanently delete linked stock movements
        await tx.stockMovement.deleteMany({
          where: {
            referenceType: 'DELIVERY_CHALLAN',
            referenceId: id,
          },
        });

        // 2. Re-sync finished product stocks
        for (const item of existing.items) {
          await syncProductStock(tx, item.productId);
        }

        // 3. Reverse linked order quantities (if any)
        if (existing.order) {
          let totalReversedPcs = new Prisma.Decimal(0);

          for (const item of existing.items) {
            const orderItem = existing.order.items.find((oi) => oi.productId === item.productId);
            if (orderItem) {
              const restoredDelivered = new Prisma.Decimal(orderItem.deliveredQty).sub(item.pieces);
              const restoredPending = new Prisma.Decimal(orderItem.orderedQty).sub(restoredDelivered);
              totalReversedPcs = totalReversedPcs.add(item.pieces);

              await tx.orderItem.update({
                where: { id: orderItem.id },
                data: {
                  deliveredQty: restoredDelivered,
                  pendingQty: restoredPending,
                },
              });
            }
          }

          const restoredTotalDelivered = new Prisma.Decimal(existing.order.totalDeliveredPcs).sub(totalReversedPcs);
          const restoredTotalPending = new Prisma.Decimal(existing.order.totalOrderedPcs).sub(restoredTotalDelivered);
          const restoredStatus =
            Number(restoredTotalDelivered) <= 0
              ? OrderStatus.PENDING
              : Number(restoredTotalPending) <= 0
              ? OrderStatus.COMPLETED
              : OrderStatus.PARTIAL;

          await tx.order.update({
            where: { id: existing.order.id },
            data: {
              totalDeliveredPcs: restoredTotalDelivered,
              pendingPcs: restoredTotalPending,
              status: restoredStatus,
            },
          });
        }

        // 4. Reverse Party Current Balance
        await tx.party.update({
          where: { id: existing.partyId },
          data: {
            currentBalance: {
              decrement: existing.totalAmount,
            },
          },
        });

        // 5. Permanently delete delivery challan (cascades items & attachments)
        await tx.deliveryChallan.delete({
          where: { id },
        });

        // 6. Audit Log
        await tx.auditLog.create({
          data: {
            entityType: 'DELIVERY_CHALLAN',
            entityId: id,
            action: AuditAction.DELETE,
            userId: (req as any).user?.id,
            userPhone: (req as any).user?.phone,
            userRole: (req as any).user?.role,
            previousValues: existing as any,
          },
        });
      });

      return res.json({
        success: true,
        message: 'डिलीवरी चालान रद्द किया गया और स्टॉक रीसेट हुआ (Challan deleted and inventory restored)',
      });
    } catch (error: any) {
      console.error('Error deleting delivery challan:', error);
      return res.status(500).json({
        success: false,
        error: 'चालान रद्द करने में त्रुटि',
        details: error.message,
      });
    }
  }
);

export default router;
