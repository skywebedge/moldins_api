import dotenv from 'dotenv';
dotenv.config();

import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'path';
import zlib from 'zlib';
import prisma from './prisma';
import pool from './db';
import { ensureSchema } from './utils/ensureSchema';

// Process-level error handling: Log errors without killing the server
process.on('unhandledRejection', (reason: any, promise: Promise<any>) => {
  console.error('[Process] Unhandled Promise Rejection at:', promise, 'reason:', reason);
});

process.on('uncaughtException', (error: Error) => {
  console.error('[Process] Uncaught Exception thrown:', error);
});

// Import route modules
import authRouter from './routes/auth';
import usersRouter from './routes/users';
import uploadRouter, { uploadsDir } from './routes/upload';
import productsRouter from './routes/products';
import rawMaterialsRouter from './routes/raw-materials';
import recipesRouter from './routes/recipes';
import partiesRouter from './routes/parties';
import materialEntriesRouter from './routes/material-entries';
import stockForecastRouter from './routes/stock-forecast';
import dailyProductionRouter from './routes/daily-production';
import breakageElectricityRouter from './routes/breakage-electricity';
import quotationsRouter from './routes/quotations';
import ordersRouter from './routes/orders';
import challansRouter from './routes/challans';
import attendanceRouter from './routes/attendance';
import rentalsRouter from './routes/rentals';
import maintenanceRouter from './routes/maintenance';
import itemIssuesRouter from './routes/item-issues';
import subContractorsRouter from './routes/sub-contractors';
import dailyExpensesRouter from './routes/daily-expenses';
import productionYieldRouter from './routes/production-yield';
import productionCapacityRouter from './routes/production-capacity';
import factoryDashboardRouter from './routes/factory-dashboard';
import partySummaryRouter from './routes/party-summary';
import moneyControlRouter from './routes/money-control';
import factoryReportsRouter from './routes/factory-reports';
import sitesRouter from './routes/sites';
import sitePurchasesRouter from './routes/site-purchases';
import contractorsRouter from './routes/contractors';
import measurementsRouter from './routes/measurements';
import sitePaymentsRouter from './routes/site-payments';
import vehiclesRouter from './routes/vehicles';
import siteOperationsRouter from './routes/site-operations';
import siteTechnicalRouter from './routes/site-technical';
import siteDashboardRouter from './routes/site-dashboard';
import siteMoneyControlRouter from './routes/site-money-control';
import siteReportsRouter from './routes/site-reports';
import settingsRouter from './routes/settings';
import purchaseBillsRouter from './routes/purchase-bills';
import paymentsRouter from './routes/payments';
import gstBillsRouter from './routes/gst-bills';
import storeConsumablesRouter from './routes/store-consumables';

const app = express();
const PORT = process.env.PORT || 5000;
const CLIENT_URL = process.env.CLIENT_URL || 'https://guptajiconstruction.com';

// Security headers
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

// Dynamic, production-ready CORS configuration
const allowedOrigins = [
  CLIENT_URL,
  'https://guptajiconstruction.com',
  'https://www.guptajiconstruction.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
].filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (cURL, server-side fetch, mobile apps)
      if (!origin) return callback(null, true);
      const cleanOrigin = origin.replace(/\/$/, '');
      const isAllowed =
        allowedOrigins.some((o) => o && o.replace(/\/$/, '') === cleanOrigin) ||
        cleanOrigin.endsWith('guptajiconstruction.com');
      if (isAllowed) {
        return callback(null, true);
      }
      return callback(null, true); // Fallback: allow with credentials
    },
    credentials: true,
  })
);

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// Performance monitor: Logs any API route taking > 300ms
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    if (duration > 300) {
      console.warn(
        `⚠️ [SLOW ROUTE] ${req.method} ${req.originalUrl} took ${duration}ms (status: ${res.statusCode})`
      );
    }
  });
  next();
});

