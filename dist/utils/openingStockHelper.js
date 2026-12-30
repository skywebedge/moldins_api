"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeMovementQty = normalizeMovementQty;
exports.computeSyncedStock = computeSyncedStock;
exports.getOpeningStockBalance = getOpeningStockBalance;
exports.setOpeningStockMovement = setOpeningStockMovement;
const client_1 = require("@prisma/client");
const prisma_1 = __importDefault(require("../prisma"));
const daily_production_1 = require("../routes/daily-production");
const material_entries_1 = require("../routes/material-entries");
function toDateKey(d) {
    if (!d)
        return '';
    const dt = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(dt.getTime()))
        return '';
    return dt.toISOString().slice(0, 10);
}
function normalizeMovementQty(qty, movUnit, targetUnit, kgConversionFactor) {
    const mU = (movUnit || '').trim().toUpperCase();
    const tU = (targetUnit || '').trim().toUpperCase();
    if (!mU || !tU || mU === tU)
        return qty;
    const cftToKg = kgConversionFactor && kgConversionFactor > 1 ? kgConversionFactor : 48;
    const bagToKg = kgConversionFactor && kgConversionFactor > 1 ? kgConversionFactor : 50;
    const isKg = (u) => u === 'KG' || u === 'KGS';
    const isGram = (u) => u === 'GRAM' || u === 'G' || u === 'GM' || u === 'GRAMS';
    const isTonne = (u) => u === 'TONNE' || u === 'TON' || u === 'MT';
    const isLitre = (u) => u === 'LITRE' || u === 'LITRES' || u === 'LTR' || u === 'L';
    const isMl = (u) => u === 'ML';
    const isBag = (u) => u === 'BAG' || u === 'BAGS';
    if (tU === 'CFT' && isKg(mU))
        return qty / cftToKg;
    if (tU === 'CFT' && isGram(mU))
        return qty / 1000 / cftToKg;
    if (tU === 'CFT' && isTonne(mU))
        return (qty * 1000) / cftToKg;
    if (isKg(tU) && mU === 'CFT')
        return qty * cftToKg;
    if (isKg(tU) && isGram(mU))
        return qty / 1000;
    if (isKg(tU) && isTonne(mU))
        return qty * 1000;
    if (isKg(tU) && isBag(mU))
        return qty * bagToKg;
    if (isGram(tU) && isKg(mU))
        return qty * 1000;
    if (isTonne(tU) && isKg(mU))
        return qty / 1000;
    if (isBag(tU) && isKg(mU))
        return qty / bagToKg;
    if (isBag(tU) && isGram(mU))
        return qty / 1000 / bagToKg;
    if (isLitre(tU) && isMl(mU))
        return qty / 1000;
    if (isMl(tU) && isLitre(mU))
        return qty * 1000;
    return qty;
}
/**
 * Computes synced stock from StockMovement ledger.
 * If an OPENING_STOCK entry exists, only movements on or after that opening date are added to it.
 */
