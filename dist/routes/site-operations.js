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
const router = express_1.default.Router();
// ----------------------------------------------------
// 1. SITE MAINTENANCE (Screen 87)
// ----------------------------------------------------
const maintenanceSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट चयन आवश्यक है (Site is required)'),
    date: zod_1.z.string().optional(),
    vehicleMachine: zod_1.z.string().min(1, 'वाहन या मशीन का नाम आवश्यक है (Vehicle/Machine is required)'),
    description: zod_1.z.string().min(1, 'मरम्मत विवरण आवश्यक है (Description is required)'),
    partReplaced: zod_1.z.string().optional().nullable(),
    amount: zod_1.z.number().min(0, 'राशि 0 या अधिक होनी चाहिए (Amount must be >= 0)'),
    personName: zod_1.z.string().optional().nullable(),
    paymentMode: zod_1.z.nativeEnum(client_1.PaymentMode).default(client_1.PaymentMode.CASH),
    photoUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/site-operations/maintenance
router.get('/maintenance', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const user = req.user;
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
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
                        { vehicleMachine: { contains: search } },
                        { description: { contains: search } },
                        { partReplaced: { contains: search } },
                        { personName: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
            whereClause.siteId = { in: user.assignedSiteIds };
        }
        const [records, agg] = await Promise.all([
            prisma_1.default.siteMaintenance.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.siteMaintenance.aggregate({
                where: whereClause,
                _sum: { amount: true },
                _count: { id: true },
            }),
        ]);
        return res.json({
            success: true,
            data: records,
            total: agg._count.id,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, agg._count.id),
            summary: {
                totalCount: agg._count.id,
                totalAmount: Number(agg._sum.amount || 0),
            },
        });
    }
    catch (error) {
        console.error('Error fetching site maintenance:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-operations/maintenance
router.post('/maintenance', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = maintenanceSchema.parse(req.body);
        const record = await prisma_1.default.siteMaintenance.create({
            data: {
                siteId: validated.siteId,
                date: validated.date ? new Date(validated.date) : new Date(),
                vehicleMachine: validated.vehicleMachine,
                description: validated.description,
                partReplaced: validated.partReplaced || null,
                amount: validated.amount,
                personName: validated.personName || null,
                paymentMode: validated.paymentMode,
                photoUrl: validated.photoUrl || null,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true, nameHindi: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'साइट मेंटेनेंस सफलतापूर्वक दर्ज की गई (Site maintenance recorded)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating site maintenance:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 2. SITE RENTAL (Screen 88)
// ----------------------------------------------------
const rentalSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट चयन आवश्यक है (Site is required)'),
    itemRented: zod_1.z.string().min(1, 'किराए की वस्तु आवश्यक है (Item rented is required)'),
    ratePerDay: zod_1.z.number().min(0, 'प्रतिदिन दर आवश्यक है (Rate per day is required)'),
    fromDate: zod_1.z.string().min(1, 'प्रारंभ तिथि आवश्यक है (From date is required)'),
    toDate: zod_1.z.string().min(1, 'समाप्ति तिथि आवश्यक है (To date is required)'),
    totalDays: zod_1.z.number().min(0.5).optional(),
    paymentMode: zod_1.z.nativeEnum(client_1.PaymentMode).default(client_1.PaymentMode.CASH),
    photoUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/site-operations/rentals
router.get('/rentals', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const user = req.user;
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(startDate || endDate
                ? {
                    fromDate: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
            ...(search
                ? {
                    OR: [
                        { itemRented: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
            whereClause.siteId = { in: user.assignedSiteIds };
        }
        const [records, agg] = await Promise.all([
            prisma_1.default.siteRental.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
                },
                orderBy: { fromDate: 'desc' },
            }),
            prisma_1.default.siteRental.aggregate({
                where: whereClause,
                _sum: { totalAmount: true, totalDays: true },
                _count: { id: true },
            }),
        ]);
        return res.json({
            success: true,
            data: records,
            total: agg._count.id,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, agg._count.id),
            summary: {
                totalCount: agg._count.id,
                totalRentalAmount: Number(agg._sum.totalAmount || 0),
                totalDays: Number(agg._sum.totalDays || 0),
            },
        });
    }
    catch (error) {
        console.error('Error fetching site rentals:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-operations/rentals
router.post('/rentals', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = rentalSchema.parse(req.body);
        const fromTime = new Date(validated.fromDate).getTime();
        const toTime = new Date(validated.toDate).getTime();
        if (toTime < fromTime) {
            return res.status(400).json({
                success: false,
                error: 'समाप्ति तिथि प्रारंभ तिथि से पहले नहीं हो सकती (To date cannot be earlier than From date)',
            });
        }
        // AUTO: calculate days if not provided
        let calculatedDays = validated.totalDays;
        if (!calculatedDays) {
            const diffMs = toTime - fromTime;
            const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24)) + 1;
            calculatedDays = Math.max(1, diffDays);
        }
        // AUTO: Amount = Days x Per-day rate
        const totalAmount = new client_1.Prisma.Decimal(calculatedDays).times(new client_1.Prisma.Decimal(validated.ratePerDay));
        const record = await prisma_1.default.siteRental.create({
            data: {
                siteId: validated.siteId,
                itemRented: validated.itemRented,
                ratePerDay: validated.ratePerDay,
                fromDate: new Date(validated.fromDate),
                toDate: new Date(validated.toDate),
                totalDays: calculatedDays,
                totalAmount,
                paymentMode: validated.paymentMode,
                photoUrl: validated.photoUrl || null,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true, nameHindi: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'साइट किराया रिकॉर्ड सफलतापूर्वक दर्ज किया गया (Rental recorded successfully)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating site rental:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 3. SITE EXPENSES (Screen 89)
// ----------------------------------------------------
const expenseSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट चयन आवश्यक है (Site is required)'),
    date: zod_1.z.string().optional(),
    expenseType: zod_1.z.nativeEnum(client_1.SiteExpenseType).default(client_1.SiteExpenseType.MISC),
    amount: zod_1.z.number().positive('राशि 0 से अधिक होनी चाहिए (Amount must be > 0)'),
    description: zod_1.z.string().min(1, 'विवरण आवश्यक है (Description is required)'),
    photoUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/site-operations/expenses
router.get('/expenses', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, expenseType, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const user = req.user;
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(expenseType ? { expenseType: expenseType } : {}),
            ...(search
                ? {
                    OR: [
                        { description: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
            ...(startDate || endDate
                ? {
                    date: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
        };
        if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
            whereClause.siteId = { in: user.assignedSiteIds };
        }
        const [records, grouped, totalCount] = await Promise.all([
            prisma_1.default.siteExpense.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.siteExpense.groupBy({
                by: ['expenseType'],
                where: whereClause,
                _sum: { amount: true },
            }),
            prisma_1.default.siteExpense.count({ where: whereClause }),
        ]);
        const byType = new Map();
        grouped.forEach((g) => byType.set(g.expenseType, Number(g._sum.amount || 0)));
        const foodOwnerTotal = byType.get(client_1.SiteExpenseType.FOOD_OWNER) || 0;
        const foodStaffTotal = byType.get(client_1.SiteExpenseType.FOOD_STAFF) || 0;
        const rentSpaceTotal = byType.get(client_1.SiteExpenseType.RENT_SPACE) || 0;
        const electricityTotal = byType.get(client_1.SiteExpenseType.ELECTRICITY) || 0;
        const miscTotal = byType.get(client_1.SiteExpenseType.MISC) || 0;
        const totalExpenses = foodOwnerTotal + foodStaffTotal + rentSpaceTotal + electricityTotal + miscTotal;
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: {
                totalCount,
                totalExpenses,
                foodOwnerTotal,
                foodStaffTotal,
                totalFood: foodOwnerTotal + foodStaffTotal,
                rentSpaceTotal,
                electricityTotal,
                miscTotal,
            },
        });
    }
    catch (error) {
        console.error('Error fetching site expenses:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-operations/expenses
router.post('/expenses', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = expenseSchema.parse(req.body);
        const record = await prisma_1.default.siteExpense.create({
            data: {
                siteId: validated.siteId,
                date: validated.date ? new Date(validated.date) : new Date(),
                expenseType: validated.expenseType,
                amount: validated.amount,
                description: validated.description,
                photoUrl: validated.photoUrl || null,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true, nameHindi: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'साइट खर्च सफलतापूर्वक दर्ज किया गया (Site expense recorded)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating site expense:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 4. WATER TANKER (Screen 90)
// ----------------------------------------------------
const waterTankerSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट चयन आवश्यक है (Site is required)'),
    date: zod_1.z.string().optional(),
    tankerType: zod_1.z.nativeEnum(client_1.TankerType).default(client_1.TankerType.RENTED),
    ratePerTanker: zod_1.z.number().min(0, 'प्रति टैंकर दर 0 या अधिक होनी चाहिए'),
    numberOfTankers: zod_1.z.number().positive('टैंकरों की संख्या 0 से अधिक होनी चाहिए'),
    supplierDriver: zod_1.z.string().optional().nullable(),
});
// GET /api/site-operations/water-tankers
router.get('/water-tankers', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, tankerType, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const user = req.user;
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(tankerType ? { tankerType: tankerType } : {}),
            ...(search
                ? {
                    OR: [
                        { supplierDriver: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
            ...(startDate || endDate
                ? {
                    date: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
        };
        if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
            whereClause.siteId = { in: user.assignedSiteIds };
        }
        const [records, grouped, totalCount] = await Promise.all([
            prisma_1.default.waterTanker.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.waterTanker.groupBy({
                by: ['tankerType'],
                where: whereClause,
                _sum: { totalAmount: true, numberOfTankers: true },
            }),
            prisma_1.default.waterTanker.count({ where: whereClause }),
        ]);
        let totalAmount = 0;
        let ownedTankers = 0;
        let rentedTankers = 0;
        grouped.forEach((g) => {
            totalAmount += Number(g._sum.totalAmount || 0);
            if (g.tankerType === client_1.TankerType.OWNED)
                ownedTankers += Number(g._sum.numberOfTankers || 0);
            else
                rentedTankers += Number(g._sum.numberOfTankers || 0);
        });
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: {
                totalCount,
                totalAmount,
                totalTankers: ownedTankers + rentedTankers,
                ownedTankers,
                rentedTankers,
            },
        });
    }
    catch (error) {
        console.error('Error fetching water tankers:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-operations/water-tankers
router.post('/water-tankers', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = waterTankerSchema.parse(req.body);
        // AUTO: Amount = Tankers x Rate
        const totalAmount = new client_1.Prisma.Decimal(validated.numberOfTankers).times(new client_1.Prisma.Decimal(validated.ratePerTanker));
        const record = await prisma_1.default.waterTanker.create({
            data: {
                siteId: validated.siteId,
                date: validated.date ? new Date(validated.date) : new Date(),
                tankerType: validated.tankerType,
                ratePerTanker: validated.ratePerTanker,
                numberOfTankers: validated.numberOfTankers,
                totalAmount,
                supplierDriver: validated.supplierDriver || null,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true, nameHindi: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'पानी का टैंकर सफलतापूर्वक दर्ज किया गया (Water tanker recorded)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating water tanker entry:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 5. SITE-TO-SITE EXPENSES / TRANSFERS (Screen 91)
// ----------------------------------------------------
const transferSchema = zod_1.z.object({
    transferType: zod_1.z.nativeEnum(client_1.ShiftingType).default(client_1.ShiftingType.SHIFTING),
    category: zod_1.z.nativeEnum(client_1.ShiftingCategory).default(client_1.ShiftingCategory.MATERIAL),
    fromSiteId: zod_1.z.string().min(1, 'भेजने वाली साइट आवश्यक है (From Site is required)'),
    toSiteId: zod_1.z.string().min(1, 'प्राप्त करने वाली साइट आवश्यक है (To Site is required)'),
    whatDescription: zod_1.z.string().min(1, 'क्या शिफ्ट किया गया विवरण आवश्यक है (What description is required)'),
    amount: zod_1.z.number().positive('राशि 0 से अधिक होनी चाहिए (Amount must be > 0)'),
    date: zod_1.z.string().optional(),
});
// GET /api/site-operations/transfers
router.get('/transfers', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, transferType, category, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const user = req.user;
        const andConditions = [];
        if (siteId) {
            andConditions.push({
                OR: [{ fromSiteId: String(siteId) }, { toSiteId: String(siteId) }],
            });
        }
        if (search) {
            andConditions.push({
                OR: [
                    { whatDescription: { contains: search } },
                    { fromSite: { name: { contains: search } } },
                    { toSite: { name: { contains: search } } },
                ],
            });
        }
        if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
            andConditions.push({
                OR: [
                    { fromSiteId: { in: user.assignedSiteIds } },
                    { toSiteId: { in: user.assignedSiteIds } },
                ],
            });
        }
        const whereClause = {
            deletedAt: null,
            ...(andConditions.length > 0 ? { AND: andConditions } : {}),
            ...(transferType ? { transferType: transferType } : {}),
            ...(category ? { category: category } : {}),
            ...(startDate || endDate
                ? {
                    date: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
        };
        const [records, agg] = await Promise.all([
            prisma_1.default.siteTransfer.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    fromSite: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
                    toSite: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.siteTransfer.aggregate({
                where: whereClause,
                _sum: { amount: true },
                _count: { id: true },
            }),
        ]);
        return res.json({
            success: true,
            data: records,
            total: agg._count.id,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, agg._count.id),
            summary: {
                totalCount: agg._count.id,
                totalTransferAmount: Number(agg._sum.amount || 0),
            },
        });
    }
    catch (error) {
        console.error('Error fetching site transfers:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-operations/transfers
router.post('/transfers', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = transferSchema.parse(req.body);
        if (validated.fromSiteId === validated.toSiteId) {
            return res.status(400).json({
                success: false,
                error: 'भेजने वाली और प्राप्त करने वाली साइट अलग-अलग होनी चाहिए (From site and To site must be different)',
            });
        }
        // AUTO: Added to the receiving site cost
        const record = await prisma_1.default.siteTransfer.create({
            data: {
                transferType: validated.transferType,
                category: validated.category,
                fromSiteId: validated.fromSiteId,
                toSiteId: validated.toSiteId,
                whatDescription: validated.whatDescription,
                amount: validated.amount,
                date: validated.date ? new Date(validated.date) : new Date(),
                createdBy: req.user?.id,
            },
            include: {
                fromSite: { select: { id: true, name: true, nameHindi: true } },
                toSite: { select: { id: true, name: true, nameHindi: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'साइट ट्रांसफर सफलतापूर्वक दर्ज किया गया (Transfer recorded successfully - debited to receiving site)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating site transfer:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 6. MACHINE WORKING LOG (Screen 92)
// ----------------------------------------------------
const machineLogSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट चयन आवश्यक है (Site is required)'),
    machineType: zod_1.z.string().min(1, 'मशीन प्रकार आवश्यक है (Machine type is required)'),
    machineName: zod_1.z.string().min(1, 'मशीन का नाम आवश्यक है (Machine name is required)'),
    date: zod_1.z.string().optional(),
    workDescription: zod_1.z.string().min(1, 'कार्य विवरण आवश्यक है (Work description is required)'),
    workingHours: zod_1.z.number().min(0).optional().nullable(),
});
// GET /api/site-operations/machine-logs
router.get('/machine-logs', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, machineName, machineType, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const user = req.user;
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(machineName ? { machineName: { contains: String(machineName) } } : {}),
            ...(search
                ? {
                    OR: [
                        { machineName: { contains: search } },
                        { machineType: { contains: search } },
                        { workDescription: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
            ...(machineType ? { machineType: String(machineType) } : {}),
            ...(startDate || endDate
                ? {
                    date: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
        };
        if (user.permissions.isRestrictedToAssignedSites && user.assignedSiteIds?.length > 0) {
            whereClause.siteId = { in: user.assignedSiteIds };
        }
        const [records, agg] = await Promise.all([
            prisma_1.default.machineWorkLog.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.machineWorkLog.aggregate({
                where: whereClause,
                _sum: { workingHours: true },
                _count: { id: true },
            }),
        ]);
        return res.json({
            success: true,
            data: records,
            total: agg._count.id,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, agg._count.id),
            summary: {
                totalCount: agg._count.id,
                totalHours: Number(agg._sum.workingHours || 0),
            },
        });
    }
    catch (error) {
        console.error('Error fetching machine logs:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-operations/machine-logs
router.post('/machine-logs', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = machineLogSchema.parse(req.body);
        const record = await prisma_1.default.machineWorkLog.create({
            data: {
                siteId: validated.siteId,
                machineType: validated.machineType,
                machineName: validated.machineName,
                date: validated.date ? new Date(validated.date) : new Date(),
                workDescription: validated.workDescription,
                workingHours: validated.workingHours ?? null,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true, nameHindi: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'मशीन कार्य लॉग सफलतापूर्वक दर्ज किया गया (Machine work log recorded)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating machine log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 7. MACHINE-WISE DIESEL (Screen 104)
// ----------------------------------------------------
const machineDieselSchema = zod_1.z.object({
    machineName: zod_1.z.string().min(1, 'मशीन का नाम आवश्यक है (Machine name is required)'),
    date: zod_1.z.string().optional(),
    dieselOpening: zod_1.z.number().min(0, 'ओपनिंग डीजल 0 या अधिक होना चाहिए'),
    dieselAdded: zod_1.z.number().min(0, 'डाला गया डीजल 0 या अधिक होना चाहिए'),
    dieselClosing: zod_1.z.number().min(0, 'क्लोजिंग डीजल 0 या अधिक होना चाहिए'),
    operatingHours: zod_1.z.number().min(0).optional().nullable(),
});
// GET /api/site-operations/machine-diesel
router.get('/machine-diesel', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { machineName, startDate, endDate } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
            deletedAt: null,
            ...(machineName ? { machineName: { contains: String(machineName) } } : {}),
            ...(search ? { machineName: { contains: search } } : {}),
            ...(startDate || endDate
                ? {
                    date: {
                        ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                        ...(endDate ? { lte: new Date(String(endDate)) } : {}),
                    },
                }
                : {}),
        };
        const [records, agg] = await Promise.all([
            prisma_1.default.machineDieselLog.findMany({
                where: whereClause,
                skip,
                take: limit,
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.machineDieselLog.aggregate({
                where: whereClause,
                _sum: { dieselUsed: true, dieselAdded: true, operatingHours: true },
                _count: { id: true },
            }),
        ]);
        return res.json({
            success: true,
            data: records,
            total: agg._count.id,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, agg._count.id),
            summary: {
                totalCount: agg._count.id,
                totalDieselUsed: Number(agg._sum.dieselUsed || 0),
                totalDieselAdded: Number(agg._sum.dieselAdded || 0),
                totalOperatingHours: Number(agg._sum.operatingHours || 0),
            },
        });
    }
    catch (error) {
        console.error('Error fetching machine diesel logs:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-operations/machine-diesel
router.post('/machine-diesel', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = machineDieselSchema.parse(req.body);
        // AUTO: dieselUsed = opening + added - closing
        const opening = new client_1.Prisma.Decimal(validated.dieselOpening);
        const added = new client_1.Prisma.Decimal(validated.dieselAdded);
        const closing = new client_1.Prisma.Decimal(validated.dieselClosing);
        const available = opening.plus(added);
        if (closing.greaterThan(available)) {
            return res.status(400).json({
                success: false,
                error: 'क्लोजिंग डीजल उपलब्ध डीजल (ओपनिंग + डाला गया) से अधिक नहीं हो सकता',
            });
        }
        const dieselUsed = available.minus(closing);
        const record = await prisma_1.default.machineDieselLog.create({
            data: {
                machineName: validated.machineName,
                date: validated.date ? new Date(validated.date) : new Date(),
                dieselOpening: validated.dieselOpening,
                dieselAdded: validated.dieselAdded,
                dieselClosing: validated.dieselClosing,
                dieselUsed,
                operatingHours: validated.operatingHours ?? null,
                createdBy: req.user?.id,
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'मशीन डीजल लॉग सफलतापूर्वक दर्ज किया गया',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating machine diesel log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// EDIT (PUT) & DELETE HANDLERS FOR SITE OPERATIONS
// ----------------------------------------------------
// 1. MAINTENANCE: GET, PUT & DELETE
router.get('/maintenance/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.siteMaintenance.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Site maintenance record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/maintenance/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.siteMaintenance.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.vehicleMachine !== undefined ? { vehicleMachine: b.vehicleMachine } : {}),
                ...(b.description !== undefined ? { description: b.description } : {}),
                ...(b.partReplaced !== undefined ? { partReplaced: b.partReplaced || null } : {}),
                ...(b.amount !== undefined ? { amount: Number(b.amount) } : {}),
                ...(b.personName !== undefined ? { personName: b.personName || null } : {}),
                ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
                ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Maintenance record updated successfully' });
    }
    catch (error) {
        console.error('Error updating maintenance:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/maintenance/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.siteMaintenance.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Maintenance record deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting maintenance:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 2. RENTALS: GET, PUT & DELETE
router.get('/rentals/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.siteRental.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Site rental record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/rentals/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const rate = b.ratePerDay !== undefined ? Number(b.ratePerDay) : undefined;
        const days = b.totalDays !== undefined ? Number(b.totalDays) : undefined;
        const dataToUpdate = {
            ...(b.siteId ? { siteId: b.siteId } : {}),
            ...(b.itemRented !== undefined ? { itemRented: b.itemRented } : {}),
            ...(b.fromDate ? { fromDate: new Date(b.fromDate) } : {}),
            ...(b.toDate ? { toDate: new Date(b.toDate) } : {}),
            ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
            ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
        };
        if (rate !== undefined)
            dataToUpdate.ratePerDay = rate;
        if (days !== undefined)
            dataToUpdate.totalDays = days;
        if (rate !== undefined && days !== undefined) {
            dataToUpdate.totalAmount = rate * days;
        }
        const updated = await prisma_1.default.siteRental.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'Rental record updated successfully' });
    }
    catch (error) {
        console.error('Error updating rental:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/rentals/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.siteRental.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Rental record deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting rental:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 3. EXPENSES: GET, PUT & DELETE
router.get('/expenses/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.siteExpense.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Site expense record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/expenses/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.siteExpense.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.expenseType ? { expenseType: b.expenseType } : {}),
                ...(b.amount !== undefined ? { amount: Number(b.amount) } : {}),
                ...(b.description !== undefined ? { description: b.description } : {}),
                ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Expense record updated successfully' });
    }
    catch (error) {
        console.error('Error updating expense:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/expenses/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.siteExpense.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Expense record deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting expense:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 4. WATER TANKERS: GET, PUT & DELETE
router.get('/water-tankers/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.waterTanker.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Water tanker record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/water-tankers/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const rate = b.ratePerTanker !== undefined ? Number(b.ratePerTanker) : undefined;
        const num = b.numberOfTankers !== undefined ? Number(b.numberOfTankers) : undefined;
        const dataToUpdate = {
            ...(b.siteId ? { siteId: b.siteId } : {}),
            ...(b.date ? { date: new Date(b.date) } : {}),
            ...(b.tankerType ? { tankerType: b.tankerType } : {}),
            ...(b.supplierDriver !== undefined ? { supplierDriver: b.supplierDriver || null } : {}),
        };
        if (rate !== undefined)
            dataToUpdate.ratePerTanker = rate;
        if (num !== undefined)
            dataToUpdate.numberOfTankers = num;
        if (rate !== undefined && num !== undefined) {
            dataToUpdate.totalAmount = rate * num;
        }
        const updated = await prisma_1.default.waterTanker.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'Water tanker record updated successfully' });
    }
    catch (error) {
        console.error('Error updating water tanker:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/water-tankers/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.waterTanker.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Water tanker record deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting water tanker:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 5. TRANSFERS: GET, PUT & DELETE
router.get('/transfers/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.siteTransfer.findUnique({
            where: { id },
            include: {
                fromSite: { select: { id: true, name: true, nameHindi: true } },
                toSite: { select: { id: true, name: true, nameHindi: true } },
            },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Site transfer record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/transfers/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.siteTransfer.update({
            where: { id },
            data: {
                ...(b.transferType ? { transferType: b.transferType } : {}),
                ...(b.category ? { category: b.category } : {}),
                ...(b.fromSiteId ? { fromSiteId: b.fromSiteId } : {}),
                ...(b.toSiteId ? { toSiteId: b.toSiteId } : {}),
                ...(b.whatDescription !== undefined ? { whatDescription: b.whatDescription } : {}),
                ...(b.amount !== undefined ? { amount: Number(b.amount) } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Transfer record updated successfully' });
    }
    catch (error) {
        console.error('Error updating transfer:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/transfers/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.siteTransfer.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Transfer record deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting transfer:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 6. MACHINE LOGS: GET, PUT & DELETE
router.get('/machine-logs/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.machineWorkLog.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Machine work log not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/machine-logs/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.machineWorkLog.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.machineType !== undefined ? { machineType: b.machineType } : {}),
                ...(b.machineName !== undefined ? { machineName: b.machineName } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.workDescription !== undefined ? { workDescription: b.workDescription } : {}),
                ...(b.workingHours !== undefined ? { workingHours: Number(b.workingHours) } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Machine work log updated successfully' });
    }
    catch (error) {
        console.error('Error updating machine log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/machine-logs/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.machineWorkLog.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Machine log deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting machine log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 7. MACHINE DIESEL: GET, PUT & DELETE
router.get('/machine-diesel/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.machineDieselLog.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Machine diesel log not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/machine-diesel/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const opening = b.dieselOpening !== undefined ? Number(b.dieselOpening) : undefined;
        const added = b.dieselAdded !== undefined ? Number(b.dieselAdded) : undefined;
        const closing = b.dieselClosing !== undefined ? Number(b.dieselClosing) : undefined;
        const dataToUpdate = {
            ...(b.machineName !== undefined ? { machineName: b.machineName } : {}),
            ...(b.date ? { date: new Date(b.date) } : {}),
            ...(b.operatingHours !== undefined ? { operatingHours: Number(b.operatingHours) } : {}),
        };
        if (opening !== undefined)
            dataToUpdate.dieselOpening = opening;
        if (added !== undefined)
            dataToUpdate.dieselAdded = added;
        if (closing !== undefined)
            dataToUpdate.dieselClosing = closing;
        if (opening !== undefined && added !== undefined && closing !== undefined) {
            dataToUpdate.dieselUsed = opening + added - closing;
        }
        const updated = await prisma_1.default.machineDieselLog.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'Diesel log updated successfully' });
    }
    catch (error) {
        console.error('Error updating diesel log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/machine-diesel/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.machineDieselLog.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Diesel log deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting diesel log:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
