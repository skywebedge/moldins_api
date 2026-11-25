import dotenv from 'dotenv';
dotenv.config();

import prisma from '../prisma';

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
      if (prisma[m] && typeof prisma[m].count === 'function') {
        // @ts-ignore
        const count = await prisma[m].count({ where: { deletedAt: null } });
        console.log(`${m}: ${count}`);
      } else {
        console.log(`${m}: [model not found]`);
      }
    } catch {
      try {
        // @ts-ignore
        const countNoFilter = await prisma[m].count();
        console.log(`${m}: ${countNoFilter} (no deletedAt)`);
      } catch (err: any) {
        console.log(`${m}: ERROR (${err.message})`);
      }
    }
  }
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
