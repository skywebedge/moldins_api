"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const permissions_1 = require("../config/permissions");
const mail_1 = require("../services/mail");
const deleteHelper_1 = require("../utils/deleteHelper");
const router = (0, express_1.Router)();
// All routes here strictly require authentication and OWNER role
router.use(auth_1.requireAuth);
router.use((0, auth_1.requireRole)(client_1.UserRole.OWNER));
const createUserSchema = zod_1.z.object({
    email: zod_1.z.string().email('Sahi email darj karein (Valid email is required)'),
    phone: zod_1.z.string().min(10, 'Mobile number kam se kam 10 anko ka hona chahiye').max(15).optional().or(zod_1.z.literal('')),
    name: zod_1.z.string().min(2, 'Naam kam se kam 2 aksharo ka hona chahiye'),
    password: zod_1.z.string().min(6, 'Password kam se kam 6 aksharo ka hona chahiye'),
    role: zod_1.z.nativeEnum(client_1.UserRole),
    assignedSiteIds: zod_1.z.array(zod_1.z.string()).optional(),
    allowedTabs: zod_1.z.array(zod_1.z.string()).nullable().optional(),
});
const updateUserSchema = zod_1.z.object({
    email: zod_1.z.union([zod_1.z.string().email('Sahi email darj karein'), zod_1.z.literal(''), zod_1.z.null()]).optional(),
    phone: zod_1.z.union([zod_1.z.string().min(10, 'Mobile number kam se kam 10 anko ka hona chahiye').max(15), zod_1.z.literal(''), zod_1.z.null()]).optional(),
    name: zod_1.z.string().min(2, 'Naam kam se kam 2 aksharo ka hona chahiye').optional(),
    password: zod_1.z.union([zod_1.z.string().min(6, 'Password kam se kam 6 aksharo ka hona chahiye'), zod_1.z.literal('')]).optional(),
    role: zod_1.z.nativeEnum(client_1.UserRole).optional(),
    isActive: zod_1.z.boolean().optional(),
    assignedSiteIds: zod_1.z.array(zod_1.z.string()).nullable().optional(),
    allowedTabs: zod_1.z.array(zod_1.z.string()).nullable().optional(),
});
// GET /api/users - List all users (synced with HR Attendance Staff)
router.get('/', async (_req, res) => {
    try {
        const [existingUsers, activeStaff] = await Promise.all([
            prisma_1.default.user.findMany({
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
            prisma_1.default.staff.findMany({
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
            if ((sPhone && userPhones.has(sPhone)) || userNames.has(sName))
                continue;
            const phoneKey = sPhone || `staff_${s.id.slice(-8)}`;
            if (userPhones.has(phoneKey))
                continue;
            try {
                await prisma_1.default.user.create({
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
            }
            catch {
                // Ignore unique conflict
            }
        }
        const users = syncedNew
            ? await prisma_1.default.user.findMany({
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
            roleLabel: permissions_1.ROLE_LABELS[u.role] || { hi: u.role, en: u.role },
        }));
        return res.json({
            success: true,
            users: enrichedUsers,
            data: enrichedUsers,
        });
    }
    catch (error) {
        console.error('Fetch users error:', error);
        return res.status(500).json({
            success: false,
            message: 'Users ki soochi prapt karne me truti aayi (Error fetching users)',
        });
    }
});
// GET /api/users/:id - Get single user details
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const user = await prisma_1.default.user.findFirst({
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
            roleLabel: permissions_1.ROLE_LABELS[user.role] || { hi: user.role, en: user.role },
        };
        return res.json({
            success: true,
            user: enrichedUser,
            data: enrichedUser,
        });
    }
    catch (error) {
        console.error('Fetch user error:', error);
        return res.status(500).json({
            success: false,
            message: 'User prapt karne me truti aayi',
        });
    }
});
// POST /api/users - Create new user
router.post('/', async (req, res) => {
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
        const existingEmail = await prisma_1.default.user.findFirst({
            where: { email: cleanEmail },
        });
        if (existingEmail) {
            if (!existingEmail.deletedAt) {
                return res.status(400).json({
                    success: false,
                    message: 'यह ईमेल पता पहले से किसी अन्य खाते में दर्ज है (This email is already registered).',
                });
            }
            await prisma_1.default.user.delete({ where: { id: existingEmail.id } });
        }
        // Check if phone already registered (if provided)
        if (phone && phone.trim()) {
            const existingPhone = await prisma_1.default.user.findFirst({
                where: { phone: cleanPhone },
            });
            if (existingPhone) {
                if (!existingPhone.deletedAt) {
                    return res.status(400).json({
                        success: false,
                        message: 'यह मोबाइल नंबर पहले से दर्ज है (This mobile number is already registered).',
                    });
                }
                await prisma_1.default.user.delete({ where: { id: existingPhone.id } });
            }
        }
        const hashedPassword = await bcryptjs_1.default.hash(password, 12);
        const newUser = await prisma_1.default.user.create({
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
            const existingStaff = await prisma_1.default.staff.findFirst({
                where: {
                    deletedAt: null,
                    OR: [
                        { phone: newUser.phone },
                        { name: newUser.name },
                    ],
                },
            });
            if (!existingStaff) {
                await prisma_1.default.staff.create({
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
        }
        catch (syncErr) {
            console.warn('User->Staff sync warning:', syncErr);
        }
        // Create AuditLog
        await prisma_1.default.auditLog.create({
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
            (0, mail_1.sendWelcomeStaffCredentialsEmail)(newUser.email, newUser.name, newUser.phone, newUser.role, password).catch((e) => console.warn('Welcome email error:', e));
        }
        return res.status(201).json({
            success: true,
            message: 'New staff member successfully created and access granted.',
            user: newUser,
            data: newUser,
        });
    }
    catch (error) {
        if ((0, deleteHelper_1.isUniqueConstraintError)(error)) {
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
const updateUserHandler = async (req, res) => {
    try {
        const { id } = req.params;
        const parseResult = updateUserSchema.safeParse(req.body);
        if (!parseResult.success) {
            return res.status(400).json({
                success: false,
                message: parseResult.error.errors[0]?.message || 'Galat data bheja gaya hai',
            });
        }
        const targetUser = await prisma_1.default.user.findUnique({
            where: { id },
        });
        if (!targetUser || targetUser.deletedAt !== null) {
            return res.status(404).json({
                success: false,
                message: 'User nahi mila (User not found)',
            });
        }
        const updateData = {};
        if (id === req.user?.id && parseResult.data.isActive === false) {
            return res.status(400).json({
                success: false,
                message: 'Aap apna swayam ka account suspend nahi kar sakte (Cannot disable own account).',
            });
        }
        if (id === req.user?.id && parseResult.data.role && parseResult.data.role !== client_1.UserRole.OWNER) {
            return res.status(400).json({
                success: false,
                message: 'Aap apna swayam ka Owner role nahi hata sakte (Cannot demote own account).',
            });
        }
        if (parseResult.data.name !== undefined)
            updateData.name = parseResult.data.name.trim();
        if (parseResult.data.password && parseResult.data.password.trim()) {
            updateData.password = await bcryptjs_1.default.hash(parseResult.data.password.trim(), 12);
        }
        if (parseResult.data.phone !== undefined && parseResult.data.phone !== null && parseResult.data.phone.trim()) {
            const cleanPhone = parseResult.data.phone.trim();
            const dupPhone = await prisma_1.default.user.findFirst({ where: { phone: cleanPhone, id: { not: id } } });
            if (dupPhone) {
                if (!dupPhone.deletedAt) {
                    return res.status(400).json({
                        success: false,
                        message: 'यह मोबाइल नंबर पहले से दर्ज है (This mobile number is already registered).',
                    });
                }
                await prisma_1.default.user.delete({ where: { id: dupPhone.id } });
            }
            updateData.phone = cleanPhone;
        }
        if (parseResult.data.email !== undefined) {
            const cleanEmail = parseResult.data.email ? parseResult.data.email.trim().toLowerCase() : null;
            if (cleanEmail) {
                const dupEmail = await prisma_1.default.user.findFirst({ where: { email: cleanEmail, id: { not: id } } });
                if (dupEmail) {
                    if (!dupEmail.deletedAt) {
                        return res.status(400).json({
                            success: false,
                            message: 'यह ईमेल पता पहले से किसी अन्य खाते में दर्ज है (This email is already registered).',
                        });
                    }
                    await prisma_1.default.user.delete({ where: { id: dupEmail.id } });
                }
            }
            updateData.email = cleanEmail;
        }
        if (parseResult.data.role !== undefined)
            updateData.role = parseResult.data.role;
        if (parseResult.data.isActive !== undefined)
            updateData.isActive = parseResult.data.isActive;
        if (parseResult.data.assignedSiteIds !== undefined) {
            const siteIds = Array.isArray(parseResult.data.assignedSiteIds) ? parseResult.data.assignedSiteIds : [];
            updateData.assignedSiteIds = siteIds.length > 0 ? siteIds : client_1.Prisma.DbNull;
        }
        if (parseResult.data.allowedTabs !== undefined) {
            const tabs = Array.isArray(parseResult.data.allowedTabs) ? parseResult.data.allowedTabs : [];
            updateData.allowedTabs = tabs.length > 0 ? tabs : client_1.Prisma.DbNull;
        }
        const updatedUser = await prisma_1.default.user.update({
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
        (0, auth_1.invalidateUserAuthCache)(id);
        // Create AuditLog
        await prisma_1.default.auditLog.create({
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
    }
    catch (error) {
        if ((0, deleteHelper_1.isUniqueConstraintError)(error)) {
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
router.post('/:id/reset-password', async (req, res) => {
    try {
        const { id } = req.params;
        const { newPassword } = req.body;
        if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 6) {
            return res.status(400).json({
                success: false,
                message: 'Password kam se kam 6 aksharo ka hona chahiye',
            });
        }
        const targetUser = await prisma_1.default.user.findUnique({
            where: { id },
        });
        if (!targetUser || targetUser.deletedAt !== null) {
            return res.status(404).json({
                success: false,
                message: 'User nahi mila (User not found)',
            });
        }
        const hashedPassword = await bcryptjs_1.default.hash(newPassword, 12);
        await prisma_1.default.user.update({
            where: { id },
            data: { password: hashedPassword },
        });
        (0, auth_1.invalidateUserAuthCache)(id);
        // Create AuditLog
        await prisma_1.default.auditLog.create({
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
    }
    catch (error) {
        console.error('Reset password error:', error);
        return res.status(500).json({
            success: false,
            message: 'Password reset karne me samasya aayi (Error resetting password)',
        });
    }
});
// DELETE /api/users/:id - Permanently delete user
router.delete('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        if (id === req.user?.id) {
            return res.status(400).json({
                success: false,
                message: 'Aap apna swayam ka account delete nahi kar sakte (Cannot delete own account)',
            });
        }
        const targetUser = await prisma_1.default.user.findUnique({
            where: { id },
        });
        if (!targetUser || targetUser.deletedAt !== null) {
            return res.status(404).json({
                success: false,
                message: 'User nahi mila (User not found)',
            });
        }
        await prisma_1.default.user.delete({
            where: { id },
        });
        (0, auth_1.invalidateUserAuthCache)(id);
        // Create AuditLog
        await prisma_1.default.auditLog.create({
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
    }
    catch (error) {
        console.error('Delete user error:', error);
        return res.status(500).json({
            success: false,
            message: 'User hatane me samasya aayi (Error deleting user)',
        });
    }
});
exports.default = router;
