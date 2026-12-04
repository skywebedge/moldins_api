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
const router = express_1.default.Router();
const quotationItemSchema = zod_1.z.object({
    productId: zod_1.z.string().min(1, 'उत्पाद चुनना आवश्यक है (Product is required)'),
    quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) > 0, {
        message: 'मात्रा शून्य से अधिक होनी चाहिए (Quantity must be > 0)',
    }),
    rate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).refine((v) => Number(v) >= 0, {
        message: 'दर अमान्य है (Rate must be >= 0)',
    }),
});
const quotationSchema = zod_1.z.object({
    quotationNo: zod_1.z.string().optional(),
    partyId: zod_1.z.string().min(1, 'पार्टी चुनना आवश्यक है (Party is required)'),
    date: zod_1.z.string().optional(),
    status: zod_1.z.nativeEnum(client_1.QuotationStatus).default(client_1.QuotationStatus.DRAFT),
    gstNo: zod_1.z.string().optional().nullable(),
    address: zod_1.z.string().optional().nullable(),
    advanceAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    gstAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    terms: zod_1.z.string().optional().nullable(),
    items: zod_1.z.array(quotationItemSchema).min(1, 'कम से कम एक आइटम आवश्यक है (At least 1 item required)'),
});
// Helper: Generate unique Quotation number
async function generateQuotationNumber() {
    const year = new Date().getFullYear();
    const prefix = `QT-${year}-`;
    const existing = await prisma_1.default.quotation.findMany({
        where: { quotationNo: { startsWith: prefix } },
        select: { quotationNo: true },
    });
    return (0, deleteHelper_1.nextSequentialNumber)(prefix, existing.map((q) => q.quotationNo), 4, 0);
}
// GET /api/quotations - List paginated quotations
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
            prisma_1.default.quotation.findMany({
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
            prisma_1.default.quotation.count({ where }),
        ]);
        const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)(quotations.flatMap((q) => q.items.map((it) => it.productId)));
        const syncedQuotations = quotations.map((q) => ({
            ...q,
            items: (0, productGradeSync_1.applyGradeMapToLineItems)(q.items, gradeMap),
        }));
        return res.json({
            success: true,
            data: syncedQuotations,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching quotations:', error);
        return res.status(500).json({
            success: false,
            error: 'कोटेशन सूची लोड करने में त्रुटि (Error fetching quotations)',
            details: error.message,
        });
    }
});
// GET /api/quotations/:id - Get single quotation
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const quotation = await prisma_1.default.quotation.findFirst({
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
        const gradeMap = await (0, productGradeSync_1.getLatestProductionGradeMap)(quotation.items.map((it) => it.productId));
        return res.json({
            success: true,
            data: {
                ...quotation,
                items: (0, productGradeSync_1.applyGradeMapToLineItems)(quotation.items, gradeMap),
            },
        });
    }
    catch (error) {
        console.error('Error fetching quotation:', error);
        return res.status(500).json({
            success: false,
            error: 'कोटेशन विवरण लोड करने में त्रुटि (Error fetching quotation details)',
            details: error.message,
        });
    }
});
// POST /api/quotations - Create quotation with AUTO calculations
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), async (req, res) => {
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
        const party = await prisma_1.default.party.findUnique({ where: { id: data.partyId } });
        if (!party) {
            return res.status(404).json({
                success: false,
                error: 'पार्टी नहीं मिली (Party not found)',
            });
        }
        // Compute AUTO Amounts for Items
        let subTotal = new client_1.Prisma.Decimal(0);
        const calculatedItems = data.items.map((item) => {
            const qty = new client_1.Prisma.Decimal(item.quantity);
            const rate = new client_1.Prisma.Decimal(item.rate);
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
        const gstAmount = new client_1.Prisma.Decimal(data.gstAmount || 0);
        const totalAmount = subTotal.add(gstAmount);
        // AUTO: balanceAmount = totalAmount - advanceAmount
        const advanceAmount = new client_1.Prisma.Decimal(data.advanceAmount || 0);
        const balanceAmount = totalAmount.sub(advanceAmount);
        const quotationNo = data.quotationNo || (await generateQuotationNumber());
        if (data.quotationNo) {
            const dupQuote = await prisma_1.default.quotation.findUnique({ where: { quotationNo } });
            if (dupQuote) {
                if (!dupQuote.deletedAt) {
                    return res.status(400).json({
                        success: false,
                        error: `कोटेशन नंबर ${quotationNo} पहले से मौजूद है (Quotation number already exists)`,
                    });
                }
                await prisma_1.default.quotation.delete({ where: { id: dupQuote.id } });
            }
        }
        const quotation = await prisma_1.default.$transaction(async (tx) => {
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
                    createdBy: req.user?.name || 'Sales Operator',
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
                    action: client_1.AuditAction.CREATE,
                    userId: req.user?.id,
                    userPhone: req.user?.phone,
                    userRole: req.user?.role,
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
    }
    catch (error) {
        console.error('Error creating quotation:', error);
        return res.status(500).json({
            success: false,
            error: 'कोटेशन बनाने में त्रुटि (Failed to create quotation)',
            details: error.message,
        });
    }
});
// PUT or POST /api/quotations/:id/convert-to-order - Convert quotation into purchase order (PO)
const convertToOrderHandler = async (req, res) => {
    try {
        const { id } = req.params;
        const { orderNo } = req.body;
        const quotation = await prisma_1.default.quotation.findFirst({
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
            const existingOrders = await prisma_1.default.order.findMany({
                where: { orderNo: { startsWith: 'PO-' } },
                select: { orderNo: true },
            });
            finalOrderNo = (0, deleteHelper_1.nextSequentialNumber)('PO-', existingOrders.map((o) => o.orderNo), 0, 100);
        }
        else {
            const dupOrder = await prisma_1.default.order.findUnique({ where: { orderNo: finalOrderNo } });
            if (dupOrder) {
                if (!dupOrder.deletedAt) {
                    return res.status(400).json({
                        success: false,
                        error: `ऑर्डर नंबर ${finalOrderNo} पहले से मौजूद है (Order number already exists)`,
                    });
                }
                await prisma_1.default.order.update({
                    where: { id: dupOrder.id },
                    data: { orderNo: (0, deleteHelper_1.archiveUniqueValue)(dupOrder.orderNo, dupOrder.id) },
                });
            }
        }
        const result = await prisma_1.default.$transaction(async (tx) => {
            // 1. Update quotation status
            await tx.quotation.update({
                where: { id: quotationId },
                data: { status: client_1.QuotationStatus.CONVERTED_TO_ORDER },
            });
            // 2. Compute order totals
            let totalOrderedPcs = new client_1.Prisma.Decimal(0);
            let totalAmount = new client_1.Prisma.Decimal(0);
            const orderItemsData = quotation.items.map((item) => {
                totalOrderedPcs = totalOrderedPcs.add(item.quantity);
                totalAmount = totalAmount.add(item.amount);
                return {
                    productId: item.productId,
                    orderedQty: item.quantity,
                    deliveredQty: new client_1.Prisma.Decimal(0),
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
                    status: client_1.OrderStatus.PENDING,
                    totalOrderedPcs,
                    totalDeliveredPcs: new client_1.Prisma.Decimal(0),
                    pendingPcs: totalOrderedPcs,
                    totalAmount,
                    createdBy: req.user?.name || 'Sales Operator',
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
                    action: client_1.AuditAction.CREATE,
                    userId: req.user?.id,
                    userPhone: req.user?.phone,
                    userRole: req.user?.role,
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
    }
    catch (error) {
        console.error('Error converting quotation to order:', error);
        return res.status(500).json({
            success: false,
            error: 'ऑर्डर में बदलने में त्रुटि (Failed to convert quotation to order)',
            details: error.message,
        });
    }
};
// PUT /api/quotations/:id - Update quotation metadata/status and items
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const existing = await prisma_1.default.quotation.findFirst({
            where: {
                OR: [{ id }, { quotationNo: id }],
                deletedAt: null,
            },
        });
        if (!existing) {
            return res.status(404).json({ success: false, error: 'Quotation not found' });
        }
        const quotationId = existing.id;
        const combinedTerms = b.terms !== undefined
            ? b.terms || null
            : b.paymentTerms !== undefined || b.deliveryTerms !== undefined || b.notes !== undefined
                ? [b.paymentTerms, b.deliveryTerms, b.notes].filter(Boolean).join(' | ') || null
                : undefined;
        const updated = await prisma_1.default.quotation.update({
            where: { id: quotationId },
            data: {
                ...(b.status ? { status: b.status } : {}),
                ...(b.partyId ? { partyId: b.partyId } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.gstNo !== undefined ? { gstNo: b.gstNo || null } : {}),
                ...(b.address !== undefined ? { address: b.address || null } : {}),
                ...(combinedTerms !== undefined ? { terms: combinedTerms } : {}),
                ...(b.totalAmount !== undefined ? { totalAmount: new client_1.Prisma.Decimal(Number(b.totalAmount) || 0) } : {}),
            },
            include: { party: true, items: { include: { product: true } } },
        });
        // Update item if provided
        if (b.items && Array.isArray(b.items) && b.items.length > 0) {
            const item = b.items[0];
            if (item.productId) {
                await prisma_1.default.quotationItem.deleteMany({ where: { quotationId: quotationId } });
                await prisma_1.default.quotationItem.create({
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
        const refreshed = await prisma_1.default.quotation.findUnique({
            where: { id: quotationId },
            include: { party: true, items: { include: { product: true } } },
        });
        return res.json({ success: true, data: refreshed, message: 'Quotation updated successfully' });
    }
    catch (error) {
        console.error('Error updating quotation:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/:id/convert-to-order', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), convertToOrderHandler);
router.post('/:id/convert-to-order', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), convertToOrderHandler);
router.put('/:id/convert', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), convertToOrderHandler);
router.post('/:id/convert', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), convertToOrderHandler);
// DELETE /api/quotations/:id - Permanently delete quotation
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSales'), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.quotation.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({
                success: false,
                error: 'कोटेशन नहीं मिला (Quotation not found)',
            });
        }
        let action = client_1.AuditAction.DELETE;
        try {
            await prisma_1.default.quotation.delete({
                where: { id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            action = client_1.AuditAction.SOFT_DELETE;
            await prisma_1.default.quotation.update({
                where: { id },
                data: {
                    deletedAt: new Date(),
                    quotationNo: (0, deleteHelper_1.archiveUniqueValue)(existing.quotationNo, id),
                },
            });
        }
        await (0, auditHelper_1.logAuditNonBlocking)({
            entityType: 'QUOTATION',
            entityId: id,
            action,
            userId: req.user?.id,
            userPhone: req.user?.phone,
            userRole: req.user?.role,
            previousValues: existing,
        });
        return res.json({
            success: true,
            message: 'कोटेशन हटा दिया गया (Quotation deleted)',
        });
    }
    catch (error) {
        console.error('Error deleting quotation:', error);
        return res.status(500).json({
            success: false,
            error: 'कोटेशन हटाने में त्रुटि (Failed to delete quotation)',
            details: error.message,
        });
    }
});
exports.default = router;
