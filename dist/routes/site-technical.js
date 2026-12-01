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
// 1. BOQ ANALYSIS (Screen 93)
// ----------------------------------------------------
const boqItemSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट आवश्यक है (Site is required)'),
    boqType: zod_1.z.nativeEnum(client_1.BoqType).default(client_1.BoqType.BOQ1_TENDER),
    itemCode: zod_1.z.string().optional().nullable(),
    description: zod_1.z.string().min(1, 'आइटम विवरण आवश्यक है (Item description is required)'),
    unit: zod_1.z.string().default('cum'),
    quantity: zod_1.z.number().positive('मात्रा 0 से अधिक होनी चाहिए (Quantity must be > 0)'),
    rate: zod_1.z.number().positive('दर 0 से अधिक होनी चाहिए (Rate must be > 0)'),
});
// GET /api/site-technical/boq
router.get('/boq', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, boqType } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(boqType ? { boqType: boqType } : {}),
            ...(search
                ? {
                    OR: [
                        { itemCode: { contains: search } },
                        { description: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [pagedItems, allForCompare, groupedTotals] = await Promise.all([
            prisma_1.default.boqItem.findMany({
                where: whereClause,
                skip,
                take: limit,
                select: {
                    id: true,
                    siteId: true,
                    boqType: true,
                    itemCode: true,
                    description: true,
                    unit: true,
                    quantity: true,
                    rate: true,
                    amount: true,
                    site: { select: { id: true, name: true, workOrderNo: true, orderValue: true } },
                },
                orderBy: [{ itemCode: 'asc' }, { createdAt: 'asc' }],
            }),
            prisma_1.default.boqItem.findMany({
                where: whereClause,
                select: {
                    id: true,
                    boqType: true,
                    itemCode: true,
                    description: true,
                    unit: true,
                    quantity: true,
                    rate: true,
                    amount: true,
                },
                orderBy: [{ itemCode: 'asc' }, { createdAt: 'asc' }],
                take: 500,
            }),
            prisma_1.default.boqItem.groupBy({
                by: ['boqType'],
                where: whereClause,
                _sum: { amount: true },
                _count: { id: true },
            }),
        ]);
        let totalBoq1Amount = 0;
        let totalBoq2Amount = 0;
        let totalItems = 0;
        groupedTotals.forEach((g) => {
            totalItems += g._count.id;
            if (g.boqType === client_1.BoqType.BOQ1_TENDER)
                totalBoq1Amount = Number(g._sum.amount || 0);
            else
                totalBoq2Amount = Number(g._sum.amount || 0);
        });
        const boq1Items = allForCompare.filter((i) => i.boqType === client_1.BoqType.BOQ1_TENDER);
        const boq2Items = allForCompare.filter((i) => i.boqType === client_1.BoqType.BOQ2_ACTUAL);
        const allItemKeys = Array.from(new Set(allForCompare.map((i) => i.itemCode || i.description)));
        const comparison = allItemKeys.map((key) => {
            const b1 = boq1Items.find((i) => (i.itemCode || i.description) === key);
            const b2 = boq2Items.find((i) => (i.itemCode || i.description) === key);
            const b1Qty = b1 ? Number(b1.quantity) : 0;
            const b1Rate = b1 ? Number(b1.rate) : 0;
            const b1Amt = b1 ? Number(b1.amount) : 0;
            const b2Qty = b2 ? Number(b2.quantity) : 0;
            const b2Rate = b2 ? Number(b2.rate) : 0;
            const b2Amt = b2 ? Number(b2.amount) : 0;
            const qtyDiff = b2Qty - b1Qty;
            const amountDiff = b2Amt - b1Amt;
            return {
                itemKey: key,
                description: b1?.description || b2?.description || key,
                unit: b1?.unit || b2?.unit || 'cum',
                boq1: { id: b1?.id, qty: b1Qty, rate: b1Rate, amount: b1Amt },
                boq2: { id: b2?.id, qty: b2Qty, rate: b2Rate, amount: b2Amt },
                varianceQty: qtyDiff,
                varianceAmount: amountDiff,
                variancePct: b1Amt === 0 ? 0 : (amountDiff / b1Amt) * 100,
            };
        });
        return res.json({
            success: true,
            data: pagedItems,
            comparison,
            total: totalItems,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalItems),
            summary: {
                totalItems,
                totalBoq1Amount,
                totalBoq2Amount,
                varianceAmount: totalBoq2Amount - totalBoq1Amount,
            },
        });
    }
    catch (error) {
        console.error('Error fetching BOQ items:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/boq
router.post('/boq', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = boqItemSchema.parse(req.body);
        // AUTO: amount = quantity * rate
        const amount = new client_1.Prisma.Decimal(validated.quantity).times(new client_1.Prisma.Decimal(validated.rate));
        const item = await prisma_1.default.boqItem.create({
            data: {
                siteId: validated.siteId,
                boqType: validated.boqType,
                itemCode: validated.itemCode || null,
                description: validated.description,
                unit: validated.unit,
                quantity: validated.quantity,
                rate: validated.rate,
                amount,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: item,
            message: 'BOQ आइटम सफलतापूर्वक दर्ज किया गया (BOQ Item created)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating BOQ item:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 2. TENDER ANALYSIS (Screen 94)
// ----------------------------------------------------
const tenderSchema = zod_1.z.object({
    tenderName: zod_1.z.string().min(1, 'टेंडर नाम आवश्यक है (Tender name is required)'),
    tenderRate: zod_1.z.number().positive('टेंडर दर आवश्यक है (Tender rate must be > 0)'),
    boqOutcome: zod_1.z.string().optional().nullable(),
    tenderSubmissionRate: zod_1.z.number().positive('सबमिशन दर आवश्यक है (Submission rate must be > 0)'),
    siteMasterAmount: zod_1.z.number().min(0).default(0),
});
// GET /api/site-technical/tenders
router.get('/tenders', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(search ? { tenderName: { contains: search } } : {}),
        };
        const [tenders, agg] = await Promise.all([
            prisma_1.default.tender.findMany({
                where,
                orderBy: { createdAt: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.tender.aggregate({
                where,
                _sum: { tenderRate: true, tenderSubmissionRate: true },
                _count: { id: true },
            }),
        ]);
        return res.json({
            success: true,
            data: tenders,
            total: agg._count.id,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, agg._count.id),
            summary: {
                totalCount: agg._count.id,
                totalTenderValue: Number(agg._sum.tenderRate || 0),
                totalSubmissionValue: Number(agg._sum.tenderSubmissionRate || 0),
            },
        });
    }
    catch (error) {
        console.error('Error fetching tenders:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/tenders
router.post('/tenders', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = tenderSchema.parse(req.body);
        // AUTO: Below / above % = (Submission - Tender rate) / Tender rate * 100
        const sub = new client_1.Prisma.Decimal(validated.tenderSubmissionRate);
        const rate = new client_1.Prisma.Decimal(validated.tenderRate);
        const belowAbovePct = sub.minus(rate).dividedBy(rate).times(100);
        const tender = await prisma_1.default.tender.create({
            data: {
                tenderName: validated.tenderName,
                tenderRate: validated.tenderRate,
                boqOutcome: validated.boqOutcome || null,
                tenderSubmissionRate: validated.tenderSubmissionRate,
                siteMasterAmount: validated.siteMasterAmount,
                belowAbovePct,
                createdBy: req.user?.id,
            },
        });
        return res.status(201).json({
            success: true,
            data: tender,
            message: 'टेंडर विश्लेषण सफलतापूर्वक दर्ज किया गया (Tender created)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating tender:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 3. COMPETITOR TENDER ANALYSIS (Screen 95)
// ----------------------------------------------------
const competitorSchema = zod_1.z.object({
    competitorName: zod_1.z.string().min(1, 'प्रतिस्पर्धी नाम आवश्यक है (Competitor name is required)'),
    tenderName: zod_1.z.string().min(1, 'टेंडर नाम आवश्यक है (Tender name is required)'),
    boqQuotedRate: zod_1.z.number().positive('कोटेड दर आवश्यक है (Quoted rate must be > 0)'),
    result: zod_1.z.nativeEnum(client_1.TenderResult).default(client_1.TenderResult.PENDING),
    location: zod_1.z.string().optional().nullable(),
});
// GET /api/site-technical/competitors
router.get('/competitors', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(search
                ? {
                    OR: [
                        { competitorName: { contains: search } },
                        { tenderName: { contains: search } },
                    ],
                }
                : {}),
        };
        const [records, grouped, totalCount] = await Promise.all([
            prisma_1.default.competitorTender.findMany({
                where,
                orderBy: { createdAt: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.competitorTender.groupBy({
                by: ['result'],
                where,
                _count: { id: true },
            }),
            prisma_1.default.competitorTender.count({ where }),
        ]);
        let wonCount = 0;
        let lostCount = 0;
        let pendingCount = 0;
        grouped.forEach((g) => {
            if (g.result === client_1.TenderResult.WON)
                wonCount = g._count.id;
            else if (g.result === client_1.TenderResult.LOST)
                lostCount = g._count.id;
            else
                pendingCount += g._count.id;
        });
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: {
                totalCount,
                wonCount,
                lostCount,
                pendingCount,
            },
        });
    }
    catch (error) {
        console.error('Error fetching competitors:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/competitors
router.post('/competitors', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = competitorSchema.parse(req.body);
        const record = await prisma_1.default.competitorTender.create({
            data: {
                ...validated,
                location: validated.location || null,
                createdBy: req.user?.id,
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'प्रतिस्पर्धी टेंडर रिकॉर्ड सफलतापूर्वक दर्ज किया गया',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating competitor record:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 4. CLOSED TENDERS VAULT (Screen 96)
// ----------------------------------------------------
const closedTenderSchema = zod_1.z.object({
    tenderName: zod_1.z.string().min(1, 'टेंडर नाम आवश्यक है (Tender name is required)'),
    tenderDetails: zod_1.z.string().min(1, 'टेंडर विवरण आवश्यक है (Details required)'),
    documentUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/site-technical/closed-tenders
router.get('/closed-tenders', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
            deletedAt: null,
            ...(search
                ? {
                    OR: [
                        { tenderName: { contains: search } },
                        { tenderDetails: { contains: search } },
                    ],
                }
                : {}),
        };
        const [records, totalCount] = await Promise.all([
            prisma_1.default.closedTender.findMany({
                where,
                orderBy: { createdAt: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.closedTender.count({ where }),
        ]);
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: { totalCount },
        });
    }
    catch (error) {
        console.error('Error fetching closed tenders:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/closed-tenders
router.post('/closed-tenders', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = closedTenderSchema.parse(req.body);
        const record = await prisma_1.default.closedTender.create({
            data: {
                tenderName: validated.tenderName,
                tenderDetails: validated.tenderDetails,
                documentUrl: validated.documentUrl || null,
                createdBy: req.user?.id,
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'बंद टेंडर फाइल सफलतापूर्वक दर्ज की गई',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating closed tender:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 5. SITE ISSUE REGISTER (Screen 97)
// ----------------------------------------------------
const siteIssueSchema = zod_1.z.object({
    item: zod_1.z.string().min(1, 'वस्तु / टूल का नाम आवश्यक है (Item is required)'),
    issuedTo: zod_1.z.string().min(1, 'जारीकर्ता व्यक्ति का नाम आवश्यक है (Person is required)'),
    issueDate: zod_1.z.string().optional(),
    returnDate: zod_1.z.string().optional().nullable(),
    beforePhotoUrl: zod_1.z.string().optional().nullable(),
    afterPhotoUrl: zod_1.z.string().optional().nullable(),
    remarks: zod_1.z.string().optional().nullable(),
});
// GET /api/site-technical/issues
router.get('/issues', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { status } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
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
        const [records, grouped, totalCount] = await Promise.all([
            prisma_1.default.siteIssue.findMany({
                where: whereClause,
                orderBy: { issueDate: 'desc' },
                skip,
                take: limit,
            }),
            prisma_1.default.siteIssue.groupBy({
                by: ['status'],
                where: whereClause,
                _count: { id: true },
            }),
            prisma_1.default.siteIssue.count({ where: whereClause }),
        ]);
        let issuedCount = 0;
        let returnedCount = 0;
        grouped.forEach((g) => {
            if (g.status === client_1.IssueStatus.RETURNED)
                returnedCount += g._count.id;
            else
                issuedCount += g._count.id;
        });
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: {
                totalCount,
                issuedCount,
                returnedCount,
            },
        });
    }
    catch (error) {
        console.error('Error fetching site issues:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/issues
router.post('/issues', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = siteIssueSchema.parse(req.body);
        const record = await prisma_1.default.siteIssue.create({
            data: {
                item: validated.item,
                issuedTo: validated.issuedTo,
                issueDate: validated.issueDate ? new Date(validated.issueDate) : new Date(),
                returnDate: validated.returnDate ? new Date(validated.returnDate) : null,
                status: client_1.IssueStatus.ISSUED,
                beforePhotoUrl: validated.beforePhotoUrl || null,
                afterPhotoUrl: validated.afterPhotoUrl || null,
                remarks: validated.remarks || null,
                createdBy: req.user?.id,
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'सामान इश्यू रजिस्टर में सफलतापूर्वक दर्ज किया गया',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating site issue:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/site-technical/issues/:id/return
router.put('/issues/:id/return', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const { afterPhotoUrl, remarks } = req.body;
        const record = await prisma_1.default.siteIssue.update({
            where: { id },
            data: {
                status: client_1.IssueStatus.RETURNED,
                returnDate: new Date(),
                afterPhotoUrl: afterPhotoUrl || null,
                remarks: remarks || undefined,
            },
        });
        return res.json({
            success: true,
            data: record,
            message: 'सामान सफलतापूर्वक वापस दर्ज किया गया (Item Returned)',
        });
    }
    catch (error) {
        console.error('Error updating return status:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 6. OBSTRUCTION / HINDRANCE (Screen 98)
// ----------------------------------------------------
const obstructionSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट आवश्यक है (Site is required)'),
    date: zod_1.z.string().optional(),
    description: zod_1.z.string().min(1, 'बाधा विवरण आवश्यक है (Description is required)'),
    photoUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/site-technical/obstructions
router.get('/obstructions', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(search
                ? {
                    OR: [
                        { description: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [records, grouped, totalCount] = await Promise.all([
            prisma_1.default.obstruction.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, workOrderNo: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.obstruction.groupBy({
                by: ['isResolved'],
                where: whereClause,
                _count: { id: true },
            }),
            prisma_1.default.obstruction.count({ where: whereClause }),
        ]);
        let resolvedCount = 0;
        let activeCount = 0;
        grouped.forEach((g) => {
            if (g.isResolved)
                resolvedCount += g._count.id;
            else
                activeCount += g._count.id;
        });
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: {
                totalCount,
                resolvedCount,
                activeCount,
            },
        });
    }
    catch (error) {
        console.error('Error fetching obstructions:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/obstructions
router.post('/obstructions', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = obstructionSchema.parse(req.body);
        const record = await prisma_1.default.obstruction.create({
            data: {
                siteId: validated.siteId,
                date: validated.date ? new Date(validated.date) : new Date(),
                description: validated.description,
                photoUrl: validated.photoUrl || null,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'कार्य बाधा सफलतापूर्वक दर्ज की गई',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating obstruction:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/site-technical/obstructions/:id/resolve
router.put('/obstructions/:id/resolve', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.obstruction.update({
            where: { id },
            data: { isResolved: true },
        });
        return res.json({ success: true, data: record, message: 'बाधा हल चिन्हित की गई (Resolved)' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 7. SITE LETTERS & APPLICATIONS (Screen 99)
// ----------------------------------------------------
const letterSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट आवश्यक है (Site is required)'),
    date: zod_1.z.string().optional(),
    subject: zod_1.z.string().min(1, 'पत्र का विषय आवश्यक है (Subject is required)'),
    description: zod_1.z.string().min(1, 'विवरण आवश्यक है (Description is required)'),
    letterPhotoUrl: zod_1.z.string().optional().nullable(),
    recipientDepartment: zod_1.z.string().optional().nullable(),
});
// GET /api/site-technical/letters
router.get('/letters', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(search
                ? {
                    OR: [
                        { subject: { contains: search } },
                        { recipientDepartment: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [records, totalCount] = await Promise.all([
            prisma_1.default.siteLetter.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, workOrderNo: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.siteLetter.count({ where: whereClause }),
        ]);
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: { totalCount },
        });
    }
    catch (error) {
        console.error('Error fetching site letters:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/letters
router.post('/letters', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = letterSchema.parse(req.body);
        const record = await prisma_1.default.siteLetter.create({
            data: {
                siteId: validated.siteId,
                date: validated.date ? new Date(validated.date) : new Date(),
                subject: validated.subject,
                description: validated.description,
                letterPhotoUrl: validated.letterPhotoUrl || null,
                recipientDepartment: validated.recipientDepartment || null,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'विभागीय पत्र सफलतापूर्वक दर्ज किया गया',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating site letter:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 8. APG (Additional Performance Guarantee) (Screen 100)
// ----------------------------------------------------
const apgSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट आवश्यक है (Site is required)'),
    apgAmount: zod_1.z.number().positive('एपीजी राशि आवश्यक है (APG amount must be > 0)'),
    bankName: zod_1.z.string().min(1, 'बैंक का नाम आवश्यक है (Bank name is required)'),
    issueDate: zod_1.z.string().optional(),
    expiryDate: zod_1.z.string().optional().nullable(),
    status: zod_1.z.string().default('ACTIVE'),
});
// GET /api/site-technical/apg
router.get('/apg', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(search
                ? {
                    OR: [
                        { bankName: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [records, agg] = await Promise.all([
            prisma_1.default.apg.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, workOrderNo: true } },
                },
                orderBy: { issueDate: 'desc' },
            }),
            prisma_1.default.apg.aggregate({
                where: whereClause,
                _sum: { apgAmount: true },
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
                totalApgAmount: Number(agg._sum.apgAmount || 0),
            },
        });
    }
    catch (error) {
        console.error('Error fetching APG records:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/apg
router.post('/apg', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = apgSchema.parse(req.body);
        const record = await prisma_1.default.apg.create({
            data: {
                siteId: validated.siteId,
                apgAmount: validated.apgAmount,
                bankName: validated.bankName,
                issueDate: validated.issueDate ? new Date(validated.issueDate) : new Date(),
                expiryDate: validated.expiryDate ? new Date(validated.expiryDate) : null,
                status: validated.status,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'APG बैंक गारंटी सफलतापूर्वक दर्ज की गई',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating APG:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 9. BANK COMMUNICATION (Screen 101)
// ----------------------------------------------------
const bankCommSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट आवश्यक है (Site is required)'),
    bankName: zod_1.z.string().min(1, 'बैंक का नाम आवश्यक है (Bank is required)'),
    date: zod_1.z.string().optional(),
    description: zod_1.z.string().min(1, 'विवरण आवश्यक है (Description is required)'),
    mediaUrl: zod_1.z.string().optional().nullable(),
});
// GET /api/site-technical/bank-comms
router.get('/bank-comms', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(search
                ? {
                    OR: [
                        { bankName: { contains: search } },
                        { description: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [records, totalCount] = await Promise.all([
            prisma_1.default.bankCommunication.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, workOrderNo: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.bankCommunication.count({ where: whereClause }),
        ]);
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: { totalCount },
        });
    }
    catch (error) {
        console.error('Error fetching bank communications:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/bank-comms
router.post('/bank-comms', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = bankCommSchema.parse(req.body);
        const record = await prisma_1.default.bankCommunication.create({
            data: {
                siteId: validated.siteId,
                bankName: validated.bankName,
                date: validated.date ? new Date(validated.date) : new Date(),
                description: validated.description,
                mediaUrl: validated.mediaUrl || null,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'बैंक संचार सफलतापूर्वक दर्ज किया गया',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating bank comm:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 10. RUNNING BILL (RA BILL) (Screen 102)
// ----------------------------------------------------
const runningBillSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट आवश्यक है (Site is required)'),
    billNo: zod_1.z.string().min(1, 'बिल नंबर आवश्यक है (Bill No is required)'),
    date: zod_1.z.string().optional(),
    billedQty: zod_1.z.number().positive('बिल मात्रा आवश्यक है (Billed Qty must be > 0)'),
    billedAmount: zod_1.z.number().positive('बिल राशि आवश्यक है (Billed Amount must be > 0)'),
    paymentReceived: zod_1.z.number().min(0).default(0),
    status: zod_1.z.string().default('SUBMITTED'),
});
// GET /api/site-technical/running-bills
router.get('/running-bills', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(search
                ? {
                    OR: [
                        { billNo: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [bills, agg] = await Promise.all([
            prisma_1.default.runningBill.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, workOrderNo: true, orderValue: true } },
                },
                orderBy: { date: 'desc' },
            }),
            prisma_1.default.runningBill.aggregate({
                where: whereClause,
                _sum: { billedAmount: true, paymentReceived: true },
                _count: { id: true },
            }),
        ]);
        const totalBilledAmount = Number(agg._sum.billedAmount || 0);
        const totalReceived = Number(agg._sum.paymentReceived || 0);
        return res.json({
            success: true,
            data: bills,
            total: agg._count.id,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, agg._count.id),
            summary: {
                totalCount: agg._count.id,
                totalBilledAmount,
                totalReceived,
                pendingReceivable: totalBilledAmount - totalReceived,
            },
        });
    }
    catch (error) {
        console.error('Error fetching running bills:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/running-bills
router.post('/running-bills', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = runningBillSchema.parse(req.body);
        // Fetch site for order value
        const site = await prisma_1.default.site.findUnique({
            where: { id: validated.siteId },
            include: {
                boqItems: { where: { deletedAt: null } },
                runningBills: { where: { deletedAt: null } },
            },
        });
        if (!site) {
            return res.status(404).json({ success: false, error: 'साइट नहीं मिली (Site not found)' });
        }
        // Prior bills sum
        let priorBilledAmount = new client_1.Prisma.Decimal(0);
        let priorBilledQty = new client_1.Prisma.Decimal(0);
        site.runningBills.forEach((b) => {
            priorBilledAmount = priorBilledAmount.plus(b.billedAmount);
            priorBilledQty = priorBilledQty.plus(b.billedQty);
        });
        const totalBilledSoFar = priorBilledAmount.plus(new client_1.Prisma.Decimal(validated.billedAmount));
        const totalBilledQtySoFar = priorBilledQty.plus(new client_1.Prisma.Decimal(validated.billedQty));
        // AUTO: Billing balance = Order value - Billed
        const billingBalance = new client_1.Prisma.Decimal(site.orderValue).minus(totalBilledSoFar);
        // Total BOQ quantity
        let totalBoqQty = new client_1.Prisma.Decimal(0);
        site.boqItems.forEach((item) => {
            totalBoqQty = totalBoqQty.plus(item.quantity);
        });
        // AUTO: Quantity balance = BOQ qty - Billed qty
        const quantityBalance = totalBoqQty.minus(totalBilledQtySoFar);
        const bill = await prisma_1.default.runningBill.create({
            data: {
                siteId: validated.siteId,
                billNo: validated.billNo,
                date: validated.date ? new Date(validated.date) : new Date(),
                billedQty: validated.billedQty,
                billedAmount: validated.billedAmount,
                billingBalance,
                quantityBalance,
                paymentReceived: validated.paymentReceived,
                status: validated.status,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true, orderValue: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: bill,
            message: 'रनिंग बिल सफलतापूर्वक दर्ज किया गया (Running Bill created)',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating running bill:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// 11. TESTING REPORT (Screen 103)
// ----------------------------------------------------
const testReportSchema = zod_1.z.object({
    siteId: zod_1.z.string().min(1, 'साइट आवश्यक है (Site is required)'),
    reportName: zod_1.z.string().min(1, 'रिपोर्ट नाम आवश्यक है (Report name is required)'),
    labName: zod_1.z.string().min(1, 'लैब का नाम आवश्यक है (Lab name is required)'),
    sampleDate: zod_1.z.string().optional(),
    submissionDate: zod_1.z.string().optional(),
    submittedTo: zod_1.z.string().min(1, 'प्रस्तुत विभाग आवश्यक है (Submitted to is required)'),
    reportPhotoUrl: zod_1.z.string().optional().nullable(),
    testResult: zod_1.z.enum(['PASS', 'FAIL', 'PENDING']).default('PASS'),
});
// GET /api/site-technical/testing-reports
router.get('/testing-reports', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { siteId, testResult } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const whereClause = {
            deletedAt: null,
            ...(siteId ? { siteId: String(siteId) } : {}),
            ...(testResult ? { testResult: String(testResult) } : {}),
            ...(search
                ? {
                    OR: [
                        { reportName: { contains: search } },
                        { labName: { contains: search } },
                        { submittedTo: { contains: search } },
                        { site: { name: { contains: search } } },
                    ],
                }
                : {}),
        };
        const [records, grouped, totalCount] = await Promise.all([
            prisma_1.default.testingReport.findMany({
                where: whereClause,
                skip,
                take: limit,
                include: {
                    site: { select: { id: true, name: true, workOrderNo: true } },
                },
                orderBy: { submissionDate: 'desc' },
            }),
            prisma_1.default.testingReport.groupBy({
                by: ['testResult'],
                where: whereClause,
                _count: { id: true },
            }),
            prisma_1.default.testingReport.count({ where: whereClause }),
        ]);
        let passCount = 0;
        let failCount = 0;
        let pendingCount = 0;
        grouped.forEach((g) => {
            if (g.testResult === 'PASS')
                passCount = g._count.id;
            else if (g.testResult === 'FAIL')
                failCount = g._count.id;
            else
                pendingCount += g._count.id;
        });
        return res.json({
            success: true,
            data: records,
            total: totalCount,
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, totalCount),
            summary: {
                totalCount,
                passCount,
                failCount,
                pendingCount,
            },
        });
    }
    catch (error) {
        console.error('Error fetching testing reports:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/site-technical/testing-reports
router.post('/testing-reports', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const validated = testReportSchema.parse(req.body);
        const record = await prisma_1.default.testingReport.create({
            data: {
                siteId: validated.siteId,
                reportName: validated.reportName,
                labName: validated.labName,
                sampleDate: validated.sampleDate ? new Date(validated.sampleDate) : new Date(),
                submissionDate: validated.submissionDate ? new Date(validated.submissionDate) : new Date(),
                submittedTo: validated.submittedTo,
                reportPhotoUrl: validated.reportPhotoUrl || null,
                testResult: validated.testResult,
                createdBy: req.user?.id,
            },
            include: {
                site: { select: { id: true, name: true } },
            },
        });
        return res.status(201).json({
            success: true,
            data: record,
            message: 'लैब टेस्टिंग रिपोर्ट सफलतापूर्वक दर्ज की गई',
        });
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            return res.status(400).json({ success: false, errors: error.errors });
        }
        console.error('Error creating testing report:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// ----------------------------------------------------
// EDIT (PUT) & DELETE HANDLERS FOR SITE TECHNICAL
// ----------------------------------------------------
// 1. BOQ: GET, PUT & DELETE
router.get('/boq/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.boqItem.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'BOQ item not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/boq/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const qty = b.quantity !== undefined ? Number(b.quantity) : undefined;
        const rate = b.rate !== undefined ? Number(b.rate) : undefined;
        const dataToUpdate = {
            ...(b.siteId ? { siteId: b.siteId } : {}),
            ...(b.boqType ? { boqType: b.boqType } : {}),
            ...(b.itemCode !== undefined ? { itemCode: b.itemCode || null } : {}),
            ...(b.description !== undefined ? { description: b.description } : {}),
            ...(b.unit !== undefined ? { unit: b.unit } : {}),
        };
        if (qty !== undefined)
            dataToUpdate.quantity = qty;
        if (rate !== undefined)
            dataToUpdate.rate = rate;
        if (qty !== undefined && rate !== undefined) {
            dataToUpdate.amount = qty * rate;
        }
        const updated = await prisma_1.default.boqItem.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'BOQ item updated successfully' });
    }
    catch (error) {
        console.error('Error updating boq item:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/boq/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.boqItem.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'BOQ item deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting boq item:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 2. TENDERS: GET, PUT & DELETE
router.get('/tenders/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.tender.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Tender not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/tenders/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const tenderRate = b.tenderRate !== undefined ? Number(b.tenderRate) : undefined;
        const subRate = b.tenderSubmissionRate !== undefined ? Number(b.tenderSubmissionRate) : undefined;
        const dataToUpdate = {
            ...(b.tenderName !== undefined ? { tenderName: b.tenderName } : {}),
            ...(b.boqOutcome !== undefined ? { boqOutcome: b.boqOutcome || null } : {}),
            ...(b.siteMasterAmount !== undefined ? { siteMasterAmount: Number(b.siteMasterAmount) } : {}),
        };
        if (tenderRate !== undefined)
            dataToUpdate.tenderRate = tenderRate;
        if (subRate !== undefined)
            dataToUpdate.tenderSubmissionRate = subRate;
        if (tenderRate !== undefined && subRate !== undefined && tenderRate > 0) {
            dataToUpdate.belowAbovePct = ((subRate - tenderRate) / tenderRate) * 100;
        }
        const updated = await prisma_1.default.tender.update({
            where: { id },
            data: dataToUpdate,
        });
        return res.json({ success: true, data: updated, message: 'Tender updated successfully' });
    }
    catch (error) {
        console.error('Error updating tender:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/tenders/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.tender.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Tender deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting tender:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 3. COMPETITORS: GET, PUT & DELETE
router.get('/competitors/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.competitorTender.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Competitor tender not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/competitors/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.competitorTender.update({
            where: { id },
            data: {
                ...(b.competitorName !== undefined ? { competitorName: b.competitorName } : {}),
                ...(b.tenderName !== undefined ? { tenderName: b.tenderName } : {}),
                ...(b.boqQuotedRate !== undefined ? { boqQuotedRate: Number(b.boqQuotedRate) } : {}),
                ...(b.result ? { result: b.result } : {}),
                ...(b.location !== undefined ? { location: b.location || null } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Competitor tender updated successfully' });
    }
    catch (error) {
        console.error('Error updating competitor:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/competitors/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.competitorTender.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Competitor tender deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting competitor:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 4. CLOSED TENDERS: GET, PUT & DELETE
router.get('/closed-tenders/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.closedTender.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Closed tender not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/closed-tenders/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.closedTender.update({
            where: { id },
            data: {
                ...(b.tenderName !== undefined ? { tenderName: b.tenderName } : {}),
                ...(b.tenderDetails !== undefined ? { tenderDetails: b.tenderDetails } : {}),
                ...(b.documentUrl !== undefined ? { documentUrl: b.documentUrl || null } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Closed tender updated successfully' });
    }
    catch (error) {
        console.error('Error updating closed tender:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/closed-tenders/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.closedTender.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Closed tender deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting closed tender:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 5. ISSUES: GET, PUT & DELETE
router.get('/issues/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.siteIssue.findUnique({
            where: { id },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Site issue not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/issues/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.siteIssue.update({
            where: { id },
            data: {
                ...(b.item !== undefined ? { item: b.item } : {}),
                ...(b.issuedTo !== undefined ? { issuedTo: b.issuedTo } : {}),
                ...(b.issueDate ? { issueDate: new Date(b.issueDate) } : {}),
                ...(b.returnDate ? { returnDate: new Date(b.returnDate) } : {}),
                ...(b.status ? { status: b.status } : {}),
                ...(b.beforePhotoUrl !== undefined ? { beforePhotoUrl: b.beforePhotoUrl || null } : {}),
                ...(b.afterPhotoUrl !== undefined ? { afterPhotoUrl: b.afterPhotoUrl || null } : {}),
                ...(b.remarks !== undefined ? { remarks: b.remarks || null } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Site issue updated successfully' });
    }
    catch (error) {
        console.error('Error updating site issue:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/issues/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.siteIssue.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Site issue deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting site issue:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 6. OBSTRUCTIONS: GET, PUT & DELETE
router.get('/obstructions/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.obstruction.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Obstruction not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/obstructions/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.obstruction.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.description !== undefined ? { description: b.description } : {}),
                ...(b.photoUrl !== undefined ? { photoUrl: b.photoUrl || null } : {}),
                ...(b.isResolved !== undefined ? { isResolved: Boolean(b.isResolved) } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Obstruction updated successfully' });
    }
    catch (error) {
        console.error('Error updating obstruction:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/obstructions/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.obstruction.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Obstruction deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting obstruction:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 7. LETTERS: GET, PUT & DELETE
router.get('/letters/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.siteLetter.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Site letter not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/letters/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.siteLetter.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.subject !== undefined ? { subject: b.subject } : {}),
                ...(b.description !== undefined ? { description: b.description } : {}),
                ...(b.letterPhotoUrl !== undefined ? { letterPhotoUrl: b.letterPhotoUrl || null } : {}),
                ...(b.recipientDepartment !== undefined ? { recipientDepartment: b.recipientDepartment || null } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Site letter updated successfully' });
    }
    catch (error) {
        console.error('Error updating site letter:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/letters/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.siteLetter.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Site letter deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting site letter:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 8. APG: GET, PUT & DELETE
router.get('/apg/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.apg.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'APG record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/apg/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.apg.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.apgAmount !== undefined ? { apgAmount: Number(b.apgAmount) } : {}),
                ...(b.bankName !== undefined ? { bankName: b.bankName } : {}),
                ...(b.issueDate ? { issueDate: new Date(b.issueDate) } : {}),
                ...(b.expiryDate ? { expiryDate: new Date(b.expiryDate) } : {}),
                ...(b.status ? { status: b.status } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'APG record updated successfully' });
    }
    catch (error) {
        console.error('Error updating apg:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/apg/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.apg.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'APG record deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting apg:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 9. BANK COMMUNICATIONS: GET, PUT & DELETE
router.get('/bank-comms/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.bankCommunication.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Bank communication record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/bank-comms/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.bankCommunication.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.bankName !== undefined ? { bankName: b.bankName } : {}),
                ...(b.description !== undefined ? { description: b.description } : {}),
                ...(b.mediaUrl !== undefined ? { mediaUrl: b.mediaUrl || null } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Bank communication updated successfully' });
    }
    catch (error) {
        console.error('Error updating bank comm:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/bank-comms/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.bankCommunication.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Bank communication deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting bank comm:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 10. RUNNING BILLS: GET, PUT & DELETE
router.get('/running-bills/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.runningBill.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Running bill not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/running-bills/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.runningBill.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.billNo !== undefined ? { billNo: b.billNo } : {}),
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.billedQty !== undefined ? { billedQty: Number(b.billedQty) } : {}),
                ...(b.billedAmount !== undefined ? { billedAmount: Number(b.billedAmount) } : {}),
                ...(b.paymentReceived !== undefined ? { paymentReceived: Number(b.paymentReceived) } : {}),
                ...(b.status ? { status: b.status } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Running bill updated successfully' });
    }
    catch (error) {
        console.error('Error updating running bill:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/running-bills/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.runningBill.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Running bill deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting running bill:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// 11. TESTING REPORTS: GET, PUT & DELETE
router.get('/testing-reports/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.testingReport.findUnique({
            where: { id },
            include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Testing report not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.put('/testing-reports/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.testingReport.update({
            where: { id },
            data: {
                ...(b.siteId ? { siteId: b.siteId } : {}),
                ...(b.reportName !== undefined ? { reportName: b.reportName } : {}),
                ...(b.labName !== undefined ? { labName: b.labName } : {}),
                ...(b.sampleDate ? { sampleDate: new Date(b.sampleDate) } : {}),
                ...(b.submissionDate ? { submissionDate: new Date(b.submissionDate) } : {}),
                ...(b.submittedTo !== undefined ? { submittedTo: b.submittedTo } : {}),
                ...(b.reportPhotoUrl !== undefined ? { reportPhotoUrl: b.reportPhotoUrl || null } : {}),
                ...(b.testResult ? { testResult: b.testResult } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Testing report updated successfully' });
    }
    catch (error) {
        console.error('Error updating testing report:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
router.delete('/testing-reports/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canManageSiteEntry'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.testingReport.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
        return res.json({ success: true, message: 'Testing report deleted successfully' });
    }
    catch (error) {
        console.error('Error deleting testing report:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
