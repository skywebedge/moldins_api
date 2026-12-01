import mysql, { Pool } from 'mysql2/promise';
import dotenv from 'dotenv';
dotenv.config();

/**
 * Shared MySQL2 Connection Pool
 * Configured with keep-alive, connection limits, and auto-release
 * to prevent live-server connection exhaustion and zombie connections.
 */
let poolInstance: Pool | null = null;

export function getDbPool(): Pool {
  if (!poolInstance) {
    const dbUrl = process.env.DATABASE_URL;
    if (dbUrl) {
      const parsed = new URL(dbUrl);
      poolInstance = mysql.createPool({
        host: parsed.hostname || '127.0.0.1',
        port: Number(parsed.port) || 3306,
        user: decodeURIComponent(parsed.username || 'root'),
        password: decodeURIComponent(parsed.password || ''),
        database: parsed.pathname.replace(/^\//, '') || 'moldins_erp',
        waitForConnections: true,
        connectionLimit: 10,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
        queueLimit: 0,
        connectTimeout: 15000,
      });
    } else {
      poolInstance = mysql.createPool({
        host: process.env.DB_HOST || '127.0.0.1',
        port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER || 'u375537273_moldins_user',
        password: process.env.DB_PASSWORD || 'Moldins@ERP2026#Secure',
        database: process.env.DB_NAME || 'u375537273_moldins_erp',
        waitForConnections: true,
        connectionLimit: 10,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
        queueLimit: 0,
        connectTimeout: 15000,
      });
    }

    console.log('[DB] Shared MySQL2 connection pool initialized (limit: 10, keepAlive: true)');
  }
  return poolInstance;
}

export const pool = getDbPool();
export default pool;
