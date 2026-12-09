import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { UserRole, Prisma } from '@prisma/client';
import prisma from '../prisma';
import { requireAuth, requireRole, invalidateUserAuthCache } from '../middleware/auth';
import { ROLE_LABELS } from '../config/permissions';
import { sendWelcomeStaffCredentialsEmail } from '../services/mail';
import { isUniqueConstraintError } from '../utils/deleteHelper';

const router = Router();

// All routes here strictly require authentication and OWNER role
router.use(requireAuth);
router.use(requireRole(UserRole.OWNER));

const createUserSchema = z.object({
  email: z.string().email('Sahi email darj karein (Valid email is required)'),
  phone: z.string().min(10, 'Mobile number kam se kam 10 anko ka hona chahiye').max(15).optional().or(z.literal('')),
  name: z.string().min(2, 'Naam kam se kam 2 aksharo ka hona chahiye'),
  password: z.string().min(6, 'Password kam se kam 6 aksharo ka hona chahiye'),
  role: z.nativeEnum(UserRole),
  assignedSiteIds: z.array(z.string()).optional(),
  allowedTabs: z.array(z.string()).nullable().optional(),
});

const updateUserSchema = z.object({
  email: z.union([z.string().email('Sahi email darj karein'), z.literal(''), z.null()]).optional(),
  phone: z.union([z.string().min(10, 'Mobile number kam se kam 10 anko ka hona chahiye').max(15), z.literal(''), z.null()]).optional(),
  name: z.string().min(2, 'Naam kam se kam 2 aksharo ka hona chahiye').optional(),
  password: z.union([z.string().min(6, 'Password kam se kam 6 aksharo ka hona chahiye'), z.literal('')]).optional(),
  role: z.nativeEnum(UserRole).optional(),
  isActive: z.boolean().optional(),
  assignedSiteIds: z.array(z.string()).nullable().optional(),
  allowedTabs: z.array(z.string()).nullable().optional(),
});

// GET /api/users - List all users (synced with HR Attendance Staff)
router.get('/', async (_req: Request, res: Response) => {
  try {
    const [existingUsers, activeStaff] = await Promise.all([
      prisma.user.findMany({
        where: { deletedAt: null },
        select: {
          id: true,
          phone: true,
          name: true,
          email: true,
          role: true,
          isActive: true,
          assignedSiteIds: true,
          allowedTabs: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.staff.findMany({
        where: { deletedAt: null, isActive: true },
        select: { id: true, name: true, phone: true, role: true },
      }),
    ]);

    const userPhones = new Set(existingUsers.map((u) => (u.phone || '').trim()).filter(Boolean));
    const userNames = new Set(existingUsers.map((u) => u.name.trim().toLowerCase()));
    let syncedNew = false;

    for (const s of activeStaff) {
      const sPhone = (s.phone || '').trim();
      const sName = s.name.trim().toLowerCase();
      if ((sPhone && userPhones.has(sPhone)) || userNames.has(sName)) continue;
      const phoneKey = sPhone || `staff_${s.id.slice(-8)}`;
      if (userPhones.has(phoneKey)) continue;
      try {
        await prisma.user.create({
          data: {
            phone: phoneKey,
            name: s.name.trim(),
            password: '$2a$12$disabledplaceholderhash000000000000000000000000000000',
            role: 'STORE_KEEPER',
            isActive: false,
            createdBy: 'Attendance Sync',
          },
        });
        userPhones.add(phoneKey);
        userNames.add(sName);
        syncedNew = true;
      } catch {
        // Ignore unique conflict
      }
    }

    const users = syncedNew
      ? await prisma.user.findMany({
          where: { deletedAt: null },
          select: {
            id: true,
            phone: true,
            name: true,
            email: true,
            role: true,
            isActive: true,
            assignedSiteIds: true,
            allowedTabs: true,
            createdAt: true,
            updatedAt: true,
          },
          orderBy: { createdAt: 'desc' },
        })
      : existingUsers;

    const enrichedUsers = users.map((u) => ({
      ...u,
      roleLabel: ROLE_LABELS[u.role] || { hi: u.role, en: u.role },
    }));

    return res.json({
      success: true,
      users: enrichedUsers,
      data: enrichedUsers,
    });
  } catch (error: any) {
    console.error('Fetch users error:', error);
    return res.status(500).json({
      success: false,
      message: 'Users ki soochi prapt karne me truti aayi (Error fetching users)',
    });
  }
});

// GET /api/users/:id - Get single user details
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const user = await prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        phone: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        assignedSiteIds: true,
        allowedTabs: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User nahi mila (User not found)',
      });
    }

    const enrichedUser = {
      ...user,
      roleLabel: ROLE_LABELS[user.role] || { hi: user.role, en: user.role },
    };

    return res.json({
      success: true,
      user: enrichedUser,
      data: enrichedUser,
    });
  } catch (error: any) {
    console.error('Fetch user error:', error);
    return res.status(500).json({
      success: false,
      message: 'User prapt karne me truti aayi',
    });
  }
});

