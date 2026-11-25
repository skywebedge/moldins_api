import { calculateProductionCapacity } from '../services/productionCapacity';
import prisma from '../prisma';

async function runCapacityUnitTests() {
  console.log('=== RUNNING PRODUCTION CAPACITY ENGINE UNIT TESTS ===\n');

  try {
    // 1. Fetch or create Tile 10"x10" M30 Product
    let product = await prisma.product.findFirst({
      where: { name: { contains: 'Tile 10' } },
      include: { recipes: { include: { items: { include: { rawMaterial: true } } } } },
    });

    if (!product) {
      console.log('Product Tile 10"x10" not found. Looking for any active product...');
      product = await prisma.product.findFirst({
        where: { deletedAt: null },
        include: { recipes: { include: { items: { include: { rawMaterial: true } } } } },
      });
    }

    if (!product) {
      console.error('FAIL: No products available in database to test.');
      return;
    }

    console.log(`Testing with Product: ${product.name} (ID: ${product.id})`);

    // 2. Test calculateProductionCapacity with 0 target
    const capZero = await calculateProductionCapacity(product.id, 0);
    console.log('Test 1 (0 Target): Possible Pieces =', capZero.possiblePieces, 'Limiting =', capZero.limitingMaterial?.name);

    // 3. Test calculateProductionCapacity with 5,000 target
    const cap5000 = await calculateProductionCapacity(product.id, 5000);
    console.log('Test 2 (5,000 Target): Target =', cap5000.targetPieces, 'Possible =', cap5000.possiblePieces);
    console.log('Material Shortages:');
    cap5000.materials.forEach((m) => {
      console.log(`  - ${m.materialName}: Stock = ${m.currentStock} ${m.unit}, Needed = ${m.neededForTarget} ${m.unit}, Shortage = ${m.shortage} ${m.unit}, Pieces = ${m.piecesPossible}`);
    });

    console.log('\n=== UNIT TESTS COMPLETED SUCCESSFULLY ===');
  } catch (err) {
    console.error('Error during unit test:', err);
  } finally {
    await prisma.$disconnect();
  }
}

runCapacityUnitTests();
