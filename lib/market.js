// Everything that moves money or changes an order lives here.
//
// 1. The buyer pays the whole total up front and the site holds it (orders.closed = 0).
// 2. The seller has 48 hours to mark the order as delivered. If they don't, the buyer is refunded automatically.
// 3. The seller is only paid when the buyer clicks Received. Nothing else pays the seller, except a staff decision.
// 4. The buyer can open a dispute from delivery on. The seller can once the buyer has been silent for 48 hours.
//    Each side then has a private ticket with support, and the two can't write to each other.
// When an order closes, the total is split between a refund to the buyer, the seller's pay and the site's fees.
// So at any moment: all balances + held orders + fees earned = deposits - withdrawals. books() checks that.
import crypto from 'node:crypto';
import { all, get, run, val, insert, tx, setting } from './db.js';
import { LIVE, isOnline } from './catalog.js';
import { feeFor, findCoupon } from './deals.js';
import { fail, money, HOUR } from './util.js';

export const DELIVER_HOURS = 48; // then an undelivered order refunds itself
export const RECEIVE_HOURS = 48; // then the seller may open a dispute if the buyer hasn't clicked Received

export function ledger(userId, amount, type, note, orderId = null) {
  const bal = val('SELECT balance FROM users WHERE id=?', userId) + amount;
  if (bal < 0) fail('There isn\'t enough balance for that.');
  run('UPDATE users SET balance=? WHERE id=?', bal, userId);
  insert('ledger', { user_id: userId, amount, type, note, order_id: orderId, balance_after: bal, at: Date.now() });
}
/** Notices people can switch off. Everything about orders, money and tickets always arrives. */
export const NOTICES = { follow: 'New products from sellers you follow', search: 'New products that match your saved searches', saved: 'Price drops and new stock on saved products', question: 'Questions and answers about products', reward: 'Referral rewards', news: 'News from us' };
export const notify = (userId, text, link, about = '') => {
  if (about && val('SELECT muted FROM users WHERE id=?', userId).split(',').includes(about)) return;
  insert('notifications', { user_id: userId, text, link, at: Date.now() });
};
const event = (o, text) => insert('order_events', { order_id: o.id, text, at: Date.now() });
const link = o => '/order/' + o.code;

const pct = (amount, p) => Math.round(amount * Number(p) / 100);
/** `fee` is this buyer's service fee in percent, `off` what a seller's discount code takes off. */
export function quote(unitPrice, qty, bulkQty = 0, bulkPct = 0, { fee = setting('buyer_fee_pct'), off = 0 } = {}) {
  const before = unitPrice * qty, bulk = bulkQty > 0 && qty >= bulkQty ? before - pct(before, bulkPct) : before;
  const subtotal = Math.max(1, bulk - pct(bulk, off)), buyer_fee = pct(subtotal, fee);
  return { discount: before - subtotal, subtotal, buyer_fee, seller_fee: pct(subtotal, setting('seller_fee_pct')), total: subtotal + buyer_fee };
}
/** The same for one product and buyer. A seller's code lowers the price, and a site code lowers the service fee. */
export const quoteFor = (buyerId, o, qty, coupon = null) => quote(o.price, qty, o.bulk_qty, o.bulk_pct, { fee: feeFor(buyerId, coupon && !coupon.seller_id ? coupon.pct : 0), off: coupon?.seller_id ? coupon.pct : 0 });

function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    const c = Array.from({ length: 8 }, () => abc[crypto.randomInt(abc.length)]).join('');
    if (!get('SELECT 1 FROM orders WHERE code=?', c)) return c;
  }
}

function createOrder({ buyer, seller_id, offer_id = null, game_id, kind, title, unit, unit_price, qty, q, note = '', coupon = '', supplier = '' }) {
  // Products the site sells itself (Discord boosts) are all income: the whole price counts as fees, the shop gets nothing.
  if (supplier) q = { ...q, seller_fee: q.subtotal };
  const balance = val('SELECT balance FROM users WHERE id=?', buyer.id);
  if (balance < q.total) fail(`This costs ${money(q.total)} and your balance is ${money(balance)}. Add funds first.`);
  const now = Date.now(), code = newCode();
  const id = insert('orders', { code, buyer_id: buyer.id, seller_id, offer_id, game_id, kind, title, unit, unit_price, qty, ...q, note, coupon, supplier, created_at: now, due_at: now + DELIVER_HOURS * HOUR });
  ledger(buyer.id, -q.total, 'purchase', `Order #${code}`, id);
  const conv = insert('conversations', { a_id: buyer.id, b_id: seller_id, order_id: id, offer_id, last_at: now }), welcome = val('SELECT welcome FROM users WHERE id=?', seller_id);
  if (welcome) say({ id: conv }, { id: seller_id }, welcome);
  const o = orderById(id);
  event(o, 'Paid. We hold the money until the buyer clicks Received.');
  return o;
}

