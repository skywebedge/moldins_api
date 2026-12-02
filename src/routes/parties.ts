import express, { Request, Response } from 'express';
import { z } from 'zod';
import { PartyType, AuditAction, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { isForeignKeyError } from '../utils/deleteHelper';

const router = express.Router();

const partySchema = z.object({
  name: z.string().min(2, 'Party name must be at least 2 characters.'),
  nameHindi: z.string().optional().nullable(),
  type: z.nativeEnum(PartyType).default(PartyType.CLIENT),
  phone: z.string().optional().nullable(),
  email: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  gstin: z.string().optional().nullable(),
  pan: z.string().optional().nullable(),
  openingBalance: z.union([z.number(), z.string()]).default(0),
  creditLimit: z.union([z.number(), z.string()]).default(0),
});

// GET /api/parties - List paginated parties
router.get('/', requireAuth, async (req: Request, res: Response) => {
  try {
    const { type } = req.query;
    const { page, limit, skip, search } = parsePagination(req.query);

    let targetType: PartyType | undefined = undefined;
    if (type) {
      const upper = String(type).toUpperCase();
      if (upper === 'CUSTOMER' || upper === 'CLIENT') {
        targetType = PartyType.CLIENT;
      } else if (upper === 'SUPPLIER') {
        targetType = PartyType.SUPPLIER;
      } else if (upper === 'SUB_CONTRACTOR' || upper === 'CONTRACTOR') {
        targetType = PartyType.SUB_CONTRACTOR;
      } else if (upper === 'OTHER') {
        targetType = PartyType.OTHER;
      }
    }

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
      openingBalance,
      creditLimit,
    } = parsed.data;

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
        openingBalance: new Prisma.Decimal(openingBalance || 0),
        currentBalance: new Prisma.Decimal(openingBalance || 0),
        creditLimit: new Prisma.Decimal(creditLimit || 0),
        createdBy: req.user?.id,
      },
    });

    // Audit Log
    await prisma.auditLog.create({
      data: {
        entityType: 'PARTY',
        entityId: party.id,
        action: AuditAction.CREATE,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        newValues: party as any,
        reason: `नई पार्टी दर्ज की गई: ${party.name} (${party.type})`,
      },
    });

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
        ...(openingBalance !== undefined ? { openingBalance: new Prisma.Decimal(openingBalance) } : {}),
        ...(creditLimit !== undefined ? { creditLimit: new Prisma.Decimal(creditLimit) } : {}),
      },
    });

    // Audit Log
    await prisma.auditLog.create({
      data: {
        entityType: 'PARTY',
        entityId: updated.id,
        action: AuditAction.UPDATE,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        previousValues: existing as any,
        newValues: updated as any,
        reason: `पार्टी अपडेट की गई: ${updated.name}`,
      },
    });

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

    // Audit Log
    await prisma.auditLog.create({
      data: {
        entityType: 'PARTY',
        entityId: existing.id,
        action,
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        previousValues: existing as any,
        reason: `पार्टी हटाई गई: ${existing.name}`,
      },
    });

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
