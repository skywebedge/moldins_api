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
const nameCheck_1 = require("../utils/nameCheck");
const router = express_1.default.Router();
function normalizePartyType(val) {
    if (typeof val !== 'string')
        return undefined;
    const upper = val.trim().toUpperCase();
    if (upper === 'CUSTOMER' || upper === 'CLIENT')
        return client_1.PartyType.CLIENT;
    if (upper === 'SUPPLIER')
        return client_1.PartyType.SUPPLIER;
    if (upper === 'SUB_CONTRACTOR' || upper === 'CONTRACTOR')
        return client_1.PartyType.SUB_CONTRACTOR;
    if (upper === 'OTHER')
        return client_1.PartyType.OTHER;
    return undefined;
}
function toDecimalOrZero(val) {
    if (val === undefined || val === null || val === '')
        return new client_1.Prisma.Decimal(0);
    const num = Number(val);
    return Number.isFinite(num) ? new client_1.Prisma.Decimal(num) : new client_1.Prisma.Decimal(0);
}
const partySchema = zod_1.z.object({
    name: zod_1.z.string().trim().min(2, 'Party name must be at least 2 characters.'),
    nameHindi: zod_1.z.string().optional().nullable(),
    type: zod_1.z.preprocess((val) => (val === undefined || val === null || val === '' ? client_1.PartyType.CLIENT : normalizePartyType(val) ?? val), zod_1.z.nativeEnum(client_1.PartyType).default(client_1.PartyType.CLIENT)),
    phone: zod_1.z.string().optional().nullable(),
    email: zod_1.z.string().optional().nullable(),
    address: zod_1.z.string().optional().nullable(),
    gstin: zod_1.z.string().optional().nullable(),
    pan: zod_1.z.string().optional().nullable(),
    aadharNumber: zod_1.z.string().optional().nullable(),
    aadharPhotoUrl: zod_1.z.string().optional().nullable(),
    panPhotoUrl: zod_1.z.string().optional().nullable(),
    bankPassbookPhotoUrl: zod_1.z.string().optional().nullable(),
    openingBalance: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable().default(0),
    creditLimit: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional().nullable().default(0),
});
// GET /api/parties - List paginated parties
router.get('/', auth_1.requireAuth, async (req, res) => {
    try {
        const { type } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query, 20, 500);
        const targetType = normalizePartyType(type);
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
        const { name, nameHindi, type, phone, email, address, gstin, pan, aadharNumber, aadharPhotoUrl, panPhotoUrl, bankPassbookPhotoUrl, openingBalance, creditLimit, } = parsed.data;
        const existingParties = await prisma_1.default.party.findMany({
            where: { deletedAt: null, type },
            select: { id: true, name: true },
        });
        const dupParty = (0, nameCheck_1.findDuplicateName)(name, existingParties);
        if (dupParty) {
            return res.status(409).json({
                success: false,
                message: `इस नाम से पार्टी पहले से मौजूद है: "${dupParty.name}" (Duplicate party not allowed)`,
            });
        }
        const openingDec = toDecimalOrZero(openingBalance);
        const creditDec = toDecimalOrZero(creditLimit);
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
                aadharNumber: aadharNumber || null,
                aadharPhotoUrl: aadharPhotoUrl || null,
                panPhotoUrl: panPhotoUrl || null,
                bankPassbookPhotoUrl: bankPassbookPhotoUrl || null,
                openingBalance: openingDec,
                currentBalance: openingDec,
                creditLimit: creditDec,
                createdBy: req.user?.id,
            },
        });
        // Non-blocking audit log so audit issues never block party creation
        try {
            await prisma_1.default.auditLog.create({
                data: {
                    entityType: 'PARTY',
                    entityId: party.id,
                    action: client_1.AuditAction.CREATE,
                    userId: req.user?.id || null,
                    userPhone: req.user?.phone || null,
                    userRole: req.user?.role || null,
                    newValues: JSON.parse(JSON.stringify(party)),
                    reason: `नई पार्टी दर्ज की गई: ${party.name} (${party.type})`,
                },
            });
        }
        catch (auditErr) {
            console.error('Non-critical auditLog error creating party:', auditErr);
        }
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
        const { name, nameHindi, type, phone, email, address, gstin, pan, aadharNumber, aadharPhotoUrl, panPhotoUrl, bankPassbookPhotoUrl, openingBalance, creditLimit, } = parsed.data;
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
                ...(aadharNumber !== undefined ? { aadharNumber: aadharNumber || null } : {}),
                ...(aadharPhotoUrl !== undefined ? { aadharPhotoUrl: aadharPhotoUrl || null } : {}),
                ...(panPhotoUrl !== undefined ? { panPhotoUrl: panPhotoUrl || null } : {}),
                ...(bankPassbookPhotoUrl !== undefined ? { bankPassbookPhotoUrl: bankPassbookPhotoUrl || null } : {}),
                ...(openingBalance !== undefined ? { openingBalance: toDecimalOrZero(openingBalance) } : {}),
                ...(creditLimit !== undefined ? { creditLimit: toDecimalOrZero(creditLimit) } : {}),
            },
        });
        // Propagate renamed party/contractor across denormalized name columns in the DB
        if (name !== undefined && existing.name.trim() !== updated.name.trim()) {
            try {
                await Promise.all([
                    prisma_1.default.dailyProduction.updateMany({
                        where: { subContractLabour: existing.name },
                        data: { subContractLabour: updated.name },
                    }),
                    prisma_1.default.paymentTransaction.updateMany({
                        where: { partyName: existing.name },
                        data: { partyName: updated.name },
                    }),
                    prisma_1.default.purchaseBill.updateMany({
                        where: { partyName: existing.name },
                        data: { partyName: updated.name },
                    }),
                    prisma_1.default.gstBill.updateMany({
                        where: { partyName: existing.name },
                        data: { partyName: updated.name },
                    }),
                ]);
            }
            catch (syncErr) {
                console.error('Non-critical party name propagation error:', syncErr);
            }
        }
        // Non-blocking audit log
        try {
            await prisma_1.default.auditLog.create({
                data: {
                    entityType: 'PARTY',
                    entityId: updated.id,
                    action: client_1.AuditAction.UPDATE,
                    userId: req.user?.id || null,
                    userPhone: req.user?.phone || null,
                    userRole: req.user?.role || null,
                    previousValues: JSON.parse(JSON.stringify(existing)),
                    newValues: JSON.parse(JSON.stringify(updated)),
                    reason: `पार्टी अपडेट की गई: ${updated.name}`,
                },
            });
        }
        catch (auditErr) {
            console.error('Non-critical auditLog error updating party:', auditErr);
        }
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
        // Clear denormalized contractor name from daily_productions so deleted contractors don't reappear in dropdowns
        if (existing.type === 'SUB_CONTRACTOR') {
            try {
                await prisma_1.default.dailyProduction.updateMany({
                    where: { subContractLabour: existing.name },
                    data: { subContractLabour: null },
                });
            }
            catch (syncErr) {
                console.error('Non-critical error clearing deleted contractor from dailyProduction:', syncErr);
            }
        }
        // Non-blocking audit log
        try {
            await prisma_1.default.auditLog.create({
                data: {
                    entityType: 'PARTY',
                    entityId: existing.id,
                    action,
                    userId: req.user?.id || null,
                    userPhone: req.user?.phone || null,
                    userRole: req.user?.role || null,
                    previousValues: JSON.parse(JSON.stringify(existing)),
                    reason: `पार्टी हटाई गई: ${existing.name}`,
                },
            });
        }
        catch (auditErr) {
            console.error('Non-critical auditLog error deleting party:', auditErr);
        }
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
