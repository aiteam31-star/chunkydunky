// One error type for the whole API. Throw HttpError anywhere (Express 5 forwards
// rejected promises from async handlers to the error handler automatically).
//
// Response body for every error:  { "error": { "code": "SOME_CODE", "message": "Human text", "details": {...}? } }

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest   = (msg = 'Bad request', details) => new HttpError(400, 'BAD_REQUEST', msg, details);
export const unauthorized = (msg = 'Sign in required') => new HttpError(401, 'UNAUTHENTICATED', msg);
export const forbidden    = (msg = 'You do not have access to this') => new HttpError(403, 'FORBIDDEN', msg);
export const notFound     = (msg = 'Not found') => new HttpError(404, 'NOT_FOUND', msg);
export const conflict     = (code = 'CONFLICT', msg = 'Conflict', details) => new HttpError(409, code, msg, details);
export const invalid      = (msg = 'Invalid input', details) => new HttpError(422, 'VALIDATION', msg, details);

// HTTP status for each business-rule code raised by the SQL functions (RAISE EXCEPTION '<CODE>').
// Any code not listed here becomes 409.
export const CODE_STATUS = {
  NOT_FOUND: 404,
  FORBIDDEN: 403, OWN_ITEM: 403, NO_PASS: 403,
  VALIDATION: 422, OFFER_ABOVE_PRICE: 422, OFFER_TOO_LOW: 422, BID_TOO_LOW: 422, AMOUNT_MISMATCH: 422,
  NO_ADMIN: 500,
};

// Friendly default messages (clients should show these or their own copy keyed by `code`).
export const CODE_MESSAGE = {
  NOT_FOUND: 'Not found',
  FORBIDDEN: 'You do not have access to this',
  OWN_ITEM: 'You cannot do this with your own item',
  NO_PASS: 'You need a pass for this auction before you can bid',
  VALIDATION: 'Invalid input',
  OFFER_ABOVE_PRICE: 'An offer cannot be higher than the list price',
  OFFER_TOO_LOW: 'That offer is too low to send',
  BID_TOO_LOW: 'Your bid is below the minimum next bid',
  AMOUNT_MISMATCH: 'The amount does not match',
  OFFER_EXISTS: 'You already have an active negotiation for this item',
  ITEM_UNAVAILABLE: 'This item is no longer available',
  IN_AUCTION: 'This item is in an auction and cannot be negotiated right now',
  DEAL_INVALID: 'That deal does not apply to this item',
  DEAL_EXPIRED: 'The negotiated price has expired',
  CART_INVALID: 'Some items in your cart are no longer available',
  EMPTY_CART: 'Your cart is empty',
  TOTAL_MISMATCH: 'The total changed, please review your cart',
  THREAD_CLOSED: 'This negotiation is closed',
  NOT_YOUR_TURN: 'Waiting for the other person to respond',
  THREAD_NOT_NEGOTIABLE: 'This conversation cannot be negotiated',
  NOT_AUCTION_DEAL: 'This is not an auction deal',
  ALREADY_HAS_PASS: 'You already have a pass for this auction',
  AUCTION_ENDED: 'This auction has ended',
  AUCTION_NOT_LIVE: 'This auction has not started yet',
  LOT_ENDED: 'Bidding on this lot has ended',
  ALREADY_LEADING: 'You are already the highest bidder',
  BAD_STATE: 'That action is not allowed in the current state',
  HAS_PASSES: 'Passes have already been sold for this auction',
  NO_LOTS: 'Add at least one lot first',
  PAYMENT_FAILED: 'The payment was declined',
  EMAIL_TAKEN: 'An account with this email already exists',
  HANDLE_TAKEN: 'That handle is taken',
  ACCOUNT_SUSPENDED: 'This account is suspended',
};

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) } });
  }
  // body-parser errors
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Request body is not valid JSON' } });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' } });
  // Other client errors raised by Express/Node itself (for example URIError "Failed to decode param" for a
  // malformed percent-encoding such as /api/flex/%E0%A4%A): answer with their 4xx status, not 500.
  const st = err?.status ?? err?.statusCode;
  if (Number.isInteger(st) && st >= 400 && st < 500) {
    return res.status(st).json({ error: { code: st === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', message: st === 404 ? 'Not found' : 'Malformed request' } });
  }
  console.error('[api] unhandled error on', req.method, req.originalUrl, '\n', err?.stack || err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side' } });
}
