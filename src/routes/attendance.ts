import express, { Request, Response } from 'express';
import { z } from 'zod';
import { AttendanceStatus, PaymentMode, AuditAction, Prisma } from '@prisma/client';
import { paymentModeField } from '../utils/paymentMode';
import prisma from '../prisma';
import { requireAuth, requirePermission } from '../middleware/auth';
import { findDuplicateName } from '../utils/nameCheck';
import { parsePagination, buildPaginationMeta } from '../utils/pagination';
import { isForeignKeyError } from '../utils/deleteHelper';

const router = express.Router();

const staffSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  phone: z.string().optional().nullable(),
  aadharNumber: z.string().optional().nullable(),
  aadharPhotoUrl: z.string().optional().nullable(),
  pan: z.string().optional().nullable(),
  panPhotoUrl: z.string().optional().nullable(),
  bankPassbookPhotoUrl: z.string().optional().nullable(),
  bankName: z.string().optional().nullable(),
  accountNumber: z.string().optional().nullable(),
  ifscCode: z.string().optional().nullable(),
  role: z.string().default('Worker'),
  salaryType: z.enum(['DAILY', 'MONTHLY']).default('DAILY'),
  dailyRate: z.union([z.number(), z.string()]).default(450),
  monthlySalary: z.union([z.number(), z.string()]).default(0),
});

const attendanceEntrySchema = z.object({
  staffId: z.string().min(1, 'कर्मचारी चुनना आवश्यक है'),
  date: z.string().optional(),
  status: z.nativeEnum(AttendanceStatus).default(AttendanceStatus.PRESENT),
  inTime: z.string().optional().nullable(),
  outTime: z.string().optional().nullable(),
  dailyRate: z.union([z.number(), z.string()]).optional(),
  paymentMode: paymentModeField(PaymentMode.CASH),
  paidAmount: z.union([z.number(), z.string()]).default(0),
});

const bulkAttendanceSchema = z.object({
  date: z.string(),
  entries: z.array(attendanceEntrySchema).min(1, 'कम से कम एक हाजिरी आवश्यक है'),
});

// Helper: Seed initial staff if none exist
async function ensureSampleStaff() {
  const count = await prisma.staff.count();
  if (count === 0) {
    const sampleStaff = [
      { name: 'Raju Meena', role: 'Plant Operator', dailyRate: new Prisma.Decimal(600), phone: '9829011111' },
      { name: 'Pappu Lal', role: 'Moulding Helper', dailyRate: new Prisma.Decimal(450), phone: '9829022222' },
      { name: 'Suresh Bairwa', role: 'Mixer In-charge', dailyRate: new Prisma.Decimal(500), phone: '9829033333' },
      { name: 'Kailash Gurjar', role: 'Weighbridge Operator', dailyRate: new Prisma.Decimal(550), phone: '9829044444' },
      { name: 'Shanti Devi', role: 'Curing & Stacking', dailyRate: new Prisma.Decimal(400), phone: '9829055555' },
    ];
    for (const s of sampleStaff) {
      await prisma.staff.create({ data: s });
    }
  }
}

