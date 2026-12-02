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
const deleteHelper_1 = require("../utils/deleteHelper");
const router = express_1.default.Router();
const partySchema = zod_1.z.object({
    name: zod_1.z.string().min(2, 'Party name must be at least 2 characters.'),
    nameHindi: zod_1.z.string().optional().nullable(),
    type: zod_1.z.nativeEnum(client_1.PartyType).default(client_1.PartyType.CLIENT),
    phone: zod_1.z.string().optional().nullable(),
    email: zod_1.z.string().optional().nullable(),
    address: zod_1.z.string().optional().nullable(),
    gstin: zod_1.z.string().optional().nullable(),
    pan: zod_1.z.string().optional().nullable(),
    openingBalance: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
    creditLimit: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
});
// GET /api/parties - List paginated parties
router.get('/', auth_1.requireAuth, async (req, res) => {
    try {
        const { type } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        let targetType = undefined;
        if (type) {
            const upper = String(type).toUpperCase();
            if (upper === 'CUSTOMER' || upper === 'CLIENT') {
                targetType = client_1.PartyType.CLIENT;
            }
            else if (upper === 'SUPPLIER') {
                targetType = client_1.PartyType.SUPPLIER;
            }
            else if (upper === 'SUB_CONTRACTOR' || upper === 'CONTRACTOR') {
                targetType = client_1.PartyType.SUB_CONTRACTOR;
            }
            else if (upper === 'OTHER') {
                targetType = client_1.PartyType.OTHER;
            }
        }
        const where = {
            deletedAt: null,
            ...(targetType ? { type: targetType } : {}),
            ...(search
                ? {
                    OR: [
                        { name: { contains: search } },
                        { nameHindi: { contains: search } },
                        { phone: { contains: search } },
                        { gstin: { contains: search } },
                    ],
                }
                : {}),
        };
        const [parties, total] = await Promise.all([
            prisma_1.default.party.findMany({
                where,
                orderBy: { name: 'asc' },
                skip,
                take: limit,
            }),
            prisma_1.default.party.count({ where }),
        ]);
        return res.json({
            success: true,
            data: parties,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching parties:', error);
        return res.status(500).json({ success: false, message: 'Failed to load parties.' });
    }
});
// GET /api/parties/:id - Single party details
router.get('/:id', auth_1.requireAuth, async (req, res) => {
    try {
        const party = await prisma_1.default.party.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: {
                materialEntries: {
                    take: 5,
                    orderBy: { entryDate: 'desc' },
                    include: { rawMaterial: true },
                },
            },
        });
        if (!party) {
            return res.status(404).json({ success: false, message: 'Party not found.' });
        }
        return res.json({ success: true, data: party });
    }
    catch (error) {
        console.error('Error fetching party:', error);
        return res.status(500).json({ success: false, message: 'Failed to load party.' });
    }
});
// POST /api/parties - Create party
router.post('/', auth_1.requireAuth, async (req, res) => {
    try {
        const parsed = partySchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Invalid party details.',
                errors: parsed.error.errors,
            });
        }
        const { name, nameHindi, type, phone, email, address, gstin, pan, openingBalance, creditLimit, } = parsed.data;
        const party = await prisma_1.default.party.create({
            data: {
                name,
                nameHindi: nameHindi || null,
                type,
                phone: phone || null,
                email: email || null,
                address: address || null,
                gstin: gstin || null,
                pan: pan || null,
                openingBalance: new client_1.Prisma.Decimal(openingBalance || 0),
                currentBalance: new client_1.Prisma.Decimal(openingBalance || 0),
                creditLimit: new client_1.Prisma.Decimal(creditLimit || 0),
                createdBy: req.user?.id,
            },
        });
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'PARTY',
                entityId: party.id,
                action: client_1.AuditAction.CREATE,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                newValues: party,
                reason: `नई पार्टी दर्ज की गई: ${party.name} (${party.type})`,
            },
        });
        return res.status(201).json({
            success: true,
            data: party,
            message: 'Party saved.',
        });
    }
    catch (error) {
        console.error('Error creating party:', error);
        return res.status(500).json({ success: false, message: 'Failed to save party.' });
    }
});
// PUT /api/parties/:id - Update party
router.put('/:id', auth_1.requireAuth, async (req, res) => {
    try {
        const existing = await prisma_1.default.party.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Party not found.' });
        }
        const parsed = partySchema.partial().safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Invalid party details.',
            });
        }
        const { name, nameHindi, type, phone, email, address, gstin, pan, openingBalance, creditLimit, } = parsed.data;
        const updated = await prisma_1.default.party.update({
            where: { id: req.params.id },
            data: {
                ...(name !== undefined ? { name } : {}),
                ...(nameHindi !== undefined ? { nameHindi: nameHindi || null } : {}),
                ...(type !== undefined ? { type } : {}),
                ...(phone !== undefined ? { phone: phone || null } : {}),
                ...(email !== undefined ? { email: email || null } : {}),
                ...(address !== undefined ? { address: address || null } : {}),
                ...(gstin !== undefined ? { gstin: gstin || null } : {}),
                ...(pan !== undefined ? { pan: pan || null } : {}),
                ...(openingBalance !== undefined ? { openingBalance: new client_1.Prisma.Decimal(openingBalance) } : {}),
                ...(creditLimit !== undefined ? { creditLimit: new client_1.Prisma.Decimal(creditLimit) } : {}),
            },
        });
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'PARTY',
                entityId: updated.id,
                action: client_1.AuditAction.UPDATE,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                previousValues: existing,
                newValues: updated,
                reason: `पार्टी अपडेट की गई: ${updated.name}`,
            },
        });
        return res.json({
            success: true,
            data: updated,
            message: 'Party updated.',
        });
    }
    catch (error) {
        console.error('Error updating party:', error);
        return res.status(500).json({ success: false, message: 'Failed to update party.' });
    }
});
// DELETE /api/parties/:id - Permanently delete party (fallback to soft delete if referenced)
router.delete('/:id', auth_1.requireAuth, async (req, res) => {
    try {
        const existing = await prisma_1.default.party.findFirst({
            where: { id: req.params.id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Party not found.' });
        }
        let action = client_1.AuditAction.DELETE;
        try {
            await prisma_1.default.party.delete({
                where: { id: req.params.id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            action = client_1.AuditAction.SOFT_DELETE;
            await prisma_1.default.party.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() },
            });
        }
        // Audit Log
        await prisma_1.default.auditLog.create({
            data: {
                entityType: 'PARTY',
                entityId: existing.id,
                action,
                userId: req.user?.id,
                userPhone: req.user?.phone,
                userRole: req.user?.role,
                previousValues: existing,
                reason: `पार्टी हटाई गई: ${existing.name}`,
            },
        });
        return res.json({
            success: true,
            message: 'Party deleted.',
        });
    }
    catch (error) {
        console.error('Error deleting party:', error);
        return res.status(500).json({ success: false, message: 'Failed to delete party.' });
    }
});
exports.default = router;