// POST /api/users - Create new user
router.post('/', async (req: Request, res: Response) => {
  try {
    const parseResult = createUserSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.errors[0]?.message || 'Galat data bheja gaya hai',
      });
    }

    const { phone, name, email, password, role, assignedSiteIds, allowedTabs } = parseResult.data;
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone && phone.trim()
      ? phone.trim()
      : '98' + Math.floor(10000000 + Math.random() * 90000000);

    // Check if email already registered (clean up legacy soft-deleted user if present)
    const existingEmail = await prisma.user.findFirst({
      where: { email: cleanEmail },
    });
    if (existingEmail) {
      if (!existingEmail.deletedAt) {
        return res.status(400).json({
          success: false,
          message: 'यह ईमेल पता पहले से किसी अन्य खाते में दर्ज है (This email is already registered).',
        });
      }
      await prisma.user.delete({ where: { id: existingEmail.id } });
    }

    // Check if phone already registered (if provided)
    if (phone && phone.trim()) {
      const existingPhone = await prisma.user.findFirst({
        where: { phone: cleanPhone },
      });
      if (existingPhone) {
        if (!existingPhone.deletedAt) {
          return res.status(400).json({
            success: false,
            message: 'यह मोबाइल नंबर पहले से दर्ज है (This mobile number is already registered).',
          });
        }
        await prisma.user.delete({ where: { id: existingPhone.id } });
      }
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const newUser = await prisma.user.create({
      data: {
        phone: cleanPhone,
        name: name.trim(),
        email: cleanEmail,
        password: hashedPassword,
        role,
        assignedSiteIds: assignedSiteIds && assignedSiteIds.length > 0 ? assignedSiteIds : undefined,
        allowedTabs: allowedTabs && allowedTabs.length > 0 ? allowedTabs : undefined,
        createdBy: req.user?.id,
      },
      select: {
        id: true,
        phone: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        assignedSiteIds: true,
        allowedTabs: true,
        createdAt: true,
      },
    });

    // Sync to HR Attendance Staff roster
    try {
      const existingStaff = await prisma.staff.findFirst({
        where: {
          deletedAt: null,
          OR: [
            { phone: newUser.phone },
            { name: newUser.name },
          ],
        },
      });
      if (!existingStaff) {
        await prisma.staff.create({
          data: {
            name: newUser.name,
            phone: newUser.phone,
            role: newUser.role || 'Staff',
            salaryType: 'MONTHLY',
            dailyRate: 0,
            monthlySalary: 0,
            isActive: true,
            createdBy: req.user?.name || 'Staff Access Sync',
          },
        });
      }
    } catch (syncErr) {
      console.warn('User->Staff sync warning:', syncErr);
    }

    // Create AuditLog
    await prisma.auditLog.create({
      data: {
        entityType: 'USER',
        entityId: newUser.id,
        action: 'CREATE',
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        newValues: newUser,
        reason: 'New staff member provisioned by Owner',
      },
    });

    // Send welcome credentials email if email is provided
    if (newUser.email) {
      sendWelcomeStaffCredentialsEmail(
        newUser.email,
        newUser.name,
        newUser.phone,
        newUser.role,
        password
      ).catch((e) => console.warn('Welcome email error:', e));
    }

    return res.status(201).json({
      success: true,
      message: 'New staff member successfully created and access granted.',
      user: newUser,
      data: newUser,
    });
  } catch (error: any) {
    if (isUniqueConstraintError(error)) {
      return res.status(400).json({
        success: false,
        message: 'यह ईमेल या मोबाइल नंबर पहले से दर्ज है (Email or phone already registered).',
      });
    }
    console.error('Create user error:', error);
    return res.status(500).json({
      success: false,
      message: 'User banane me samasya aayi (Error creating user)',
    });
  }
});

