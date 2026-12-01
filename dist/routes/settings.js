"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const zod_1 = require("zod");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const client_1 = require("@prisma/client");
const router = express_1.default.Router();
const DEFAULT_FIRM_DETAILS = {
    name: 'Gupta Ji Construction',
    address: 'E-499 A, JPIA, Amanpura, Kota',
    gstin: '08BJPPG6453G1ZX',
    phone: '',
    email: '',
};
// GET /api/settings/firm - Get firm profile details
router.get('/firm', async (_req, res) => {
    try {
        const setting = await prisma_1.default.setting.findUnique({
            where: { key: 'firm_details' },
        });
        const firm = setting && setting.value ? setting.value : DEFAULT_FIRM_DETAILS;
        return res.json({ success: true, data: firm });
    }
    catch (error) {
        console.error('Error fetching firm settings:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
const firmSchema = zod_1.z.object({
    name: zod_1.z.string().min(1, 'Firm name is required'),
    address: zod_1.z.string().min(1, 'Firm address is required'),
    gstin: zod_1.z.string().min(1, 'GSTIN is required'),
    phone: zod_1.z.string().optional().nullable(),
    email: zod_1.z.string().optional().nullable(),
});
// PUT /api/settings/firm - Update firm details
router.put('/firm', auth_1.requireAuth, (0, auth_1.requireRole)([client_1.UserRole.OWNER, client_1.UserRole.FACTORY_MANAGER]), async (req, res) => {
    try {
        const parsed = firmSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({
                success: false,
                message: parsed.error.errors[0]?.message || 'Invalid input data',
                errors: parsed.error.errors,
            });
        }
        const updated = await prisma_1.default.setting.upsert({
            where: { key: 'firm_details' },
            update: {
                value: parsed.data,
                updatedAt: new Date(),
            },
            create: {
                key: 'firm_details',
                value: parsed.data,
                description: 'Firm business registration profile',
                category: 'GENERAL',
            },
        });
        return res.json({ success: true, data: updated.value });
    }
    catch (error) {
        console.error('Error saving firm settings:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/settings/labels - Get custom button and tab labels
router.get('/labels', async (_req, res) => {
    try {
        const setting = await prisma_1.default.setting.findUnique({
            where: { key: 'custom_labels' },
        });
        const labels = setting && setting.value ? setting.value : {};
        return res.json({ success: true, data: labels });
    }
    catch (error) {
        console.error('Error fetching custom labels:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/settings/labels - Persist custom button and tab labels
router.put('/labels', auth_1.requireAuth, async (req, res) => {
    try {
        const labels = req.body;
        if (typeof labels !== 'object' || labels === null) {
            return res.status(400).json({ success: false, message: 'Invalid labels payload' });
        }
        const updated = await prisma_1.default.setting.upsert({
            where: { key: 'custom_labels' },
            update: {
                value: labels,
                updatedAt: new Date(),
            },
            create: {
                key: 'custom_labels',
                value: labels,
                description: 'User custom UI labels for buttons and navigation tabs',
                category: 'UI_CUSTOMIZATION',
            },
        });
        return res.json({ success: true, data: updated.value });
    }
    catch (error) {
        console.error('Error saving custom labels:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
