import { PrismaClient } from '@prisma/client';

declare global {
  // eslint-disable-next-line no-var
  var prisma: PrismaClient | undefined;
}

function createPrismaClient(): PrismaClient {
  const client = new PrismaClient({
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
      console.warn(
        `⚠️ [SLOW DB QUERY] ${params.model || 'Raw'}.${params.action} took ${duration}ms (target: <300ms)`
      );
    }
    return result;
  });

  return client;
}

export const prisma = global.prisma || createPrismaClient();

// Always store singleton globally across requests and reloads
global.prisma = prisma;

export default prisma;
