"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resetDatabase = resetDatabase;
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const prisma_1 = __importDefault(require("../prisma"));
const ProductType = {
    BLOCK: 'BLOCK',
    TILE: 'TILE',
    KERBSTONE: 'KERBSTONE',
};
const client_1 = require("@prisma/client");
async function resetDatabase() {
    console.log('🧹 Performing clean database reset before seeding...');
    await prisma_1.default.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 0;');
    const tablesToClear = [
        'challanItem',
        'challanVehicle',
        'orderItem',
        'quotationItem',
        'recipeItem',
        'sitePurchaseItem',
        'auditLog',
        'attachment',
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
        'recipe',
        'product',
        'rawMaterial',
        'materialCategory',
        'party',
        'vehicle',
        'contractor',
        'site',
        'setting',
    ];
    for (const modelName of tablesToClear) {
        try {
            const model = prisma_1.default[modelName];
            if (model && typeof model.deleteMany === 'function') {
                await model.deleteMany({});
            }
        }
        catch (err) {
            console.warn(`! Note on ${modelName}:`, err.message);
        }
    }
    await prisma_1.default.$executeRawUnsafe('SET FOREIGN_KEY_CHECKS = 1;');
    await prisma_1.default.$executeRawUnsafe('UPDATE users SET assignedSiteIds = NULL;');
    console.log('✓ Database cleaned cleanly');
}
async function main() {
    console.log('====================================================');
    console.log('🚀 SEEDING MOLDINS ERP DEMO DATA (7-DAY REALISTIC)');
    console.log('====================================================\n');
    // 0. Clean reset to ensure re-runnability
    await resetDatabase();
    // 1. Seed 7 Department Users (1 per role)
    const defaultPassword = await bcryptjs_1.default.hash('Password@123', 12);
    const usersData = [
        {
            phone: '9876543210',
            name: 'Business Owner (Master Admin)',
            email: 'skywebedge@gmail.com',
            role: client_1.UserRole.OWNER,
        },
        {
            phone: '9876543211',
            name: 'Suresh Verma (Munshi/Accountant)',
            email: 'accountant@moldins.com',
            role: client_1.UserRole.ACCOUNTANT,
        },
        {
            phone: '9876543212',
            name: 'Vikram Singh (Factory Manager)',
            email: 'factory.manager@moldins.com',
            role: client_1.UserRole.FACTORY_MANAGER,
        },
        {
            phone: '9876543213',
            name: 'Rajesh Yadav (Store Keeper)',
            email: 'store@moldins.com',
            role: client_1.UserRole.STORE_KEEPER,
        },
        {
            phone: '9876543214',
            name: 'Manoj Kumar (Dispatch/Kanta)',
            email: 'dispatch@moldins.com',
            role: client_1.UserRole.DISPATCH_OPERATOR,
        },
        {
            phone: '9876543215',
            name: 'Anil Patel (Site Manager)',
            email: 'site.manager@moldins.com',
            role: client_1.UserRole.SITE_MANAGER,
        },
        {
            phone: '9876543216',
            name: 'Dinesh Gurjar (Site Supervisor)',
            email: 'supervisor@moldins.com',
            role: client_1.UserRole.SITE_SUPERVISOR,
        },
    ];
    for (const u of usersData) {
        await prisma_1.default.user.upsert({
            where: { phone: u.phone },
            update: {
                name: u.name,
                role: u.role,
                email: u.email,
                password: defaultPassword,
                isActive: true,
            },
            create: {
                phone: u.phone,
                name: u.name,
                email: u.email,
                password: defaultPassword,
                role: u.role,
                isActive: true,
            },
        });
    }
    console.log('✓ 7 Department Users seeded (Password: Password@123)');
    // 2. Seed Parties: 3 Clients, 2 Suppliers, 1 Sub-contractor
    const partiesData = [
        {
            name: 'Shree Infra Projects Ltd.',
            nameHindi: 'श्री इंफ्रा प्रोजेक्ट्स लिमिटेड',
            type: client_1.PartyType.CLIENT,
            phone: '9829012345',
            address: 'Plot 45, Industrial Area, Phase 2, Jaipur',
            gstin: '08AAAAA0000A1Z5',
            currentBalance: 0,
        },
        {
            name: 'Apex Buildtech Infra',
            nameHindi: 'एपेक्स बिल्डटेक इंफ्रा',
            type: client_1.PartyType.CLIENT,
            phone: '9829023456',
            address: 'Tower B, Civil Lines, Jaipur',
            gstin: '08ABCPQ1234M1Z2',
            currentBalance: 0,
        },
        {
            name: 'Skyline Developers & Contractors',
            nameHindi: 'स्काईलाइन डेवलपर्स एवं ठेकेदार',
            type: client_1.PartyType.CLIENT,
            phone: '9829034567',
            address: '12 Ring Road, Mansarovar, Jaipur',
            gstin: '08XYZAB5678K1Z9',
            currentBalance: 0,
        },
        {
            name: 'UltraTech Cement Agency',
            nameHindi: 'अल्ट्राटेक सीमेंट एजेंसी',
            type: client_1.PartyType.SUPPLIER,
            phone: '9829054321',
            address: 'Station Road, Warehouse 3, Jaipur',
            gstin: '08BBBBB1111B1Z2',
            currentBalance: 0,
        },
        {
            name: 'Bajrang Stone Crusher',
            nameHindi: 'बजरंग स्टोन क्रेशर',
            type: client_1.PartyType.SUPPLIER,
            phone: '9829098765',
            address: 'Mining Zone, Gate 1, Kotputli',
            gstin: '08CCCCC2222C1Z9',
            currentBalance: 0,
        },
        {
            name: 'Chhotelal Labour Thekedaar',
            nameHindi: 'छोटेलाल लेबर ठेकेदार',
            type: client_1.PartyType.SUB_CONTRACTOR,
            phone: '9414011223',
            address: 'Factory Labour Camp',
            currentBalance: 0,
        },
    ];
    const partyMap = new Map();
    for (const p of partiesData) {
        const created = await prisma_1.default.party.create({ data: p });
        partyMap.set(p.name, created.id);
    }
    console.log('✓ 5 Parties & Suppliers seeded');
    // 3. Seed Material Categories
    const categoriesData = [
        { name: 'Aggregates', nameHindi: 'गिट्टी (एग्रीगेट)' },
        { name: 'Sand', nameHindi: 'रेत (सैंड)' },
        { name: 'Binder', nameHindi: 'बाइंडर (सीमेंट / केमिकल)' },
        { name: 'Consumables', nameHindi: 'उपभोग्य सामान (ग्लव्स, नट-बोल्ट)' },
        { name: 'Equipment & Moulds', nameHindi: 'उपकरण एवं मोल्ड' },
        { name: 'Packing', nameHindi: 'पैकिंग सामग्री' },
        { name: 'Colour & Pigments', nameHindi: 'रंग (कलर / ऑक्साइड)' },
        { name: 'Tools', nameHindi: 'औजार' },
        { name: 'Electrical', nameHindi: 'विद्युत सामग्री' },
    ];
    const categoryMap = new Map();
    for (const cat of categoriesData) {
        const c = await prisma_1.default.materialCategory.create({ data: cat });
        categoryMap.set(cat.name, c.id);
    }
    console.log('✓ Material Categories seeded');
    // 4. Seed Raw Materials
    const rawMaterialsData = [
        {
            name: 'OPC 53 Cement',
            nameHindi: 'सीमेंट 53 ग्रेड',
            category: 'Binder',
            unit: client_1.MaterialUnit.KG,
            minStock: 5000,
            currentStock: 14000,
            avgPurchaseRate: 7.20,
        },
        {
            name: '20mm Aggregate',
            nameHindi: '20mm गिट्टी',
            category: 'Aggregates',
            unit: client_1.MaterialUnit.KG,
            minStock: 5000,
            currentStock: 12000,
            avgPurchaseRate: 0.95,
        },
        {
            name: '10mm Aggregate',
            nameHindi: '10mm गिट्टी',
            category: 'Aggregates',
            unit: client_1.MaterialUnit.KG,
            minStock: 5000,
            currentStock: 15000,
            avgPurchaseRate: 1.10,
        },
        {
            name: 'Crusher Sand',
            nameHindi: 'क्रेशर सैंड',
            category: 'Sand',
            unit: client_1.MaterialUnit.KG,
            minStock: 10000,
            currentStock: 25000,
            avgPurchaseRate: 0.85,
        },
        {
            name: 'Hardener Chemical',
            nameHindi: 'हार्डनर केमिकल',
            category: 'Binder',
            unit: client_1.MaterialUnit.GRAM,
            minStock: 25000,
            currentStock: 80000,
            avgPurchaseRate: 0.08,
        },
        {
            name: 'Hand Gloves',
            nameHindi: 'हैंड ग्लव्स (जोड़ी)',
            category: 'Consumables',
            unit: client_1.MaterialUnit.NOS,
            minStock: 50,
            currentStock: 120,
            avgPurchaseRate: 45.00,
        },
        {
            name: 'Loading Gloves',
            nameHindi: 'लोडिंग ग्लव्स (जोड़ी)',
            category: 'Consumables',
            unit: client_1.MaterialUnit.NOS,
            minStock: 50,
            currentStock: 80,
            avgPurchaseRate: 65.00,
        },
        {
            name: 'Plastic Moulds (Tile 10x10)',
            nameHindi: 'प्लास्टिक मोल्ड (10x10)',
            category: 'Equipment & Moulds',
            unit: client_1.MaterialUnit.NOS,
            minStock: 50,
            currentStock: 200,
            avgPurchaseRate: 180.00,
        },
        {
            name: 'Rubber Moulds (Tile 12x12)',
            nameHindi: 'रबर मोल्ड (12x12)',
            category: 'Equipment & Moulds',
            unit: client_1.MaterialUnit.NOS,
            minStock: 50,
            currentStock: 150,
            avgPurchaseRate: 240.00,
        },
    ];
    const materialMap = new Map();
    for (const rm of rawMaterialsData) {
        const categoryId = categoryMap.get(rm.category);
        if (!categoryId)
            continue;
        const created = await prisma_1.default.rawMaterial.create({
            data: {
                name: rm.name,
                nameHindi: rm.nameHindi,
                categoryId,
                unit: rm.unit,
                minStock: rm.minStock,
                currentStock: rm.currentStock,
                avgPurchaseRate: rm.avgPurchaseRate,
            },
        });
        materialMap.set(rm.name, created.id);
        await prisma_1.default.stockMovement.create({
            data: {
                itemType: client_1.StockItemType.RAW_MATERIAL,
                itemId: created.id,
                movementType: client_1.StockMovementType.ADJUSTMENT,
                quantity: rm.currentStock,
                unit: rm.unit,
                referenceType: 'OPENING_BALANCE',
                notes: 'Initial Demo Opening Stock',
                createdBy: 'SYSTEM_SEED',
            },
        });
    }
    console.log('✓ Raw Materials seeded with stocks & minimum levels');
    // 5. Seed 3 Factory Products
    const productsData = [
        {
            name: 'Tile 10"x10" M30',
            code: 'TILE-1010-M30',
            type: ProductType.TILE,
            size: '10" x 10"',
            length: 254,
            width: 254,
            thickness: 25,
            grade: client_1.ConcreteGrade.M30,
            sellingPrice: 36.00,
            minStock: 1000,
            currentStock: 2500,
            colour: 'Grey / Natural',
            designName: 'Checkered Anti-skid',
        },
        {
            name: 'Tile 12"x12" M40',
            code: 'TILE-1212-M40',
            type: ProductType.TILE,
            size: '12" x 12"',
            length: 304.8,
            width: 304.8,
            thickness: 30,
            grade: client_1.ConcreteGrade.M40,
            sellingPrice: 48.00,
            minStock: 1000,
            currentStock: 1800,
            colour: 'Red',
            designName: 'Plain Matt',
        },
        {
            name: 'Precast Kerbstone 300x300x100 M30',
            code: 'KERB-3030-M30',
            type: ProductType.KERBSTONE,
            size: '300x300x100mm',
            length: 300,
            width: 300,
            height: 100,
            grade: client_1.ConcreteGrade.M30,
            sellingPrice: 120.00,
            minStock: 200,
            currentStock: 600,
            colour: 'Grey',
            designName: 'Standard Road Kerb',
        },
    ];
    const productMap = new Map();
    for (const p of productsData) {
        const created = await prisma_1.default.product.create({ data: p });
        productMap.set(p.name, created.id);
        await prisma_1.default.stockMovement.create({
            data: {
                itemType: client_1.StockItemType.FINISHED_PRODUCT,
                itemId: created.id,
                movementType: client_1.StockMovementType.ADJUSTMENT,
                quantity: p.currentStock,
                unit: 'nos',
                referenceType: 'OPENING_BALANCE',
                notes: 'Initial Demo Finished Product Stock',
                createdBy: 'SYSTEM_SEED',
            },
        });
    }
    console.log('✓ 3 Factory Products seeded');
    // 6. Seed Recipes
    const tile1010Id = productMap.get('Tile 10"x10" M30');
    const tile1212Id = productMap.get('Tile 12"x12" M40');
    const kerbstoneId = productMap.get('Precast Kerbstone 300x300x100 M30');
    const cementId = materialMap.get('OPC 53 Cement');
    const agg20Id = materialMap.get('20mm Aggregate');
    const agg10Id = materialMap.get('10mm Aggregate');
    const crusherSandId = materialMap.get('Crusher Sand');
    const hardenerId = materialMap.get('Hardener Chemical');
    const recipes = [
        {
            name: 'Tile 10"x10" M30 Recipe',
            grade: client_1.ConcreteGrade.M30,
            productId: tile1010Id,
            targetUnit: 1.0,
            description: 'Owner-locked standard recipe for M30 tiles (approx 4.5kg per tile)',
            isLocked: true,
            items: [
                { rawMaterialId: cementId, quantity: 0.90, unit: 'kg' },
                { rawMaterialId: hardenerId, quantity: 15.0, unit: 'gram' },
                { rawMaterialId: agg10Id, quantity: 1.60, unit: 'kg' },
                { rawMaterialId: crusherSandId, quantity: 2.00, unit: 'kg' },
            ],
        },
        {
            name: 'Tile 12"x12" M40 Recipe',
            grade: client_1.ConcreteGrade.M40,
            productId: tile1212Id,
            targetUnit: 1.0,
            description: 'Owner-locked high-strength recipe for M40 tiles',
            isLocked: true,
            items: [
                { rawMaterialId: cementId, quantity: 1.10, unit: 'kg' },
                { rawMaterialId: hardenerId, quantity: 20.0, unit: 'gram' },
                { rawMaterialId: agg10Id, quantity: 1.50, unit: 'kg' },
                { rawMaterialId: crusherSandId, quantity: 1.90, unit: 'kg' },
            ],
        },
        {
            name: 'Kerbstone M30 Recipe',
            grade: client_1.ConcreteGrade.M30,
            productId: kerbstoneId,
            targetUnit: 1.0,
            description: 'Owner-locked recipe for precast roadside kerbstone',
            isLocked: true,
            items: [
                { rawMaterialId: cementId, quantity: 2.50, unit: 'kg' },
                { rawMaterialId: hardenerId, quantity: 35.0, unit: 'gram' },
                { rawMaterialId: agg10Id, quantity: 5.00, unit: 'kg' },
                { rawMaterialId: agg20Id, quantity: 4.00, unit: 'kg' },
                { rawMaterialId: crusherSandId, quantity: 6.00, unit: 'kg' },
            ],
        },
    ];
    for (const r of recipes) {
        await prisma_1.default.recipe.create({
            data: {
                name: r.name,
                grade: r.grade,
                productId: r.productId,
                targetUnit: r.targetUnit,
                description: r.description,
                isLocked: r.isLocked,
                items: {
                    create: r.items,
                },
            },
        });
    }
    console.log('✓ Recipes seeded for M30 & M40 products');
    // 7. Seed System Settings
    const defaultSettings = [
        {
            key: 'factory_aggregate_unit',
            value: { default: 'BOTH', conversionKgPerCft: 45.0 },
            description: 'Unit support for aggregates: KG, CFT, or BOTH with standard conversion',
            category: 'FACTORY',
        },
        {
            key: 'recipe_master_locked',
            value: { locked: true, editableRoles: ['OWNER'] },
            description: 'Locks recipe modifications exclusively to the Owner role',
            category: 'FACTORY',
        },
        {
            key: 'challan_extra_charges_mode',
            value: { defaultMode: 'FLAT', allowPerPiece: false },
            description: 'Default calculation mode for loading, transport, and unloading charges on delivery challan',
            category: 'FACTORY',
        },
        {
            key: 'order_po_meaning',
            value: { type: 'CLIENT_SALES_ORDER' },
            description: 'Designates Purchase Orders (PO) as sales orders received from clients',
            category: 'FACTORY',
        },
        {
            key: 'attendance_rate_basis',
            value: { defaultBasis: 'DAILY', halfDayFactor: 0.5 },
            description: 'Default basis for attendance wage calculation (Daily rate)',
            category: 'FACTORY',
        },
        {
            key: 'money_control_alert_thresholds',
            value: {
                recipeVariancePct: 5.0,
                weighbridgeVariancePct: 3.0,
                unreturnedItemDays: 7,
                dieselPerHourVariancePct: 10.0,
            },
            description: 'Threshold percentages for automated red-flag triggers in Owner Money Control',
            category: 'SECURITY',
        },
    ];
    for (const s of defaultSettings) {
        await prisma_1.default.setting.create({ data: s });
    }
    console.log('✓ System Settings seeded');
    // 8. Seed 2 Construction Sites
    const supervisorUser = await prisma_1.default.user.findFirst({ where: { phone: '9876543216' } });
    const sitesData = [
        {
            name: 'Highway Km 42 Widening & Pavement',
            nameHindi: 'हाईवे किमी 42 चौड़ीकरण एवं पेवमेंट कार्य',
            workOrderNo: 'NHAI/2026/HW-42-089',
            department: 'NHAI',
            orderValue: 45000000.0,
            tenderRateBelowAbove: -4.5,
            deductionPct: 5.0,
            deductionAmount: 2250000.0,
            netOrderValue: 42750000.0,
            startDate: new Date('2026-01-01'),
            completionDate: new Date('2026-12-31'),
            location: 'National Highway 48, Km 42-58 Stretch',
            assignedSupervisorId: supervisorUser?.id,
        },
        {
            name: 'Metro Yard Phase 2 Paver & Drain Works',
            nameHindi: 'मेट्रो यार्ड फेज 2 पेवर एवं नाली निर्माण',
            workOrderNo: 'DMRC/2026/MY-P2-401',
            department: 'DMRC',
            orderValue: 28000000.0,
            tenderRateBelowAbove: 2.0,
            deductionPct: 3.5,
            deductionAmount: 980000.0,
            netOrderValue: 27020000.0,
            startDate: new Date('2026-02-15'),
            completionDate: new Date('2026-11-30'),
            location: 'Metro Depot Area, Sector 12',
            assignedSupervisorId: supervisorUser?.id,
        },
    ];
    const siteMap = new Map();
    for (const s of sitesData) {
        const created = await prisma_1.default.site.create({ data: s });
        siteMap.set(s.workOrderNo, created.id);
        // Seed Milestones (I-VI)
        const milestonePercentages = [15.0, 20.0, 20.0, 20.0, 15.0, 10.0];
        const durationDays = (s.completionDate.getTime() - s.startDate.getTime()) / (1000 * 3600 * 24);
        const stepDays = durationDays / 6;
        for (let m = 1; m <= 6; m++) {
            const pct = milestonePercentages[m - 1];
            const mDate = new Date(s.startDate.getTime() + stepDays * m * (1000 * 3600 * 24));
            const mAmount = (s.orderValue * pct) / 100;
            await prisma_1.default.siteMilestone.create({
                data: {
                    siteId: created.id,
                    milestoneNumber: m,
                    name: `Milestone ${['I', 'II', 'III', 'IV', 'V', 'VI'][m - 1]}`,
                    date: mDate,
                    percentage: pct,
                    amount: mAmount,
                },
            });
        }
        // Seed Site Inventory Items
        const initialSiteItems = [
            { itemName: 'Concrete Mixer 10/7 Machine', currentStock: 2, minStock: 1, unit: 'nos', category: 'Machinery' },
            { itemName: 'Cement OPC 53 Bags (Site Store)', currentStock: 350, minStock: 100, unit: 'nos', category: 'Material' },
            { itemName: 'Iron Balti / Buckets', currentStock: 25, minStock: 10, unit: 'nos', category: 'Tools' },
            { itemName: 'Curing Water Pipes 100m', currentStock: 6, minStock: 2, unit: 'nos', category: 'Equipment' },
            { itemName: 'Paver Rubber Hammers', currentStock: 12, minStock: 5, unit: 'nos', category: 'Tools' },
            { itemName: 'Aluminium Floating Straight Edges', currentStock: 8, minStock: 4, unit: 'nos', category: 'Tools' },
        ];
        for (const itm of initialSiteItems) {
            await prisma_1.default.siteInventory.create({
                data: {
                    siteId: created.id,
                    ...itm,
                },
            });
        }
    }
    console.log('✓ 2 Construction Sites & Milestones seeded');
    // Assign site to supervisor
    const highwaySiteId = siteMap.get('NHAI/2026/HW-42-089');
    if (supervisorUser) {
        await prisma_1.default.user.update({
            where: { id: supervisorUser.id },
            data: { assignedSiteIds: [highwaySiteId] },
        });
    }
    // 9. Seed Contractors
    const contractorsData = [
        {
            name: 'Ramswaroop Earthmovers & Grading',
            nameHindi: 'रामस्वरूप अर्थमूवर्स एवं ग्रेडिंग',
            type: 'CONTRACTOR',
            phone: '9829033445',
            address: 'Near Highway Bypass, Km 38',
            pan: 'ABCDE1234F',
            gstin: '08ABCDE1234F1Z1',
            defaultRate: 450.0,
            totalMeasured: 225000.0,
            totalPaid: 150000.0,
            currentBalance: 75000.0,
        },
        {
            name: 'Shivshakti Paver Fitting Thekedaar',
            nameHindi: 'शिवशक्ति पेवर फिटिंग ठेकेदार',
            type: 'SUB_CONTRACTOR',
            phone: '9829077889',
            address: 'Labour Colony, Sector 9',
            defaultRate: 85.0,
            totalMeasured: 170000.0,
            totalPaid: 120000.0,
            currentBalance: 50000.0,
        },
        {
            name: 'Babu Khan Mason Group (Kerbstone Fixing)',
            nameHindi: 'बाबू खान मिस्त्री ग्रुप (कर्बस्टोन फिक्सिंग)',
            type: 'LABOUR',
            phone: '9414088990',
            defaultRate: 650.0,
            totalMeasured: 95000.0,
            totalPaid: 80000.0,
            currentBalance: 15000.0,
        },
    ];
    const contractorMap = new Map();
    for (const c of contractorsData) {
        const created = await prisma_1.default.contractor.create({ data: c });
        contractorMap.set(c.name, created.id);
    }
    console.log('✓ Contractors & Sub-contractors seeded');
    // 10. Seed Vehicles
    const vehiclesData = [
        {
            vehicleNumber: 'RJ-14-EA-1008',
            vehicleType: 'JCB 3DX Excavator',
            readingType: 'HOURS',
            ownerName: 'Moldins Infra (Company Owned)',
        },
        {
            vehicleNumber: 'RJ-14-GA-5421',
            vehicleType: 'Tata 1618 Tipper 10-Wheeler',
            readingType: 'KM',
            ownerName: 'Moldins Infra (Company Owned)',
        },
        {
            vehicleNumber: 'RJ-14-TA-9988',
            vehicleType: 'Mahindra 575 DI Tractor & Trolley',
            readingType: 'HOURS',
            ownerName: 'Shyamlal Tractor Service (Contract)',
        },
    ];
    const vehicleMap = new Map();
    for (const v of vehiclesData) {
        const created = await prisma_1.default.vehicle.create({ data: v });
        vehicleMap.set(v.vehicleNumber, created.id);
    }
    console.log('✓ Vehicles seeded');
    // 11. Seed Staff Members for Plant
    const staffMembers = [
        { name: 'Kallu Ram (Plant Helper)', role: 'Helper', dailyRate: 550 },
        { name: 'Ramesh Meena (Mixer Operator)', role: 'Operator', dailyRate: 750 },
        { name: 'Mukesh Sharma (Vibrator Tech)', role: 'Technician', dailyRate: 800 },
    ];
    const staffMap = new Map();
    for (const sm of staffMembers) {
        const created = await prisma_1.default.staff.create({
            data: {
                name: sm.name,
                role: sm.role,
                dailyRate: sm.dailyRate,
                salaryType: 'DAILY',
            },
        });
        staffMap.set(sm.name, created.id);
    }
    console.log('✓ Staff members seeded');
    // 12. Seed 7 Days of Historical Operations
    console.log('Seeding 7 Days of Historical Operational Data...');
    const now = new Date();
    const shreeInfraId = partyMap.get('Shree Infra Projects Ltd.');
    const ultraTechId = partyMap.get('UltraTech Cement Agency');
    const bajrangId = partyMap.get('Bajrang Stone Crusher');
    for (let dayOffset = 7; dayOffset >= 1; dayOffset--) {
        const dayDate = new Date(now.getTime() - dayOffset * 24 * 60 * 60 * 1000);
        dayDate.setHours(10, 0, 0, 0);
        // A. Daily Production entry (Tile 10x10)
        const pcsProduced = 1500 + (dayOffset % 3) * 100;
        const targetPcs = 1800;
        const perUnitPrice = 3.5;
        const labourAmount = pcsProduced * perUnitPrice;
        const balancePcs = targetPcs - pcsProduced;
        await prisma_1.default.dailyProduction.create({
            data: {
                productionDate: dayDate,
                productId: tile1010Id,
                grade: client_1.ConcreteGrade.M30,
                piecesProduced: pcsProduced,
                subContractLabour: 'Chhotelal Labour Thekedaar',
                perUnitPrice,
                labourAmount,
                targetPcs,
                balanceProduction: balancePcs,
                predictionRatio: (pcsProduced / targetPcs) * 100,
                cementUsedKg: pcsProduced * 0.9,
                hardenerUsedGram: pcsProduced * 15,
                aggregate10mm: pcsProduced * 1.6,
                crusherSand: pcsProduced * 2.0,
                glovesUsed: 2,
                createdBy: 'Vikram Singh (Factory Manager)',
            },
        });
        // B. Material Inward Entry (Cement or Aggregate)
        if (dayOffset % 2 === 0) {
            await prisma_1.default.materialEntry.create({
                data: {
                    entryType: client_1.MaterialEntryType.INWARD,
                    entryDate: dayDate,
                    challanNo: `INW-CEM-00${dayOffset}`,
                    supplierId: ultraTechId,
                    rawMaterialId: cementId,
                    quantity: 2500,
                    rate: 7.20,
                    amount: 2500 * 7.20,
                    vehicleNumber: 'RJ-14-GA-5421',
                    grossWeight: 8500,
                    emptyTrolley: 6000,
                    netWeight: 2500,
                    createdBy: 'Rajesh Yadav (Store Keeper)',
                },
            });
        }
        else {
            await prisma_1.default.materialEntry.create({
                data: {
                    entryType: client_1.MaterialEntryType.INWARD,
                    entryDate: dayDate,
                    challanNo: `INW-AGG-00${dayOffset}`,
                    supplierId: bajrangId,
                    rawMaterialId: agg10Id,
                    quantity: 4000,
                    rate: 1.10,
                    amount: 4000 * 1.10,
                    vehicleNumber: 'RJ-14-TA-9988',
                    grossWeight: 7200,
                    emptyTrolley: 3200,
                    netWeight: 4000,
                    createdBy: 'Rajesh Yadav (Store Keeper)',
                },
            });
        }
        // C. Delivery Challan (Outward dispatch)
        const challanPcs = 1200;
        const challanRate = 36.0;
        const itemsAmount = challanPcs * challanRate;
        const transportCharges = 2200;
        const totalAmount = itemsAmount + transportCharges;
        await prisma_1.default.deliveryChallan.create({
            data: {
                challanNo: `DC-2026-000${dayOffset}`,
                date: dayDate,
                partyId: shreeInfraId,
                paymentMode: client_1.PaymentMode.CREDIT,
                tractorOwnerName: 'Shyamlal Tractor Service',
                siteSupervisorName: 'Ramesh Sharma',
                siteSupervisorMobile: '9829011111',
                transportCharges,
                itemsAmount,
                totalAmount,
                createdBy: 'Manoj Kumar (Dispatch/Kanta)',
                vehicles: {
                    create: [
                        {
                            vehicleType: 'Tractor',
                            vehicleNumber: 'RJ-14-TA-9988',
                            grossWeight: 7500,
                            emptyTrolley: 3100,
                            netWeight: 4400,
                        },
                    ],
                },
                items: {
                    create: [
                        {
                            productId: tile1010Id,
                            pieces: challanPcs,
                            rate: challanRate,
                            amount: itemsAmount,
                        },
                    ],
                },
            },
        });
        // D. Staff Attendance
        for (const sm of staffMembers) {
            const sId = staffMap.get(sm.name);
            await prisma_1.default.attendance.create({
                data: {
                    staffId: sId,
                    date: dayDate,
                    status: client_1.AttendanceStatus.PRESENT,
                    inTime: '08:30',
                    outTime: '18:00',
                    dailyRate: sm.dailyRate,
                    payableAmount: sm.dailyRate,
                    paymentMode: client_1.PaymentMode.CASH,
                    paidAmount: sm.dailyRate,
                    createdBy: 'Suresh Verma (Munshi/Accountant)',
                },
            });
        }
        // E. Daily Factory & Site Expenses
        await prisma_1.default.dailyExpense.create({
            data: {
                expenseDate: dayDate,
                expenseHead: 'Staff Tea & Refreshment',
                amount: 350,
                paidBy: 'Suresh Verma (Munshi/Accountant)',
                paymentMode: client_1.PaymentMode.CASH,
                remarks: `Day -${dayOffset} Plant morning & evening tea`,
                createdBy: 'Suresh Verma (Munshi/Accountant)',
            },
        });
        await prisma_1.default.siteExpense.create({
            data: {
                siteId: highwaySiteId,
                date: dayDate,
                expenseType: dayOffset % 2 === 0 ? client_1.SiteExpenseType.FOOD_STAFF : client_1.SiteExpenseType.FOOD_OWNER,
                amount: dayOffset % 2 === 0 ? 1200 : 850,
                description: dayOffset % 2 === 0 ? 'Site staff mess lunch & dinner' : 'Site inspection hospitality',
                createdBy: 'Anil Patel (Site Manager)',
            },
        });
        // F. Vehicle Diesel Logs
        const openingH = 1200 + (7 - dayOffset) * 8;
        const closingH = openingH + 6.5;
        const dieselAdded = 25;
        const dieselUsed = 22;
        await prisma_1.default.vehicleLog.create({
            data: {
                vehicleId: vehicleMap.get('RJ-14-EA-1008'),
                siteId: highwaySiteId,
                date: dayDate,
                readingType: 'HOURS',
                openingReading: openingH,
                closingReading: closingH,
                runTotal: 6.5,
                dieselOpening: 40,
                dieselAdded,
                dieselClosing: 43,
                dieselUsed,
                petrolAmount: 0,
                paymentMode: 'CREDIT',
                driverName: 'Kallu Ram',
                createdBy: 'Dinesh Gurjar (Site Supervisor)',
            },
        });
    }
    console.log('✓ 7 Days of Historical Production, Inward, Challans, Attendance, Expenses & Diesel seeded');
    console.log('\n====================================================');
    console.log('✅ DEMO SEED COMPLETED SUCCESSFULLY!');
    console.log('All 7 roles are ready with password: Password@123');
    console.log('====================================================');
}
main()
    .catch((e) => {
    console.error('Seed execution error:', e);
    process.exit(1);
})
    .finally(async () => {
    await prisma_1.default.$disconnect();
});