// Built-in Gzip Compression middleware for JSON and text payloads > 1KB
app.use((req, res, next) => {
  const acceptEncoding = (req.headers['accept-encoding'] as string) || '';
  if (!acceptEncoding.includes('gzip')) return next();

  const originalSend = res.send.bind(res);
  res.send = (body: any): Response => {
    if (res.headersSent || !body) return originalSend(body);
    const contentType = String(res.getHeader('Content-Type') || '');
    const shouldCompress =
      typeof body === 'string' ||
      Buffer.isBuffer(body) ||
      contentType.includes('application/json');

    if (shouldCompress) {
      const buffer = Buffer.isBuffer(body)
        ? body
        : Buffer.from(typeof body === 'object' ? JSON.stringify(body) : String(body));

      if (buffer.length >= 1024) {
        try {
          const gzipped = zlib.gzipSync(buffer);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.removeHeader('Content-Length');
          return originalSend(gzipped);
        } catch {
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
const schemaReadyPromise = ensureSchema();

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
  res.json = (body: any) => {
    if (body && typeof body === 'object' && body.success === false) {
      const rawMsg = String(body.message || body.error || '');
      const isRawDbError =
        rawMsg.includes('prisma.') ||
        rawMsg.includes('PrismaClient') ||
        rawMsg.includes('does not exist in the current database') ||
        rawMsg.includes('Unknown column');
      if (isRawDbError) {
        body.message = 'Server database error occurred. Please retry in a moment.';
        if (body.error) delete body.error;
      } else if (!body.message) {
        body.message = body.error || 'Request failed';
      }
    }
    return originalJson(body);
  };
  next();
});

// Serve static uploads
app.use('/uploads', express.static(uploadsDir));

// Health check endpoint verifying MySQL2 pool and Prisma connectivity
app.get('/api/health', async (_req: Request, res: Response) => {
  const startTime = Date.now();
  let dbStatus = 'DISCONNECTED';
  let poolStatus = 'DISCONNECTED';
  let latencyMs = 0;

  try {
    // 1. Test shared MySQL2 pool connection with fast ping
    const [poolPing]: any = await Promise.race([
      pool.query('SELECT 1 as ping'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Pool ping timed out')), 4000)),
    ]);
    if (poolPing) poolStatus = 'CONNECTED';

    // 2. Test Prisma singleton connection
    await Promise.race([
      prisma.$queryRaw`SELECT 1 as ping`,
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
  } catch (error: any) {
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
app.use('/api/auth', authRouter);
app.use('/api/users', usersRouter);
app.use('/api/upload', uploadRouter);
app.use('/api/products', productsRouter);
app.use('/api/raw-materials', rawMaterialsRouter);
app.use('/api/recipes', recipesRouter);
app.use('/api/parties', partiesRouter);
app.use('/api/material-entries', materialEntriesRouter);
app.use('/api/stock-forecast', stockForecastRouter);
app.use('/api/daily-production', dailyProductionRouter);
app.use('/api/breakage-electricity', breakageElectricityRouter);
app.use('/api/quotations', quotationsRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/challans', challansRouter);
app.use('/api/challan', challansRouter);
app.use('/api/attendance', attendanceRouter);
app.use('/api/rentals', rentalsRouter);
app.use('/api/maintenance', maintenanceRouter);
app.use('/api/item-issues', itemIssuesRouter);
app.use('/api/sub-contractors', subContractorsRouter);
app.use('/api/daily-expenses', dailyExpensesRouter);
app.use('/api/production-yield', productionYieldRouter);
app.use('/api/production-capacity', productionCapacityRouter);
app.use('/api/factory-dashboard', factoryDashboardRouter);
app.use('/api/party-summary', partySummaryRouter);
app.use('/api/money-control', moneyControlRouter);
app.use('/api/factory-reports', factoryReportsRouter);
app.use('/api/sites', sitesRouter);
app.use('/api/site-purchases', sitePurchasesRouter);
app.use('/api/contractors', contractorsRouter);
app.use('/api/measurements', measurementsRouter);
app.use('/api/site-payments', sitePaymentsRouter);
app.use('/api/vehicles', vehiclesRouter);
app.use('/api/site-operations', siteOperationsRouter);
app.use('/api/site-technical', siteTechnicalRouter);
app.use('/api/site-dashboard', siteDashboardRouter);
app.use('/api/site-money-control', siteMoneyControlRouter);
app.use('/api/site-reports', siteReportsRouter);
app.use('/api/settings', settingsRouter);
app.use('/api/purchase-bills', purchaseBillsRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/gst-bills', gstBillsRouter);
app.use('/api/store-consumables', storeConsumablesRouter);

// Root ping
app.get('/', (_req: Request, res: Response) => {
  res.json({
    app: 'Moldins ERP Backend API',
    status: 'ACTIVE',
    healthEndpoint: '/api/health',
  });
});

// 404 Handler for undefined API routes (always return JSON, never HTML)
app.use('/api/*', (_req: Request, res: Response) => {
  return res.status(404).json({
    success: false,
    message: 'API route not found',
  });
});

// Global Express Error Handler: Catch any uncaught route error and return structured JSON
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  console.error(`[API Error] ${req.method} ${req.originalUrl}:`, err);
  if (res.headersSent) return;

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
  const closeServer = (cb: () => void) => {
    if (server && typeof server.close === 'function') server.close(cb);
    else cb();
  };
  closeServer(async () => {
    try {
      await pool.end();
      await prisma.$disconnect();
      console.log('[API] Closed MySQL pool and Prisma connections.');
      process.exit(0);
    } catch (err) {
      console.error('[API] Error closing DB connections:', err);
      process.exit(1);
    }
  });
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);

export default app;