// PUT / PATCH /api/users/:id - Update user
const updateUserHandler = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const parseResult = updateUserSchema.safeParse(req.body);
    if (!parseResult.success) {
      return res.status(400).json({
        success: false,
        message: parseResult.error.errors[0]?.message || 'Galat data bheja gaya hai',
      });
    }

    const targetUser = await prisma.user.findUnique({
      where: { id },
    });

    if (!targetUser || targetUser.deletedAt !== null) {
      return res.status(404).json({
        success: false,
        message: 'User nahi mila (User not found)',
      });
    }

    const updateData: Prisma.UserUpdateInput = {};
    if (id === req.user?.id && parseResult.data.isActive === false) {
      return res.status(400).json({
        success: false,
        message: 'Aap apna swayam ka account suspend nahi kar sakte (Cannot disable own account).',
      });
    }
    if (id === req.user?.id && parseResult.data.role && parseResult.data.role !== UserRole.OWNER) {
      return res.status(400).json({
        success: false,
        message: 'Aap apna swayam ka Owner role nahi hata sakte (Cannot demote own account).',
      });
    }

    if (parseResult.data.name !== undefined) updateData.name = parseResult.data.name.trim();
    if (parseResult.data.password && parseResult.data.password.trim()) {
      updateData.password = await bcrypt.hash(parseResult.data.password.trim(), 12);
    }
    if (parseResult.data.phone !== undefined && parseResult.data.phone !== null && parseResult.data.phone.trim()) {
      const cleanPhone = parseResult.data.phone.trim();
      const dupPhone = await prisma.user.findFirst({ where: { phone: cleanPhone, id: { not: id } } });
      if (dupPhone) {
        if (!dupPhone.deletedAt) {
          return res.status(400).json({
            success: false,
            message: 'यह मोबाइल नंबर पहले से दर्ज है (This mobile number is already registered).',
          });
        }
        await prisma.user.delete({ where: { id: dupPhone.id } });
      }
      updateData.phone = cleanPhone;
    }
    if (parseResult.data.email !== undefined) {
      const cleanEmail = parseResult.data.email ? parseResult.data.email.trim().toLowerCase() : null;
      if (cleanEmail) {
        const dupEmail = await prisma.user.findFirst({ where: { email: cleanEmail, id: { not: id } } });
        if (dupEmail) {
          if (!dupEmail.deletedAt) {
            return res.status(400).json({
              success: false,
              message: 'यह ईमेल पता पहले से किसी अन्य खाते में दर्ज है (This email is already registered).',
            });
          }
          await prisma.user.delete({ where: { id: dupEmail.id } });
        }
      }
      updateData.email = cleanEmail;
    }
    if (parseResult.data.role !== undefined) updateData.role = parseResult.data.role;
    if (parseResult.data.isActive !== undefined) updateData.isActive = parseResult.data.isActive;
    if (parseResult.data.assignedSiteIds !== undefined) {
      const siteIds = Array.isArray(parseResult.data.assignedSiteIds) ? parseResult.data.assignedSiteIds : [];
      updateData.assignedSiteIds = siteIds.length > 0 ? siteIds : Prisma.DbNull;
    }
    if (parseResult.data.allowedTabs !== undefined) {
      const tabs = Array.isArray(parseResult.data.allowedTabs) ? parseResult.data.allowedTabs : [];
      updateData.allowedTabs = tabs.length > 0 ? tabs : Prisma.DbNull;
    }

    const updatedUser = await prisma.user.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        phone: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        assignedSiteIds: true,
        allowedTabs: true,
        updatedAt: true,
      },
    });
    invalidateUserAuthCache(id);

    // Create AuditLog
    await prisma.auditLog.create({
      data: {
        entityType: 'USER',
        entityId: updatedUser.id,
        action: 'UPDATE',
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        previousValues: {
          name: targetUser.name,
          phone: targetUser.phone,
          role: targetUser.role,
          isActive: targetUser.isActive,
          assignedSiteIds: targetUser.assignedSiteIds,
        },
        newValues: updatedUser,
        reason: 'User details updated by Owner',
      },
    });

    return res.json({
      success: true,
      message: 'User details update ho gayi (User updated successfully)',
      user: updatedUser,
      data: updatedUser,
    });
  } catch (error: any) {
    if (isUniqueConstraintError(error)) {
      return res.status(400).json({
        success: false,
        message: 'यह ईमेल या मोबाइल नंबर पहले से दर्ज है (Email or phone already registered).',
      });
    }
    console.error('Update user error:', error);
    return res.status(500).json({
      success: false,
      message: 'User update karne me samasya aayi (Error updating user)',
    });
  }
};

