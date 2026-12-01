"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const exceljs_1 = __importDefault(require("exceljs"));
const prisma_1 = __importDefault(require("../prisma"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
// GET /api/site-reports/data - Aggregated reports data for Site Division
router.get('/data', auth_1.requireAuth, (0, auth_1.requirePermission)('canViewReports'), async (req, res) => {
    try {
        const siteId = req.query.siteId;
        const startDate = req.query.startDate ? new Date(req.query.startDate) : undefined;
        const endDate = req.query.endDate ? new Date(req.query.endDate) : undefined;
        const dateFilter = {};
        if (startDate && endDate) {
            dateFilter.gte = startDate;
            dateFilter.lte = endDate;
        }
        const siteWhere = siteId && siteId !== 'ALL' ? { siteId } : {};
        const directSiteWhere = siteId && siteId !== 'ALL' ? { id: siteId } : {};
        // Execute in controlled batches (max 3-4 queries per batch) with narrow select (no SELECT *)
        const [sites, purchases, contractors] = await Promise.all([
            prisma_1.default.site.findMany({
                where: { ...directSiteWhere, deletedAt: null },
                select: { id: true, name: true, workOrderNo: true, department: true, orderValue: true, status: true },
            }),
            prisma_1.default.sitePurchase.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: {
                    id: true,
                    siteId: true,
                    challanNo: true,
                    date: true,
                    supplierName: true,
                    totalAmount: true,
                    site: { select: { id: true, name: true } },
                    items: { select: { id: true, itemName: true, quantity: true, unit: true, rate: true, amount: true } },
                },
                orderBy: { date: 'desc' },
                take: 200,
            }),
            prisma_1.default.contractor.findMany({
                where: { deletedAt: null },
                select: {
                    id: true,
                    name: true,
                    nameHindi: true,
                    type: true,
                    phone: true,
                    measurements: {
                        where: {
                            ...siteWhere,
                            deletedAt: null,
                            ...(dateFilter.gte ? { date: dateFilter } : {}),
                        },
                        select: { amount: true },
                    },
                    payments: {
                        where: {
                            ...siteWhere,
                            deletedAt: null,
                            ...(dateFilter.gte ? { createdAt: dateFilter } : {}),
                        },
                        select: { totalAmount: true },
                    },
                },
            }),
        ]);
        const [measurements, payments, vehicleLogs, machineDieselLogs] = await Promise.all([
            prisma_1.default.measurement.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: {
                    id: true,
                    siteId: true,
                    date: true,
                    workDescription: true,
                    quantity: true,
                    unit: true,
                    amount: true,
                    contractor: { select: { id: true, name: true } },
                    site: { select: { id: true, name: true } },
                },
                orderBy: { date: 'desc' },
                take: 200,
            }),
            prisma_1.default.sitePayment.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { createdAt: dateFilter } : {}),
                },
                select: {
                    id: true,
                    siteId: true,
                    personName: true,
                    totalAmount: true,
                    paymentMode: true,
                    createdAt: true,
                    contractor: { select: { id: true, name: true } },
                    site: { select: { id: true, name: true } },
                },
                orderBy: { createdAt: 'desc' },
                take: 200,
            }),
            prisma_1.default.vehicleLog.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: {
                    id: true,
                    siteId: true,
                    date: true,
                    readingType: true,
                    runTotal: true,
                    dieselUsed: true,
                    petrolAmount: true,
                    driverName: true,
                    vehicle: { select: { id: true, vehicleNumber: true, vehicleType: true } },
                },
                orderBy: { date: 'desc' },
                take: 200,
            }),
            prisma_1.default.machineDieselLog.findMany({
                where: {
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: {
                    id: true,
                    machineName: true,
                    date: true,
                    dieselUsed: true,
                    operatingHours: true,
                },
                orderBy: { date: 'desc' },
                take: 200,
            }),
        ]);
        const [expenses, rentals, maintenances, waterTankers] = await Promise.all([
            prisma_1.default.siteExpense.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: {
                    id: true,
                    siteId: true,
                    date: true,
                    expenseType: true,
                    amount: true,
                    description: true,
                    site: { select: { id: true, name: true } },
                },
                orderBy: { date: 'desc' },
                take: 200,
            }),
            prisma_1.default.siteRental.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { fromDate: dateFilter } : {}),
                },
                select: { id: true, siteId: true, totalAmount: true },
                take: 200,
            }),
            prisma_1.default.siteMaintenance.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: { id: true, siteId: true, amount: true },
                take: 200,
            }),
            prisma_1.default.waterTanker.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: { id: true, siteId: true, totalAmount: true },
                take: 200,
            }),
        ]);
        const [transfers, inventories, runningBills] = await Promise.all([
            prisma_1.default.siteTransfer.findMany({
                where: {
                    ...(siteId && siteId !== 'ALL'
                        ? { OR: [{ fromSiteId: siteId }, { toSiteId: siteId }] }
                        : {}),
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: { id: true, toSiteId: true, amount: true },
                take: 200,
            }),
            prisma_1.default.siteInventory.findMany({
                where: { ...siteWhere, deletedAt: null },
                select: {
                    id: true,
                    siteId: true,
                    itemName: true,
                    category: true,
                    currentStock: true,
                    minStock: true,
                    unit: true,
                    site: { select: { id: true, name: true } },
                },
                orderBy: { itemName: 'asc' },
                take: 200,
            }),
            prisma_1.default.runningBill.findMany({
                where: {
                    ...siteWhere,
                    deletedAt: null,
                    ...(dateFilter.gte ? { date: dateFilter } : {}),
                },
                select: {
                    id: true,
                    siteId: true,
                    billNo: true,
                    date: true,
                    billedQty: true,
                    billedAmount: true,
                    paymentReceived: true,
                    billingBalance: true,
                    status: true,
                    site: { select: { id: true, name: true } },
                },
                orderBy: { date: 'desc' },
                take: 200,
            }),
        ]);
        // 1. Site Cost Summary Rollup
        const siteCostSummary = sites.map((site) => {
            const sPurchases = purchases
                .filter((p) => p.siteId === site.id)
                .reduce((s, p) => s + Number(p.totalAmount || 0), 0);
            const sPayments = payments
                .filter((p) => p.siteId === site.id)
                .reduce((s, p) => s + Number(p.totalAmount || 0), 0);
            const sRentals = rentals
                .filter((r) => r.siteId === site.id)
                .reduce((s, r) => s + Number(r.totalAmount || 0), 0);
            const sMaintenances = maintenances
                .filter((m) => m.siteId === site.id)
                .reduce((s, m) => s + Number(m.amount || 0), 0);
            const sExpenses = expenses
                .filter((e) => e.siteId === site.id)
                .reduce((s, e) => s + Number(e.amount || 0), 0);
            const sTankers = waterTankers
                .filter((t) => t.siteId === site.id)
                .reduce((s, t) => s + Number(t.totalAmount || 0), 0);
            const sTransfersIn = transfers
                .filter((t) => t.toSiteId === site.id)
                .reduce((s, t) => s + Number(t.amount || 0), 0);
            const totalCost = sPurchases + sPayments + sRentals + sMaintenances + sExpenses + sTankers + sTransfersIn;
            const orderVal = Number(site.orderValue || 0);
            const pctUsed = orderVal > 0 ? (totalCost / orderVal) * 100 : 0;
            return {
                siteId: site.id,
                siteName: site.name,
                workOrderNo: site.workOrderNo,
                department: site.department,
                orderValue: orderVal,
                purchasesCost: sPurchases,
                contractorCost: sPayments,
                rentalsCost: sRentals,
                maintenanceCost: sMaintenances,
                expensesCost: sExpenses,
                tankersCost: sTankers,
                transfersInCost: sTransfersIn,
                totalCost,
                pctUsed: Number(pctUsed.toFixed(2)),
            };
        });
        // 2. Contractor Balance Sheet
        const contractorBalanceSheet = contractors.map((c) => {
            const measured = c.measurements.reduce((s, m) => s + Number(m.amount || 0), 0);
            const paid = c.payments.reduce((s, p) => s + Number(p.totalAmount || 0), 0);
            const balance = measured - paid;
            return {
                id: c.id,
                name: c.name,
                nameHindi: c.nameHindi,
                type: c.type,
                phone: c.phone,
                measured,
                paid,
                balance,
            };
        });
        // 3. Vehicle & Diesel Summary
        const totalVehicleRun = vehicleLogs.reduce((s, v) => s + Number(v.runTotal || 0), 0);
        const totalVehicleDiesel = vehicleLogs.reduce((s, v) => s + Number(v.dieselUsed || 0), 0);
        const totalVehiclePetrol = vehicleLogs.reduce((s, v) => s + Number(v.petrolAmount || 0), 0);
        const totalMachineDiesel = machineDieselLogs.reduce((s, m) => s + Number(m.dieselUsed || 0), 0);
        const totalMachineHours = machineDieselLogs.reduce((s, m) => s + Number(m.operatingHours || 0), 0);
        // 4. Expenses Breakdown (Segregated Food: Owner vs Staff, Rent, Electricity)
        const foodOwnerTotal = expenses
            .filter((e) => e.expenseType === 'FOOD_OWNER')
            .reduce((s, e) => s + Number(e.amount || 0), 0);
        const foodStaffTotal = expenses
            .filter((e) => e.expenseType === 'FOOD_STAFF')
            .reduce((s, e) => s + Number(e.amount || 0), 0);
        const rentSpaceTotal = expenses
            .filter((e) => e.expenseType === 'RENT_SPACE')
            .reduce((s, e) => s + Number(e.amount || 0), 0);
        const electricityTotal = expenses
            .filter((e) => e.expenseType === 'ELECTRICITY')
            .reduce((s, e) => s + Number(e.amount || 0), 0);
        const miscExpenseTotal = expenses
            .filter((e) => e.expenseType === 'MISC')
            .reduce((s, e) => s + Number(e.amount || 0), 0);
        // 5. RA Bills Summary
        const totalBilled = runningBills.reduce((s, b) => s + Number(b.billedAmount || 0), 0);
        return res.json({
            success: true,
            data: {
                siteCostSummary,
                contractorBalanceSheet,
                vehicleDieselSummary: {
                    totalVehicleRun,
                    totalVehicleDiesel,
                    totalVehiclePetrol,
                    totalMachineDiesel,
                    totalMachineHours,
                    totalDieselAll: totalVehicleDiesel + totalMachineDiesel,
                    vehicleLogs,
                    machineDieselLogs,
                },
                expenseCategoryBreakdown: {
                    foodOwnerTotal,
                    foodStaffTotal,
                    rentSpaceTotal,
                    electricityTotal,
                    miscExpenseTotal,
                    totalExpense: foodOwnerTotal + foodStaffTotal + rentSpaceTotal + electricityTotal + miscExpenseTotal,
                    expenses,
                },
                inventories,
                runningBills,
                totalBilled,
                measurements,
                payments,
                purchases,
            },
        });
    }
    catch (error) {
        console.error('Error fetching site reports data:', error);
        return res.status(500).json({
            success: false,
            message: 'साइट रिपोर्ट डेटा लोड करने में त्रुटि',
            error: error.message,
        });
    }
});
// GET /api/site-reports/export-excel - Multi-tab professional Excel export
router.get('/export-excel', auth_1.requireAuth, (0, auth_1.requirePermission)('canViewReports'), async (req, res) => {
    try {
        const siteId = req.query.siteId;
        const siteWhere = siteId && siteId !== 'ALL' ? { siteId } : {};
        const directSiteWhere = siteId && siteId !== 'ALL' ? { id: siteId } : {};
        const [sites, contractors, vehicleLogs, expenses] = await Promise.all([
            prisma_1.default.site.findMany({
                where: { ...directSiteWhere, deletedAt: null },
                select: { name: true, workOrderNo: true, department: true, orderValue: true, status: true },
            }),
            prisma_1.default.contractor.findMany({
                where: { deletedAt: null },
                select: {
                    name: true,
                    type: true,
                    phone: true,
                    measurements: { where: { ...siteWhere, deletedAt: null }, select: { amount: true } },
                    payments: { where: { ...siteWhere, deletedAt: null }, select: { totalAmount: true } },
                },
            }),
            prisma_1.default.vehicleLog.findMany({
                where: { ...siteWhere, deletedAt: null },
                select: {
                    date: true,
                    driverName: true,
                    readingType: true,
                    runTotal: true,
                    dieselUsed: true,
                    petrolAmount: true,
                    vehicle: { select: { vehicleNumber: true } },
                },
                orderBy: { date: 'desc' },
                take: 500,
            }),
            prisma_1.default.siteExpense.findMany({
                where: { ...siteWhere, deletedAt: null },
                select: {
                    date: true,
                    expenseType: true,
                    description: true,
                    amount: true,
                    site: { select: { name: true } },
                },
                orderBy: { date: 'desc' },
                take: 500,
            }),
        ]);
        const workbook = new exceljs_1.default.Workbook();
        workbook.creator = 'Moldins ERP - Site Division';
        workbook.created = new Date();
        // Tab 1: Site Cost Summary
        const sheet1 = workbook.addWorksheet('साइट लागत सारांश');
        sheet1.columns = [
            { header: 'साइट का नाम (Site Name)', key: 'name', width: 30 },
            { header: 'वर्क ऑर्डर नं (WO No)', key: 'workOrderNo', width: 18 },
            { header: 'विभाग (Dept)', key: 'dept', width: 15 },
            { header: 'कुल ऑर्डर मूल्य (Order Value)', key: 'orderVal', width: 22 },
            { header: 'कुल खर्च (Total Expense)', key: 'expense', width: 22 },
            { header: 'उपयोग % (% Used)', key: 'pct', width: 15 },
            { header: 'स्थिति (Status)', key: 'status', width: 15 },
        ];
        sites.forEach((s) => {
            const orderVal = Number(s.orderValue || 0);
            sheet1.addRow({
                name: s.name,
                workOrderNo: s.workOrderNo,
                dept: s.department,
                orderVal,
                expense: 0,
                pct: '0%',
                status: s.status,
            });
        });
        // Tab 2: Contractor Balance Sheet
        const sheet2 = workbook.addWorksheet('ठेकेदार लेजर');
        sheet2.columns = [
            { header: 'ठेकेदार का नाम (Name)', key: 'name', width: 25 },
            { header: 'प्रकार (Type)', key: 'type', width: 18 },
            { header: 'मोबाइल (Phone)', key: 'phone', width: 16 },
            { header: 'कुल माप कार्य (Measured ₹)', key: 'measured', width: 20 },
            { header: 'कुल भुगतान (Paid ₹)', key: 'paid', width: 20 },
            { header: 'शेष बकाया (Balance ₹)', key: 'balance', width: 20 },
        ];
        contractors.forEach((c) => {
            const measured = c.measurements.reduce((s, m) => s + Number(m.amount || 0), 0);
            const paid = c.payments.reduce((s, p) => s + Number(p.totalAmount || 0), 0);
            sheet2.addRow({
                name: c.name,
                type: c.type === 'SUB_CONTRACTOR' ? 'पेटी ठेकेदार' : 'मुख्य ठेकेदार',
                phone: c.phone || '-',
                measured,
                paid,
                balance: measured - paid,
            });
        });
        // Tab 3: Vehicle & Diesel
        const sheet3 = workbook.addWorksheet('डीजल व वाहन रिपोर्ट');
        sheet3.columns = [
            { header: 'तारीख (Date)', key: 'date', width: 15 },
            { header: 'वाहन नंबर (Vehicle)', key: 'vehicle', width: 18 },
            { header: 'ड्राइवर (Driver)', key: 'driver', width: 18 },
            { header: 'रीडिंग प्रकार (Unit)', key: 'unit', width: 14 },
            { header: 'कुल रन (Run)', key: 'run', width: 15 },
            { header: 'डीजल खपत (Diesel Ltr)', key: 'diesel', width: 20 },
            { header: 'पेट्रोल खर्च (Petrol ₹)', key: 'petrol', width: 18 },
        ];
        vehicleLogs.forEach((v) => {
            sheet3.addRow({
                date: new Date(v.date).toLocaleDateString('en-IN'),
                vehicle: v.vehicle?.vehicleNumber || '-',
                driver: v.driverName || '-',
                unit: v.readingType,
                run: Number(v.runTotal || 0),
                diesel: Number(v.dieselUsed || 0),
                petrol: Number(v.petrolAmount || 0),
            });
        });
        // Tab 4: Expenses & Food Segregation
        const sheet4 = workbook.addWorksheet('खर्चे व भोजन विभाजन');
        sheet4.columns = [
            { header: 'तारीख (Date)', key: 'date', width: 15 },
            { header: 'साइट (Site)', key: 'site', width: 25 },
            { header: 'खर्च प्रकार (Category)', key: 'type', width: 20 },
            { header: 'विवरण (Description)', key: 'desc', width: 35 },
            { header: 'राशि (Amount ₹)', key: 'amount', width: 18 },
        ];
        expenses.forEach((e) => {
            sheet4.addRow({
                date: new Date(e.date).toLocaleDateString('en-IN'),
                site: e.site?.name || '-',
                type: e.expenseType,
                desc: e.description,
                amount: Number(e.amount || 0),
            });
        });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=moldins_site_report_${Date.now()}.xlsx`);
        await workbook.xlsx.write(res);
        res.end();
    }
    catch (error) {
        console.error('Error generating Excel report:', error);
        return res.status(500).json({
            success: false,
            message: 'एक्सेल रिपोर्ट निर्यात करने में त्रुटि',
            error: error.message,
        });
    }
});
exports.default = router;
