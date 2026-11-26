"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const helmet_1 = __importDefault(require("helmet"));
const cookie_parser_1 = __importDefault(require("cookie-parser"));
const prisma_1 = __importDefault(require("./prisma"));
const path_1 = __importDefault(require("path"));
const auth_1 = __importDefault(require("./routes/auth"));
const users_1 = __importDefault(require("./routes/users"));
const upload_1 = __importDefault(require("./routes/upload"));
const products_1 = __importDefault(require("./routes/products"));
const raw_materials_1 = __importDefault(require("./routes/raw-materials"));
const recipes_1 = __importDefault(require("./routes/recipes"));
const parties_1 = __importDefault(require("./routes/parties"));
const material_entries_1 = __importDefault(require("./routes/material-entries"));
const stock_forecast_1 = __importDefault(require("./routes/stock-forecast"));
const daily_production_1 = __importDefault(require("./routes/daily-production"));
const breakage_electricity_1 = __importDefault(require("./routes/breakage-electricity"));
const quotations_1 = __importDefault(require("./routes/quotations"));
const orders_1 = __importDefault(require("./routes/orders"));
const challans_1 = __importDefault(require("./routes/challans"));
const attendance_1 = __importDefault(require("./routes/attendance"));
const rentals_1 = __importDefault(require("./routes/rentals"));
const maintenance_1 = __importDefault(require("./routes/maintenance"));
const item_issues_1 = __importDefault(require("./routes/item-issues"));
const sub_contractors_1 = __importDefault(require("./routes/sub-contractors"));
const daily_expenses_1 = __importDefault(require("./routes/daily-expenses"));
const production_yield_1 = __importDefault(require("./routes/production-yield"));
const production_capacity_1 = __importDefault(require("./routes/production-capacity"));
const factory_dashboard_1 = __importDefault(require("./routes/factory-dashboard"));
const party_summary_1 = __importDefault(require("./routes/party-summary"));
const money_control_1 = __importDefault(require("./routes/money-control"));
const factory_reports_1 = __importDefault(require("./routes/factory-reports"));
const sites_1 = __importDefault(require("./routes/sites"));
const site_purchases_1 = __importDefault(require("./routes/site-purchases"));
const contractors_1 = __importDefault(require("./routes/contractors"));
const measurements_1 = __importDefault(require("./routes/measurements"));
const site_payments_1 = __importDefault(require("./routes/site-payments"));
const vehicles_1 = __importDefault(require("./routes/vehicles"));
const site_operations_1 = __importDefault(require("./routes/site-operations"));
const site_technical_1 = __importDefault(require("./routes/site-technical"));
const site_dashboard_1 = __importDefault(require("./routes/site-dashboard"));
const site_money_control_1 = __importDefault(require("./routes/site-money-control"));
const site_reports_1 = __importDefault(require("./routes/site-reports"));
const app = (0, express_1.default)();
const PORT = process.env.PORT || 5000;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:3000';
app.use((0, helmet_1.default)({
    crossOriginResourcePolicy: { policy: "cross-origin" }
}));
app.use((0, cors_1.default)({
    origin: [
        CLIENT_URL,
        'https://guptajiconstruction.com',
        'https://www.guptajiconstruction.com',
        'http://localhost:3000',
        'http://127.0.0.1:3000',
    ],
    credentials: true,
}));
app.use(express_1.default.json());
app.use((0, cookie_parser_1.default)());
// Serve static uploads
app.use('/uploads', express_1.default.static(path_1.default.join(process.cwd(), 'uploads')));
// Mount API routes
app.use('/api/auth', auth_1.default);
app.use('/api/users', users_1.default);
app.use('/api/upload', upload_1.default);
app.use('/api/products', products_1.default);
app.use('/api/raw-materials', raw_materials_1.default);
app.use('/api/recipes', recipes_1.default);
app.use('/api/parties', parties_1.default);
app.use('/api/material-entries', material_entries_1.default);
app.use('/api/stock-forecast', stock_forecast_1.default);
app.use('/api/daily-production', daily_production_1.default);
app.use('/api/breakage-electricity', breakage_electricity_1.default);
app.use('/api/quotations', quotations_1.default);
app.use('/api/orders', orders_1.default);
app.use('/api/challans', challans_1.default);
app.use('/api/attendance', attendance_1.default);
app.use('/api/rentals', rentals_1.default);
app.use('/api/maintenance', maintenance_1.default);
app.use('/api/item-issues', item_issues_1.default);
app.use('/api/sub-contractors', sub_contractors_1.default);
app.use('/api/daily-expenses', daily_expenses_1.default);
app.use('/api/production-yield', production_yield_1.default);
app.use('/api/production-capacity', production_capacity_1.default);
app.use('/api/factory-dashboard', factory_dashboard_1.default);
app.use('/api/party-summary', party_summary_1.default);
app.use('/api/money-control', money_control_1.default);
app.use('/api/factory-reports', factory_reports_1.default);
app.use('/api/sites', sites_1.default);
app.use('/api/site-purchases', site_purchases_1.default);
app.use('/api/contractors', contractors_1.default);
app.use('/api/measurements', measurements_1.default);
app.use('/api/site-payments', site_payments_1.default);
app.use('/api/vehicles', vehicles_1.default);
app.use('/api/site-operations', site_operations_1.default);
app.use('/api/site-technical', site_technical_1.default);
app.use('/api/site-dashboard', site_dashboard_1.default);
app.use('/api/site-money-control', site_money_control_1.default);
app.use('/api/site-reports', site_reports_1.default);
// Health check endpoint verifying database connectivity
app.get('/api/health', async (_req, res) => {
    try {
        // Perform raw ping and model count check
        await prisma_1.default.$queryRaw `SELECT 1`;
        const [userCount, productCount, materialCount, recipeCount, siteCount, contractorCount, vehicleCount] = await Promise.all([
            prisma_1.default.user.count(),
            prisma_1.default.product.count(),
            prisma_1.default.rawMaterial.count(),
            prisma_1.default.recipe.count(),
            prisma_1.default.site.count(),
            prisma_1.default.contractor.count(),
            prisma_1.default.vehicle.count(),
        ]);
        return res.json({
            success: true,
            server: 'Moldins Server is running',
            database: 'Moldins Database connected)',
            dbName: process.env.DB_NAME,
            port: PORT,
            stats: {
                users: userCount,
                products: productCount,
                rawMaterials: materialCount,
                recipes: recipeCount,
                sites: siteCount,
                contractors: contractorCount,
                vehicles: vehicleCount,
            },
            timestamp: new Date().toISOString(),
        });
    }
    catch (error) {
        console.error('Database connection error in /api/health:', error.message);
        return res.status(500).json({
            success: false,
            server: 'Moldins Server is running',
            database: 'Moldins Database disconnected)',
            error: process.env.NODE_ENV === 'development' ? error.message : 'Internal Server Error',
            timestamp: new Date().toISOString(),
        });
    }
});
// Root ping
app.get('/', (_req, res) => {
    res.json({
        app: 'Moldins ERP Backend API',
        status: 'ACTIVE',
        healthEndpoint: '/api/health',
    });
});
app.listen(PORT, () => {
    console.log(`[API] Moldins ERP backend port ${PORT} Running`);
});
exports.default = app;