const OFFLINE = 'This seller is offline right now, so you can\'t buy from them. Try again when they\'re online.';

/** Buy an offer. `expected` is the total the buyer saw, so a price change can't surprise them. */
export function placeOrder(buyer, offerId, qty, note = '', expected = null, code = '') {
  return tx(() => {
    const f = get(`SELECT o.*, u.last_seen, (${LIVE}) AS live FROM offers o JOIN users u ON u.id=o.seller_id WHERE o.id=?`, offerId);
    if (!f || !f.live) fail('This product isn\'t available right now.');
    if (f.seller_id === buyer.id) fail('You can\'t buy your own product.');
    if (get('SELECT 1 FROM blocks WHERE user_id=? AND other_id=?', f.seller_id, buyer.id)) fail('This seller doesn\'t take orders from you.');
    if (!isOnline(f.last_seen)) fail(OFFLINE);
    if (!Number.isInteger(qty) || qty < f.min_qty) fail(`The smallest order is ${f.min_qty}.`);
    if (qty > f.stock) fail(`Only ${f.stock} left. Choose a smaller quantity.`);
    const coupon = code ? findCoupon(code, f.seller_id) || fail(`The code ${code} doesn't work for this product any more.`) : null;
    const q = quoteFor(buyer.id, f, qty, coupon);
    if (expected !== null && expected !== q.total) fail(`The price changed to ${money(q.total)} while you were looking. Check it and buy again if it's still fine.`);
    if (f.supplier && qty !== 1) fail('Buy one package at a time.');
    const o = createOrder({ buyer, seller_id: f.seller_id, offer_id: f.id, game_id: f.game_id, kind: f.kind, title: f.title, unit: f.unit, unit_price: f.price, qty, q, note, coupon: coupon?.code, supplier: f.supplier });
    if (coupon) run('UPDATE coupons SET used=used+1 WHERE id=?', coupon.id);
    run('UPDATE offers SET stock=stock-? WHERE id=?', qty, f.id);
    notify(f.seller_id, `New order: ${f.title}`, link(o));
    if (f.instant) {
      const codes = all('SELECT id, code FROM codes WHERE offer_id=? AND order_id IS NULL ORDER BY id LIMIT ?', f.id, qty);
      if (codes.length < qty) fail('This just sold out. You were not charged.');
      for (const c of codes) run('UPDATE codes SET order_id=? WHERE id=?', o.id, c.id);
      markDelivered(o, codes.map(c => c.code).join(codes.some(c => c.code.includes('\n')) ? '\n\n' : '\n'), 'Delivered automatically.');
    }
    return orderById(o.id);
  });
}

export function acceptBid(buyer, bidId) {
  return tx(() => {
    const b = get(`SELECT b.*, r.user_id, r.game_id, r.kind, r.title, r.details, r.status AS rstatus, u.banned, u.seller, u.last_seen FROM bids b
      JOIN requests r ON r.id=b.request_id JOIN users u ON u.id=b.seller_id WHERE b.id=?`, bidId);
    if (!b || b.user_id !== buyer.id) fail('That offer doesn\'t exist.');
    if (b.rstatus !== 'open' || b.status !== 'open') fail('This request is already closed.');
    if (b.banned || b.seller !== 'approved') fail('This seller can\'t take orders right now.');
    if (!isOnline(b.last_seen)) fail(OFFLINE);
    const o = createOrder({ buyer, seller_id: b.seller_id, game_id: b.game_id, kind: b.kind, title: b.title, unit: 'request', unit_price: b.price, qty: 1, q: quote(b.price, 1, 0, 0, { fee: feeFor(buyer.id) }), note: b.details });
    run(`UPDATE requests SET status='filled' WHERE id=?`, b.request_id);
    run(`UPDATE bids SET status=CASE WHEN id=? THEN 'accepted' ELSE 'closed' END WHERE request_id=?`, b.id, b.request_id);
    notify(b.seller_id, `Your offer was accepted: ${b.title}`, link(o));
    return o;
  });
}

export const orderById = id => get('SELECT * FROM orders WHERE id=?', id);
export const orderByCode = code => get(`SELECT o.*, b.username AS buyer, s.username AS seller, s.last_seen AS seller_seen, g.name AS game, g.slug, (SELECT label FROM game_kinds k WHERE k.game_id=o.game_id AND k.kind=o.kind) AS category FROM orders o
  JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=o.seller_id JOIN games g ON g.id=o.game_id WHERE o.code=?`, code);


