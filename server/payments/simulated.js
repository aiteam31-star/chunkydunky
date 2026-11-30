// SIMULATED payment provider. No real money moves, no external service is called.
//
// Provider interface (keep these signatures when adding a real provider such as Razorpay):
//   charge({ amount, currency?, user, description?, metadata?, outcome?, card? })
//        -> { ok: true, provider: 'simulated', ref, amount, currency }
//        throws HttpError(402, 'PAYMENT_FAILED') when the payment is declined
//   refund(ref, amount?) -> { ok: true, provider, ref: <refund ref> }
//
// Deterministic ways to exercise the failure path (documented for the UI and tests):
//   - pass outcome: 'fail' (the request body's payment.outcome)
//   - or a test card number of 4000000000000002 (payment.card_number), like Stripe's decline test card
//
// Notes on the simulation:
//   - Card numbers are only compared, never stored or logged.
//   - refund() is idempotent per ref (a second refund of the same charge returns the first refund) and is a
//     harmless no-op for the "free" ref used when nothing was charged (a pass with amount 0).
//   - The idempotency memory is per server instance (fine for a simulation; a real provider enforces it server side).
import crypto from 'node:crypto';
import { HttpError } from '../lib/errors.js';

const ref = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('hex')}`;

export const FREE_REF = 'free';
const DECLINE_CARDS = new Set(['4000000000000002']);

// refund memory (bounded so a long-running dev server cannot grow forever)
const refunds = new Map();
const REFUND_MEMORY = 2000;

export const simulated = {
  name: 'simulated',

  async charge({ amount, currency = 'INR', outcome = 'success', card } = {}) {
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0 || n > 9_999_999_999) {
      throw new HttpError(422, 'VALIDATION', 'Invalid payment amount', [{ path: 'amount', message: 'Must be a positive amount' }]);
    }
    const declined = outcome === 'fail' || DECLINE_CARDS.has(String(card ?? '').replace(/[\s-]+/g, ''));
    if (declined) throw new HttpError(402, 'PAYMENT_FAILED', 'The payment was declined (simulated)');
    return { ok: true, provider: 'simulated', ref: ref('sim_pay'), amount: Math.round(n * 100) / 100, currency };
  },

  async refund(paymentRef, amount) {
    const key = String(paymentRef ?? '');
    if (!key || key === FREE_REF) return { ok: true, provider: 'simulated', ref: FREE_REF, refunded: key || null, amount: 0, skipped: true };
    const seen = refunds.get(key);
    if (seen) return { ...seen, duplicate: true };
    const out = { ok: true, provider: 'simulated', ref: ref('sim_rfnd'), refunded: key, amount: amount ?? null };
    refunds.set(key, out);
    if (refunds.size > REFUND_MEMORY) refunds.delete(refunds.keys().next().value);
    return out;
  },
};
