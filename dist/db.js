"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.pool = void 0;
exports.getDbPool = getDbPool;
const promise_1 = __importDefault(require("mysql2/promise"));
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
/**
 * Shared MySQL2 Connection Pool
 * Configured with keep-alive, connection limits, and auto-release
 * to prevent live-server connection exhaustion and zombie connections.
 */
let poolInstance = null;
function getDbPool() {
    if (!poolInstance) {
        const dbUrl = process.env.DATABASE_URL;
        if (dbUrl) {
            const parsed = new URL(dbUrl);
            poolInstance = promise_1.default.createPool({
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
        }
        else {
            poolInstance = promise_1.default.createPool({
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
exports.pool = getDbPool();
exports.default = exports.pool;
