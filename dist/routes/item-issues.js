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
const router = express_1.default.Router();
const itemIssueSchema = zod_1.z.object({
    item: zod_1.z.string().min(1, 'सामान / टूल का नाम आवश्यक है'),
    consumableId: zod_1.z.string().optional().nullable(),
    issuedTo: zod_1.z.string().min(1, 'प्राप्तकर्ता व्यक्ति का नाम आवश्यक है'),
    issueDate: zod_1.z.string().optional(),
    returnDate: zod_1.z.string().optional().nullable(),
    isConsumable: zod_1.z.boolean().optional().default(false),
    remarks: zod_1.z.string().optional().nullable(),
    photoUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/item-issues - List paginated issued items with overdue alert flag
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { status } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(status ? { status: status } : {}),
            ...(search
                ? {
                    OR: [
                        { item: { contains: search } },
                        { issuedTo: { contains: search } },
                    ],
                }
                : {}),
        };
        const [issues, total] = await Promise.all([
            prisma_1.default.itemIssue.findMany({
                where,
                orderBy: { issueDate: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.itemIssue.count({ where }),
        ]);
        const today = new Date();
        // Add overdue flag: if status is ISSUED and returnDate is past today
        const mapped = issues.map((iss) => {
            const isOverdue = !iss.isConsumable &&
                iss.status === client_1.IssueStatus.ISSUED &&
                iss.returnDate !== null &&
                new Date(iss.returnDate) < today;
            return {
                ...iss,
                isOverdue,
            };
        });
        return res.json({
            success: true,
            data: mapped,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/item-issues - Issue tool or equipment to staff/worker
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = itemIssueSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const data = parsed.data;
        const record = await prisma_1.default.itemIssue.create({
            data: {
                item: data.item,
                consumableId: data.consumableId || null,
                issuedTo: data.issuedTo,
                issueDate: data.issueDate ? new Date(data.issueDate) : new Date(),
                returnDate: data.isConsumable ? null : data.returnDate ? new Date(data.returnDate) : null,
                status: client_1.IssueStatus.ISSUED,
                isConsumable: Boolean(data.isConsumable),
                remarks: data.remarks,
                photoUrl: data.photoUrl || null,
                createdBy: req.user?.name,
            },
        });
        return res.status(201).json({
            success: true,
            message: 'सामान सफलतापूर्वक इश्यू किया गया',
            data: record,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/item-issues/:id - Get single item issue record
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.itemIssue.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Item issue record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/item-issues/:id - Update item issue details
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const existing = await prisma_1.default.itemIssue.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({ success: false, error: 'इश्यू रिकॉर्ड नहीं मिला' });
        }
        const resolvedItem = b.item !== undefined ? b.item : b.itemName;
        const resolvedRemarks = b.remarks !== undefined
            ? b.remarks || null
            : b.purpose !== undefined
                ? b.purpose || null
                : undefined;
        const updated = await prisma_1.default.itemIssue.update({
            where: { id },
            data: {
                ...(resolvedItem !== undefined ? { item: String(resolvedItem).trim() } : {}),
                ...(b.consumableId !== undefined ? { consumableId: b.consumableId || null } : {}),
                ...(b.issuedTo !== undefined ? { issuedTo: String(b.issuedTo).trim() } : {}),
                ...(b.returnDate !== undefined ? { returnDate: b.returnDate ? new Date(b.returnDate) : null } : {}),
                ...(b.status !== undefined ? { status: b.status } : {}),
                ...(b.isConsumable !== undefined ? { isConsumable: Boolean(b.isConsumable) } : {}),
                ...(resolvedRemarks !== undefined ? { remarks: resolvedRemarks } : {}),
                ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
            },
        });
        return res.json({
            success: true,
            message: 'इश्यू रिकॉर्ड अपडेट किया गया',
            data: updated,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/item-issues/:id/return - Mark tool/equipment as returned
router.put('/:id/return', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const { remarks } = req.body;
        const existing = await prisma_1.default.itemIssue.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({ success: false, error: 'इश्यू रिकॉर्ड नहीं मिला' });
        }
        const updated = await prisma_1.default.itemIssue.update({
            where: { id },
            data: {
                status: client_1.IssueStatus.RETURNED,
                returnDate: new Date(),
                remarks: remarks || existing.remarks,
            },
        });
        return res.json({
            success: true,
            message: 'सामान वापस जमा कर लिया गया (Item returned)',
            data: updated,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/item-issues/:id - Soft delete
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.itemIssue.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({ success: false, error: 'इश्यू रिकॉर्ड नहीं मिला' });
        }
        await prisma_1.default.itemIssue.delete({
            where: { id },
        });
        return res.json({ success: true, message: 'इश्यू रिकॉर्ड हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
