// Payments entry point. Routes import ONLY this:   import { payments } from '../payments/index.js';
// Today it is the simulated provider. To go live later, add server/payments/razorpay.js exposing the same
// { name, charge, refund } interface and select it here (e.g. by PAYMENT_PROVIDER env var).
// Note: Razorpay's real flow is asynchronous (create order -> browser checkout -> verify signature), so the
// checkout/pass routes would call a create+verify pair instead of a single charge(); the route code that talks
// to the database (SQL functions checkout / reserve_pass / complete_auction_deal) does not change.
import { simulated } from './simulated.js';

export const payments = simulated;