router.put('/:id', updateUserHandler);
router.patch('/:id', updateUserHandler);

// POST /api/users/:id/reset-password - Reset password
router.post('/:id/reset-password', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { newPassword } = req.body;

    if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password kam se kam 6 aksharo ka hona chahiye',
      });
    }

    const targetUser = await prisma.user.findUnique({
      where: { id },
    });

    if (!targetUser || targetUser.deletedAt !== null) {
      return res.status(404).json({
        success: false,
        message: 'User nahi mila (User not found)',
      });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 12);

    await prisma.user.update({
      where: { id },
      data: { password: hashedPassword },
    });
    invalidateUserAuthCache(id);

    // Create AuditLog
    await prisma.auditLog.create({
      data: {
        entityType: 'USER',
        entityId: id,
        action: 'UPDATE',
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        reason: 'User password reset by Owner',
      },
    });

    return res.json({
      success: true,
      message: 'Naya password set ho gaya hai (Password reset successful)',
    });
  } catch (error: any) {
    console.error('Reset password error:', error);
    return res.status(500).json({
      success: false,
      message: 'Password reset karne me samasya aayi (Error resetting password)',
    });
  }
});

// DELETE /api/users/:id - Permanently delete user
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    if (id === req.user?.id) {
      return res.status(400).json({
        success: false,
        message: 'Aap apna swayam ka account delete nahi kar sakte (Cannot delete own account)',
      });
    }

    const targetUser = await prisma.user.findUnique({
      where: { id },
    });

    if (!targetUser || targetUser.deletedAt !== null) {
      return res.status(404).json({
        success: false,
        message: 'User nahi mila (User not found)',
      });
    }

    await prisma.user.delete({
      where: { id },
    });
    invalidateUserAuthCache(id);

    // Create AuditLog
    await prisma.auditLog.create({
      data: {
        entityType: 'USER',
        entityId: id,
        action: 'DELETE',
        userId: req.user?.id,
        userPhone: req.user?.phone,
        userRole: req.user?.role,
        previousValues: { phone: targetUser.phone, name: targetUser.name, role: targetUser.role },
        reason: 'User permanently deleted by Owner',
      },
    });

    return res.json({
      success: true,
      message: 'User safalta se hata diya gaya hai (User deleted successfully)',
    });
  } catch (error: any) {
    console.error('Delete user error:', error);
    return res.status(500).json({
      success: false,
      message: 'User hatane me samasya aayi (Error deleting user)',
    });
  }
});

export default router;
