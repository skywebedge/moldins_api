"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.paymentModeField = paymentModeField;
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
/**
 * Normalizes UI payment mode variants (UPI, CHEQUE, RTGS, NEFT, etc.)
 * into valid Prisma PaymentMode enum values.
 */
function paymentModeField(defaultMode = client_1.PaymentMode.CASH) {
    return zod_1.z
        .preprocess((val) => {
        if (val === undefined || val === null || String(val).trim() === '') {
            return defaultMode;
        }
        const up = String(val).toUpperCase().trim();
        if (up === 'UPI')
            return client_1.PaymentMode.ONLINE;
        if (up === 'CHEQUE' || up === 'RTGS' || up === 'NEFT' || up === 'DEBIT' || up === 'DEBIT CARD' || up === 'DEBIT_CARD')
            return client_1.PaymentMode.BANK;
        return up;
    }, zod_1.z.nativeEnum(client_1.PaymentMode))
        .default(defaultMode);
}