// GET /api/attendance/staff - List staff roster (synced with Staff Access Users)
router.get(
  '/staff',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (_req: Request, res: Response) => {
    try {
      await ensureSampleStaff();
      const [existingStaff, activeUsers] = await Promise.all([
        prisma.staff.findMany({
          where: { deletedAt: null, isActive: true },
          orderBy: { name: 'asc' },
        }),
        prisma.user.findMany({
          where: { deletedAt: null },
          select: { id: true, name: true, phone: true, role: true, isActive: true },
        }),
      ]);

      // Auto-sync any Staff Access user missing from Attendance Staff roster
      const staffPhones = new Set(existingStaff.map((s) => (s.phone || '').trim()).filter(Boolean));
      const staffNames = new Set(existingStaff.map((s) => s.name.trim().toLowerCase()));
      let addedAny = false;
      for (const u of activeUsers) {
        const uPhone = (u.phone || '').trim();
        const uName = u.name.trim().toLowerCase();
        if ((uPhone && staffPhones.has(uPhone)) || staffNames.has(uName)) continue;
        await prisma.staff.create({
          data: {
            name: u.name.trim(),
            phone: uPhone || null,
            role: u.role || 'Staff',
            salaryType: 'MONTHLY',
            dailyRate: new Prisma.Decimal(0),
            monthlySalary: new Prisma.Decimal(0),
            isActive: true,
            createdBy: 'System Sync',
          },
        });
        addedAny = true;
      }

      const staffList = addedAny
        ? await prisma.staff.findMany({
            where: { deletedAt: null, isActive: true },
            orderBy: { name: 'asc' },
          })
        : existingStaff;

      return res.json({ success: true, data: staffList });
    } catch (error: any) {
      console.error('Error fetching staff list:', error);
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/attendance/staff - Add new staff member
router.post(
  '/staff',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const parsed = staffSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
      }
      const data = parsed.data;
      const existingStaff = await prisma.staff.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true },
      });
      const dupStaff = findDuplicateName(data.name, existingStaff);
      if (dupStaff) {
        return res.status(409).json({
          success: false,
          error: `इस नाम से कर्मचारी पहले से मौजूद है: "${dupStaff.name}" (Duplicate staff not allowed)`,
        });
      }
      const staff = await prisma.staff.create({
        data: {
          name: data.name,
          phone: data.phone || null,
          aadharNumber: data.aadharNumber || null,
          aadharPhotoUrl: data.aadharPhotoUrl || null,
          pan: data.pan || null,
          panPhotoUrl: data.panPhotoUrl || null,
          bankPassbookPhotoUrl: data.bankPassbookPhotoUrl || null,
          bankName: data.bankName || null,
          accountNumber: data.accountNumber || null,
          ifscCode: data.ifscCode || null,
          role: data.role,
          salaryType: data.salaryType,
          dailyRate: new Prisma.Decimal(data.dailyRate),
          monthlySalary: new Prisma.Decimal(data.monthlySalary),
          createdBy: (req as any).user?.name,
        },
      });

      // Sync to Staff Access (User) with zero app access (isActive: false) by default
      try {
        const cleanPhone = (data.phone || '').trim() || `staff_${staff.id.slice(-8)}`;
        const existingUser = await prisma.user.findFirst({
          where: {
            OR: [
              { phone: cleanPhone },
              { name: staff.name },
            ],
          },
        });
        if (!existingUser) {
          await prisma.user.create({
            data: {
              phone: cleanPhone,
              name: staff.name,
              password: '$2a$12$disabledplaceholderhash000000000000000000000000000000',
              role: 'STORE_KEEPER',
              isActive: false,
              createdBy: (req as any).user?.id || 'Attendance Sync',
            },
          });
        }
      } catch (syncErr) {
        console.warn('Staff->User sync warning:', syncErr);
      }

      return res.status(201).json({ success: true, data: staff });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/attendance/staff/:id - Update staff member
