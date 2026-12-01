"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.prisma = void 0;
const client_1 = require("@prisma/client");
function createPrismaClient() {
    const client = new client_1.PrismaClient({
        log: [
            { emit: 'event', level: 'query' },
            { emit: 'stdout', level: 'error' },
            { emit: 'stdout', level: 'warn' },
        ],
    });
    // Query performance monitor: Logs any DB query taking > 300ms
    client.$use(async (params, next) => {
        const before = Date.now();
        const result = await next(params);
        const after = Date.now();
        const duration = after - before;
        if (duration > 300) {
            console.warn(`⚠️ [SLOW DB QUERY] ${params.model || 'Raw'}.${params.action} took ${duration}ms (target: <300ms)`);
        }
        return result;
    });
    return client;
}
exports.prisma = global.prisma || createPrismaClient();
// Always store singleton globally across requests and reloads
global.prisma = exports.prisma;
exports.default = exports.prisma;
