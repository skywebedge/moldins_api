import express, { Request, Response } from 'express';
import { z } from 'zod';
import prisma from '../prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import { UserRole } from '@prisma/client';

const router = express.Router();

const DEFAULT_FIRM_DETAILS = {
  name: 'Gupta Ji Construction',
  address: 'E-499 A, JPIA, Amanpura, Kota',
  gstin: '08BJPPG6453G1ZX',
  phone: '',
  email: '',
};

// GET /api/settings/firm - Get firm profile details
router.get('/firm', async (_req: Request, res: Response) => {
  try {
    const setting = await prisma.setting.findUnique({
      where: { key: 'firm_details' },
    });

    const firm = setting && setting.value ? (setting.value as typeof DEFAULT_FIRM_DETAILS) : DEFAULT_FIRM_DETAILS;
    return res.json({ success: true, data: firm });
  } catch (error: any) {
    console.error('Error fetching firm settings:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

const firmSchema = z.object({
  name: z.string().min(1, 'Firm name is required'),
  address: z.string().min(1, 'Firm address is required'),
  gstin: z.string().min(1, 'GSTIN is required'),
  phone: z.string().optional().nullable(),
  email: z.string().optional().nullable(),
});

// PUT /api/settings/firm - Update firm details
router.put(
  '/firm',
  requireAuth,
  requireRole([UserRole.OWNER, UserRole.FACTORY_MANAGER]),
  async (req: Request, res: Response) => {
    try {
      const parsed = firmSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          message: parsed.error.errors[0]?.message || 'Invalid input data',
          errors: parsed.error.errors,
        });
      }

      const updated = await prisma.setting.upsert({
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
    } catch (error: any) {
      console.error('Error saving firm settings:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/settings/labels - Get custom button and tab labels
router.get('/labels', async (_req: Request, res: Response) => {
  try {
    const setting = await prisma.setting.findUnique({
      where: { key: 'custom_labels' },
    });

    const labels = setting && setting.value ? setting.value : {};
    return res.json({ success: true, data: labels });
  } catch (error: any) {
    console.error('Error fetching custom labels:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// PUT /api/settings/labels - Persist custom button and tab labels
router.put('/labels', requireAuth, async (req: Request, res: Response) => {
  try {
    const labels = req.body;
    if (typeof labels !== 'object' || labels === null) {
      return res.status(400).json({ success: false, message: 'Invalid labels payload' });
    }

    const updated = await prisma.setting.upsert({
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
  } catch (error: any) {
    console.error('Error saving custom labels:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
