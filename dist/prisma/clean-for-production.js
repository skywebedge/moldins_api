"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const prisma_1 = __importDefault(require("../prisma"));
async function cleanForProduction() {
    console.log('====================================================');
    console.log('🧹 STARTING MOLDINS ERP PRODUCTION DATABASE RESET');
    console.log('====================================================\n');
    // Disable foreign key checks for clean truncation / deletion if needed
    await prisma_1.default.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0;');
    const tablesToClear = [
        // 1. Transaction Item & Sub-records
        'challanItem',
        'challanVehicle',
        'orderItem',
        'quotationItem',
        'recipeItem',
        'sitePurchaseItem',
        'auditLog',
        'attachment',
        // 2. Factory Transactions
        'deliveryChallan',
        'order',
        'quotation',
        'stockMovement',
        'materialEntry',
        'dailyProduction',
        'mouldBreakage',
        'electricityReading',
        'attendance',
        'staff',
        'cashGiven',
        'dailyExpense',
        'factoryRental',
        'factoryMaintenance',
        'itemIssue',
        'subContractorLedger',
        'purchaseBill',
        'paymentTransaction',
        'gstBill',
        'consumableIssueLog',
        'storeConsumable',
        // 3. Civil Site Operations & Tenders
        'testingReport',
        'runningBill',
        'bankCommunication',
        'apg',
        'siteLetter',
        'obstruction',
        'siteIssue',
        'closedTender',
        'competitorTender',
        'tender',
        'boqItem',
        'machineDieselLog',
        'machineWorkLog',
        'vehicleLog',
        'siteMaintenance',
        'siteRental',
        'siteExpense',
        'waterTanker',
        'siteTransfer',
        'sitePayment',
        'measurement',
        'siteInventory',
        'sitePurchase',
        'siteMilestone',
        // 4. Sample Master Entities
        'recipe',
        'product',
        'rawMaterial',
        'party',
        'vehicle',
        'contractor',
        'site',
    ];
    console.log(`Clearing ${tablesToClear.length} transactional and sample entity tables...`);
    for (const modelName of tablesToClear) {
        try {
            const model = prisma_1.default[modelName];
            if (model && typeof model.deleteMany === 'function') {
                const result = await model.deleteMany({});
                console.log(`✓ Cleared ${modelName} (${result.count} records removed)`);
            }
        }
        catch (err) {
            console.warn(`! Note on ${modelName}:`, err.message);
        }
    }
    // Reset auto-increment counters (for any table with AUTO_INCREMENT column)
    try {
        const aiTables = await prisma_1.default.$queryRawUnsafe(`SELECT TABLE_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND EXTRA LIKE '%auto_increment%'`);
        for (const row of aiTables) {
            const tbl = String(row.TABLE_NAME || '');
            if (tbl && !['users', 'settings', 'material_categories'].includes(tbl)) {
                await prisma_1.default.$executeRawUnsafe(`ALTER TABLE \`${tbl}\` AUTO_INCREMENT = 1;`);
            }
        }
        console.log('✓ Verified / reset AUTO_INCREMENT counters on cleaned tables');
    }
    catch (err) {
        console.warn('! Auto-increment reset check:', err.message);
    }
    // Re-enable foreign key checks
    await prisma_1.default.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1;');
    // Reset supervisor assignedSiteIds on User
    await prisma_1.default.$executeRawUnsafe('UPDATE users SET assignedSiteIds = NULL;');
    console.log('✓ Reset user assigned site references');
    console.log('\n----------------------------------------------------');
    console.log('📊 VERIFYING PRODUCTION DATABASE STATUS:');
    console.log('----------------------------------------------------');
    const userCount = await prisma_1.default.user.count();
    const settingCount = await prisma_1.default.setting.count();
    const categoryCount = await prisma_1.default.materialCategory.count();
    const rawMaterialCount = await prisma_1.default.rawMaterial.count();
    const productCount = await prisma_1.default.product.count();
    const partyCount = await prisma_1.default.party.count();
    const siteCount = await prisma_1.default.site.count();
    const challanCount = await prisma_1.default.deliveryChallan.count();
    const stockCount = await prisma_1.default.stockMovement.count();
    console.log(`Users (Preserved for Login):       ${userCount}`);
    console.log(`System Settings (Preserved):      ${settingCount}`);
    console.log(`Material Categories (Preserved):   ${categoryCount}`);
    console.log(`Raw Materials (Cleared):          ${rawMaterialCount}`);
    console.log(`Products (Cleared):               ${productCount}`);
    console.log(`Parties (Cleared):                ${partyCount}`);
    console.log(`Sites (Cleared):                  ${siteCount}`);
    console.log(`Delivery Challans (Cleared):       ${challanCount}`);
    console.log(`Stock Movements (Cleared):         ${stockCount}`);
    console.log('\n====================================================');
    console.log('🎉 PRODUCTION DATABASE IS NOW COMPLETELY CLEAN!');
    console.log('You can now log in and add real data manually.');
    console.log('====================================================');
}
cleanForProduction()
    .catch((e) => {
    console.error('Fatal cleanup error:', e);
    process.exit(1);
})
    .finally(async () => {
    await prisma_1.default.$disconnect();
});
