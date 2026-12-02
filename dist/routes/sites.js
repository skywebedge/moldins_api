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
const siteSchema = zod_1.z.object({
    name: zod_1.z.string().min(1, 'साइट का नाम आवश्यक है (Site name is required)'),
    nameHindi: zod_1.z.string().optional(),
    workOrderNo: zod_1.z.string().min(1, 'वर्क ऑर्डर नंबर आवश्यक है (Work order number is required)'),
    department: zod_1.z.string().min(1, 'विभाग (Department) आवश्यक है (e.g. NHAI, PWD)'),
    orderValue: zod_1.z.number().positive('ऑर्डर मूल्य सकारात्मक होना चाहिए (Order value must be > 0)'),
    tenderRateBelowAbove: zod_1.z.number().default(0), // % below (-) or above (+)
    deductionPct: zod_1.z.number().min(0).max(100).default(0), // % deduction e.g. 2%
    startDate: zod_1.z.string().min(1, 'आरंभ तिथि आवश्यक है (Start date is required)'),
    completionDate: zod_1.z.string().min(1, 'समाप्ति तिथि आवश्यक है (Completion date is required)'),
    status: zod_1.z.enum(['PLANNING', 'ACTIVE', 'COMPLETED', 'ON_HOLD']).optional(),
    location: zod_1.z.string().optional(),
    assignedSupervisorId: zod_1.z.string().optional(),
    boqFileUrl: zod_1.z.string().optional(),
    estimateFileUrl: zod_1.z.string().optional(),
    customMilestones: zod_1.z
        .array(zod_1.z.object({
        milestoneNumber: zod_1.z.number().min(1).max(6),
        name: zod_1.z.string(),
        date: zod_1.z.string(),
        percentage: zod_1.z.number(),
        remarks: zod_1.z.string().optional(),
    }))
        .optional(),
});
// Helper to compute automatic milestone schedule
function calculateDefaultMilestones(startDate, completionDate, orderValue) {
    const diffTime = completionDate.getTime() - startDate.getTime();
    const defaultPercentages = [15, 20, 20, 20, 15, 10]; // Sum = 100%
    const romanNumbers = ['I', 'II', 'III', 'IV', 'V', 'VI'];
    return defaultPercentages.map((pct, idx) => {
        const fraction = (idx + 1) / 6;
        const milestoneDate = new Date(startDate.getTime() + diffTime * fraction);
        const amount = (orderValue * pct) / 100;
        return {
            milestoneNumber: idx + 1,
            name: `माइलस्टोन ${romanNumbers[idx]} (Milestone ${romanNumbers[idx]})`,
            date: milestoneDate,
            percentage: new client_1.Prisma.Decimal(pct),
            amount: new client_1.Prisma.Decimal(amount.toFixed(2)),
            status: 'PENDING',
            remarks: `${pct}% निर्माण कार्य पूर्णता लक्ष्य`,
        };
    });
}
// GET /api/sites - List paginated active sites with milestone & inventory count
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const user = req.user;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const { status } = req.query;
        const whereClause = {
            deletedAt: null,
            ...(status && status !== 'ALL' ? { status: String(status) } : {}),
            ...(search
                ? {
                    OR: [
                        { name: { contains: search } },
                        { workOrderNo: { contains: search } },
                        { department: { contains: search } },
                        { location: { contains: search } },
                    ],
                }
                : {}),
        };
        // Supervisor restriction to assigned sites
        if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
            whereClause.id = { in: user.assignedSiteIds };
        }
        const [sites, agg] = await Promise.all([
            prisma_1.default.site.findMany({
                where: whereClause,
                skip,
                take: limit,
                select: {
                    id: true,
                    name: true,
                    nameHindi: true,
                    workOrderNo: true,
                    department: true,
                    orderValue: true,
                    tenderRateBelowAbove: true,
                    deductionPct: true,
                    deductionAmount: true,
                    netOrderValue: true,
                    startDate: true,
                    completionDate: true,
                    status: true,
                    location: true,
                    assignedSupervisorId: true,
                    createdAt: true,
                    milestones: {
                        where: { deletedAt: null },
                        select: {
                            id: true,
                            milestoneNumber: true,
                            name: true,
                            date: true,
                            percentage: true,
                            amount: true,
                            status: true,
                            remarks: true,
                        },
                        orderBy: { milestoneNumber: 'asc' },
                    },
                    _count: {
                        select: {
                            purchases: true,
                            inventories: true,
                            measurements: true,
                            payments: true,
                        },
                    },
                },
                orderBy: { createdAt: 'desc' },
            }),
            prisma_1.default.site.aggregate({
                where: whereClause,
                _sum: { orderValue: true, deductionAmount: true, netOrderValue: true },
                _count: { id: true },
            }),
        ]);
        const total = agg._count.id;
        return res.json({
            success: true,
            data: sites,
            total,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
            summary: {
                totalSites: total,
                totalOrderValue: Number(agg._sum.orderValue || 0),
                totalDeductions: Number(agg._sum.deductionAmount || 0),
                totalNetValue: Number(agg._sum.netOrderValue || 0),
            },
        });
    }
    catch (error) {
        console.error('Error fetching sites:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/sites/:id - Get specific site details
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const site = await prisma_1.default.site.findFirst({
            where: { id, deletedAt: null },
            include: {
                milestones: {
                    where: { deletedAt: null },
                    orderBy: { milestoneNumber: 'asc' },
                },
                purchases: {
                    where: { deletedAt: null },
                    select: {
                        id: true,
                        challanNo: true,
                        date: true,
                        supplierName: true,
                        totalAmount: true,
                        items: {
                            select: { id: true, itemName: true, quantity: true, unit: true, rate: true, amount: true },
                        },
                    },
                    orderBy: { date: 'desc' },
                    take: 10,
                },
                inventories: {
                    where: { deletedAt: null },
                    orderBy: { currentStock: 'desc' },
                },
            },
        });
        if (!site) {
            return res.status(404).json({ success: false, error: 'साइट नहीं मिली (Site not found)' });
        }
        return res.json({ success: true, data: site });
    }
    catch (error) {
        console.error('Error fetching site details:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/sites - Create Site + Auto Deduction + Auto 6 Milestones Schedule
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const parsed = siteSchema.parse(req.body);
        // Check duplicate workOrderNo (including legacy soft-deleted sites)
        const existing = await prisma_1.default.site.findFirst({
            where: { workOrderNo: parsed.workOrderNo },
        });
        if (existing) {
            if (!existing.deletedAt) {
                return res.status(400).json({
                    success: false,
                    error: `वर्क ऑर्डर नंबर "${parsed.workOrderNo}" पहले से दर्ज है`,
                });
            }
            await prisma_1.default.site.update({
                where: { id: existing.id },
                data: { workOrderNo: (0, deleteHelper_1.archiveUniqueValue)(existing.workOrderNo, existing.id) },
            });
        }
        const orderValue = parsed.orderValue;
        const deductionPct = parsed.deductionPct;
        const deductionAmount = (orderValue * deductionPct) / 100;
        const netOrderValue = orderValue - deductionAmount;
        const startDate = new Date(parsed.startDate);
        const completionDate = new Date(parsed.completionDate);
        // Milestones calculation
        let milestonesData;
        if (parsed.customMilestones && parsed.customMilestones.length === 6) {
            milestonesData = parsed.customMilestones.map((m) => ({
                milestoneNumber: m.milestoneNumber,
                name: m.name,
                date: new Date(m.date),
                percentage: new client_1.Prisma.Decimal(m.percentage),
                amount: new client_1.Prisma.Decimal(((orderValue * m.percentage) / 100).toFixed(2)),
                status: 'PENDING',
                remarks: m.remarks,
            }));
        }
        else {
            milestonesData = calculateDefaultMilestones(startDate, completionDate, orderValue);
        }
        const createdSite = await prisma_1.default.$transaction(async (tx) => {
            const site = await tx.site.create({
                data: {
                    name: parsed.name,
                    nameHindi: parsed.nameHindi || parsed.name,
                    workOrderNo: parsed.workOrderNo,
                    department: parsed.department,
                    orderValue: new client_1.Prisma.Decimal(orderValue),
                    tenderRateBelowAbove: new client_1.Prisma.Decimal(parsed.tenderRateBelowAbove),
                    deductionPct: new client_1.Prisma.Decimal(deductionPct),
                    deductionAmount: new client_1.Prisma.Decimal(deductionAmount.toFixed(2)),
                    netOrderValue: new client_1.Prisma.Decimal(netOrderValue.toFixed(2)),
                    startDate,
                    completionDate,
                    location: parsed.location,
                    assignedSupervisorId: parsed.assignedSupervisorId,
                    boqFileUrl: parsed.boqFileUrl,
                    estimateFileUrl: parsed.estimateFileUrl,
                    createdBy: req.user?.id,
                    milestones: {
                        create: milestonesData,
                    },
                },
                include: {
                    milestones: {
                        orderBy: { milestoneNumber: 'asc' },
                    },
                },
            });
            // Audit log
            await tx.auditLog.create({
                data: {
                    entityType: 'SITE',
                    entityId: site.id,
                    action: 'CREATE',
                    userId: req.user?.id || 'system',
                    userPhone: req.user?.phone || 'unknown',
                    userRole: req.user?.role || 'OWNER',
                    newValues: JSON.stringify({
                        name: site.name,
                        workOrderNo: site.workOrderNo,
                        orderValue,
                        netOrderValue,
                    }),
                },
            });
            return site;
        });
        return res.status(201).json({
            success: true,
            message: 'नई निर्माण साइट एवं माइलस्टोन अनुसूची सफलतापूर्वक बनाई गई',
            data: createdSite,
        });
    }
    catch (error) {
        if ((0, deleteHelper_1.isUniqueConstraintError)(error)) {
            return res.status(400).json({ success: false, error: 'वर्क ऑर्डर नंबर पहले से दर्ज है' });
        }
        console.error('Error creating site:', error);
        return res.status(400).json({ success: false, error: error.message });
    }
});
// PUT /api/sites/:id - Update Site details
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const parsed = siteSchema.partial().parse(req.body);
        const existing = await prisma_1.default.site.findFirst({
            where: { id, deletedAt: null },
        });
        if (!existing) {
            return res.status(404).json({ success: false, error: 'साइट नहीं मिली' });
        }
        if (parsed.workOrderNo) {
            const dupSite = await prisma_1.default.site.findFirst({
                where: { workOrderNo: parsed.workOrderNo, id: { not: id } },
            });
            if (dupSite) {
                if (!dupSite.deletedAt) {
                    return res.status(400).json({
                        success: false,
                        error: `वर्क ऑर्डर नंबर "${parsed.workOrderNo}" पहले से दर्ज है`,
                    });
                }
                await prisma_1.default.site.update({
                    where: { id: dupSite.id },
                    data: { workOrderNo: (0, deleteHelper_1.archiveUniqueValue)(dupSite.workOrderNo, dupSite.id) },
                });
            }
        }
        const orderValue = parsed.orderValue ?? Number(existing.orderValue);
        const deductionPct = parsed.deductionPct ?? Number(existing.deductionPct);
        const deductionAmount = (orderValue * deductionPct) / 100;
        const netOrderValue = orderValue - deductionAmount;
        const updatedSite = await prisma_1.default.site.update({
            where: { id },
            data: {
                ...(parsed.name ? { name: parsed.name } : {}),
                ...(parsed.nameHindi ? { nameHindi: parsed.nameHindi } : {}),
                ...(parsed.workOrderNo ? { workOrderNo: parsed.workOrderNo } : {}),
                ...(parsed.department ? { department: parsed.department } : {}),
                ...(parsed.orderValue !== undefined ? { orderValue: new client_1.Prisma.Decimal(orderValue) } : {}),
                ...(parsed.tenderRateBelowAbove !== undefined
                    ? { tenderRateBelowAbove: new client_1.Prisma.Decimal(parsed.tenderRateBelowAbove) }
                    : {}),
                deductionPct: new client_1.Prisma.Decimal(deductionPct),
                deductionAmount: new client_1.Prisma.Decimal(deductionAmount.toFixed(2)),
                netOrderValue: new client_1.Prisma.Decimal(netOrderValue.toFixed(2)),
                ...(parsed.startDate ? { startDate: new Date(parsed.startDate) } : {}),
                ...(parsed.completionDate ? { completionDate: new Date(parsed.completionDate) } : {}),
                ...(parsed.status ? { status: parsed.status } : {}),
                ...(parsed.location ? { location: parsed.location } : {}),
                ...(parsed.assignedSupervisorId ? { assignedSupervisorId: parsed.assignedSupervisorId } : {}),
                ...(parsed.boqFileUrl ? { boqFileUrl: parsed.boqFileUrl } : {}),
                ...(parsed.estimateFileUrl ? { estimateFileUrl: parsed.estimateFileUrl } : {}),
            },
            include: {
                milestones: {
                    where: { deletedAt: null },
                    orderBy: { milestoneNumber: 'asc' },
                },
            },
        });
        return res.json({
            success: true,
            message: 'साइट विवरण सफलतापूर्वक अपडेट हुआ',
            data: updatedSite,
        });
    }
    catch (error) {
        if ((0, deleteHelper_1.isUniqueConstraintError)(error)) {
            return res.status(400).json({ success: false, error: 'वर्क ऑर्डर नंबर पहले से दर्ज है' });
        }
        console.error('Error updating site:', error);
        return res.status(400).json({ success: false, error: error.message });
    }
});
// PUT /api/sites/:siteId/milestones/:milestoneId - Update milestone status or date
router.put('/:siteId/milestones/:milestoneId', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, milestoneId } = req.params;
        const { status, remarks, date } = req.body;
        const updated = await prisma_1.default.siteMilestone.update({
            where: { id: milestoneId, siteId },
            data: {
                ...(status ? { status } : {}),
                ...(remarks ? { remarks } : {}),
                ...(date ? { date: new Date(date) } : {}),
            },
        });
        return res.json({
            success: true,
            message: 'माइलस्टोन प्रगति सफलतापूर्वक अपडेट हुई',
            data: updated,
        });
    }
    catch (error) {
        console.error('Error updating milestone:', error);
        return res.status(400).json({ success: false, error: error.message });
    }
});
// DELETE /api/sites/:id - Permanently delete site (fallback to soft delete if inter-site transfers exist)
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const existing = await prisma_1.default.site.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({ success: false, error: 'साइट नहीं मिली (Site not found)' });
        }
        try {
            await prisma_1.default.site.delete({
                where: { id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            await prisma_1.default.site.update({
                where: { id },
                data: {
                    deletedAt: new Date(),
                    workOrderNo: (0, deleteHelper_1.archiveUniqueValue)(existing.workOrderNo, id),
                },
            });
        }
        return res.json({ success: true, message: 'साइट सफलतापूर्वक हटाई गई' });
    }
    catch (error) {
        console.error('Error deleting site:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