// Read the order again inside the transaction, so a double click or two people at once can't act twice.
function fresh(id, statuses, msg) {
  const o = orderById(id);
  if (!o || o.closed || !statuses.includes(o.status)) fail(msg);
  return o;
}

function markDelivered(o, delivery, text) {
  run(`UPDATE orders SET status='delivered', delivery=?, delivered_at=? WHERE id=?`, delivery, Date.now(), o.id);
  event(o, text);
  notify(o.buyer_id, `Delivered: ${o.title}. Check it, then click Received.`, link(o));
}
export const deliver = (id, delivery) => tx(() => markDelivered(fresh(id, ['paid'], 'This order can\'t be delivered any more.'), delivery, 'Delivered by the seller.'));

/** The buyer clicked Received. This is what pays the seller, and it also ends an open dispute. */
export const confirm = id => tx(() => {
  const o = fresh(id, ['delivered', 'disputed'], 'This order can\'t be marked as received right now.');
  endDispute(o, 'The buyer clicked Received.');
  close(o, 0, 'completed', 'The buyer clicked Received and the seller was paid.');
  reward(o);
});
/** The person who invited this buyer gets a share of the fees the site just earned. */
function reward(o) {
  const friend = get('SELECT f.id FROM users b JOIN users f ON f.id=b.referred_by WHERE b.id=? AND f.banned=0', o.buyer_id);
  // For the site's own products the "seller fee" is the whole price, so the reward counts the usual selling fee instead.
  const fees = o.buyer_fee + (o.supplier ? Math.round(o.subtotal * setting('seller_fee_pct') / 100) : o.seller_fee);
  const amount = friend ? Math.floor(fees * setting('referral_pct') / 100) : 0;
  if (amount < 1) return;
  ledger(friend.id, amount, 'reward', 'Referral reward');
  notify(friend.id, `You earned ${money(amount)} because someone you invited bought something.`, '/rewards', 'reward');
}

/** Close an order and share out the held money. `refund` is how much of the total goes back to the buyer. */
function close(o, refund, status, text) {
  if (refund < 0 || refund > o.total) fail(`The refund must be between ${money(0)} and ${money(o.total)}.`);
  const paid = Math.round((o.subtotal - o.seller_fee) * (o.total - refund) / o.total);
  const changed = run('UPDATE orders SET closed=1, closed_at=?, status=?, refunded=?, seller_paid=? WHERE id=? AND closed=0', Date.now(), status, refund, paid, o.id).changes;
  if (!changed) fail('This order is already closed.');
  if (refund) ledger(o.buyer_id, refund, 'refund', `Refund for order #${o.code}`, o.id);
  if (paid) ledger(o.seller_id, paid, 'sale', `Sale #${o.code}`, o.id);
  event(o, text);
  if (refund) notify(o.buyer_id, `${money(refund)} was refunded for order #${o.code}.`, link(o));
  notify(o.seller_id, paid ? `${money(paid)} from order #${o.code} is in your balance.` : `Order #${o.code} was refunded to the buyer.`, link(o));
}
function putBackStock(o) {
  // Codes that were already shown to a buyer can't be sold again, so only undelivered orders return to stock.
  if (o.offer_id && o.status === 'paid') run('UPDATE offers SET stock=stock+? WHERE id=?', o.qty, o.offer_id);
}

/** The seller didn't mark the order as delivered in time. */
const expire = (id, now) => tx(() => {
  const o = fresh(id, ['paid'], 'This order was already delivered or closed.');
  if (o.due_at > now) fail('The seller still has time.');
  putBackStock(o);
  close(o, o.total, 'canceled', `Not delivered within ${DELIVER_HOURS} hours, so the buyer got everything back.`);
});

/** A product the site buys in (Discord boosts) arrived. */
export const supplierDone = (id, delivery) => tx(() => { const o = orderById(id); if (o && !o.closed && o.status === 'paid') markDelivered(o, delivery, 'Delivered automatically.'); });
/** It couldn't be delivered: the buyer gets everything back. */
export const supplierFailed = (id, why) => tx(() => { const o = orderById(id); if (o && !o.closed && o.status === 'paid') close(o, o.total, 'canceled', why); });

