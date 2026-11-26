"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const prisma_1 = __importDefault(require("../prisma"));
async function main() {
    const models = [
        'user',
        'party',
        'product',
        'rawMaterial',
        'recipe',
        'productionBatch',
        'materialEntry',
        'breakageLog',
        'electricityReading',
        'quotation',
        'order',
        'deliveryChallan',
        'attendance',
        'factoryRental',
        'maintenanceLog',
        'itemIssue',
        'subContractorEntry',
        'expense',
        'siteMeasurement',
        'siteDieselEntry',
        'siteContractorPayment',
        'siteExpense',
        'siteObstruction',
        'siteTestingReport',
        'sitePurchase',
        'siteVehicleLog',
        'siteWaterTanker',
        'siteBankComm',
        'siteLetter',
        'siteCompetitor',
    ];
    console.log('--- TABLE RECORD COUNTS ---');
    for (const m of models) {
        try {
            // @ts-ignore
            if (prisma_1.default[m] && typeof prisma_1.default[m].count === 'function') {
                // @ts-ignore
                const count = await prisma_1.default[m].count({ where: { deletedAt: null } });
                console.log(`${m}: ${count}`);
            }
            else {
                console.log(`${m}: [model not found]`);
            }
        }
        catch {
            try {
                // @ts-ignore
                const countNoFilter = await prisma_1.default[m].count();
                console.log(`${m}: ${countNoFilter} (no deletedAt)`);
            }
            catch (err) {
                console.log(`${m}: ERROR (${err.message})`);
            }
        }
    }
}
main()
    .catch(console.error)
    .finally(() => prisma_1.default.$disconnect());
