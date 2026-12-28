"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const paymentMode_1 = require("../utils/paymentMode");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const nameCheck_1 = require("../utils/nameCheck");
const pagination_1 = require("../utils/pagination");
const deleteHelper_1 = require("../utils/deleteHelper");
const router = express_1.default.Router();
const staffSchema = zod_1.z.object({
    name: zod_1.z.string().min(1, 'Name is required'),
    phone: zod_1.z.string().optional().nullable(),
    aadharNumber: zod_1.z.string().optional().nullable(),
    aadharPhotoUrl: zod_1.z.string().optional().nullable(),
    pan: zod_1.z.string().optional().nullable(),
    panPhotoUrl: zod_1.z.string().optional().nullable(),
    bankPassbookPhotoUrl: zod_1.z.string().optional().nullable(),
    bankName: zod_1.z.string().optional().nullable(),
    accountNumber: zod_1.z.string().optional().nullable(),
    ifscCode: zod_1.z.string().optional().nullable(),
    role: zod_1.z.string().default('Worker'),
    salaryType: zod_1.z.enum(['DAILY', 'MONTHLY']).default('DAILY'),
    dailyRate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(450),
    monthlySalary: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
});
const attendanceEntrySchema = zod_1.z.object({
    staffId: zod_1.z.string().min(1, 'कर्मचारी चुनना आवश्यक है'),
    date: zod_1.z.string().optional(),
    status: zod_1.z.nativeEnum(client_1.AttendanceStatus).default(client_1.AttendanceStatus.PRESENT),
    inTime: zod_1.z.string().optional().nullable(),
    outTime: zod_1.z.string().optional().nullable(),
    dailyRate: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).optional(),
    paymentMode: (0, paymentMode_1.paymentModeField)(client_1.PaymentMode.CASH),
    paidAmount: zod_1.z.union([zod_1.z.number(), zod_1.z.string()]).default(0),
});
const bulkAttendanceSchema = zod_1.z.object({
    date: zod_1.z.string(),
    entries: zod_1.z.array(attendanceEntrySchema).min(1, 'कम से कम एक हाजिरी आवश्यक है'),
});
// Helper: Seed initial staff if none exist
async function ensureSampleStaff() {
    const count = await prisma_1.default.staff.count();
    if (count === 0) {
        const sampleStaff = [
            { name: 'Raju Meena', role: 'Plant Operator', dailyRate: new client_1.Prisma.Decimal(600), phone: '9829011111' },
            { name: 'Pappu Lal', role: 'Moulding Helper', dailyRate: new client_1.Prisma.Decimal(450), phone: '9829022222' },
            { name: 'Suresh Bairwa', role: 'Mixer In-charge', dailyRate: new client_1.Prisma.Decimal(500), phone: '9829033333' },
            { name: 'Kailash Gurjar', role: 'Weighbridge Operator', dailyRate: new client_1.Prisma.Decimal(550), phone: '9829044444' },
            { name: 'Shanti Devi', role: 'Curing & Stacking', dailyRate: new client_1.Prisma.Decimal(400), phone: '9829055555' },
        ];
        for (const s of sampleStaff) {
            await prisma_1.default.staff.create({ data: s });
        }
    }
}
// GET /api/attendance/staff - List staff roster (synced with Staff Access Users)
router.get('/staff', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (_req, res) => {
    try {
        await ensureSampleStaff();
        const [existingStaff, activeUsers] = await Promise.all([
            prisma_1.default.staff.findMany({
                where: { deletedAt: null, isActive: true },
                orderBy: { name: 'asc' },
            }),
            prisma_1.default.user.findMany({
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
            if ((uPhone && staffPhones.has(uPhone)) || staffNames.has(uName))
                continue;
            await prisma_1.default.staff.create({
                data: {
                    name: u.name.trim(),
                    phone: uPhone || null,
                    role: u.role || 'Staff',
                    salaryType: 'MONTHLY',
                    dailyRate: new client_1.Prisma.Decimal(0),
                    monthlySalary: new client_1.Prisma.Decimal(0),
                    isActive: true,
                    createdBy: 'System Sync',
                },
            });
            addedAny = true;
        }
        const staffList = addedAny
            ? await prisma_1.default.staff.findMany({
                where: { deletedAt: null, isActive: true },
                orderBy: { name: 'asc' },
            })
            : existingStaff;
        return res.json({ success: true, data: staffList });
    }
    catch (error) {
        console.error('Error fetching staff list:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/attendance/staff - Add new staff member
router.post('/staff', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = staffSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const data = parsed.data;
        const existingStaff = await prisma_1.default.staff.findMany({
            where: { deletedAt: null },
            select: { id: true, name: true },
        });
        const dupStaff = (0, nameCheck_1.findDuplicateName)(data.name, existingStaff);
        if (dupStaff) {
            return res.status(409).json({
                success: false,
                error: `इस नाम से कर्मचारी पहले से मौजूद है: "${dupStaff.name}" (Duplicate staff not allowed)`,
            });
        }
        const staff = await prisma_1.default.staff.create({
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
                dailyRate: new client_1.Prisma.Decimal(data.dailyRate),
                monthlySalary: new client_1.Prisma.Decimal(data.monthlySalary),
                createdBy: req.user?.name,
            },
        });
        // Sync to Staff Access (User) with zero app access (isActive: false) by default
        try {
            const cleanPhone = (data.phone || '').trim() || `staff_${staff.id.slice(-8)}`;
            const existingUser = await prisma_1.default.user.findFirst({
                where: {
                    OR: [
                        { phone: cleanPhone },
                        { name: staff.name },
                    ],
                },
            });
            if (!existingUser) {
                await prisma_1.default.user.create({
                    data: {
                        phone: cleanPhone,
                        name: staff.name,
                        password: '$2a$12$disabledplaceholderhash000000000000000000000000000000',
                        role: 'STORE_KEEPER',
                        isActive: false,
                        createdBy: req.user?.id || 'Attendance Sync',
                    },
                });
            }
        }
        catch (syncErr) {
            console.warn('Staff->User sync warning:', syncErr);
        }
        return res.status(201).json({ success: true, data: staff });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/attendance/staff/:id - Update staff member
router.put('/staff/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const updated = await prisma_1.default.staff.update({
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
                ...(b.dailyRate !== undefined ? { dailyRate: new client_1.Prisma.Decimal(b.dailyRate) } : {}),
                ...(b.monthlySalary !== undefined ? { monthlySalary: new client_1.Prisma.Decimal(b.monthlySalary) } : {}),
                ...(b.isActive !== undefined ? { isActive: Boolean(b.isActive) } : {}),
            },
        });
        return res.json({ success: true, data: updated, message: 'Staff member updated successfully' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/attendance/staff/:id - Permanently delete staff (fallback to soft delete if attendance exists)
router.delete('/staff/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        try {
            await prisma_1.default.staff.delete({
                where: { id },
            });
        }
        catch (err) {
            if (!(0, deleteHelper_1.isForeignKeyError)(err))
                throw err;
            await prisma_1.default.staff.update({
                where: { id },
                data: { deletedAt: new Date(), isActive: false },
            });
        }
        return res.json({ success: true, message: 'कर्मचारी हटाया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/attendance - List attendance records with calculations
// Table: Staff, Days, Rate, Payable, Paid
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { staffId, startDate, endDate, date } = req.query;
        const { page, limit, skip, search } = (0, pagination_1.parsePagination)(req.query);
        const where = {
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
            prisma_1.default.attendance.findMany({
                where,
                orderBy: { date: 'desc' },
                skip,
                take: limit,
                include: { staff: true },
            }),
            prisma_1.default.attendance.count({ where }),
            prisma_1.default.dailyExpense.findMany({
                where: { deletedAt: null },
                select: { id: true, expenseDate: true, expenseHead: true, amount: true, remarks: true },
            }),
        ]);
        const enrichedRecords = records.map((rec) => {
            const staffName = (rec.staff?.name || '').trim().toLowerCase();
            const recDateKey = rec.date.toISOString().slice(0, 10);
            if (!staffName)
                return rec;
            const matchedExpensePaid = dailyExpenses
                .filter((e) => {
                const eDateKey = e.expenseDate.toISOString().slice(0, 10);
                if (eDateKey !== recDateKey)
                    return false;
                const text = `${e.expenseHead || ''} ${e.remarks || ''}`.toLowerCase();
                return text.includes(staffName);
            })
                .reduce((s, e) => s + Number(e.amount || 0), 0);
            if (matchedExpensePaid <= 0)
                return rec;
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
            pagination: (0, pagination_1.buildPaginationMeta)(page, limit, total),
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// Helper: Calculate payable amount from status & rate
// Present: 1.0 * Rate, Half Day: 0.5 * Rate, Absent: 0.0 * Rate
function calculatePayable(status, rate) {
    let multiplier = 0;
    if (status === client_1.AttendanceStatus.PRESENT)
        multiplier = 1.0;
    else if (status === client_1.AttendanceStatus.HALF_DAY)
        multiplier = 0.5;
    else
        multiplier = 0;
    return new client_1.Prisma.Decimal(multiplier * rate);
}
// POST /api/attendance - Record single attendance
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = attendanceEntrySchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const data = parsed.data;
        const staff = await prisma_1.default.staff.findUnique({ where: { id: data.staffId } });
        if (!staff) {
            return res.status(404).json({ success: false, error: 'कर्मचारी नहीं मिला (Staff not found)' });
        }
        const rate = data.dailyRate !== undefined ? Number(data.dailyRate) : Number(staff.dailyRate);
        const payableAmount = calculatePayable(data.status, rate);
        const paidAmount = new client_1.Prisma.Decimal(data.paidAmount || 0);
        const record = await prisma_1.default.attendance.create({
            data: {
                staffId: data.staffId,
                date: data.date ? new Date(data.date) : new Date(),
                status: data.status,
                inTime: data.inTime || '09:00 AM',
                outTime: data.outTime || (data.status === client_1.AttendanceStatus.HALF_DAY ? '01:30 PM' : '06:00 PM'),
                dailyRate: new client_1.Prisma.Decimal(rate),
                payableAmount,
                paidAmount,
                paymentMode: data.paymentMode,
                createdBy: req.user?.name,
            },
            include: { staff: true },
        });
        return res.status(201).json({
            success: true,
            message: 'हाजिरी दर्ज की गई (Attendance saved)',
            data: record,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// POST /api/attendance/bulk - Record daily attendance for multiple staff
router.post('/bulk', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const parsed = bulkAttendanceSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ success: false, error: parsed.error.issues[0]?.message });
        }
        const { date, entries } = parsed.data;
        const dateObj = new Date(date);
        const createdRecords = await prisma_1.default.$transaction(async (tx) => {
            const results = [];
            for (const entry of entries) {
                const staff = await tx.staff.findUnique({ where: { id: entry.staffId } });
                if (!staff)
                    continue;
                const rate = entry.dailyRate !== undefined ? Number(entry.dailyRate) : Number(staff.dailyRate);
                if (rate > 0 && Number(staff.dailyRate || 0) === 0) {
                    await tx.staff.update({
                        where: { id: staff.id },
                        data: { dailyRate: new client_1.Prisma.Decimal(rate) },
                    });
                }
                const payableAmount = calculatePayable(entry.status, rate);
                const paidAmount = new client_1.Prisma.Decimal(entry.paidAmount || 0);
                const record = await tx.attendance.create({
                    data: {
                        staffId: entry.staffId,
                        date: dateObj,
                        status: entry.status,
                        inTime: entry.inTime || '09:00 AM',
                        outTime: entry.outTime || (entry.status === client_1.AttendanceStatus.HALF_DAY ? '01:30 PM' : '06:00 PM'),
                        dailyRate: new client_1.Prisma.Decimal(rate),
                        payableAmount,
                        paidAmount,
                        paymentMode: entry.paymentMode,
                        createdBy: req.user?.name,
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
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// GET /api/attendance/:id - Get single attendance record
router.get('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const record = await prisma_1.default.attendance.findUnique({
            where: { id },
            include: { staff: true },
        });
        if (!record || record.deletedAt) {
            return res.status(404).json({ success: false, error: 'Attendance record not found' });
        }
        return res.json({ success: true, data: record });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// PUT /api/attendance/:id - Update attendance record
router.put('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        const b = req.body;
        const existing = await prisma_1.default.attendance.findUnique({ where: { id } });
        if (!existing || existing.deletedAt) {
            return res.status(404).json({ success: false, error: 'हाजिरी रिकॉर्ड नहीं मिला' });
        }
        const status = b.status || existing.status;
        const rate = b.dailyRate !== undefined ? Number(b.dailyRate) : Number(existing.dailyRate);
        const payableAmount = calculatePayable(status, rate);
        const updated = await prisma_1.default.attendance.update({
            where: { id },
            data: {
                ...(b.date ? { date: new Date(b.date) } : {}),
                ...(b.status ? { status: b.status } : {}),
                ...(b.inTime !== undefined ? { inTime: b.inTime || null } : {}),
                ...(b.outTime !== undefined ? { outTime: b.outTime || null } : {}),
                ...(b.dailyRate !== undefined ? { dailyRate: new client_1.Prisma.Decimal(rate) } : {}),
                payableAmount,
                ...(b.paidAmount !== undefined ? { paidAmount: new client_1.Prisma.Decimal(b.paidAmount) } : {}),
                ...(b.paymentMode ? { paymentMode: b.paymentMode } : {}),
            },
            include: { staff: true },
        });
        return res.json({ success: true, data: updated, message: 'हाजिरी रिकॉर्ड संशोधित किया गया' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
// DELETE /api/attendance/:id - Permanently delete attendance
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessFactory'), async (req, res) => {
    try {
        const { id } = req.params;
        await prisma_1.default.attendance.delete({
            where: { id },
        });
        return res.json({ success: true, message: 'हाजिरी हटाई गई' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message });
    }
});
exports.default = router;