router.put(
  '/staff/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const updated = await prisma.staff.update({
        where: { id },
        data: {
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.phone !== undefined ? { phone: b.phone || null } : {}),
          ...(b.aadharNumber !== undefined ? { aadharNumber: b.aadharNumber || null } : {}),
          ...(b.aadharPhotoUrl !== undefined ? { aadharPhotoUrl: b.aadharPhotoUrl || null } : {}),
          ...(b.pan !== undefined ? { pan: b.pan || null } : {}),
          ...(b.panPhotoUrl !== undefined ? { panPhotoUrl: b.panPhotoUrl || null } : {}),
          ...(b.bankPassbookPhotoUrl !== undefined ? { bankPassbookPhotoUrl: b.bankPassbookPhotoUrl || null } : {}),
          ...(b.bankName !== undefined ? { bankName: b.bankName || null } : {}),
          ...(b.accountNumber !== undefined ? { accountNumber: b.accountNumber || null } : {}),
          ...(b.ifscCode !== undefined ? { ifscCode: b.ifscCode || null } : {}),
          ...(b.role !== undefined ? { role: b.role } : {}),
          ...(b.salaryType ? { salaryType: b.salaryType } : {}),
          ...(b.dailyRate !== undefined ? { dailyRate: new Prisma.Decimal(b.dailyRate) } : {}),
          ...(b.monthlySalary !== undefined ? { monthlySalary: new Prisma.Decimal(b.monthlySalary) } : {}),
          ...(b.isActive !== undefined ? { isActive: Boolean(b.isActive) } : {}),
        },
      });
      return res.json({ success: true, data: updated, message: 'Staff member updated successfully' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/attendance/staff/:id - Permanently delete staff (fallback to soft delete if attendance exists)
router.delete(
  '/staff/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      try {
        await prisma.staff.delete({
          where: { id },
        });
      } catch (err) {
        if (!isForeignKeyError(err)) throw err;
        await prisma.staff.update({
          where: { id },
          data: { deletedAt: new Date(), isActive: false },
        });
      }
      return res.json({ success: true, message: 'कर्मचारी हटाया गया' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/attendance - List attendance records with calculations
// Table: Staff, Days, Rate, Payable, Paid
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { staffId, startDate, endDate, date } = req.query;
      const { page, limit, skip, search } = parsePagination(req.query);

      const where: Prisma.AttendanceWhereInput = {
        deletedAt: null,
        ...(staffId ? { staffId: String(staffId) } : {}),
        ...(search ? { staff: { name: { contains: search } } } : {}),
        ...(date
          ? {
              date: {
                gte: new Date(String(date) + 'T00:00:00.000Z'),
                lte: new Date(String(date) + 'T23:59:59.999Z'),
              },
            }
          : startDate || endDate
          ? {
              date: {
                ...(startDate ? { gte: new Date(String(startDate)) } : {}),
                ...(endDate ? { lte: new Date(String(endDate)) } : {}),
              },
            }
          : {}),
      };

      const [records, total, dailyExpenses] = await Promise.all([
        prisma.attendance.findMany({
          where,
          orderBy: { date: 'desc' },
          skip,
          take: limit,
          include: { staff: true },
        }),
        prisma.attendance.count({ where }),
        prisma.dailyExpense.findMany({
          where: { deletedAt: null },
          select: { id: true, expenseDate: true, expenseHead: true, amount: true, remarks: true },
        }),
      ]);

      const enrichedRecords = records.map((rec) => {
        const staffName = (rec.staff?.name || '').trim().toLowerCase();
        const recDateKey = rec.date.toISOString().slice(0, 10);
        if (!staffName) return rec;

        const matchedExpensePaid = dailyExpenses
          .filter((e) => {
            const eDateKey = e.expenseDate.toISOString().slice(0, 10);
            if (eDateKey !== recDateKey) return false;
            const text = `${e.expenseHead || ''} ${e.remarks || ''}`.toLowerCase();
            return text.includes(staffName);
          })
          .reduce((s, e) => s + Number(e.amount || 0), 0);

        if (matchedExpensePaid <= 0) return rec;
        return {
          ...rec,
          paidAmount: Number(rec.paidAmount || 0) + matchedExpensePaid,
          expensePaidAmount: matchedExpensePaid,
        };
      });

      return res.json({
        success: true,
        data: enrichedRecords,
        total,
        pagination: buildPaginationMeta(page, limit, total),
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// Helper: Calculate payable amount from status & rate
// Present: 1.0 * Rate, Half Day: 0.5 * Rate, Absent: 0.0 * Rate
function calculatePayable(status: AttendanceStatus, rate: number): Prisma.Decimal {
  let multiplier = 0;
  if (status === AttendanceStatus.PRESENT) multiplier = 1.0;
  else if (status === AttendanceStatus.HALF_DAY) multiplier = 0.5;
  else multiplier = 0;

  return new Prisma.Decimal(multiplier * rate);
}

// POST /api/attendance - Record single attendance
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const parsed = attendanceEntrySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
      }

      const data = parsed.data;
      const staff = await prisma.staff.findUnique({ where: { id: data.staffId } });
      if (!staff) {
        return res.status(404).json({ success: false, error: 'कर्मचारी नहीं मिला (Staff not found)' });
      }

      const rate = data.dailyRate !== undefined ? Number(data.dailyRate) : Number(staff.dailyRate);
      const payableAmount = calculatePayable(data.status, rate);
      const paidAmount = new Prisma.Decimal(data.paidAmount || 0);

      const record = await prisma.attendance.create({
        data: {
          staffId: data.staffId,
          date: data.date ? new Date(data.date) : new Date(),
          status: data.status,
          inTime: data.inTime || '09:00 AM',
          outTime: data.outTime || (data.status === AttendanceStatus.HALF_DAY ? '01:30 PM' : '06:00 PM'),
          dailyRate: new Prisma.Decimal(rate),
          payableAmount,
          paidAmount,
          paymentMode: data.paymentMode,
          createdBy: (req as any).user?.name,
        },
        include: { staff: true },
      });

      return res.status(201).json({
        success: true,
        message: 'हाजिरी दर्ज की गई (Attendance saved)',
        data: record,
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// POST /api/attendance/bulk - Record daily attendance for multiple staff
router.post(
  '/bulk',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const parsed = bulkAttendanceSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
      }

      const { date, entries } = parsed.data;
      const dateObj = new Date(date);

      const createdRecords = await prisma.$transaction(async (tx) => {
        const results = [];
        for (const entry of entries) {
          const staff = await tx.staff.findUnique({ where: { id: entry.staffId } });
          if (!staff) continue;

          const rate = entry.dailyRate !== undefined ? Number(entry.dailyRate) : Number(staff.dailyRate);
          if (rate > 0 && Number(staff.dailyRate || 0) === 0) {
            await tx.staff.update({
              where: { id: staff.id },
              data: { dailyRate: new Prisma.Decimal(rate) },
            });
          }
          const payableAmount = calculatePayable(entry.status, rate);
          const paidAmount = new Prisma.Decimal(entry.paidAmount || 0);

          const record = await tx.attendance.create({
            data: {
              staffId: entry.staffId,
              date: dateObj,
              status: entry.status,
              inTime: entry.inTime || '09:00 AM',
              outTime: entry.outTime || (entry.status === AttendanceStatus.HALF_DAY ? '01:30 PM' : '06:00 PM'),
              dailyRate: new Prisma.Decimal(rate),
              payableAmount,
              paidAmount,
              paymentMode: entry.paymentMode,
              createdBy: (req as any).user?.name,
            },
            include: { staff: true },
          });
          results.push(record);
        }
        return results;
      });

      return res.status(201).json({
        success: true,
        message: `${createdRecords.length} कर्मचारियों की हाजिरी दर्ज हुई`,
        data: createdRecords,
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// GET /api/attendance/:id - Get single attendance record
router.get(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const record = await prisma.attendance.findUnique({
        where: { id },
        include: { staff: true },
      });
      if (!record || record.deletedAt) {
        return res.status(404).json({ success: false, error: 'Attendance record not found' });
      }
      return res.json({ success: true, data: record });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// PUT /api/attendance/:id - Update attendance record
router.put(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const b = req.body;
      const existing = await prisma.attendance.findUnique({ where: { id } });
      if (!existing || existing.deletedAt) {
        return res.status(404).json({ success: false, error: 'हाजिरी रिकॉर्ड नहीं मिला' });
      }

      const status = b.status || existing.status;
      const rate = b.dailyRate !== undefined ? Number(b.dailyRate) : Number(existing.dailyRate);
      const payableAmount = calculatePayable(status, rate);

      const updated = await prisma.attendance.update({
        where: { id },
        data: {
          ...(b.date ? { date: new Date(b.date) } : {}),
          ...(b.status ? { status: b.status } : {}),
          ...(b.inTime !== undefined ? { inTime: b.inTime || null } : {}),
          ...(b.outTime !== undefined ? { outTime: b.outTime || null } : {}),
          ...(b.dailyRate !== undefined ? { dailyRate: new Prisma.Decimal(rate) } : {}),
          payableAmount,
          ...(b.paidAmount !== undefined ? { paidAmount: new Prisma.Decimal(b.paidAmount) } : {}),
          ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
        },
        include: { staff: true },
      });

      return res.json({ success: true, data: updated, message: 'हाजिरी रिकॉर्ड संशोधित किया गया' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

// DELETE /api/attendance/:id - Permanently delete attendance
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canAccessFactory'),
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      await prisma.attendance.delete({
        where: { id },
      });
      return res.json({ success: true, message: 'हाजिरी हटाई गई' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message });
    }
  }
);

export default router;
