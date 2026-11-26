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
const router = express_1.default.Router();
const contractorSchema = zod_1.z.object({
    name: zod_1.z.string().min(1, 'ठेकेदार / मजदूर का नाम आवश्यक है (Name is required)'),
    nameHindi: zod_1.z.string().optional(),
    type: zod_1.z.enum(['CONTRACTOR', 'LABOUR', 'SUB_CONTRACTOR']).default('CONTRACTOR'),
    phone: zod_1.z.string().optional(),
    address: zod_1.z.string().optional(),
    pan: zod_1.z.string().optional(),
    gstin: zod_1.z.string().optional(),
    defaultRate: zod_1.z.number().min(0).default(0),
});
// GET /api/contractors - List all contractors
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { type } = req.query;
        const contractors = await prisma_1.default.contractor.findMany({
            where: {
                deletedAt: null,
                ...(type ? { type: String(type) } : {}),
            },
            orderBy: { name: 'asc' },
        });
        return res.json({ success: true, data: contractors });
    }
    catch (error) {
        console.error('Error fetching contractors:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/contractors/:id - Get contractor details with measurements and payment history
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
            return res.status(404).json({ success: false, error: 'ठेकेदार नहीं मिला' });
        }
        return res.json({ success: true, data: contractor });
    }
    catch (error) {
        console.error('Error fetching contractor details:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/contractors - Create new contractor
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const parsed = contractorSchema.parse(req.body);
        const contractor = await prisma_1.default.contractor.create({
            data: {
                name: parsed.name,
                nameHindi: parsed.nameHindi || parsed.name,
                type: parsed.type,
                phone: parsed.phone,
                address: parsed.address,
                pan: parsed.pan,
                gstin: parsed.gstin,
                defaultRate: new client_1.Prisma.Decimal(parsed.defaultRate),
                totalMeasured: new client_1.Prisma.Decimal(0),
                totalPaid: new client_1.Prisma.Decimal(0),
                currentBalance: new client_1.Prisma.Decimal(0),
                createdBy: req.user?.id,
            },
        });
        return res.status(201).json({
            success: true,
            message: 'ठेकेदार / लेबर खाता सफलतापूर्वक बनाया गया',
            data: contractor,
        });
    }
    catch (error) {
        console.error('Error creating contractor:', error);
        return res.status(400).json({ success: false, error: error.message });
    }
});
// PUT /api/contractors/:id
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
                ...(parsed.defaultRate !== undefined
                    ? { defaultRate: new client_1.Prisma.Decimal(parsed.defaultRate) }
                    : {}),
            },
        });
        return res.json({ success: true, message: 'ठेकेदार विवरण अपडेट हुआ', data: updated });
    }
    catch (error) {
        console.error('Error updating contractor:', error);
        return res.status(400).json({ success: false, error: error.message });
    }
});
// DELETE /api/contractors/:id - Soft delete contractor
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const contractor = await prisma_1.default.contractor.findFirst({
            where: { id, deletedAt: null },
        });
        if (!contractor) {
            return res.status(404).json({ success: false, error: 'ठेकेदार नहीं मिला' });
        }
        await prisma_1.default.contractor.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'ठेकेदार सफलतापूर्वक हटाया गया' });
    }
    catch (error) {
        console.error('Error deleting contractor:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
