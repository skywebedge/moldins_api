import { z } from 'zod';
import { PaymentMode } from '@prisma/client';

/**
 * Normalizes UI payment mode variants (UPI, CHEQUE, RTGS, NEFT, etc.)
 * into valid Prisma PaymentMode enum values.
 */
export function paymentModeField(defaultMode: PaymentMode = PaymentMode.CASH) {
  return z
    .preprocess((val) => {
      if (val === undefined || val === null || String(val).trim() === '') {
        return defaultMode;
      }
      const up = String(val).toUpperCase().trim();
      if (up === 'UPI') return PaymentMode.ONLINE;
      if (up === 'CHEQUE' || up === 'RTGS' || up === 'NEFT' || up === 'DEBIT' || up === 'DEBIT CARD' || up === 'DEBIT_CARD') return PaymentMode.BANK;
      return up;
    }, z.nativeEnum(PaymentMode))
    .default(defaultMode);
}
