"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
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
const zlib_1 = __importDefault(require("zlib"));
const prisma_1 = __importDefault(require("./prisma"));
const db_1 = __importDefault(require("./db"));
const ensureSchema_1 = require("./utils/ensureSchema");
// Process-level error handling: Log errors without killing the server
process.on('unhandledRejection', (reason, promise) => {
    console.error('[Process] Unhandled Promise Rejection at:', promise, 'reason:', reason);
});
process.on('uncaughtException', (error) => {
    console.error('[Process] Uncaught Exception thrown:', error);
});
// Import route modules
const auth_1 = __importDefault(require("./routes/auth"));
const users_1 = __importDefault(require("./routes/users"));
const upload_1 = __importStar(require("./routes/upload"));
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
const settings_1 = __importDefault(require("./routes/settings"));
const purchase_bills_1 = __importDefault(require("./routes/purchase-bills"));
const payments_1 = __importDefault(require("./routes/payments"));
const gst_bills_1 = __importDefault(require("./routes/gst-bills"));
const store_consumables_1 = __importDefault(require("./routes/store-consumables"));
const app = (0, express_1.default)();
const PORT = process.env.PORT || 5000;
const CLIENT_URL = process.env.CLIENT_URL || 'https://guptajiconstruction.com';
// Security headers
app.use((0, helmet_1.default)({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
}));
// Dynamic, production-ready CORS configuration
const allowedOrigins = [
    CLIENT_URL,
    'https://guptajiconstruction.com',
    'https://www.guptajiconstruction.com',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
].filter(Boolean);
app.use((0, cors_1.default)({
    origin: (origin, callback) => {
        // Allow requests with no origin (cURL, server-side fetch, mobile apps)
        if (!origin)
            return callback(null, true);
        const cleanOrigin = origin.replace(/\/$/, '');
        const isAllowed = allowedOrigins.some((o) => o && o.replace(/\/$/, '') === cleanOrigin) ||
            cleanOrigin.endsWith('guptajiconstruction.com');
        if (isAllowed) {
            return callback(null, true);
        }
        return callback(null, true); // Fallback: allow with credentials
    },
    credentials: true,
}));
app.use(express_1.default.json({ limit: '10mb' }));
app.use(express_1.default.urlencoded({ extended: true, limit: '10mb' }));
app.use((0, cookie_parser_1.default)());
// Performance monitor: Logs any API route taking > 300ms
app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
        const duration = Date.now() - start;
        if (duration > 300) {
            console.warn(`⚠️ [SLOW ROUTE] ${req.method} ${req.originalUrl} took ${duration}ms (status: ${res.statusCode})`);
        }
    });
    next();
});
// Built-in Gzip Compression middleware for JSON and text payloads > 1KB
app.use((req, res, next) => {
    const acceptEncoding = req.headers['accept-encoding'] || '';
    if (!acceptEncoding.includes('gzip'))
        return next();
    const originalSend = res.send.bind(res);
    res.send = (body) => {
        if (res.headersSent || !body)
            return originalSend(body);
        const contentType = String(res.getHeader('Content-Type') || '');
        const shouldCompress = typeof body === 'string' ||
            Buffer.isBuffer(body) ||
            contentType.includes('application/json');
        if (shouldCompress) {
            const buffer = Buffer.isBuffer(body)
                ? body
                : Buffer.from(typeof body === 'object' ? JSON.stringify(body) : String(body));
            if (buffer.length >= 1024) {
                try {
                    const gzipped = zlib_1.default.gzipSync(buffer);
                    res.setHeader('Content-Encoding', 'gzip');
                    res.setHeader('Vary', 'Accept-Encoding');
                    res.removeHeader('Content-Length');
                    return originalSend(gzipped);
                }
                catch {
                    return originalSend(body);
                }
            }
        }
        return originalSend(body);
    };
    next();
});
// Disable HTTP caching on all API responses so clients always see fresh real-time ERP data
app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
});
// Enforce max 15-second request timeout to prevent hanging connections
app.use((req, res, next) => {
    res.setTimeout(15000, () => {
        if (!res.headersSent) {
            console.warn(`[Timeout] Request ${req.method} ${req.originalUrl} exceeded 15s limit.`);
            res.status(504).json({
                success: false,
                message: 'Request timed out on server (exceeded 15s limit). Please retry.',
            });
        }
    });
    next();
});
// Ensure missing columns/tables are patched automatically at startup before API queries run
const schemaReadyPromise = (0, ensureSchema_1.ensureSchema)();
app.use('/api', async (req, _res, next) => {
    if (req.path !== '/health') {
        await schemaReadyPromise;
    }
    next();
});
// Response normalization middleware: guarantees every error response has { success: false, message: ... }
// and prevents raw Prisma/SQL internals from leaking to end-user toast alerts
app.use((_req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => {
        if (body && typeof body === 'object' && body.success === false) {
            const rawMsg = String(body.message || body.error || '');
            const isRawDbError = rawMsg.includes('prisma.') ||
                rawMsg.includes('PrismaClient') ||
                rawMsg.includes('does not exist in the current database') ||
                rawMsg.includes('Unknown column');
            if (isRawDbError) {
                body.message = 'Server database error occurred. Please retry in a moment.';
                if (body.error)
                    delete body.error;
            }
            else if (!body.message) {
                body.message = body.error || 'Request failed';
            }
        }
        return originalJson(body);
    };
    next();
});
// Serve static uploads
app.use('/uploads', express_1.default.static(upload_1.uploadsDir));
// Health check endpoint verifying MySQL2 pool and Prisma connectivity
app.get('/api/health', async (_req, res) => {
    const startTime = Date.now();
    let dbStatus = 'DISCONNECTED';
    let poolStatus = 'DISCONNECTED';
    let latencyMs = 0;
    try {
        // 1. Test shared MySQL2 pool connection with fast ping
        const [poolPing] = await Promise.race([
            db_1.default.query('SELECT 1 as ping'),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Pool ping timed out')), 4000)),
        ]);
        if (poolPing)
            poolStatus = 'CONNECTED';
        // 2. Test Prisma singleton connection
        await Promise.race([
            prisma_1.default.$queryRaw `SELECT 1 as ping`,
            new Promise((_, reject) => setTimeout(() => reject(new Error('Prisma ping timed out')), 4000)),
        ]);
        dbStatus = 'CONNECTED';
        latencyMs = Date.now() - startTime;
        return res.status(200).json({
            success: true,
            status: 'UP',
            server: 'Moldins ERP Backend API is running',
            database: dbStatus,
            pool: poolStatus,
            latency: `${latencyMs}ms`,
            dbName: process.env.DB_NAME || 'u375537273_moldins_erp',
            port: PORT,
            timestamp: new Date().toISOString(),
        });
    }
    catch (error) {
        console.error('Database connection error in /api/health:', error.message);
        return res.status(503).json({
            success: false,
            status: 'DOWN',
            server: 'Moldins ERP Backend API running',
            database: dbStatus,
            pool: poolStatus,
            message: 'Database connection failed',
            error: error.message,
            timestamp: new Date().toISOString(),
        });
    }
});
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
app.use('/api/challan', challans_1.default);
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
app.use('/api/settings', settings_1.default);
app.use('/api/purchase-bills', purchase_bills_1.default);
app.use('/api/payments', payments_1.default);
app.use('/api/gst-bills', gst_bills_1.default);
app.use('/api/store-consumables', store_consumables_1.default);
// Root ping
app.get('/', (_req, res) => {
    res.json({
        app: 'Moldins ERP Backend API',
        status: 'ACTIVE',
        healthEndpoint: '/api/health',
    });
});
// 404 Handler for undefined API routes (always return JSON, never HTML)
app.use('/api/*', (_req, res) => {
    return res.status(404).json({
        success: false,
        message: 'API route not found',
    });
});
// Global Express Error Handler: Catch any uncaught route error and return structured JSON
app.use((err, req, res, _next) => {
    console.error(`[API Error] ${req.method} ${req.originalUrl}:`, err);
    if (res.headersSent)
        return;
    const statusCode = typeof err.status === 'number' ? err.status : 500;
    return res.status(statusCode).json({
        success: false,
        message: err.message || 'Internal server error',
        error: process.env.NODE_ENV === 'development' ? err.stack : undefined,
    });
});
// Always call listen() - Hostinger Node.js hosting does not support the
// `require.main === module` guard, so the server must start unconditionally.
const server = app.listen(PORT, () => {
    console.log(`[API] Moldins ERP backend running on port ${PORT}`);
});
// Graceful shutdown handling
const gracefulShutdown = async () => {
    console.log('[API] Gracefully shutting down...');
    const closeServer = (cb) => {
        if (server && typeof server.close === 'function')
            server.close(cb);
        else
            cb();
    };
    closeServer(async () => {
        try {
            await db_1.default.end();
            await prisma_1.default.$disconnect();
            console.log('[API] Closed MySQL pool and Prisma connections.');
            process.exit(0);
        }
        catch (err) {
            console.error('[API] Error closing DB connections:', err);
            process.exit(1);
        }
    });
};
process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
exports.default = app;
