import express, { Request, Response } from 'express';
import {
  Prisma,
  BoqType,
  TenderResult,
  IssueStatus,
} from '@prisma/client';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';

const router = express.Router();

// ----------------------------------------------------
// 1. BOQ ANALYSIS (Screen 93)
// ----------------------------------------------------
const boqItemSchema = z.object({
  siteId: z.string().min(1, 'साइट आवश्यक है (Site is required)'),
  boqType: z.nativeEnum(BoqType).default(BoqType.BOQ1_TENDER),
  itemCode: z.string().optional().nullable(),
  description: z.string().min(1, 'आइटम विवरण आवश्यक है (Item description is required)'),
  unit: z.string().default('cum'),
  quantity: z.number().positive('मात्रा 0 से अधिक होनी चाहिए (Quantity must be > 0)'),
  rate: z.number().positive('दर 0 से अधिक होनी चाहिए (Rate must be > 0)'),
});

// GET /api/site-technical/boq
router.get(
  '/boq',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId, boqType } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const whereClause: Prisma.BoqItemWhereInput = {
        deletedAt: null,
        ...(siteId ? { siteId: String(siteId) } : {}),
        ...(boqType ? { boqType: boqType as BoqType } : {}),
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
        prisma.boqItem.findMany({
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
        prisma.boqItem.findMany({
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
        prisma.boqItem.groupBy({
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
        if (g.boqType === BoqType.BOQ1_TENDER) totalBoq1Amount = Number(g._sum.amount || 0);
        else totalBoq2Amount = Number(g._sum.amount || 0);
      });

      const boq1Items = allForCompare.filter((i) => i.boqType === BoqType.BOQ1_TENDER);
      const boq2Items = allForCompare.filter((i) => i.boqType === BoqType.BOQ2_ACTUAL);

      const allItemKeys = Array.from(
        new Set(allForCompare.map((i) => i.itemCode || i.description))
      );

      const comparison: any[] = allItemKeys.map((key) => {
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
        pagination: buildPaginationMeta(page, limit, totalItems),
        summary: {
          totalItems,
          totalBoq1Amount,
          totalBoq2Amount,
          varianceAmount: totalBoq2Amount - totalBoq1Amount,
        },
      });
    } catch (error: any) {
      console.error('Error fetching BOQ items:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/boq
router.post(
  '/boq',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = boqItemSchema.parse(req.body);

      // AUTO: amount = quantity * rate
      const amount = new Prisma.Decimal(validated.quantity).times(
        new Prisma.Decimal(validated.rate)
      );

      const item = await prisma.boqItem.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating BOQ item:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 2. TENDER ANALYSIS (Screen 94)
// ----------------------------------------------------
const tenderSchema = z.object({
  tenderName: z.string().min(1, 'टेंडर नाम आवश्यक है (Tender name is required)'),
  tenderRate: z.number().positive('टेंडर दर आवश्यक है (Tender rate must be > 0)'),
  boqOutcome: z.string().optional().nullable(),
  tenderSubmissionRate: z.number().positive('सबमिशन दर आवश्यक है (Submission rate must be > 0)'),
  siteMasterAmount: z.number().min(0).default(0),
});

// GET /api/site-technical/tenders
router.get(
  '/tenders',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { page, limit, skip, search } = parsePagination(req.query);
      const where: Prisma.TenderWhereInput = {
        deletedAt: null,
        ...(search ? { tenderName: { contains: search } } : {}),
      };

      const [tenders, agg] = await Promise.all([
        prisma.tender.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.tender.aggregate({
          where,
          _sum: { tenderRate: true, tenderSubmissionRate: true },
          _count: { id: true },
        }),
      ]);

      return res.json({
        success: true,
        data: tenders,
        total: agg._count.id,
        pagination: buildPaginationMeta(page, limit, agg._count.id),
        summary: {
          totalCount: agg._count.id,
          totalTenderValue: Number(agg._sum.tenderRate || 0),
          totalSubmissionValue: Number(agg._sum.tenderSubmissionRate || 0),
        },
      });
    } catch (error: any) {
      console.error('Error fetching tenders:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/tenders
router.post(
  '/tenders',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = tenderSchema.parse(req.body);

      // AUTO: Below / above % = (Submission - Tender rate) / Tender rate * 100
      const sub = new Prisma.Decimal(validated.tenderSubmissionRate);
      const rate = new Prisma.Decimal(validated.tenderRate);
      const belowAbovePct = sub.minus(rate).dividedBy(rate).times(100);

      const tender = await prisma.tender.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating tender:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 3. COMPETITOR TENDER ANALYSIS (Screen 95)
// ----------------------------------------------------
const competitorSchema = z.object({
  competitorName: z.string().min(1, 'प्रतिस्पर्धी नाम आवश्यक है (Competitor name is required)'),
  tenderName: z.string().min(1, 'टेंडर नाम आवश्यक है (Tender name is required)'),
  boqQuotedRate: z.number().positive('कोटेड दर आवश्यक है (Quoted rate must be > 0)'),
  result: z.nativeEnum(TenderResult).default(TenderResult.PENDING),
  location: z.string().optional().nullable(),
});

// GET /api/site-technical/competitors
router.get(
  '/competitors',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { page, limit, skip, search } = parsePagination(req.query);
      const where: Prisma.CompetitorTenderWhereInput = {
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
        prisma.competitorTender.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.competitorTender.groupBy({
          by: ['result'],
          where,
          _count: { id: true },
        }),
        prisma.competitorTender.count({ where }),
      ]);

      let wonCount = 0;
      let lostCount = 0;
      let pendingCount = 0;
      grouped.forEach((g) => {
        if (g.result === TenderResult.WON) wonCount = g._count.id;
        else if (g.result === TenderResult.LOST) lostCount = g._count.id;
        else pendingCount += g._count.id;
      });

      return res.json({
        success: true,
        data: records,
        total: totalCount,
        pagination: buildPaginationMeta(page, limit, totalCount),
        summary: {
          totalCount,
          wonCount,
          lostCount,
          pendingCount,
        },
      });
    } catch (error: any) {
      console.error('Error fetching competitors:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/competitors
router.post(
  '/competitors',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = competitorSchema.parse(req.body);

      const record = await prisma.competitorTender.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating competitor record:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 4. CLOSED TENDERS VAULT (Screen 96)
// ----------------------------------------------------
const closedTenderSchema = z.object({
  tenderName: z.string().min(1, 'टेंडर नाम आवश्यक है (Tender name is required)'),
  tenderDetails: z.string().min(1, 'टेंडर विवरण आवश्यक है (Details required)'),
  documentUrl: z.string().optional().nullable(),
});

// GET /api/site-technical/closed-tenders
router.get(
  '/closed-tenders',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { page, limit, skip, search } = parsePagination(req.query);
      const where: Prisma.ClosedTenderWhereInput = {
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
        prisma.closedTender.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.closedTender.count({ where }),
      ]);

      return res.json({
        success: true,
        data: records,
        total: totalCount,
        pagination: buildPaginationMeta(page, limit, totalCount),
        summary: { totalCount },
      });
    } catch (error: any) {
      console.error('Error fetching closed tenders:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/closed-tenders
router.post(
  '/closed-tenders',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = closedTenderSchema.parse(req.body);

      const record = await prisma.closedTender.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating closed tender:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 5. SITE ISSUE REGISTER (Screen 97)
// ----------------------------------------------------
const siteIssueSchema = z.object({
  item: z.string().min(1, 'वस्तु / टूल का नाम आवश्यक है (Item is required)'),
  issuedTo: z.string().min(1, 'जारीकर्ता व्यक्ति का नाम आवश्यक है (Person is required)'),
  issueDate: z.string().optional(),
  returnDate: z.string().optional().nullable(),
  beforePhotoUrl: z.string().optional().nullable(),
  afterPhotoUrl: z.string().optional().nullable(),
  remarks: z.string().optional().nullable(),
});

// GET /api/site-technical/issues
router.get(
  '/issues',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { status } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const whereClause: Prisma.SiteIssueWhereInput = {
        deletedAt: null,
        ...(status ? { status: status as IssueStatus } : {}),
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
        prisma.siteIssue.findMany({
          where: whereClause,
          orderBy: { issueDate: 'desc' },
          skip,
          take: limit,
        }),
        prisma.siteIssue.groupBy({
          by: ['status'],
          where: whereClause,
          _count: { id: true },
        }),
        prisma.siteIssue.count({ where: whereClause }),
      ]);

      let issuedCount = 0;
      let returnedCount = 0;
      grouped.forEach((g) => {
        if (g.status === IssueStatus.RETURNED) returnedCount += g._count.id;
        else issuedCount += g._count.id;
      });

      return res.json({
        success: true,
        data: records,
        total: totalCount,
        pagination: buildPaginationMeta(page, limit, totalCount),
        summary: {
          totalCount,
          issuedCount,
          returnedCount,
        },
      });
    } catch (error: any) {
      console.error('Error fetching site issues:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/issues
router.post(
  '/issues',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = siteIssueSchema.parse(req.body);

      const record = await prisma.siteIssue.create({
        data: {
          item: validated.item,
          issuedTo: validated.issuedTo,
          issueDate: validated.issueDate ? new Date(validated.issueDate) : new Date(),
          returnDate: validated.returnDate ? new Date(validated.returnDate) : null,
          status: IssueStatus.ISSUED,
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating site issue:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/site-technical/issues/:id/return
router.put(
  '/issues/:id/return',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { afterPhotoUrl, remarks } = req.body;

      const record = await prisma.siteIssue.update({
        where: { id },
        data: {
          status: IssueStatus.RETURNED,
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
    } catch (error: any) {
      console.error('Error updating return status:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 6. OBSTRUCTION / HINDRANCE (Screen 98)
// ----------------------------------------------------
const obstructionSchema = z.object({
  siteId: z.string().min(1, 'साइट आवश्यक है (Site is required)'),
  date: z.string().optional(),
  description: z.string().min(1, 'बाधा विवरण आवश्यक है (Description is required)'),
  photoUrl: z.string().optional().nullable(),
});

// GET /api/site-technical/obstructions
router.get(
  '/obstructions',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const whereClause: Prisma.ObstructionWhereInput = {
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
        prisma.obstruction.findMany({
          where: whereClause,
          skip,
          take: limit,
          include: {
            site: { select: { id: true, name: true, workOrderNo: true } },
          },
          orderBy: { date: 'desc' },
        }),
        prisma.obstruction.groupBy({
          by: ['isResolved'],
          where: whereClause,
          _count: { id: true },
        }),
        prisma.obstruction.count({ where: whereClause }),
      ]);

      let resolvedCount = 0;
      let activeCount = 0;
      grouped.forEach((g) => {
        if (g.isResolved) resolvedCount += g._count.id;
        else activeCount += g._count.id;
      });

      return res.json({
        success: true,
        data: records,
        total: totalCount,
        pagination: buildPaginationMeta(page, limit, totalCount),
        summary: {
          totalCount,
          resolvedCount,
          activeCount,
        },
      });
    } catch (error: any) {
      console.error('Error fetching obstructions:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/obstructions
router.post(
  '/obstructions',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = obstructionSchema.parse(req.body);

      const record = await prisma.obstruction.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating obstruction:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/site-technical/obstructions/:id/resolve
router.put(
  '/obstructions/:id/resolve',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.obstruction.update({
        where: { id },
        data: { isResolved: true },
      });
      return res.json({ success: true, data: record, message: 'बाधा हल चिन्हित की गई (Resolved)' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 7. SITE LETTERS & APPLICATIONS (Screen 99)
// ----------------------------------------------------
const letterSchema = z.object({
  siteId: z.string().min(1, 'साइट आवश्यक है (Site is required)'),
  date: z.string().optional(),
  subject: z.string().min(1, 'पत्र का विषय आवश्यक है (Subject is required)'),
  description: z.string().min(1, 'विवरण आवश्यक है (Description is required)'),
  letterPhotoUrl: z.string().optional().nullable(),
  recipientDepartment: z.string().optional().nullable(),
});

// GET /api/site-technical/letters
router.get(
  '/letters',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const whereClause: Prisma.SiteLetterWhereInput = {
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
        prisma.siteLetter.findMany({
          where: whereClause,
          skip,
          take: limit,
          include: {
            site: { select: { id: true, name: true, workOrderNo: true } },
          },
          orderBy: { date: 'desc' },
        }),
        prisma.siteLetter.count({ where: whereClause }),
      ]);

      return res.json({
        success: true,
        data: records,
        total: totalCount,
        pagination: buildPaginationMeta(page, limit, totalCount),
        summary: { totalCount },
      });
    } catch (error: any) {
      console.error('Error fetching site letters:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/letters
router.post(
  '/letters',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = letterSchema.parse(req.body);

      const record = await prisma.siteLetter.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating site letter:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 8. APG (Additional Performance Guarantee) (Screen 100)
// ----------------------------------------------------
const apgSchema = z.object({
  siteId: z.string().min(1, 'साइट आवश्यक है (Site is required)'),
  apgAmount: z.number().positive('एपीजी राशि आवश्यक है (APG amount must be > 0)'),
  bankName: z.string().min(1, 'बैंक का नाम आवश्यक है (Bank name is required)'),
  issueDate: z.string().optional(),
  expiryDate: z.string().optional().nullable(),
  status: z.string().default('ACTIVE'),
});

// GET /api/site-technical/apg
router.get(
  '/apg',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const whereClause: Prisma.ApgWhereInput = {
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
        prisma.apg.findMany({
          where: whereClause,
          skip,
          take: limit,
          include: {
            site: { select: { id: true, name: true, workOrderNo: true } },
          },
          orderBy: { issueDate: 'desc' },
        }),
        prisma.apg.aggregate({
          where: whereClause,
          _sum: { apgAmount: true },
          _count: { id: true },
        }),
      ]);

      return res.json({
        success: true,
        data: records,
        total: agg._count.id,
        pagination: buildPaginationMeta(page, limit, agg._count.id),
        summary: {
          totalCount: agg._count.id,
          totalApgAmount: Number(agg._sum.apgAmount || 0),
        },
      });
    } catch (error: any) {
      console.error('Error fetching APG records:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/apg
router.post(
  '/apg',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = apgSchema.parse(req.body);

      const record = await prisma.apg.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating APG:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 9. BANK COMMUNICATION (Screen 101)
// ----------------------------------------------------
const bankCommSchema = z.object({
  siteId: z.string().min(1, 'साइट आवश्यक है (Site is required)'),
  bankName: z.string().min(1, 'बैंक का नाम आवश्यक है (Bank is required)'),
  date: z.string().optional(),
  description: z.string().min(1, 'विवरण आवश्यक है (Description is required)'),
  mediaUrl: z.string().optional().nullable(),
});

// GET /api/site-technical/bank-comms
router.get(
  '/bank-comms',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const whereClause: Prisma.BankCommunicationWhereInput = {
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
        prisma.bankCommunication.findMany({
          where: whereClause,
          skip,
          take: limit,
          include: {
            site: { select: { id: true, name: true, workOrderNo: true } },
          },
          orderBy: { date: 'desc' },
        }),
        prisma.bankCommunication.count({ where: whereClause }),
      ]);

      return res.json({
        success: true,
        data: records,
        total: totalCount,
        pagination: buildPaginationMeta(page, limit, totalCount),
        summary: { totalCount },
      });
    } catch (error: any) {
      console.error('Error fetching bank communications:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/bank-comms
router.post(
  '/bank-comms',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = bankCommSchema.parse(req.body);

      const record = await prisma.bankCommunication.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating bank comm:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 10. RUNNING BILL (RA BILL) (Screen 102)
// ----------------------------------------------------
const runningBillSchema = z.object({
  siteId: z.string().min(1, 'साइट आवश्यक है (Site is required)'),
  billNo: z.string().min(1, 'बिल नंबर आवश्यक है (Bill No is required)'),
  date: z.string().optional(),
  billedQty: z.number().positive('बिल मात्रा आवश्यक है (Billed Qty must be > 0)'),
  billedAmount: z.number().positive('बिल राशि आवश्यक है (Billed Amount must be > 0)'),
  paymentReceived: z.number().min(0).default(0),
  status: z.string().default('SUBMITTED'),
});

// GET /api/site-technical/running-bills
router.get(
  '/running-bills',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const whereClause: Prisma.RunningBillWhereInput = {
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
        prisma.runningBill.findMany({
          where: whereClause,
          skip,
          take: limit,
          include: {
            site: { select: { id: true, name: true, workOrderNo: true, orderValue: true } },
          },
          orderBy: { date: 'desc' },
        }),
        prisma.runningBill.aggregate({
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
        pagination: buildPaginationMeta(page, limit, agg._count.id),
        summary: {
          totalCount: agg._count.id,
          totalBilledAmount,
          totalReceived,
          pendingReceivable: totalBilledAmount - totalReceived,
        },
      });
    } catch (error: any) {
      console.error('Error fetching running bills:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/running-bills
router.post(
  '/running-bills',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = runningBillSchema.parse(req.body);

      // Fetch site for order value
      const site = await prisma.site.findUnique({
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
      let priorBilledAmount = new Prisma.Decimal(0);
      let priorBilledQty = new Prisma.Decimal(0);
      site.runningBills.forEach((b) => {
        priorBilledAmount = priorBilledAmount.plus(b.billedAmount);
        priorBilledQty = priorBilledQty.plus(b.billedQty);
      });

      const totalBilledSoFar = priorBilledAmount.plus(new Prisma.Decimal(validated.billedAmount));
      const totalBilledQtySoFar = priorBilledQty.plus(new Prisma.Decimal(validated.billedQty));

      // AUTO: Billing balance = Order value - Billed
      const billingBalance = new Prisma.Decimal(site.orderValue).minus(totalBilledSoFar);

      // Total BOQ quantity
      let totalBoqQty = new Prisma.Decimal(0);
      site.boqItems.forEach((item) => {
        totalBoqQty = totalBoqQty.plus(item.quantity);
      });

      // AUTO: Quantity balance = BOQ qty - Billed qty
      const quantityBalance = totalBoqQty.minus(totalBilledQtySoFar);

      const bill = await prisma.runningBill.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating running bill:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// 11. TESTING REPORT (Screen 103)
// ----------------------------------------------------
const testReportSchema = z.object({
  siteId: z.string().min(1, 'साइट आवश्यक है (Site is required)'),
  reportName: z.string().min(1, 'रिपोर्ट नाम आवश्यक है (Report name is required)'),
  labName: z.string().min(1, 'लैब का नाम आवश्यक है (Lab name is required)'),
  sampleDate: z.string().optional(),
  submissionDate: z.string().optional(),
  submittedTo: z.string().min(1, 'प्रस्तुत विभाग आवश्यक है (Submitted to is required)'),
  reportPhotoUrl: z.string().optional().nullable(),
  testResult: z.enum(['PASS', 'FAIL', 'PENDING']).default('PASS'),
});

// GET /api/site-technical/testing-reports
router.get(
  '/testing-reports',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId, testResult } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const whereClause: Prisma.TestingReportWhereInput = {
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
        prisma.testingReport.findMany({
          where: whereClause,
          skip,
          take: limit,
          include: {
            site: { select: { id: true, name: true, workOrderNo: true } },
          },
          orderBy: { submissionDate: 'desc' },
        }),
        prisma.testingReport.groupBy({
          by: ['testResult'],
          where: whereClause,
          _count: { id: true },
        }),
        prisma.testingReport.count({ where: whereClause }),
      ]);

      let passCount = 0;
      let failCount = 0;
      let pendingCount = 0;
      grouped.forEach((g) => {
        if (g.testResult === 'PASS') passCount = g._count.id;
        else if (g.testResult === 'FAIL') failCount = g._count.id;
        else pendingCount += g._count.id;
      });

      return res.json({
        success: true,
        data: records,
        total: totalCount,
        pagination: buildPaginationMeta(page, limit, totalCount),
        summary: {
          totalCount,
          passCount,
          failCount,
          pendingCount,
        },
      });
    } catch (error: any) {
      console.error('Error fetching testing reports:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/site-technical/testing-reports
router.post(
  '/testing-reports',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const validated = testReportSchema.parse(req.body);

      const record = await prisma.testingReport.create({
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
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ success: false, errors: error.errors });
      }
      console.error('Error creating testing report:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ----------------------------------------------------
// EDIT (PUT) & DELETE HANDLERS FOR SITE TECHNICAL
// ----------------------------------------------------

// 1. BOQ: GET, PUT & DELETE
router.get(
  '/boq/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.boqItem.findUnique({
        where: { id },
        include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'BOQ item not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/boq/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const qty = b.quantity !== undefined ? Number(b.quantity) : undefined;
      const rate = b.rate !== undefined ? Number(b.rate) : undefined;
      const dataToUpdate: any = {
        ...(b.siteId ? { siteId: b.siteId } : {}),
        ...(b.boqType ? { boqType: b.boqType } : {}),
        ...(b.itemCode !== undefined ? { itemCode: b.itemCode || null } : {}),
        ...(b.description !== undefined ? { description: b.description } : {}),
        ...(b.unit !== undefined ? { unit: b.unit } : {}),
      };
      if (qty !== undefined) dataToUpdate.quantity = qty;
      if (rate !== undefined) dataToUpdate.rate = rate;
      if (qty !== undefined && rate !== undefined) {
        dataToUpdate.amount = qty * rate;
      }
      const updated = await prisma.boqItem.update({
        where: { id },
        data: dataToUpdate,
      });
      return res.json({ success: true, data: updated, message: 'BOQ item updated successfully' });
    } catch (error: any) {
      console.error('Error updating boq item:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/boq/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.boqItem.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'BOQ item deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting boq item:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 2. TENDERS: GET, PUT & DELETE
router.get(
  '/tenders/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.tender.findUnique({
        where: { id },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Tender not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/tenders/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const tenderRate = b.tenderRate !== undefined ? Number(b.tenderRate) : undefined;
      const subRate = b.tenderSubmissionRate !== undefined ? Number(b.tenderSubmissionRate) : undefined;
      const dataToUpdate: any = {
        ...(b.tenderName !== undefined ? { tenderName: b.tenderName } : {}),
        ...(b.boqOutcome !== undefined ? { boqOutcome: b.boqOutcome || null } : {}),
        ...(b.siteMasterAmount !== undefined ? { siteMasterAmount: Number(b.siteMasterAmount) } : {}),
      };
      if (tenderRate !== undefined) dataToUpdate.tenderRate = tenderRate;
      if (subRate !== undefined) dataToUpdate.tenderSubmissionRate = subRate;
      if (tenderRate !== undefined && subRate !== undefined && tenderRate > 0) {
        dataToUpdate.belowAbovePct = ((subRate - tenderRate) / tenderRate) * 100;
      }
      const updated = await prisma.tender.update({
        where: { id },
        data: dataToUpdate,
      });
      return res.json({ success: true, data: updated, message: 'Tender updated successfully' });
    } catch (error: any) {
      console.error('Error updating tender:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/tenders/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.tender.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Tender deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting tender:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 3. COMPETITORS: GET, PUT & DELETE
router.get(
  '/competitors/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.competitorTender.findUnique({
        where: { id },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Competitor tender not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/competitors/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.competitorTender.update({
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
    } catch (error: any) {
      console.error('Error updating competitor:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/competitors/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.competitorTender.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Competitor tender deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting competitor:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 4. CLOSED TENDERS: GET, PUT & DELETE
router.get(
  '/closed-tenders/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.closedTender.findUnique({
        where: { id },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Closed tender not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/closed-tenders/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.closedTender.update({
        where: { id },
        data: {
          ...(b.tenderName !== undefined ? { tenderName: b.tenderName } : {}),
          ...(b.tenderDetails !== undefined ? { tenderDetails: b.tenderDetails } : {}),
          ...(b.documentUrl !== undefined ? { documentUrl: b.documentUrl || null } : {}),
        },
      });
      return res.json({ success: true, data: updated, message: 'Closed tender updated successfully' });
    } catch (error: any) {
      console.error('Error updating closed tender:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/closed-tenders/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.closedTender.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Closed tender deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting closed tender:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 5. ISSUES: GET, PUT & DELETE
router.get(
  '/issues/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.siteIssue.findUnique({
        where: { id },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Site issue not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/issues/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.siteIssue.update({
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
    } catch (error: any) {
      console.error('Error updating site issue:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/issues/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.siteIssue.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Site issue deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting site issue:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 6. OBSTRUCTIONS: GET, PUT & DELETE
router.get(
  '/obstructions/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.obstruction.findUnique({
        where: { id },
        include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Obstruction not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/obstructions/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.obstruction.update({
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
    } catch (error: any) {
      console.error('Error updating obstruction:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/obstructions/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.obstruction.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Obstruction deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting obstruction:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 7. LETTERS: GET, PUT & DELETE
router.get(
  '/letters/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.siteLetter.findUnique({
        where: { id },
        include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Site letter not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/letters/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.siteLetter.update({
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
    } catch (error: any) {
      console.error('Error updating site letter:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/letters/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.siteLetter.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Site letter deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting site letter:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 8. APG: GET, PUT & DELETE
router.get(
  '/apg/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.apg.findUnique({
        where: { id },
        include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'APG record not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/apg/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.apg.update({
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
    } catch (error: any) {
      console.error('Error updating apg:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/apg/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.apg.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'APG record deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting apg:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 9. BANK COMMUNICATIONS: GET, PUT & DELETE
router.get(
  '/bank-comms/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.bankCommunication.findUnique({
        where: { id },
        include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Bank communication record not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/bank-comms/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.bankCommunication.update({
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
    } catch (error: any) {
      console.error('Error updating bank comm:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/bank-comms/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.bankCommunication.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Bank communication deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting bank comm:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 10. RUNNING BILLS: GET, PUT & DELETE
router.get(
  '/running-bills/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.runningBill.findUnique({
        where: { id },
        include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Running bill not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/running-bills/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.runningBill.update({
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
    } catch (error: any) {
      console.error('Error updating running bill:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/running-bills/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.runningBill.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Running bill deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting running bill:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 11. TESTING REPORTS: GET, PUT & DELETE
router.get(
  '/testing-reports/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.testingReport.findUnique({
        where: { id },
        include: { site: { select: { id: true, name: true, nameHindi: true, workOrderNo: true } } },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Testing report not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.put(
  '/testing-reports/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.testingReport.update({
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
    } catch (error: any) {
      console.error('Error updating testing report:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete(
  '/testing-reports/:id',
  requireAuth,
  requirePermission('canManageSiteEntry'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.testingReport.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      return res.json({ success: true, message: 'Testing report deleted successfully' });
    } catch (error: any) {
      console.error('Error deleting testing report:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
