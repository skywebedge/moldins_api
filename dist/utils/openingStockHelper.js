"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getOpeningStockBalance = getOpeningStockBalance;
exports.setOpeningStockMovement = setOpeningStockMovement;
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const daily_production_1 = require("../routes/daily-production");
const material_entries_1 = require("../routes/material-entries");
/**
 * Returns the current OPENING_STOCK ledger sum for a finished product or raw material.
 */
async function getOpeningStockBalance(itemType, itemId) {
    const res = await prisma_1.default.stockMovement.aggregate({
        where: {
            itemType,
            itemId,
            referenceType: 'OPENING_STOCK',
            deletedAt: null,
        },
        _sum: { quantity: true },
    });
    return Number(res._sum.quantity || 0);
}
/**
 * Replaces the OPENING_STOCK ledger entry for an item inside a transaction and re-syncs currentStock.
 */
async function setOpeningStockMovement(tx, params) {
    const { itemType, itemId, openingQty, unit, createdBy, notes } = params;
    const cleanQty = Math.round((openingQty + Number.EPSILON) * 100) / 100;
    await tx.stockMovement.deleteMany({
        where: {
            itemType,
            itemId,
            referenceType: 'OPENING_STOCK',
            referenceId: itemId,
        },
    });
    if (cleanQty !== 0) {
        await tx.stockMovement.create({
            data: {
                itemType,
                itemId,
                movementType: client_1.StockMovementType.ADJUSTMENT,
                quantity: new client_1.Prisma.Decimal(cleanQty),
                unit,
                referenceType: 'OPENING_STOCK',
                referenceId: itemId,
                notes: notes || `Initial opening stock (${cleanQty} ${unit})`,
                createdBy: createdBy || 'Factory Manager',
                createdAt: new Date('2000-01-01T00:00:00.000Z'),
            },
        });
    }
    const updated = itemType === client_1.StockItemType.FINISHED_PRODUCT
        ? await (0, daily_production_1.syncProductStock)(tx, itemId)
        : await (0, material_entries_1.syncRawMaterialStock)(tx, itemId);
    return Number(updated);
}
