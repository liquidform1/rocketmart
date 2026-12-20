// The cart, and telling people about products they care about.
import { all, get, run, tx } from './db.js';
import { offerById, isOnline } from './catalog.js';
import { findCoupon } from './deals.js';
import { placeOrder, quoteFor, notify } from './market.js';
import { fail, money } from './util.js';

export const CART_MAX = 30;

/** The cart with prices. Every item has either `q`, what it costs, or `problem`, why it can't be bought now. */
export function cartOf(user, code = '') {
  const coupon = code ? findCoupon(code) : null;
  let uses = coupon ? (coupon.max_uses ? coupon.max_uses - coupon.used : Infinity) : 0, applied = false;
  const items = all('SELECT * FROM cart WHERE user_id=? ORDER BY at, offer_id', user.id).map(row => {
    const o = offerById(row.offer_id);
    const problem = !o.live ? 'Not available right now' : get('SELECT 1 FROM blocks WHERE user_id=? AND other_id=?', o.seller_id, user.id) ? 'This seller doesn\'t take orders from you'
      : row.qty > o.stock ? `Only ${o.stock} left` : row.qty < o.min_qty ? `The smallest order is ${o.min_qty}` : !isOnline(o.last_seen) ? 'The seller is offline' : '';
    if (problem) return { ...row, o, problem };
    const use = uses > 0 && (coupon.seller_id === null || coupon.seller_id === o.seller_id) ? coupon : null;
    if (use) { uses--; applied = true; }
    return { ...row, o, coupon: use, q: quoteFor(user.id, o, row.qty, use) };
  });
  const ready = items.filter(i => i.q), sum = k => ready.reduce((n, i) => n + i.q[k], 0);
  return { items, ready, coupon, applied, subtotal: sum('subtotal'), discount: sum('discount'), fee: sum('buyer_fee'), total: sum('total') };
}

/** Buy everything in the cart that can be bought now. Either all of it goes through, or nothing does. */
export const checkout = (user, code, expected) => tx(() => {
  const cart = cartOf(user, code);
  if (!cart.ready.length) fail('Nothing in your cart can be bought right now.');
  if (cart.total !== expected) fail(`Your cart changed while you were looking. It now costs ${money(cart.total)}. Check it and buy again if it's still fine.`);
  const orders = cart.ready.map(i => placeOrder(user, i.offer_id, i.qty, i.note, i.q.total, i.coupon?.code || ''));
  for (const i of cart.ready) run('DELETE FROM cart WHERE user_id=? AND offer_id=?', user.id, i.offer_id);
  return orders;
});

/** The first time a product goes live, tell the seller's followers and everyone whose saved search fits. */
export const announce = id => tx(() => {
  const o = get(`SELECT o.*, u.username, g.name AS game FROM offers o JOIN users u ON u.id=o.seller_id JOIN games g ON g.id=o.game_id WHERE o.id=? AND o.status='active'`, id);
  if (!o || !run('UPDATE offers SET announced=1 WHERE id=? AND announced=0', id).changes) return;
  const told = new Set([o.seller_id]), tell = (userId, text, about) => { if (told.has(userId)) return; told.add(userId); notify(userId, text, '/offer/' + o.id, about); };
  for (const f of all('SELECT user_id FROM follows WHERE seller_id=?', o.seller_id)) tell(f.user_id, `${o.username} listed "${o.title}" for ${money(o.price)}`, 'follow');
  const words = (o.title + ' ' + o.game + ' ' + o.username).toLowerCase();
  for (const s of all(`SELECT * FROM searches WHERE (game_id IS NULL OR game_id=?) AND (kind='' OR kind=?) AND (max=0 OR max>=?)`, o.game_id, o.kind, o.price))
    if (s.q.toLowerCase().split(/\s+/).every(w => words.includes(w))) tell(s.user_id, `New match for your saved search: "${o.title}" for ${money(o.price)}`, 'search');
});

/** After a seller edits a live product: tell the people who saved it about a lower price or new stock. */
export function tellSavers(before, after) {
  if (before.status !== 'active' || after.status !== 'active') return;
  const text = after.price < before.price && after.stock >= after.min_qty ? `"${after.title}" is cheaper now: ${money(after.price)} instead of ${money(before.price)}`
    : before.stock < before.min_qty && after.stock >= after.min_qty ? `"${after.title}" is back in stock` : '';
  if (text) for (const s of all('SELECT user_id FROM saved WHERE offer_id=?', after.id)) notify(s.user_id, text, '/offer/' + after.id, 'saved');
}
