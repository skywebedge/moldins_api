"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const prisma_1 = __importDefault(require("../prisma"));
const client_1 = require("@prisma/client");
const TARGET_OWNER_EMAIL = 'skywebedge@gmail.com';
const TARGET_OWNER_PHONE = process.env.OWNER_PHONE || '9876543210';
const DEFAULT_PASSWORD = process.env.OWNER_PASSWORD || 'Password@123';
async function setMasterOwner() {
    console.log('========================================================');
    console.log(`👑 PROVISIONING MASTER OWNER: ${TARGET_OWNER_EMAIL}`);
    console.log('========================================================\n');
    try {
        const hashedPassword = await bcryptjs_1.default.hash(DEFAULT_PASSWORD, 12);
        // 1. Check if user already exists by email
        const existingByEmail = await prisma_1.default.user.findFirst({
            where: { email: TARGET_OWNER_EMAIL.toLowerCase(), deletedAt: null },
        });
        if (existingByEmail) {
            const updated = await prisma_1.default.user.update({
                where: { id: existingByEmail.id },
                data: {
                    role: client_1.UserRole.OWNER,
                    isActive: true,
                    name: existingByEmail.name || 'Business Owner (Master Admin)',
                },
            });
            console.log(`✓ Existing user (${updated.email}) promoted to OWNER with full admin access.`);
            console.log(`  User ID: ${updated.id} | Phone: ${updated.phone} | Role: ${updated.role}`);
            return;
        }
        // 2. Check if default owner exists by phone
        const existingByPhone = await prisma_1.default.user.findFirst({
            where: { phone: TARGET_OWNER_PHONE, deletedAt: null },
        });
        if (existingByPhone) {
            const updated = await prisma_1.default.user.update({
                where: { id: existingByPhone.id },
                data: {
                    email: TARGET_OWNER_EMAIL.toLowerCase(),
                    role: client_1.UserRole.OWNER,
                    isActive: true,
                    name: 'Business Owner (Master Admin)',
                },
            });
            console.log(`✓ Default owner account updated with email: ${TARGET_OWNER_EMAIL}.`);
            console.log(`  User ID: ${updated.id} | Phone: ${updated.phone} | Role: ${updated.role}`);
            return;
        }
        // 3. Otherwise create new Owner
        const created = await prisma_1.default.user.create({
            data: {
                email: TARGET_OWNER_EMAIL.toLowerCase(),
                phone: TARGET_OWNER_PHONE,
                name: 'Business Owner (Master Admin)',
                role: client_1.UserRole.OWNER,
                password: hashedPassword,
                isActive: true,
            },
        });
        console.log(`✓ Master Owner created successfully!`);
        console.log(`  Email:    ${created.email}`);
        console.log(`  Phone:    ${created.phone}`);
        console.log(`  Role:     ${created.role}`);
        console.log(`  Password: ${DEFAULT_PASSWORD}`);
        console.log(`\nThis account has complete authority to manage and grant access to all staff members via /settings/users.`);
    }
    catch (err) {
        console.error('❌ Error setting master owner:', err.message);
    }
    finally {
        await prisma_1.default.$disconnect();
    }
}
setMasterOwner();
