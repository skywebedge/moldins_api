"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const pagination_1 = require("../utils/pagination");
const productGradeSync_1 = require("../utils/productGradeSync");
const deleteHelper_1 = require("../utils/deleteHelper");
const auditHelper_1 = require("../utils/auditHelper");
const factory_dashboard_1 = require("./factory-dashboard");
const production_capacity_1 = require("./production-capacity");
const router = express_1.default.Router();
router.use((req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        res.on('finish', () => {
            if (res.statusCode < 400) {
                (0, factory_dashboard_1.invalidateFactoryDashboardCache)();
                (0, production_capacity_1.invalidateCapacityKpisCache)();
            }
        });
    }
    next();
});
const orderItemSchema = zod_1.z.object({
    productId: zod_1.z.string().min(1, 'उत्पाद चुनना आवश्यक है (Product is required)'),
    orderedQty: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
        message: 'ऑर्डर मात्रा शून्य से अधिक होनी चाहिए',
    }),
    rate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) >= 0, {
        message: 'दर अमान्य है',
    }),
});
const orderSchema = zod_1.z.object({
    orderNo: zod_1.z.string().min(1, 'ऑर्डर नंबर आवश्यक है (Order number is required)'), // e.g. PO-118
    partyId: zod_1.z.string().min(1, 'पार्टी चुनना आवश्यक है (Party is required)'),
    quotationId: zod_1.z.string().optional().nullable(),
    orderDate: zod_1.z.string().optional(),
    status: zod_1.z.nativeEnum(client_1.OrderStatus).default(client_1.OrderStatus.PENDING),
    items: zod_1.z.array(orderItemSchema).min(1, 'कम से कम एक आइटम आवश्यक है'),
});
// GET /api/orders - List paginated orders with delivery summary
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { partyId, status, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(partyId ? { partyId: String(partyId) } : {}),
            ...(status ? { status: status } : {}),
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
            prisma_1.default.order.findMany({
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
            prisma_1.default.order.count({ where }),
        ]);
        const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)(orders.flatMap((o) => o.items.map((it) => it.productId)));
        const syncedOrders = orders.map((o) => ({
            ...o,
            items: (0, productGradeSync_1.applyGradeMapToLineItems)(o.items, gradeMap),
        }));
        return res.json({
            success: true,
            data: syncedOrders,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching orders:', error);
        return res.status(500).json({
            success: false,
            error: 'ऑर्डर्स लोड करने में त्रुटि (Error fetching orders)',
            details: error.message,
        });
    }
});
// GET /api/orders/:id - Get single order details
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const order = await prisma_1.default.order.findFirst({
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
        const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)([
            ...order.items.map((it) => it.productId),
            ...order.challans.flatMap((c) => c.items.map((it) => it.productId)),
        ]);
        return res.json({
            success: true,
            data: {
                ...order,
                items: (0, productGradeSync_1.applyGradeMapToLineItems)(order.items, gradeMap),
                challans: order.challans.map((c) => ({
                    ...c,
                    items: (0, productGradeSync_1.applyGradeMapToLineItems)(c.items, gradeMap),
                })),
            },
        });
    }
    catch (error) {
        console.error('Error fetching order details:', error);
        return res.status(500).json({
            success: false,
            error: 'ऑर्डर विवरण लोड करने में त्रुटि',
            details: error.message,
        });
    }
});
// POST /api/orders - Create direct order (PO)
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), async (req, res) => {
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
        const existingOrder = await prisma_1.default.order.findUnique({ where: { orderNo: data.orderNo } });
        if (existingOrder) {
            if (!existingOrder.deletedAt) {
                return res.status(400).json({
                    success: false,
                    error: `ऑर्डर नंबर ${data.orderNo} पहले से मौजूद है (Order number already exists)`,
                });
            }
            await prisma_1.default.order.delete({ where: { id: existingOrder.id } });
        }
        // Compute AUTO fields
        let totalOrderedPcs = new client_1.Prisma.Decimal(0);
        let totalAmount = new client_1.Prisma.Decimal(0);
        const itemsData = data.items.map((item) => {
            const qty = new client_1.Prisma.Decimal(item.orderedQty);
            const rate = new client_1.Prisma.Decimal(item.rate);
            const amount = qty.mul(rate);
            totalOrderedPcs = totalOrderedPcs.add(qty);
            totalAmount = totalAmount.add(amount);
            return {
                productId: item.productId,
                orderedQty: qty,
                deliveredQty: new client_1.Prisma.Decimal(0),
                pendingQty: qty, // AUTO: pending = ordered - 0
                rate,
                amount,
            };
        });
        const order = await prisma_1.default.$transaction(async (tx) => {
            const createdOrder = await tx.order.create({
                data: {
                    orderNo: data.orderNo,
                    partyId: data.partyId,
                    quotationId: data.quotationId,
                    orderDate: data.orderDate ? new Date(data.orderDate) : new Date(),
                    status: data.status,
                    totalOrderedPcs,
                    totalDeliveredPcs: new client_1.Prisma.Decimal(0),
                    pendingPcs: totalOrderedPcs,
                    totalAmount,
                    createdBy: req.user?.name || 'Sales Operator',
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
                    action: client_1.AuditAction.CREATE,
                    userId: req.user?.id,
                    userPhone: req.user?.phone,
                    userRole: req.user?.role,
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
    }
    catch (error) {
        console.error('Error creating order:', error);
        return res.status(500).json({
            success: false,
            error: 'ऑर्डर दर्ज करने में त्रुटि (Failed to record order)',
        });
    }
});
// PUT /api/orders/:id and PUT /api/orders/:id/status - Update order status or details
router.put(['/:id', '/:id/status'], auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const existing = await prisma_1.default.order.findFirst({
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
            const dupOrder = await prisma_1.default.order.findFirst({
                where: { orderNo: b.orderNo, id: { not: orderId } },
            });
            if (dupOrder) {
                if (!dupOrder.deletedAt) {
                    return res.status(400).json({
                        success: false,
                        error: `ऑर्डर नंबर ${b.orderNo} पहले से मौजूद है (Order number already exists)`,
                    });
                }
                await prisma_1.default.order.update({
                    where: { id: dupOrder.id },
                    data: { orderNo: (0, deleteHelper_1.archiveUniqueValue)(dupOrder.orderNo, dupOrder.id) },
                });
            }
        }
        const updated = await prisma_1.default.order.update({
            where: { id: orderId },
            data: {
                ...(b.status ? { status: b.status } : {}),
                ...(b.orderNo ? { orderNo: b.orderNo } : {}),
                ...(b.partyId ? { partyId: b.partyId } : {}),
                ...(b.orderDate ? { orderDate: new Date(b.orderDate) } : {}),
                ...(b.totalOrderedPcs !== undefined ? { totalOrderedPcs: new client_1.Prisma.Decimal(Number(b.totalOrderedPcs) || 0) } : {}),
                ...(b.pendingPcs !== undefined ? { pendingPcs: new client_1.Prisma.Decimal(Number(b.pendingPcs) || 0) } : {}),
                ...(b.totalAmount !== undefined ? { totalAmount: new client_1.Prisma.Decimal(Number(b.totalAmount) || 0) } : {}),
            },
            include: { party: true, items: { include: { product: true } } },
        });
        // Update primary item if provided
        if (b.items && Array.isArray(b.items) && b.items.length > 0) {
            const item = b.items[0];
            if (item.productId) {
                await prisma_1.default.orderItem.deleteMany({ where: { orderId: orderId } });
                await prisma_1.default.orderItem.create({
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
        const refreshed = await prisma_1.default.order.findUnique({
            where: { id: orderId },
            include: { party: true, items: { include: { product: true } } },
        });
        return res.json({
            success: true,
            message: 'Order updated successfully',
            data: refreshed,
        });
    }
    catch (error) {
        if ((0, deleteHelper_1.isUniqueConstraintError)(error)) {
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
});
// DELETE /api/orders/:id - Permanently delete order
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.order.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({
                success: false,
                error: 'ऑर्डर नहीं मिला (Order not found)',
            });
        }
        let action = client_1.AuditAction.DELETE;
        try {
            await prisma_1.default.order.delete({
                where: { id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            action = client_1.AuditAction.SOFT_DELETE;
            await prisma_1.default.order.update({
                where: { id },
                data: {
                    deletedAt: new Date(),
                    orderNo: (0, deleteHelper_1.archiveUniqueValue)(existing.orderNo, id),
                },
            });
        }
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'ORDER',
            entityId: id,
            action,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
        });
        return res.json({
            success: true,
            message: 'ऑर्डर हटा दिया गया (Order deleted)',
        });
    }
    catch (error) {
        console.error('Error deleting order:', error);
        return res.status(500).json({
            success: false,
            error: 'ऑर्डर हटाने में त्रुटि',
            details: error.message,
        });
    }
});
exports.default = router;
