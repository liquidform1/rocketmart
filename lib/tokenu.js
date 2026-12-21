// Discord server boosts, bought automatically from TokenU (https://tokenu.gitbook.io/reseller-api-docs).
//
// The site sells six packages itself, through a shop account (users.house = 1): 8x, 14x or 30x boosts for one or three
// months. When someone buys one, we order it from TokenU straight away with their server's invite link. TokenU answers
// with an order number and an invite link for its bot. We then ask TokenU every minute how the order is going:
// done means delivered, failed means the buyer gets everything back. All of the price is the site's income, so it
// counts as fees (see createOrder in market.js), and you pay TokenU from your TokenU balance.
import config from '../config.js';
import { all, get, run, val, insert, tx, setting, setSetting } from './db.js';
import { fail } from './util.js';
import { tellSavers } from './shop.js';
import { RECEIVE_HOURS, placeOrder, supplierDone, supplierFailed } from './market.js';

const tk = config.tokenu;
export const tokenuOn = () => !!tk.key;
export const PACKAGES = [8, 14, 30].flatMap(amount => [['ONE_MONTH', 1], ['THREE_MONTH', 3]].map(([duration, months]) => ({
  key: `${duration}:${amount}`, amount, duration, months, title: `${amount}x Discord Server Boosts, ${months} month${months > 1 ? 's' : ''}`,
})));
export const packageOf = key => PACKAGES.find(p => p.key === key);
const MINUTE = 60e3;

