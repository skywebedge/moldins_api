"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const nameCheck_1 = require("../utils/nameCheck");
const pagination_1 = require("../utils/pagination");
const router = (0, express_1.Router)();
function extractImageFromNotes(rawNotes) {
    const txt = String(rawNotes || '');
    const match = txt.match(/\[IMG:([^\]]+)\]/);
    const imageUrl = match ? match[1].trim() : null;
    const cleanNotes = txt.replace(/\[IMG:[^\]]+\]/g, '').trim() || null;
    return { notes: cleanNotes, imageUrl };
}
function mergeImageIntoNotes(rawNotes, imageUrl) {
    const cleanNotes = String(rawNotes || '').replace(/\[IMG:[^\]]+\]/g, '').trim();
    const cleanImg = String(imageUrl || '').trim();
    if (!cleanImg)
        return cleanNotes || null;
    return cleanNotes ? `[IMG:${cleanImg}] ${cleanNotes}` : `[IMG:${cleanImg}]`;
}
const consumableSchema = zod_1.z.object({
    name: zod_1.z.string().min(1),
    nameHindi: zod_1.z.string().optional().nullable(),
    category: zod_1.z.string().trim().min(1).default('CONSUMABLES'),
    unit: zod_1.z.string().default('Nos'),
    totalInward: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).transform((v) => Number(v)).default(0),
    totalIssued: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).transform((v) => Number(v)).default(0),
    minStock: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).transform((v) => Number(v)).default(0),
    avgCostPerUnit: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).transform((v) => Number(v)).default(0),
    notes: zod_1.z.string().optional().nullable(),
    imageUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/store-consumables - List paginated consumables + recent issue logs
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const { category } = req.query;
        const where = { deletedAt: null };
        if (category && category !== 'ALL')
            where.category = String(category);
        if (search) {
            where.OR = [{ name: { contains: search } }, { nameHindi: { contains: search } }];
        }
        const [items, total, logs] = await Promise.all([
            prisma_1.default.storeConsumable.findMany({
                where,
                orderBy: [{ createdAt: 'desc' }],
                skip,
                take: limit,
            }),
            prisma_1.default.storeConsumable.count({ where }),
            prisma_1.default.consumableIssueLog.findMany({
                where: { deletedAt: null },
                orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
                take: 50,
            }),
        ]);
        return res.json({
            success: true,
            data: items.map((c) => {
                const parsedMeta = extractImageFromNotes(c.notes);
                return {
                    ...c,
                    notes: parsedMeta.notes,
                    imageUrl: parsedMeta.imageUrl,
                    totalInward: Number(c.totalInward),
                    totalIssued: Number(c.totalIssued),
                    currentStock: Number(c.currentStock),
                    minStock: Number(c.minStock),
                    avgCostPerUnit: Number(c.avgCostPerUnit),
                    lastInwardDate: c.lastInwardDate ? c.lastInwardDate.toISOString().split('T')[0] : undefined,
                    lastIssuedDate: c.lastIssuedDate ? c.lastIssuedDate.toISOString().split('T')[0] : undefined,
                };
            }),
            issueLogs: logs.map((l) => ({
                ...l,
                quantity: Number(l.quantity),
                date: l.date.toISOString().split('T')[0],
            })),
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to load store consumables' });
    }
});
// POST /api/store-consumables - Create consumable item
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = consumableSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, message: parsed.error.issues[0]?.message || 'Invalid consumable item' });
        }
        const d = parsed.data;
        const existingCons = await prisma_1.default.storeConsumable.findMany({
            where: { deletedAt: null },
            select: { id: true, name: true },
        });
        const dupCons = (0, nameCheck_1.findDuplicateName)(d.name, existingCons);
        if (dupCons) {
            return res.status(409).json({
                success: false,
                message: `इस नाम से आइटम पहले से मौजूद है: "${dupCons.name}" (Duplicate item not allowed)`,
            });
        }
        const currentStock = Math.max(0, d.totalInward - d.totalIssued);
        const created = await prisma_1.default.storeConsumable.create({
            data: {
                name: d.name.trim(),
                nameHindi: d.nameHindi || null,
                category: d.category,
                unit: d.unit || 'Nos',
                totalInward: d.totalInward,
                totalIssued: d.totalIssued,
                currentStock,
                minStock: d.minStock,
                avgCostPerUnit: d.avgCostPerUnit,
                lastInwardDate: d.totalInward > 0 ? new Date() : null,
                notes: mergeImageIntoNotes(d.notes, d.imageUrl),
                createdBy: req.user?.id || null,
            },
        });
        const parsedMeta = extractImageFromNotes(created.notes);
        return res.status(201).json({
            success: true,
            data: {
                ...created,
                notes: parsedMeta.notes,
                imageUrl: parsedMeta.imageUrl,
                totalInward: Number(created.totalInward),
                totalIssued: Number(created.totalIssued),
                currentStock: Number(created.currentStock),
                minStock: Number(created.minStock),
                avgCostPerUnit: Number(created.avgCostPerUnit),
            },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to save consumable' });
    }
});
// PUT /api/store-consumables/:id - Update consumable item
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const existing = await prisma_1.default.storeConsumable.findFirst({ where: { id: req.params.id, deletedAt: null } });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Store item not found' });
        }
        const b = req.body || {};
        const totalInward = b.totalInward !== undefined ? Number(b.totalInward) : Number(existing.totalInward);
        const totalIssued = b.totalIssued !== undefined ? Number(b.totalIssued) : Number(existing.totalIssued);
        const currentStock = b.currentStock !== undefined ? Number(b.currentStock) : Math.max(0, totalInward - totalIssued);
        const updated = await prisma_1.default.storeConsumable.update({
            where: { id: existing.id },
            data: {
                name: b.name ? String(b.name).trim() : existing.name,
                nameHindi: b.nameHindi !== undefined ? b.nameHindi : existing.nameHindi,
                category: b.category || existing.category,
                unit: b.unit || existing.unit,
                totalInward,
                totalIssued,
                currentStock,
                minStock: b.minStock !== undefined ? Number(b.minStock) : Number(existing.minStock),
                avgCostPerUnit: b.avgCostPerUnit !== undefined ? Number(b.avgCostPerUnit) : Number(existing.avgCostPerUnit),
                notes: b.imageUrl !== undefined || b.notes !== undefined
                    ? mergeImageIntoNotes(b.notes !== undefined ? b.notes : extractImageFromNotes(existing.notes).notes, b.imageUrl !== undefined ? b.imageUrl : extractImageFromNotes(existing.notes).imageUrl)
                    : existing.notes,
            },
        });
        const parsedMeta = extractImageFromNotes(updated.notes);
        return res.json({
            success: true,
            data: {
                ...updated,
                notes: parsedMeta.notes,
                imageUrl: parsedMeta.imageUrl,
                totalInward: Number(updated.totalInward),
                totalIssued: Number(updated.totalIssued),
                currentStock: Number(updated.currentStock),
                minStock: Number(updated.minStock),
                avgCostPerUnit: Number(updated.avgCostPerUnit),
            },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to update store item' });
    }
});
// POST /api/store-consumables/:id/issue - Issue consumable stock to worker
router.post('/:id/issue', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const existing = await prisma_1.default.storeConsumable.findFirst({ where: { id: req.params.id, deletedAt: null } });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Store item not found' });
        }
        const qty = Number(req.body?.quantity || 0);
        const issuedTo = String(req.body?.issuedTo || '').trim();
        const dateStr = req.body?.date ? String(req.body.date) : new Date().toISOString().split('T')[0];
        const purpose = req.body?.purpose ? String(req.body.purpose).trim() : null;
        if (qty <= 0 || !issuedTo) {
            return res.status(400).json({ success: false, message: 'Valid worker name and quantity are required' });
        }
        const [updatedItem, createdLog] = await prisma_1.default.$transaction([
            prisma_1.default.storeConsumable.update({
                where: { id: existing.id },
                data: {
                    totalIssued: Number(existing.totalIssued) + qty,
                    currentStock: Math.max(0, Number(existing.currentStock) - qty),
                    lastIssuedDate: new Date(dateStr),
                },
            }),
            prisma_1.default.consumableIssueLog.create({
                data: {
                    consumableId: existing.id,
                    itemName: existing.name,
                    issuedTo,
                    quantity: qty,
                    unit: existing.unit,
                    date: new Date(dateStr),
                    purpose,
                    createdBy: req.user?.id || null,
                },
            }),
        ]);
        return res.json({
            success: true,
            data: {
                ...updatedItem,
                totalInward: Number(updatedItem.totalInward),
                totalIssued: Number(updatedItem.totalIssued),
                currentStock: Number(updatedItem.currentStock),
                minStock: Number(updatedItem.minStock),
                avgCostPerUnit: Number(updatedItem.avgCostPerUnit),
            },
            log: { ...createdLog, quantity: Number(createdLog.quantity), date: createdLog.date.toISOString().split('T')[0] },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to issue store item' });
    }
});
// POST /api/store-consumables/:id/inward - Add inward stock to consumable
router.post('/:id/inward', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const existing = await prisma_1.default.storeConsumable.findFirst({ where: { id: req.params.id, deletedAt: null } });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Store item not found' });
        }
        const qty = Number(req.body?.quantity || 0);
        const rate = Number(req.body?.rate || existing.avgCostPerUnit || 0);
        const dateStr = req.body?.date ? String(req.body.date) : new Date().toISOString().split('T')[0];
        if (qty <= 0) {
            return res.status(400).json({ success: false, message: 'Inward quantity must be greater than zero' });
        }
        const updatedItem = await prisma_1.default.storeConsumable.update({
            where: { id: existing.id },
            data: {
                totalInward: Number(existing.totalInward) + qty,
                currentStock: Number(existing.currentStock) + qty,
                avgCostPerUnit: rate > 0 ? rate : existing.avgCostPerUnit,
                lastInwardDate: new Date(dateStr),
            },
        });
        return res.json({
            success: true,
            data: {
                ...updatedItem,
                totalInward: Number(updatedItem.totalInward),
                totalIssued: Number(updatedItem.totalIssued),
                currentStock: Number(updatedItem.currentStock),
                minStock: Number(updatedItem.minStock),
                avgCostPerUnit: Number(updatedItem.avgCostPerUnit),
            },
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to record inward stock' });
    }
});
// DELETE /api/store-consumables/:id - Soft delete consumable item
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const existing = await prisma_1.default.storeConsumable.findFirst({ where: { id: req.params.id, deletedAt: null } });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Store item not found' });
        }
        await prisma_1.default.storeConsumable.delete({ where: { id: existing.id } });
        return res.json({ success: true, message: 'Store item deleted' });
    }
    catch (error) {
        return res.status(500).json({ success: false, message: error.message || 'Failed to delete store item' });
    }
});
exports.default = router;
