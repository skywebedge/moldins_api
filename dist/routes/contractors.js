"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const client_1 = require("@prisma/client");
const zod_1 = require("zod");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const pagination_1 = require("../utils/pagination");
const deleteHelper_1 = require("../utils/deleteHelper");
const router = express_1.default.Router();
const contractorSchema = zod_1.z.object({
    name: zod_1.z.string().min(1, 'Sub Contractor / Labour name is required'),
    nameHindi: zod_1.z.string().optional().nullable(),
    type: zod_1.z.enum(['CONTRACTOR', 'LABOUR', 'SUB_CONTRACTOR']).default('SUB_CONTRACTOR'),
    phone: zod_1.z.string().optional().nullable(),
    address: zod_1.z.string().optional().nullable(),
    pan: zod_1.z.string().optional().nullable(),
    panPhotoUrl: zod_1.z.string().optional().nullable(),
    aadharNumber: zod_1.z.string().optional().nullable(),
    aadharPhotoUrl: zod_1.z.string().optional().nullable(),
    bankPassbookPhotoUrl: zod_1.z.string().optional().nullable(),
    bankName: zod_1.z.string().optional().nullable(),
    accountNumber: zod_1.z.string().optional().nullable(),
    ifscCode: zod_1.z.string().optional().nullable(),
    gstin: zod_1.z.string().optional().nullable(),
    defaultRate: zod_1.z.number().min(0).default(0),
});
// GET /api/contractors - List paginated sub contractors
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { type } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(type ? { type: String(type) } : {}),
            ...(search
                ? {
                    OR: [
                        { name: { contains: search } },
                        { nameHindi: { contains: search } },
                        { phone: { contains: search } },
                    ],
                }
                : {}),
        };
        const [contractors, total] = await Promise.all([
            prisma_1.default.contractor.findMany({
                where,
                orderBy: { name: 'asc' },
                skip,
                take: limit,
            }),
            prisma_1.default.contractor.count({ where }),
        ]);
        return res.json({
            success: true,
            data: contractors,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        console.error('Error fetching sub contractors:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/contractors/:id - Get sub contractor details
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const contractor = await prisma_1.default.contractor.findFirst({
            where: { id, deletedAt: null },
            include: {
                measurements: {
                    where: { deletedAt: null },
                    include: { site: { select: { id: true, name: true, nameHindi: true } } },
                    orderBy: { date: 'desc' },
                    take: 20,
                },
                payments: {
                    where: { deletedAt: null },
                    include: { site: { select: { id: true, name: true, nameHindi: true } } },
                    orderBy: { createdAt: 'desc' },
                    take: 20,
                },
            },
        });
        if (!contractor) {
            return res.status(404).json({ success: false, error: 'Sub Contractor not found' });
        }
        return res.json({ success: true, data: contractor });
    }
    catch (error) {
        console.error('Error fetching sub contractor details:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/contractors - Create new sub contractor / labour
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const parsed = contractorSchema.parse(req.body);
        const contractor = await prisma_1.default.contractor.create({
            data: {
                name: parsed.name,
                nameHindi: parsed.nameHindi || parsed.name,
                type: parsed.type,
                phone: parsed.phone || null,
                address: parsed.address || null,
                pan: parsed.pan || null,
                panPhotoUrl: parsed.panPhotoUrl || null,
                aadharNumber: parsed.aadharNumber || null,
                aadharPhotoUrl: parsed.aadharPhotoUrl || null,
                bankPassbookPhotoUrl: parsed.bankPassbookPhotoUrl || null,
                bankName: parsed.bankName || null,
                accountNumber: parsed.accountNumber || null,
                ifscCode: parsed.ifscCode || null,
                gstin: parsed.gstin || null,
                defaultRate: new client_1.Prisma.Decimal(parsed.defaultRate || 0),
                totalMeasured: new client_1.Prisma.Decimal(0),
                totalPaid: new client_1.Prisma.Decimal(0),
                currentBalance: new client_1.Prisma.Decimal(0),
                createdBy: req.user?.id,
            },
        });
        return res.status(201).json({
            success: true,
            message: 'Sub Contractor profile created successfully',
            data: contractor,
        });
    }
    catch (error) {
        console.error('Error creating sub contractor:', error);
        return res.status(400).json({ success: false, error: error.message });
    }
});
// PUT /api/contractors/:id - Update sub contractor profile
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const parsed = contractorSchema.partial().parse(req.body);
        const updated = await prisma_1.default.contractor.update({
            where: { id },
            data: {
                ...(parsed.name ? { name: parsed.name } : {}),
                ...(parsed.nameHindi ? { nameHindi: parsed.nameHindi } : {}),
                ...(parsed.type ? { type: parsed.type } : {}),
                ...(parsed.phone !== undefined ? { phone: parsed.phone } : {}),
                ...(parsed.address !== undefined ? { address: parsed.address } : {}),
                ...(parsed.pan !== undefined ? { pan: parsed.pan } : {}),
                ...(parsed.panPhotoUrl !== undefined ? { panPhotoUrl: parsed.panPhotoUrl } : {}),
                ...(parsed.aadharNumber !== undefined ? { aadharNumber: parsed.aadharNumber } : {}),
                ...(parsed.aadharPhotoUrl !== undefined ? { aadharPhotoUrl: parsed.aadharPhotoUrl } : {}),
                ...(parsed.bankPassbookPhotoUrl !== undefined ? { bankPassbookPhotoUrl: parsed.bankPassbookPhotoUrl } : {}),
                ...(parsed.bankName !== undefined ? { bankName: parsed.bankName } : {}),
                ...(parsed.accountNumber !== undefined ? { accountNumber: parsed.accountNumber } : {}),
                ...(parsed.ifscCode !== undefined ? { ifscCode: parsed.ifscCode } : {}),
                ...(parsed.gstin !== undefined ? { gstin: parsed.gstin } : {}),
                ...(parsed.defaultRate !== undefined
                    ? { defaultRate: new client_1.Prisma.Decimal(parsed.defaultRate) }
                    : {}),
            },
        });
        return res.json({ success: true, message: 'Sub Contractor profile updated successfully', data: updated });
    }
    catch (error) {
        console.error('Error updating sub contractor:', error);
        return res.status(400).json({ success: false, error: error.message });
    }
});
// DELETE /api/contractors/:id - Soft delete sub contractor
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const contractor = await prisma_1.default.contractor.findFirst({
            where: { id, deletedAt: null },
        });
        if (!contractor) {
            return res.status(404).json({ success: false, error: 'Sub Contractor not found' });
        }
        try {
            await prisma_1.default.contractor.delete({
                where: { id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            await prisma_1.default.contractor.update({
                where: { id },
                data: { deletedAt: new Date() },
            });
        }
        return res.json({ success: true, message: 'Sub Contractor deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting sub contractor:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
