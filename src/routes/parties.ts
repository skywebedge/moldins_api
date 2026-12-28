import express, { Request, Response } from 'express';
import { z } from 'zod';
import { PartyType, AuditAction, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { isForeignKeyError } from '../utils/deleteHelper';
import { findDuplicateName } from '../utils/nameCheck';

const router = express.Router();

function normalizePartyType(val: unknown): PartyType | undefined {
  if (typeof val !== 'string') return undefined;
  const upper = val.trim().toUpperCase();
  if (upper === 'CUSTOMER' || upper === 'CLIENT') return PartyType.CLIENT;
  if (upper === 'SUPPLIER') return PartyType.SUPPLIER;
  if (upper === 'SUB_CONTRACTOR' || upper === 'CONTRACTOR') return PartyType.SUB_CONTRACTOR;
  if (upper === 'OTHER') return PartyType.OTHER;
  return undefined;
}

function toDecimalOrZero(val: unknown): Prisma.Decimal {
  if (val === undefined || val === null || val === '') return new Prisma.Decimal(0);
  const num = Number(val);
  return Number.isFinite(num) ? new Prisma.Decimal(num) : new Prisma.Decimal(0);
}

const partySchema = z.object({
  name: z.string().trim().min(2, 'Party name must be at least 2 characters.'),
  nameHindi: z.string().optional().nullable(),
  type: z.preprocess(
    (val) => (val === undefined || val === null || val === '' ? PartyType.CLIENT : normalizePartyType(val) ?? val),
    z.nativeEnum(PartyType).default(PartyType.CLIENT)
  ),
  phone: z.string().optional().nullable(),
  email: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  gstin: z.string().optional().nullable(),
  pan: z.string().optional().nullable(),
  aadharNumber: z.string().optional().nullable(),
  aadharPhotoUrl: z.string().optional().nullable(),
  panPhotoUrl: z.string().optional().nullable(),
  bankPassbookPhotoUrl: z.string().optional().nullable(),
  openingBalance: z.union([z.number(), z.string()]).optional().nullable().default(0),
  creditLimit: z.union([z.number(), z.string()]).optional().nullable().default(0),
});

// GET /api/parties - List paginated parties
router.get('/', requireAuth, async (req: Request, res: Response) => {
  try {
    const { type } = req.query;
    const { page, limit, skip, search } = parsePagination(req.query, 20, 500);

    const targetType = normalizePartyType(type);

    const where: Prisma.PartyWhereInput = {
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
      prisma.party.findMany({
        where,
        orderBy: { name: 'asc' },
        skip,
        take: limit,
      }),
      prisma.party.count({ where }),
    ]);

    return res.json({
      success: true,
      data: parties,
      total,
      pagination: buildPaginationMeta(page, limit, total),
    });
  } catch (error: any) {
    console.error('Error fetching parties:', error);
    return res.status(500).json({ success: false, message: 'Failed to load parties.' });
  }
});

// GET /api/parties/:id - Single party details
router.get('/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const party = await prisma.party.findFirst({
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
  } catch (error: any) {
    console.error('Error fetching party:', error);
    return res.status(500).json({ success: false, message: 'Failed to load party.' });
  }
});

// POST /api/parties - Create party
router.post('/', requireAuth, async (req: Request, res: Response) => {
  try {
    const parsed = partySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.errors[0]?.message || 'Invalid party details.',
        errors: parsed.error.errors,
      });
    }

    const {
      name,
      nameHindi,
      type,
      phone,
      email,
      address,
      gstin,
      pan,
      aadharNumber,
      aadharPhotoUrl,
      panPhotoUrl,
      bankPassbookPhotoUrl,
      openingBalance,
      creditLimit,
    } = parsed.data;

    const existingParties = await prisma.party.findMany({
      where: { deletedAt: null, type },
      select: { id: true, name: true },
    });
    const dupParty = findDuplicateName(name, existingParties);
    if (dupParty) {
      return res.status(409).json({
        success: false,
        message: `इस नाम से पार्टी पहले से मौजूद है: "${dupParty.name}" (Duplicate party not allowed)`,
      });
    }

    const openingDec = toDecimalOrZero(openingBalance);
    const creditDec = toDecimalOrZero(creditLimit);

    const party = await prisma.party.create({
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
      await prisma.auditLog.create({
        data: {
          entityType: 'PARTY',
          entityId: party.id,
          action: AuditAction.CREATE,
          userId: req.user?.id || null,
          userPhone: req.user?.phone || null,
          userRole: req.user?.role || null,
          newValues: JSON.parse(JSON.stringify(party)),
          reason: `नई पार्टी दर्ज की गई: ${party.name} (${party.type})`,
        },
      });
    } catch (auditErr) {
      console.error('Non-critical auditLog error creating party:', auditErr);
    }

    return res.status(201).json({
      success: true,
      data: party,
      message: 'Party saved.',
    });
  } catch (error: any) {
    console.error('Error creating party:', error);
    return res.status(500).json({ success: false, message: 'Failed to save party.' });
  }
});