async function computeSyncedStock(tx, itemType, itemId) {
    const movements = await tx.stockMovement.findMany({
        where: { itemType, itemId, deletedAt: null },
        select: {
            quantity: true,
            unit: true,
            referenceType: true,
            referenceId: true,
            createdAt: true,
        },
    });
    let targetUnit = 'KG';
    let kgFactor = 48;
    if (itemType === client_1.StockItemType.RAW_MATERIAL) {
        const rm = await tx.rawMaterial.findUnique({
            where: { id: itemId },
            select: { unit: true, kgConversionFactor: true },
        });
        if (rm?.unit)
            targetUnit = rm.unit;
        if (rm?.kgConversionFactor && Number(rm.kgConversionFactor) > 1) {
            kgFactor = Number(rm.kgConversionFactor);
        }
    }
    else {
        const prod = await tx.product.findUnique({
            where: { id: itemId },
            select: { unit: true },
        });
        if (prod?.unit)
            targetUnit = prod.unit;
    }
    const trackedRefTypes = new Set(['PRODUCTION', 'DAILY_PRODUCTION', 'DELIVERY_CHALLAN', 'MATERIAL_ENTRY', 'MOULD_BREAKAGE']);
    const orphanProdIds = movements.filter((m) => (m.referenceType === 'PRODUCTION' || m.referenceType === 'DAILY_PRODUCTION') && m.referenceId).map((m) => m.referenceId);
    const orphanChallanIds = movements.filter((m) => m.referenceType === 'DELIVERY_CHALLAN' && m.referenceId).map((m) => m.referenceId);
    const orphanEntryIds = movements.filter((m) => m.referenceType === 'MATERIAL_ENTRY' && m.referenceId).map((m) => m.referenceId);
    const orphanBreakageIds = movements.filter((m) => m.referenceType === 'MOULD_BREAKAGE' && m.referenceId).map((m) => m.referenceId);
    const [activeProds, activeChallans, activeEntries, activeBreakages] = await Promise.all([
        orphanProdIds.length ? tx.dailyProduction.findMany({ where: { id: { in: orphanProdIds }, deletedAt: null }, select: { id: true } }) : [],
        orphanChallanIds.length ? tx.deliveryChallan.findMany({ where: { id: { in: orphanChallanIds }, deletedAt: null }, select: { id: true } }) : [],
        orphanEntryIds.length ? tx.materialEntry.findMany({ where: { id: { in: orphanEntryIds }, deletedAt: null }, select: { id: true } }) : [],
        orphanBreakageIds.length ? tx.mouldBreakage.findMany({ where: { id: { in: orphanBreakageIds }, deletedAt: null }, select: { id: true } }) : [],
    ]);
    const activeRefSet = new Set([
        ...activeProds.map((p) => `PRODUCTION:${p.id}`),
        ...activeProds.map((p) => `DAILY_PRODUCTION:${p.id}`),
        ...activeChallans.map((c) => `DELIVERY_CHALLAN:${c.id}`),
        ...activeEntries.map((e) => `MATERIAL_ENTRY:${e.id}`),
        ...activeBreakages.map((b) => `MOULD_BREAKAGE:${b.id}`),
    ]);
    const openingMov = movements.find((m) => m.referenceType === 'OPENING_STOCK');
    if (!openingMov) {
        const total = movements.reduce((sum, m) => {
            const rk = m.referenceType && m.referenceId ? `${m.referenceType}:${m.referenceId}` : '';
            if (m.referenceType && trackedRefTypes.has(m.referenceType) && m.referenceId && !activeRefSet.has(rk)) {
                return sum;
            }
            return sum + normalizeMovementQty(Number(m.quantity) || 0, m.unit, targetUnit, kgFactor);
        }, 0);
        return new client_1.Prisma.Decimal(Math.round((total + Number.EPSILON) * 100) / 100);
    }
    const openingDateKey = toDateKey(openingMov.createdAt);
    const prodIds = movements.filter((m) => (m.referenceType === 'PRODUCTION' || m.referenceType === 'DAILY_PRODUCTION') && m.referenceId).map((m) => m.referenceId);
    const challanIds = movements.filter((m) => m.referenceType === 'DELIVERY_CHALLAN' && m.referenceId).map((m) => m.referenceId);
    const entryIds = movements.filter((m) => m.referenceType === 'MATERIAL_ENTRY' && m.referenceId).map((m) => m.referenceId);
    const breakageIds = movements.filter((m) => m.referenceType === 'MOULD_BREAKAGE' && m.referenceId).map((m) => m.referenceId);
    const [prods, challans, entries, breakages] = await Promise.all([
        prodIds.length ? tx.dailyProduction.findMany({ where: { id: { in: prodIds } }, select: { id: true, productionDate: true } }) : [],
        challanIds.length ? tx.deliveryChallan.findMany({ where: { id: { in: challanIds } }, select: { id: true, date: true } }) : [],
        entryIds.length ? tx.materialEntry.findMany({ where: { id: { in: entryIds } }, select: { id: true, entryDate: true } }) : [],
        breakageIds.length ? tx.mouldBreakage.findMany({ where: { id: { in: breakageIds } }, select: { id: true, breakageDate: true } }) : [],
    ]);
    const refDateMap = new Map();
    prods.forEach((p) => {
        const dk = toDateKey(p.productionDate);
        refDateMap.set(`PRODUCTION:${p.id}`, dk);
        refDateMap.set(`DAILY_PRODUCTION:${p.id}`, dk);
    });
    challans.forEach((c) => refDateMap.set(`DELIVERY_CHALLAN:${c.id}`, toDateKey(c.date)));
    entries.forEach((e) => refDateMap.set(`MATERIAL_ENTRY:${e.id}`, toDateKey(e.entryDate)));
    breakages.forEach((b) => refDateMap.set(`MOULD_BREAKAGE:${b.id}`, toDateKey(b.breakageDate)));
    let total = 0;
    for (const m of movements) {
        const rk = m.referenceType && m.referenceId ? `${m.referenceType}:${m.referenceId}` : '';
        if (m.referenceType && trackedRefTypes.has(m.referenceType) && m.referenceId && !activeRefSet.has(rk)) {
            continue;
        }
        const isOpening = m.referenceType === 'OPENING_STOCK';
        const movDate = (rk && refDateMap.get(rk)) || toDateKey(m.createdAt);
        if (!isOpening && openingDateKey && movDate && movDate < openingDateKey) {
            continue;
        }
        const qty = normalizeMovementQty(Number(m.quantity) || 0, m.unit, targetUnit, kgFactor);
        total += qty;
    }
    return new client_1.Prisma.Decimal(Math.round((total + Number.EPSILON) * 100) / 100);
}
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
    const { itemType, itemId, openingQty, unit, createdBy, notes, openingDate } = params;
    const cleanQty = Math.round((openingQty + Number.EPSILON) * 100) / 100;
    const resolvedDate = openingDate
        ? new Date(openingDate)
        : new Date('2000-01-01T00:00:00.000Z');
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
                createdAt: resolvedDate,
            },
        });
    }
    const updated = itemType === client_1.StockItemType.FINISHED_PRODUCT
        ? await (0, daily_production_1.syncProductStock)(tx, itemId)
        : await (0, material_entries_1.syncRawMaterialStock)(tx, itemId);
    return Number(updated);
}
