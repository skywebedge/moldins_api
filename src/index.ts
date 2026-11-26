import dotenv from 'dotenv';
dotenv.config();

import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import prisma from './prisma';
import path from 'path';
import authRouter from './routes/auth';
import usersRouter from './routes/users';
import uploadRouter from './routes/upload';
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

const app = express();
const PORT = process.env.PORT || 5000;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:3000';

app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" }
}));
app.use(
  cors({
    origin: [
      CLIENT_URL,
      'https://guptajiconstruction.com',
      'https://www.guptajiconstruction.com',
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ],
    credentials: true,
  })
);
app.use(express.json());
app.use(cookieParser());

// Serve static uploads
app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')));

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

// Health check endpoint verifying database connectivity
app.get('/api/health', async (_req: Request, res: Response) => {
  try {
    // Perform raw ping and model count check
    await prisma.$queryRaw`SELECT 1`;
    const [userCount, productCount, materialCount, recipeCount, siteCount, contractorCount, vehicleCount] =
      await Promise.all([
        prisma.user.count(),
        prisma.product.count(),
        prisma.rawMaterial.count(),
        prisma.recipe.count(),
        prisma.site.count(),
        prisma.contractor.count(),
        prisma.vehicle.count(),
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
  } catch (error: any) {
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
app.get('/', (_req: Request, res: Response) => {
  res.json({
    app: 'Moldins ERP Backend API',
    status: 'ACTIVE',
    healthEndpoint: '/api/health',
  });
});

app.listen(PORT, () => {
  console.log(`[API] Moldins ERP backend port ${PORT} Running`);
});

export default app;