// PUT /api/parties/:id - Update party
router.put('/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const existing = await prisma.party.findFirst({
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

    const {
      name,
      nameHindi,
      type,
      phone,
      email,
      address,
      gstin,
      pan,
      aadharNumber,
      aadharPhotoUrl,
      panPhotoUrl,
      bankPassbookPhotoUrl,
      openingBalance,
      creditLimit,
    } = parsed.data;

    const updated = await prisma.party.update({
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
          prisma.dailyProduction.updateMany({
            where: { subContractLabour: existing.name },
            data: { subContractLabour: updated.name },
          }),
          prisma.paymentTransaction.updateMany({
            where: { partyName: existing.name },
            data: { partyName: updated.name },
          }),
          prisma.purchaseBill.updateMany({
            where: { partyName: existing.name },
            data: { partyName: updated.name },
          }),
          prisma.gstBill.updateMany({
            where: { partyName: existing.name },
            data: { partyName: updated.name },
          }),
        ]);
      } catch (syncErr) {
        console.error('Non-critical party name propagation error:', syncErr);
      }
    }

    // Non-blocking audit log
    try {
      await prisma.auditLog.create({
        data: {
          entityType: 'PARTY',
          entityId: updated.id,
          action: AuditAction.UPDATE,
          userId: req.user?.id || null,
          userPhone: req.user?.phone || null,
          userRole: req.user?.role || null,
          previousValues: JSON.parse(JSON.stringify(existing)),
          newValues: JSON.parse(JSON.stringify(updated)),
          reason: `पार्टी अपडेट की गई: ${updated.name}`,
        },
      });
    } catch (auditErr) {
      console.error('Non-critical auditLog error updating party:', auditErr);
    }

    return res.json({
      success: true,
      data: updated,
      message: 'Party updated.',
    });
  } catch (error: any) {
    console.error('Error updating party:', error);
    return res.status(500).json({ success: false, message: 'Failed to update party.' });
  }
});

// DELETE /api/parties/:id - Permanently delete party (fallback to soft delete if referenced)
router.delete('/:id', requireAuth, async (req: Request, res: Response) => {
  try {
    const existing = await prisma.party.findFirst({
      where: { id: req.params.id, deletedAt: null },
    });

    if (!existing) {
      return res.status(404).json({ success: false, message: 'Party not found.' });
    }

    let action: AuditAction = AuditAction.DELETE;
    try {
      await prisma.party.delete({
        where: { id: req.params.id },
      });
    } catch (err) {
      if (!isForeignKeyError(err)) throw err;
      action = AuditAction.SOFT_DELETE;
      await prisma.party.update({
        where: { id: req.params.id },
        data: { deletedAt: new Date() },
      });
    }

    // Clear denormalized contractor name from daily_productions so deleted contractors don't reappear in dropdowns
    if (existing.type === 'SUB_CONTRACTOR') {
      try {
        await prisma.dailyProduction.updateMany({
          where: { subContractLabour: existing.name },
          data: { subContractLabour: null },
        });
      } catch (syncErr) {
        console.error('Non-critical error clearing deleted contractor from dailyProduction:', syncErr);
      }
    }

    // Non-blocking audit log
    try {
      await prisma.auditLog.create({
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
    } catch (auditErr) {
      console.error('Non-critical auditLog error deleting party:', auditErr);
    }

    return res.json({
      success: true,
      message: 'Party deleted.',
    });
  } catch (error: any) {
    console.error('Error deleting party:', error);
    return res.status(500).json({ success: false, message: 'Failed to delete party.' });
  }
});

export default router;