class TokenuError extends Error { constructor(status, message) { super(message); this.status = status; } }
async function api(method, path, body) {
  let r, data;
  try {
    r = await fetch(tk.url + path, { method, signal: AbortSignal.timeout(15e3), headers: { Authorization: tk.key, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    data = await r.text();
  } catch (e) { throw new TokenuError(0, e.message); }
  try { data = JSON.parse(data); } catch { data = { message: data.slice(0, 200) }; }
  if (!r.ok || data?.error) throw new TokenuError(r.status, String(data?.message || data?.error || 'Error ' + r.status));
  return data;
}

/** A Discord invite as the code TokenU wants, or null. Takes discord.gg/abc, discord.com/invite/abc or just abc. */
export function inviteCode(s) {
  const t = String(s || '').trim().replace(/^<|>$/g, '');
  const m = t.match(/^(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{2,32})\/?$/i) || t.match(/^([A-Za-z0-9-]{2,32})$/);
  return m ? m[1] : null;
}

// ---- Stock ----
// What can be sold never goes over your TokenU balance. TokenU has no price list, so staff type in what each package costs
// under Admin > Boosts, and every order corrects it with what TokenU really charged. The price is that cost plus the markup.
// If TokenU also says how many boosts it has, the smaller number counts. A balance we can't read means nothing is sold.
let lastStock = { at: 0, available: {}, balance: null, error: '' };
export const stockInfo = () => lastStock;
/** What a package costs at TokenU, in cents. `known` is false when all we have is a price from before the markup existed. */
export function costOf(p) {
  const cost = +setting(costKey(p)) || (+setting(priceKey(p)) && val('SELECT cost FROM supplier_orders WHERE duration=? AND amount=? AND cost>0 ORDER BY id DESC LIMIT 1', p.duration, p.amount));
  return cost ? { cents: cost, known: true } : { cents: +setting(priceKey(p)), known: false };
}
/** What buyers pay, in cents: TokenU's cost plus the markup, rounded up. 0 means we don't know yet, so it's shown as sold out. */
export function priceOf(p) {
  const { cents, known } = costOf(p);
  return known ? Math.ceil(cents * (100 + +setting('boost_markup')) / 100) : cents;
}
/** Your TokenU balance right now, in dollars. */
async function readBalance() {
  const d = await api('GET', '/balance'), n = Number(d.balance);
  if (d.balance == null || !Number.isFinite(n)) throw new TokenuError(0, 'No balance in the answer');
  return n;
}

export async function refreshStock() {
  const s = { at: Date.now(), available: {}, balance: null, error: '' };
  try { s.balance = await readBalance(); } catch (e) { s.error = e.message; }
  for (const duration of ['ONE_MONTH', 'THREE_MONTH']) {
    try { const d = await api('GET', `/check?service=NITRO&duration=${duration}`); if (Number.isFinite(Number(d.available))) s.available[duration] = Number(d.available); } catch { /* not every service has a check */ }
  }
  lastStock = s;
  updateStock();
  return s;
}
/** Writes what's left to the products, and warns staff about packages that run low. */
function updateStock() {
  const low = +setting('boost_low'), alerted = new Set(setting('boost_alerted').split(',').filter(Boolean)), now = [];
  tx(() => {
    for (const p of PACKAGES) {
      const offer = get(`SELECT * FROM offers WHERE supplier=? AND status<>'deleted'`, 'tokenu:' + p.key);
      if (!offer) continue;
      const left = packsLeft(p);
      run('UPDATE offers SET stock=? WHERE id=?', left, offer.id);
      if (offer.status === 'active') tellSavers(offer, { ...offer, stock: left }); // "back in stock"
      if (left <= low && offer.status === 'active' && priceOf(p)) now.push(p.key);
    }
    // Staff hear about it once when a package runs low, and again only after it has recovered.
    for (const key of now) if (!alerted.has(key)) for (const a of all(`SELECT id FROM users WHERE role='admin'`)) insert('notifications', { user_id: a.id, text: `Discord boosts running low: ${packageOf(key).title}, ${packsLeft(packageOf(key))} left. Top up TokenU.`, link: '/admin/boosts', at: Date.now() });
    setSetting('boost_alerted', now.join(','));
  });
}
/** How many of this package can still be sold. */
export function packsLeft(p) {
  const s = lastStock, cost = costOf(p).cents;
  if (s.balance === null || !cost) return 0;
  const paid = Math.floor(Math.round(s.balance * 100) / cost), there = s.available[p.duration] === undefined ? Infinity : Math.floor(s.available[p.duration] / p.amount);
  return Math.max(0, Math.min(paid, there));
}

/** Why a package is sold out, for staff. '' when it can be bought. */
export function whySoldOut(p) {
  const s = lastStock, cost = costOf(p).cents;
  return !tokenuOn() ? 'TokenU isn\'t connected' : !cost ? 'Type the cost' : !s.at ? 'Not checked yet' : s.balance === null ? 'TokenU didn\'t give a balance'
    : Math.round(s.balance * 100) < cost ? 'Balance too low' : packsLeft(p) ? '' : 'TokenU has too few boosts';
}

// ---- Orders ----

let queue = Promise.resolve();
/**
 * Sells one package: looks up the TokenU balance, takes the buyer's money only if it covers the cost, then orders.
 * One at a time, so two people buying together can't both spend the same balance. Returns the order, and `why` it failed.
 */
export function buyBoosts(buyer, offerId, p, code, expected = null) {
  const job = queue.then(async () => {
    const sorry = 'You weren\'t charged.';
    try { lastStock = { ...lastStock, balance: await readBalance(), error: '' }; } catch (e) {
      if (!(e instanceof TokenuError)) throw e;
      console.error('TokenU balance:', e.status, e.message);
      fail(`We can't check the boost stock right now. ${sorry} Try again in a few minutes.`);
    }
    updateStock();
    if (!priceOf(p)) fail(`This package is sold out right now. ${sorry}`);
    if (costOf(p).cents > Math.round(lastStock.balance * 100)) fail(`This package is sold out right now. ${sorry}`);
    const o = placeOrder(buyer, offerId, 1, `Server: discord.gg/${code}`, expected), why = await orderBoosts(o, p, code);
    if (why) supplierFailed(o.id, `The boost service couldn't take the order (${why}), so you got everything back.`);
    else {
      const cost = boostsOf(o.id)?.cost || 0;
      lastStock = { ...lastStock, balance: Math.max(0, lastStock.balance - (cost || costOf(p).cents) / 100) };
      // TokenU changed its price: the next buyer pays the new cost plus the markup.
      if (cost && cost !== +setting(costKey(p))) { setSetting(costKey(p), cost); syncPackages(); }
    }
    updateStock();
    return { o, why };
  });
  queue = job.catch(() => {});
  return job;
}

/** Orders the boosts from TokenU for order `o`. Says what went wrong, or '' when TokenU took it. */
export async function orderBoosts(o, p, code) {
  try {
    const d = await api('POST', '/order', { service: 'NITRO', duration: p.duration, amount: p.amount, link: code });
    if (!d.uniqid) throw new TokenuError(0, 'No order number in the answer');
    insert('supplier_orders', { order_id: o.id, supplier: 'tokenu', uniqid: String(d.uniqid), bot_invite: /^https:\/\/(discord\.com|discordapp\.com)\//.test(d.bot_invite || '') ? d.bot_invite : '', cost: Math.round(Number(d.cost || 0) * 100), duration: p.duration, amount: p.amount, invite: code, status: 'NEW', created_at: Date.now(), next_at: Date.now() + MINUTE });
    return '';
  } catch (e) {
    if (!(e instanceof TokenuError)) throw e;
    console.error(`TokenU refused order #${o.code}:`, e.status, e.message);
    return e.status >= 400 && e.status < 500 ? e.message : 'The boost service isn\'t answering.';
  }
}

const DONE = ['COMPLETED', 'COMPLETE', 'SUCCESS', 'DONE', 'FINISHED'], FAILED = ['ERROR', 'INVALID', 'TERMINATED', 'FAILED', 'CANCELED', 'CANCELLED', 'REFUNDED'];
/** Asks TokenU how one order is going. Returns 'done', 'failed' or 'busy'. */
export async function checkBoosts(s) {
  const d = await api('GET', '/status?uniqid=' + encodeURIComponent(s.uniqid)), status = String(d.status || '').toUpperCase();
  run('UPDATE supplier_orders SET status=?, details=?, next_at=? WHERE id=?', status || s.status, String(d.details || d.error || '').slice(0, 500), Date.now() + MINUTE, s.id);
  return DONE.includes(status) ? 'done' : FAILED.includes(status) ? 'failed' : 'busy';
}
export const boostsOf = orderId => get('SELECT * FROM supplier_orders WHERE order_id=?', orderId);

/** The shop account that sells the boosts. Made the first time it's needed. */
export function houseId() {
  const id = val('SELECT id FROM users WHERE house=1');
  if (id) return id;
  const name = get(`SELECT 1 FROM users WHERE username='RocketMart'`) ? 'RocketMartShop' : 'RocketMart';
  return insert('users', { email: 'shop@' + new URL(config.siteUrl).hostname, username: name, pass: 'none:none', seller: 'approved', verified: 1, house: 1, bio: 'Products sold by the site itself.', headline: 'Official shop', created_at: Date.now(), last_seen: Date.now() });
}

/**
 * Brings the six products in line with their cost and the markup, and makes the ones that don't exist yet. A package
 * without a cost, or without a connection to TokenU, is shown as sold out. One that staff have hidden stays hidden, and a
 * deleted one only comes back when staff save a cost for it (`saved`).
 */
export function syncPackages(saved = false) {
  const game = val(`SELECT id FROM games WHERE slug='discord'`);
  if (!game) { if (saved) fail('The Discord game is missing. Add it back under Admin > Games.'); return; }
  tx(() => {
    if (!get(`SELECT 1 FROM game_kinds WHERE game_id=? AND kind='boosting'`, game)) run(`INSERT INTO game_kinds(game_id,kind,label) VALUES(?, 'boosting', 'Boosts')`, game);
    for (const p of PACKAGES) {
      const price = priceOf(p), offer = get(`SELECT * FROM offers WHERE supplier=? AND status<>'deleted'`, 'tokenu:' + p.key);
      const row = { title: p.title, description: description(p), price: Math.max(1, price), unit: 'package', hours: 1, min_qty: 1, platform: '' }, sellable = price && tokenuOn();
      if (offer) run(`UPDATE offers SET title=?, description=?, price=?, unit=?, hours=?, min_qty=?, platform=?, status=? WHERE id=?`, ...Object.values(row), offer.status === 'removed' ? 'removed' : 'active', offer.id);
      else if (saved && price || !get('SELECT 1 FROM offers WHERE supplier=?', 'tokenu:' + p.key)) insert('offers', { seller_id: houseId(), game_id: game, kind: 'boosting', ...row, stock: packsLeft(p), status: 'active', supplier: 'tokenu:' + p.key, announced: 1, created_at: Date.now() });
      if (!sellable) run(`UPDATE offers SET stock=0 WHERE supplier=? AND status<>'deleted'`, 'tokenu:' + p.key);
    }
  });
}
const description = p => `${p.amount} boosts for your Discord server, for ${p.months} month${p.months > 1 ? 's' : ''}. Sold by ${config.siteName} itself, and delivered automatically.

How it works:
1. Paste an invite link to your server (like discord.gg/abc123). Make it one that never expires.
2. Pay. We order your boosts straight away.
3. On your order page, press Invite bot and add our bot to your server if you're asked to.
4. The boosts arrive, usually within minutes. If they can't be delivered, you get your money back automatically.

When they've arrived, press Received. If you don't, and don't open a dispute, the order completes by itself ${RECEIVE_HOURS} hours after delivery.`;

/** When the site starts: the six packages are there, sold out or not. */
export function startBoosts() {
  syncPackages();
  run('UPDATE users SET last_seen=? WHERE house=1', Date.now());
}

let busy = false;
/** Runs every half minute: stock about every minute, and the progress of open orders. */
export async function boostTick() {
  run('UPDATE users SET last_seen=? WHERE house=1', Date.now()); // the shop never sleeps
  if (busy || !tokenuOn()) return;
  busy = true;
  try {
    if (Date.now() - lastStock.at > MINUTE) await refreshStock().catch(e => console.error('TokenU stock:', e.message));
    // At most 10 status checks per round, well within TokenU's 30 requests per 30 seconds.
    for (const s of all(`SELECT s.* FROM supplier_orders s JOIN orders o ON o.id=s.order_id WHERE o.closed=0 AND o.status='paid' AND s.next_at<=? ORDER BY s.next_at LIMIT 10`, Date.now())) {
      try {
        const r = await checkBoosts(s);
        if (r === 'done') supplierDone(s.order_id, `Your ${s.amount} boosts were added to the server discord.gg/${s.invite}. Boost order ${s.uniqid}.`);
        if (r === 'failed') supplierFailed(s.order_id, `The boosts couldn't be delivered (${get('SELECT details FROM supplier_orders WHERE id=?', s.id).details || 'no reason given'}), so you got everything back.`);
      } catch (e) { console.error(`TokenU order ${s.uniqid}:`, e.message); run('UPDATE supplier_orders SET next_at=? WHERE id=?', Date.now() + 2 * MINUTE, s.id); }
    }
  } finally { busy = false; }
}
export const costKey = p => 'boost_cost_' + p.key.replace(':', '_');
export const priceKey = p => 'boost_price_' + p.key.replace(':', '_');