export const sellerRefund = id => tx(() => {
  const o = fresh(id, ['paid', 'delivered', 'disputed'], 'This order is already closed.');
  putBackStock(o);
  endDispute(o, 'The seller gave a full refund.');
  close(o, o.total, o.status === 'paid' ? 'canceled' : 'refunded', 'The seller gave a full refund.');
});

export const REASONS = {
  buyer: ['It never arrived', 'It\'s not what was described', 'It doesn\'t work', 'The account was taken back', 'Something else'],
  seller: ['The buyer hasn\'t clicked Received', 'Something else'],
};
/** When this side may open a dispute (a time), or null when the order isn't waiting for Received. */
export const disputeFrom = (o, side) => o.closed || o.status !== 'delivered' ? null : side === 'buyer' ? o.delivered_at : o.delivered_at + RECEIVE_HOURS * HOUR;
const ticketLink = o => link(o) + '/ticket';
const staff = () => all(`SELECT id FROM users WHERE role='admin'`);

export const openTicket = (id, side, user, reason, details, now = Date.now()) => tx(() => {
  const o = fresh(id, ['delivered'], 'You can\'t open a dispute on this order.');
  if (disputeFrom(o, side) > now) fail(`You can open a dispute ${RECEIVE_HOURS} hours after delivery if the buyer hasn't clicked Received.`);
  const d = { id: insert('disputes', { order_id: id, opened_by: side, reason, created_at: now }) };
  run(`UPDATE orders SET status='disputed' WHERE id=?`, id);
  insert('ticket_messages', { dispute_id: d.id, side, sender_id: user.id, text: details, at: now });
  event(o, `The ${side} opened a dispute: ${reason}. Support is looking at it.`);
  notify(side === 'buyer' ? o.seller_id : o.buyer_id, `A dispute was opened on order #${o.code}. Tell support your side.`, ticketLink(o));
  for (const a of staff()) notify(a.id, `New dispute on order #${o.code}`, '/admin/disputes/' + o.code);
});

/** Write in one side's private ticket. The other side never sees it. */
export const ticketSay = (d, side, user, body, isStaff = false, image = '') => tx(() => {
  if (get('SELECT status FROM disputes WHERE id=?', d.id)?.status !== 'open') fail('This dispute is closed.');
  insert('ticket_messages', { dispute_id: d.id, side, sender_id: user.id, staff: isStaff ? 1 : 0, text: body, image, at: Date.now() });
  const o = orderById(d.order_id);
  if (isStaff) notify(side === 'buyer' ? o.buyer_id : o.seller_id, `Support answered in your ticket for order #${o.code}`, ticketLink(o));
  else for (const a of staff()) notify(a.id, `The ${side} wrote in the dispute on #${o.code}`, '/admin/disputes/' + o.code);
});
export const ticketMessages = (disputeId, side, after = 0) => all('SELECT m.*, u.username FROM ticket_messages m JOIN users u ON u.id=m.sender_id WHERE m.dispute_id=? AND m.side=? AND m.id>? ORDER BY m.id', disputeId, side, after);

const endDispute = (o, outcome) => run(`UPDATE disputes SET status='closed', outcome=?, closed_at=? WHERE order_id=? AND status='open'`, outcome, Date.now(), o.id);

/** While two people have an open dispute, they can't message each other anywhere on the site. */
export const inDispute = (a, b) => !!get(`SELECT 1 FROM orders WHERE status='disputed' AND ((buyer_id=?1 AND seller_id=?2) OR (buyer_id=?2 AND seller_id=?1))`, a, b);

/** One of the two blocked the other, so they can't message each other outside an order. */
export const blocked = (a, b) => !!get('SELECT 1 FROM blocks WHERE (user_id=?1 AND other_id=?2) OR (user_id=?2 AND other_id=?1)', a, b);

/** Staff decision on a dispute: refund the buyer fully, partly, or not at all. */
export const resolve = (id, refund) => tx(() => {
  const o = fresh(id, ['disputed'], 'There is no open dispute on this order.');
  const text = refund === 0 ? 'Support decided for the seller.' : refund === o.total ? 'Support decided for the buyer: full refund.' : `Support decided on a partial refund of ${money(refund)}.`;
  endDispute(o, text);
  close(o, refund, refund === o.total ? 'refunded' : 'completed', text);
  if (!refund) notify(o.buyer_id, `The dispute on order #${o.code} was decided for the seller.`, link(o));
});

