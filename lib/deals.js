// What makes an order cheaper: buyer levels and discount codes. Nothing here moves money; market.js does.
import { get, val, setting } from './db.js';

/** Buyer levels. `from` is how much they've spent on completed orders, `off` is the percent off the service fee. */
export const LEVELS = [
  { name: 'Bronze', from: 0, off: 0 }, { name: 'Silver', from: 10000, off: 10 }, { name: 'Gold', from: 50000, off: 20 }, { name: 'Diamond', from: 200000, off: 40 },
];
export const spent = userId => val(`SELECT COALESCE(SUM(total-refunded),0) FROM orders WHERE buyer_id=? AND status='completed'`, userId);
export const levelOf = userId => { const s = spent(userId); return LEVELS.findLast(l => s >= l.from); };

/** The service fee of one buyer in percent, after their level and a site code. */
export function feeFor(userId, codeOff = 0) {
  const off = userId && setting('levels') === '1' ? levelOf(userId).off : 0;
  return +(setting('buyer_fee_pct') * (1 - off / 100) * (1 - codeOff / 100)).toFixed(3);
}

/** Seller levels only say how experienced someone is. */
const SELLER_LEVELS = [['Top seller', 100, .97], ['Trusted seller', 25, .95], ['Rising seller', 5, .9]];
export const sellerLevel = s => SELLER_LEVELS.find(([, sales, good]) => s.sales >= sales && s.reviews && s.good / s.reviews >= good)?.[0] || 'New seller';

/** A code that can be used now. Codes of a seller only work on their own products. */
export const findCoupon = (code, sellerId = null) => {
  const c = get('SELECT * FROM coupons WHERE code=? AND active=1 AND (ends_at IS NULL OR ends_at>?) AND (max_uses=0 OR used<max_uses)', String(code).trim(), Date.now());
  return c && (sellerId === null || c.seller_id === null || c.seller_id === sellerId) ? c : null;
};
