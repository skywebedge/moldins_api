"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ensureSchema = ensureSchema;
const db_1 = __importDefault(require("../db"));
const MISSING_COLUMN_PATCHES = [
    // User custom tab permissions column
    { table: 'users', column: 'allowedTabs', definition: 'JSON NULL' },
    // Party KYC columns
    { table: 'parties', column: 'aadharNumber', definition: 'VARCHAR(191) NULL' },
    { table: 'parties', column: 'aadharPhotoUrl', definition: 'VARCHAR(191) NULL' },
    { table: 'parties', column: 'panPhotoUrl', definition: 'VARCHAR(191) NULL' },
    { table: 'parties', column: 'bankPassbookPhotoUrl', definition: 'VARCHAR(191) NULL' },
    // Product weight, labor rate & media columns
    { table: 'products', column: 'weightKg', definition: 'DECIMAL(10, 2) NULL DEFAULT 0.00' },
    { table: 'products', column: 'labourRate', definition: 'DECIMAL(10, 2) NOT NULL DEFAULT 0.00' },
    { table: 'products', column: 'isFactoryProduct', definition: 'TINYINT(1) NOT NULL DEFAULT 0' },
    { table: 'products', column: 'imageUrl', definition: 'VARCHAR(191) NULL' },
    // MouldBreakage rate & amount columns
    { table: 'mould_breakages', column: 'ratePerPiece', definition: 'DECIMAL(10, 2) NOT NULL DEFAULT 0.00' },
    { table: 'mould_breakages', column: 'amount', definition: 'DECIMAL(12, 2) NOT NULL DEFAULT 0.00' },
    // Recipe variants column
    { table: 'recipes', column: 'variants', definition: 'JSON NULL' },
    // ItemIssue stock link, photo & consumable flag columns
    { table: 'item_issues', column: 'consumableId', definition: 'VARCHAR(191) NULL' },
    { table: 'item_issues', column: 'photoUrl', definition: 'TEXT NULL' },
    { table: 'item_issues', column: 'isConsumable', definition: 'TINYINT(1) NOT NULL DEFAULT 0' },
    // PaymentTransaction receipt photo & settlementDate columns
    { table: 'payment_transactions', column: 'photoUrl', definition: 'TEXT NULL' },
    { table: 'payment_transactions', column: 'settlementDate', definition: 'DATETIME(3) NULL' },
    // DailyExpense party link & settlementDate columns
    { table: 'daily_expenses', column: 'partyId', definition: 'VARCHAR(191) NULL' },
    { table: 'daily_expenses', column: 'settlementDate', definition: 'DATETIME(3) NULL' },
    // SubContractorLedger settlementDate column
    { table: 'sub_contractor_ledger', column: 'settlementDate', definition: 'DATETIME(3) NULL' },
    // FactoryMaintenance logbook columns
    { table: 'factory_maintenance', column: 'entryType', definition: "VARCHAR(50) NOT NULL DEFAULT 'MAINTENANCE'" },
    { table: 'factory_maintenance', column: 'hoursRun', definition: 'DECIMAL(8, 2) NOT NULL DEFAULT 0.00' },
    { table: 'factory_maintenance', column: 'workDone', definition: 'TEXT NULL' },
    // DeliveryChallan GST columns
    { table: 'delivery_challans', column: 'gstRate', definition: 'DECIMAL(5, 2) NOT NULL DEFAULT 0.00' },
    { table: 'delivery_challans', column: 'gstAmount', definition: 'DECIMAL(12, 2) NOT NULL DEFAULT 0.00' },
    // Staff KYC & bank columns
    { table: 'staff', column: 'aadharNumber', definition: 'VARCHAR(191) NULL' },
    { table: 'staff', column: 'aadharPhotoUrl', definition: 'VARCHAR(191) NULL' },
    { table: 'staff', column: 'pan', definition: 'VARCHAR(191) NULL' },
    { table: 'staff', column: 'panPhotoUrl', definition: 'VARCHAR(191) NULL' },
    { table: 'staff', column: 'bankPassbookPhotoUrl', definition: 'VARCHAR(191) NULL' },
    { table: 'staff', column: 'bankName', definition: 'VARCHAR(191) NULL' },
    { table: 'staff', column: 'accountNumber', definition: 'VARCHAR(191) NULL' },
    { table: 'staff', column: 'ifscCode', definition: 'VARCHAR(191) NULL' },
    // Contractor KYC & bank columns
    { table: 'contractors', column: 'panPhotoUrl', definition: 'VARCHAR(191) NULL' },
    { table: 'contractors', column: 'aadharNumber', definition: 'VARCHAR(191) NULL' },
    { table: 'contractors', column: 'aadharPhotoUrl', definition: 'VARCHAR(191) NULL' },
    { table: 'contractors', column: 'bankPassbookPhotoUrl', definition: 'VARCHAR(191) NULL' },
    { table: 'contractors', column: 'bankName', definition: 'VARCHAR(191) NULL' },
    { table: 'contractors', column: 'accountNumber', definition: 'VARCHAR(191) NULL' },
    { table: 'contractors', column: 'ifscCode', definition: 'VARCHAR(191) NULL' },
];
const NEW_TABLE_STATEMENTS = [
    {
        table: 'site_documents',
        sql: `CREATE TABLE IF NOT EXISTS \`site_documents\` (
      \`id\` VARCHAR(191) NOT NULL,
      \`title\` VARCHAR(255) NOT NULL,
      \`category\` VARCHAR(100) NOT NULL DEFAULT 'GENERAL',
      \`siteId\` VARCHAR(191) NULL,
      \`siteName\` VARCHAR(255) NULL,
      \`documentDate\` VARCHAR(32) NULL,
      \`fileUrls\` TEXT NOT NULL,
      \`notes\` TEXT NULL,
      \`uploadedBy\` VARCHAR(191) NULL,
      \`createdAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`deletedAt\` DATETIME(3) NULL,
      INDEX \`site_documents_deletedAt_createdAt_idx\`(\`deletedAt\`, \`createdAt\`),
      PRIMARY KEY (\`id\`)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    },
    {
        table: 'purchase_bills',
        sql: `CREATE TABLE IF NOT EXISTS \`purchase_bills\` (
      \`id\` VARCHAR(191) NOT NULL,
      \`partyId\` VARCHAR(191) NULL,
      \`partyName\` VARCHAR(191) NOT NULL,
      \`billNumber\` VARCHAR(191) NULL,
      \`billDate\` DATETIME(3) NOT NULL,
      \`totalAmount\` DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
      \`items\` JSON NULL,
      \`paymentMode\` VARCHAR(191) NULL DEFAULT 'BANK',
      \`photoUrl\` VARCHAR(191) NULL,
      \`remarks\` TEXT NULL,
      \`createdBy\` VARCHAR(191) NULL,
      \`createdAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`updatedAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      \`deletedAt\` DATETIME(3) NULL,
      INDEX \`purchase_bills_billDate_idx\`(\`billDate\`),
      INDEX \`purchase_bills_partyName_idx\`(\`partyName\`),
      INDEX \`purchase_bills_deletedAt_billDate_idx\`(\`deletedAt\`, \`billDate\`),
      PRIMARY KEY (\`id\`)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    },
    {
        table: 'payment_transactions',
        sql: `CREATE TABLE IF NOT EXISTS \`payment_transactions\` (
      \`id\` VARCHAR(191) NOT NULL,
      \`date\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`partyName\` VARCHAR(191) NOT NULL,
      \`type\` VARCHAR(191) NOT NULL DEFAULT 'INWARD_RECEIPT',
      \`category\` VARCHAR(191) NOT NULL DEFAULT 'CLIENT_PAYMENT',
      \`amount\` DECIMAL(15, 2) NOT NULL,
      \`paymentMode\` VARCHAR(191) NOT NULL DEFAULT 'BANK',
      \`referenceNo\` VARCHAR(191) NULL,
      \`quotationRef\` VARCHAR(191) NULL,
      \`orderRef\` VARCHAR(191) NULL,
      \`rateExFactory\` DECIMAL(12, 2) NULL,
      \`transportCharges\` DECIMAL(12, 2) NULL,
      \`gstAmount\` DECIMAL(12, 2) NULL,
      \`remarks\` TEXT NULL,
      \`status\` VARCHAR(191) NOT NULL DEFAULT 'COMPLETED',
      \`createdBy\` VARCHAR(191) NULL,
      \`createdAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`updatedAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      \`deletedAt\` DATETIME(3) NULL,
      INDEX \`payment_transactions_deletedAt_date_idx\`(\`deletedAt\`, \`date\`),
      INDEX \`payment_transactions_category_idx\`(\`category\`),
      INDEX \`payment_transactions_type_idx\`(\`type\`),
      INDEX \`payment_transactions_partyName_idx\`(\`partyName\`),
      PRIMARY KEY (\`id\`)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    },
    {
        table: 'gst_bills',
        sql: `CREATE TABLE IF NOT EXISTS \`gst_bills\` (
      \`id\` VARCHAR(191) NOT NULL,
      \`invoiceNo\` VARCHAR(191) NOT NULL,
      \`invoiceDate\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`partyName\` VARCHAR(191) NOT NULL,
      \`billFromName\` VARCHAR(191) NULL,
      \`billFromGstin\` VARCHAR(191) NULL,
      \`billFromAddress\` TEXT NULL,
      \`billFromPhone\` VARCHAR(191) NULL,
      \`billToGstin\` VARCHAR(191) NULL,
      \`billToAddress\` TEXT NULL,
      \`billToPhone\` VARCHAR(191) NULL,
      \`billType\` VARCHAR(191) NOT NULL DEFAULT 'OUTWARD_SALE',
      \`itemDescription\` VARCHAR(191) NULL,
      \`quantity\` DECIMAL(12, 2) NULL,
      \`unit\` VARCHAR(191) NULL,
      \`unitRate\` DECIMAL(12, 2) NULL,
      \`taxableAmount\` DECIMAL(15, 2) NOT NULL,
      \`gstRate\` DECIMAL(5, 2) NOT NULL DEFAULT 18.00,
      \`gstAmount\` DECIMAL(15, 2) NOT NULL,
      \`totalAmount\` DECIMAL(15, 2) NOT NULL,
      \`paymentMode\` VARCHAR(191) NOT NULL DEFAULT 'BANK',
      \`hsnCode\` VARCHAR(191) NULL,
      \`vehicleNo\` VARCHAR(191) NULL,
      \`remarks\` TEXT NULL,
      \`createdBy\` VARCHAR(191) NULL,
      \`createdAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`updatedAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      \`deletedAt\` DATETIME(3) NULL,
      INDEX \`gst_bills_deletedAt_invoiceDate_idx\`(\`deletedAt\`, \`invoiceDate\`),
      INDEX \`gst_bills_billType_idx\`(\`billType\`),
      INDEX \`gst_bills_partyName_idx\`(\`partyName\`),
      PRIMARY KEY (\`id\`)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    },
    {
        table: 'store_consumables',
        sql: `CREATE TABLE IF NOT EXISTS \`store_consumables\` (
      \`id\` VARCHAR(191) NOT NULL,
      \`name\` VARCHAR(191) NOT NULL,
      \`nameHindi\` VARCHAR(191) NULL,
      \`category\` VARCHAR(191) NOT NULL DEFAULT 'CONSUMABLES',
      \`unit\` VARCHAR(191) NOT NULL DEFAULT 'Nos',
      \`totalInward\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`totalIssued\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`currentStock\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`minStock\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`avgCostPerUnit\` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      \`lastInwardDate\` DATETIME(3) NULL,
      \`lastIssuedDate\` DATETIME(3) NULL,
      \`notes\` TEXT NULL,
      \`createdBy\` VARCHAR(191) NULL,
      \`createdAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`updatedAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      \`deletedAt\` DATETIME(3) NULL,
      INDEX \`store_consumables_deletedAt_name_idx\`(\`deletedAt\`, \`name\`),
      INDEX \`store_consumables_category_idx\`(\`category\`),
      PRIMARY KEY (\`id\`)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    },
    {
        table: 'consumable_issue_logs',
        sql: `CREATE TABLE IF NOT EXISTS \`consumable_issue_logs\` (
      \`id\` VARCHAR(191) NOT NULL,
      \`consumableId\` VARCHAR(191) NOT NULL,
      \`itemName\` VARCHAR(191) NOT NULL,
      \`issuedTo\` VARCHAR(191) NOT NULL,
      \`quantity\` DECIMAL(12, 2) NOT NULL,
      \`unit\` VARCHAR(191) NOT NULL DEFAULT 'Nos',
      \`date\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`purpose\` TEXT NULL,
      \`createdBy\` VARCHAR(191) NULL,
      \`createdAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`updatedAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      \`deletedAt\` DATETIME(3) NULL,
      INDEX \`consumable_issue_logs_consumableId_idx\`(\`consumableId\`),
      INDEX \`consumable_issue_logs_deletedAt_date_idx\`(\`deletedAt\`, \`date\`),
      PRIMARY KEY (\`id\`)
    ) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    },
];
/**
 * Ensures any recently added columns and tables exist in MySQL at server boot.
 * Prevents production errors when code is deployed before running `prisma db push`.
 */
async function ensureSchema() {
    try {
        const [dbRows] = await db_1.default.query('SELECT DATABASE() AS dbName');
        const dbName = dbRows?.[0]?.dbName;
        if (!dbName)
            return;
        const [tableRows] = await db_1.default.query('SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?', [dbName]);
        const existingTables = new Set((tableRows || []).map((r) => String(r.TABLE_NAME).toLowerCase()));
        const [colRows] = await db_1.default.query('SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ?', [dbName]);
        const existingColumns = new Set((colRows || []).map((r) => `${String(r.TABLE_NAME).toLowerCase()}.${String(r.COLUMN_NAME).toLowerCase()}`));
        let appliedPatches = 0;
        for (const stmt of NEW_TABLE_STATEMENTS) {
            if (!existingTables.has(stmt.table.toLowerCase())) {
                try {
                    await db_1.default.query(stmt.sql);
                    existingTables.add(stmt.table.toLowerCase());
                    appliedPatches++;
                    console.log(`[SchemaSync] Created missing table: ${stmt.table}`);
                }
                catch (stmtErr) {
                    console.error(`[SchemaSync] Error creating table ${stmt.table}:`, stmtErr?.message || stmtErr);
                }
            }
        }
        for (const patch of MISSING_COLUMN_PATCHES) {
            const tableKey = patch.table.toLowerCase();
            const colKey = `${tableKey}.${patch.column.toLowerCase()}`;
            if (existingTables.has(tableKey) && !existingColumns.has(colKey)) {
                try {
                    await db_1.default.query(`ALTER TABLE \`${patch.table}\` ADD COLUMN \`${patch.column}\` ${patch.definition}`);
                    existingColumns.add(colKey);
                    appliedPatches++;
                    console.log(`[SchemaSync] Added missing column: ${patch.table}.${patch.column}`);
                }
                catch (patchErr) {
                    console.error(`[SchemaSync] Error adding ${patch.table}.${patch.column}:`, patchErr?.message || patchErr);
                }
            }
        }
        if (existingTables.has('purchase_bills') && existingColumns.has('purchase_bills.photourl')) {
            try {
                await db_1.default.query('ALTER TABLE `purchase_bills` MODIFY COLUMN `photoUrl` TEXT NULL');
            }
            catch {
                // Ignore if already TEXT or lacks alter permission
            }
        }
        if (appliedPatches > 0) {
            console.log(`[SchemaSync] Applied ${appliedPatches} schema patch(es) to ${dbName}.`);
        }
    }
    catch (err) {
        console.error('[SchemaSync] Failed to verify/sync database schema:', err?.message || err);
    }
}