export function say(conv, sender, body) {
  return tx(() => {
    const id = insert('messages', { conv_id: conv.id, sender_id: sender.id, text: body, at: Date.now() });
    run('UPDATE conversations SET last_at=? WHERE id=?', Date.now(), conv.id);
    run('INSERT INTO conv_reads(conv_id,user_id,last_id) VALUES(?,?,?) ON CONFLICT(conv_id,user_id) DO UPDATE SET last_id=excluded.last_id', conv.id, sender.id, id);

    return id;
  });
}
/** The private chat between two people about nothing in particular (or about one offer). */
export function conversationWith(me, other, offerId = null) {
  if (blocked(me.id, other.id)) fail('You can\'t message this person.');
  const c = get('SELECT * FROM conversations WHERE order_id IS NULL AND ((a_id=?1 AND b_id=?2) OR (a_id=?2 AND b_id=?1))', me.id, other.id);
  if (c) { if (offerId) run('UPDATE conversations SET offer_id=? WHERE id=?', offerId, c.id); return c.id; }
  return insert('conversations', { a_id: me.id, b_id: other.id, offer_id: offerId, last_at: Date.now() });
}

export const deposit = (userId, amount, reference) => insert('deposits', { user_id: userId, amount, reference, created_at: Date.now() });
export const closeDeposit = (id, ok) => tx(() => {
  const d = get(`SELECT * FROM deposits WHERE id=? AND status='pending'`, id);
  if (!d) fail('This deposit was already handled.');
  run('UPDATE deposits SET status=?, closed_at=? WHERE id=?', ok ? 'paid' : 'rejected', Date.now(), id);
  if (ok) ledger(d.user_id, d.amount, 'deposit', `Deposit #${d.id}`);
  notify(d.user_id, ok ? `${money(d.amount)} was added to your balance.` : `Your deposit of ${money(d.amount)} wasn't accepted.`, '/wallet');
});
export const withdraw = (userId, amount, payTo, coin = '') => tx(() => {
  const id = insert('withdrawals', { user_id: userId, amount, pay_to: payTo, coin, created_at: Date.now() });
  ledger(userId, -amount, 'withdrawal', `Withdrawal #${id}`);
  return id;
});
export const closeWithdrawal = (id, ok) => tx(() => {
  const w = get(`SELECT * FROM withdrawals WHERE id=? AND status='pending'`, id);
  if (!w) fail('This withdrawal was already handled.');
  if (get(`SELECT 1 FROM transfers WHERE withdrawal_id=? AND status NOT IN ('rejected','done')`, id)) fail('This withdrawal is being sent in crypto. Wait until NOWPayments has finished.');
  run('UPDATE withdrawals SET status=?, closed_at=? WHERE id=?', ok ? 'paid' : 'rejected', Date.now(), id);
  if (!ok) ledger(w.user_id, w.amount, 'withdrawal', `Withdrawal #${w.id} returned`);
  notify(w.user_id, ok ? `Your withdrawal of ${money(w.amount)} was sent.` : `Your withdrawal of ${money(w.amount)} was returned to your balance.`, '/wallet');
});

/** Jobs that run on their own every half minute. One broken order never blocks the others. */
export function tick(now = Date.now()) {
  let done = 0;
  const each = (rows, fn) => { for (const r of rows) try { fn(r.id); done++; } catch (e) { console.error(`Job failed for order ${r.id}:`, e.message); } };
  each(all(`SELECT id FROM orders WHERE closed=0 AND status='paid' AND due_at<=?`, now), id => expire(id, now));
  // The site's own products complete by themselves when the buyer said nothing for RECEIVE_HOURS after delivery.
  each(all(`SELECT id FROM orders WHERE closed=0 AND status='delivered' AND supplier<>'' AND delivered_at<=?`, now - RECEIVE_HOURS * HOUR), id => tx(() => {
    const o = fresh(id, ['delivered'], 'Already closed.');
    close(o, 0, 'completed', `Completed by itself ${RECEIVE_HOURS} hours after delivery.`);
    reward(o);
  }));
  return done;
}

export function books() {
  const s = q => val(q) || 0;
  const balances = s('SELECT SUM(balance) FROM users'), held = s('SELECT SUM(total) FROM orders WHERE closed=0');
  // Referral rewards come out of the fees.
  const fees = s('SELECT SUM(total-refunded-seller_paid) FROM orders WHERE closed=1') - s(`SELECT SUM(amount) FROM ledger WHERE type='reward'`);
  const moneyIn = s(`SELECT SUM(amount) FROM deposits WHERE status='paid'`) + s(`SELECT SUM(amount) FROM ledger WHERE type='adjustment'`);
  const out = s(`SELECT SUM(amount) FROM withdrawals WHERE status<>'rejected'`);
  return { balances, held, fees, moneyIn, out, off: balances + held + fees - moneyIn + out };
}
