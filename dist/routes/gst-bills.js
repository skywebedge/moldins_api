"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const pagination_1 = require("../utils/pagination");
const router = (0, express_1.Router)();
const gstBillSchema = zod_1.z.object({
    invoiceNo: zod_1.z.string().optional().default(() => `INV-${Date.now().toString().slice(-6)}`).transform((v) => v?.trim() || `INV-${Date.now().toString().slice(-6)}`),
    invoiceDate: zod_1.z.string().optional().default(() => new Date().toISOString().split('T')[0]).transform((v) => v?.trim() || new Date().toISOString().split('T')[0]),
    partyName: zod_1.z.string().optional().default('Walk-in / Cash Party').transform((v) => v?.trim() || 'Walk-in / Cash Party'),
    billFromName: zod_1.z.string().optional().nullable(),
    billFromGstin: zod_1.z.string().optional().nullable(),
    billFromAddress: zod_1.z.string().optional().nullable(),
    billFromPhone: zod_1.z.string().optional().nullable(),
    billToGstin: zod_1.z.string().optional().nullable(),
    billToAddress: zod_1.z.string().optional().nullable(),
    billToPhone: zod_1.z.string().optional().nullable(),
    billType: zod_1.z.enum(['OUTWARD_SALE', 'INWARD_PURCHASE']).default('OUTWARD_SALE'),
    itemDescription: zod_1.z.string().optional().nullable(),
    quantity: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    unit: zod_1.z.string().optional().nullable(),
    unitRate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable(),
    taxableAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().default(0).transform((v) => Number(v) || 0),
    gstRate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().default(18).transform((v) => Number(v) || 0),
    gstAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().default(0).transform((v) => Number(v) || 0),
    totalAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().default(0).transform((v) => Number(v) || 0),
    paymentMode: zod_1.z.string().default('BANK'),
    hsnCode: zod_1.z.string().optional().nullable(),
    vehicleNo: zod_1.z.string().optional().nullable(),
    remarks: zod_1.z.string().optional().nullable(),
});
// GET /api/gst-bills - List paginated GST bills
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const { billType, startDate, endDate } = req.query;
        const where = { deletedAt: null };
        if (billType && billType !== 'ALL' && billType !== 'ALL_BILLS' && billType !== 'PARTY_SUMMARY') {
            where.billType = String(billType);
        }
        if (startDate || endDate) {
            where.invoiceDate = {};
            if (startDate)
                where.invoiceDate.gte = new Date(String(startDate));
            if (endDate)
                where.invoiceDate.lte = new Date(`${String(endDate).slice(0, 10)}T23:59:59.999Z`);
        }
        if (search) {
            where.OR = [
                { invoiceNo: { contains: search } },
                { partyName: { contains: search } },
                { hsnCode: { contains: search } },
                { remarks: { contains: search } },
            ];
        }
        const [rows, total] = await Promise.all([
            prisma_1.default.gstBill.findMany({
                where,
                orderBy: [{ invoiceDate: 'desc' }, { createdAt: 'desc' }],
                skip,
                take: limit,
            }),
            prisma_1.default.gstBill.count({ where }),
        ]);
        return res.json({
            success: true,
            data: rows.map((r) => ({
                ...r,
                quantity: r.quantity !== null ? Number(r.quantity) : undefined,
                unitRate: r.unitRate !== null ? Number(r.unitRate) : undefined,
                taxableAmount: Number(r.taxableAmount),
                gstRate: Number(r.gstRate),
                gstAmount: Number(r.gstAmount),
                totalAmount: Number(r.totalAmount),
                invoiceDate: r.invoiceDate.toISOString().split('T')[0],
            })),
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to load GST bills' });
    }
});
// POST /api/gst-bills - Create GST bill
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = gstBillSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, message: parsed.error.issues[0]?.message || 'Invalid bill data' });
        }
        const d = parsed.data;
        const created = await prisma_1.default.gstBill.create({
            data: {
                invoiceNo: d.invoiceNo.trim(),
                invoiceDate: new Date(d.invoiceDate),
                partyName: d.partyName.trim(),
                billFromName: d.billFromName || null,
                billFromGstin: d.billFromGstin || null,
                billFromAddress: d.billFromAddress || null,
                billFromPhone: d.billFromPhone || null,
                billToGstin: d.billToGstin || null,
                billToAddress: d.billToAddress || null,
                billToPhone: d.billToPhone || null,
                billType: d.billType,
                itemDescription: d.itemDescription || null,
                quantity: d.quantity !== undefined && d.quantity !== null && d.quantity !== '' ? Number(d.quantity) : null,
                unit: d.unit || null,
                unitRate: d.unitRate !== undefined && d.unitRate !== null && d.unitRate !== '' ? Number(d.unitRate) : null,
                taxableAmount: d.taxableAmount,
                gstRate: d.gstRate,
                gstAmount: d.gstAmount,
                totalAmount: d.totalAmount,
                paymentMode: d.paymentMode,
                hsnCode: d.hsnCode || null,
                vehicleNo: d.vehicleNo || null,
                remarks: d.remarks || null,
                createdBy: req.user?.id || null,
            },
        });
        return res.status(201).json({
            success: true,
            data: {
                ...created,
                taxableAmount: Number(created.taxableAmount),
                gstRate: Number(created.gstRate),
                gstAmount: Number(created.gstAmount),
                totalAmount: Number(created.totalAmount),
                invoiceDate: created.invoiceDate.toISOString().split('T')[0],
            },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to save GST bill' });
    }
});
// PUT /api/gst-bills/:id - Update GST bill
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const existing = await prisma_1.default.gstBill.findFirst({ where: { id: req.params.id, deletedAt: null } });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'GST bill not found' });
        }
        const parsed = gstBillSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, message: parsed.error.issues[0]?.message || 'Invalid bill data' });
        }
        const d = parsed.data;
        const updated = await prisma_1.default.gstBill.update({
            where: { id: existing.id },
            data: {
                invoiceNo: d.invoiceNo.trim(),
                invoiceDate: new Date(d.invoiceDate),
                partyName: d.partyName.trim(),
                billFromName: d.billFromName || null,
                billFromGstin: d.billFromGstin || null,
                billFromAddress: d.billFromAddress || null,
                billFromPhone: d.billFromPhone || null,
                billToGstin: d.billToGstin || null,
                billToAddress: d.billToAddress || null,
                billToPhone: d.billToPhone || null,
                billType: d.billType,
                itemDescription: d.itemDescription || null,
                quantity: d.quantity !== undefined && d.quantity !== null && d.quantity !== '' ? Number(d.quantity) : null,
                unit: d.unit || null,
                unitRate: d.unitRate !== undefined && d.unitRate !== null && d.unitRate !== '' ? Number(d.unitRate) : null,
                taxableAmount: d.taxableAmount,
                gstRate: d.gstRate,
                gstAmount: d.gstAmount,
                totalAmount: d.totalAmount,
                paymentMode: d.paymentMode,
                hsnCode: d.hsnCode || null,
                vehicleNo: d.vehicleNo || null,
                remarks: d.remarks || null,
            },
        });
        return res.json({
            success: true,
            data: {
                ...updated,
                taxableAmount: Number(updated.taxableAmount),
                gstRate: Number(updated.gstRate),
                gstAmount: Number(updated.gstAmount),
                totalAmount: Number(updated.totalAmount),
                invoiceDate: updated.invoiceDate.toISOString().split('T')[0],
            },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to update GST bill' });
    }
});
// DELETE /api/gst-bills/:id - Soft delete GST bill
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const existing = await prisma_1.default.gstBill.findFirst({ where: { id: req.params.id, deletedAt: null } });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'GST bill not found' });
        }
        await prisma_1.default.gstBill.delete({ where: { id: existing.id } });
        return res.json({ success: true, message: 'GST bill deleted' });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to delete GST bill' });
    }
});
exports.default = router;
