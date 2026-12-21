// Crypto payments through OxaPay (https://docs.oxapay.com), which holds the coins until they are paid out.
//
// - Adding funds: we ask for a payment address, and look every minute whether the money arrived. Nothing is ever
//   credited because a visitor says so, only because OxaPay does. An address works for a day; OxaPay can't recover
//   money that is sent later.
// - Sending money (withdrawals, and the site's own fees to config.wallets): an admin prepares it and then types the code
//   from their own authenticator app (two-step sign-in on this site). OxaPay itself asks for nothing more than the
//   payout key, so that key must be kept secret: whoever has it can empty the OxaPay balance.
// - OxaPay sends a payout the moment we ask. If its answer gets lost, the payout stays locked until we know whether it
//   went out, so nothing is ever sent twice.
import config from '../config.js';
import { all, get, run, val, insert, tx } from './db.js';
import { books, deposit, closeDeposit, closeWithdrawal } from './market.js';
import { fail, money, token, HOUR, DAY } from './util.js';
import { validAddress } from './address.js';

export const COINS = {
  btc: { name: 'Bitcoin', short: 'BTC', network: 'Bitcoin' },
  eth: { name: 'Ethereum', short: 'ETH', network: 'Ethereum' },
  sol: { name: 'Solana', short: 'SOL', network: 'Solana' },
};
/** Part of everything that moves through OxaPay that stays there for its costs, in percent. Network fees come on top. */
export const RESERVE_PCT = 1;
export const LIFETIME = DAY; // how long a payment address works
const MINUTE = 60e3, WATCH = 14 * DAY, CODE_TIME = 15 * MINUTE;

const ox = config.oxapay;
export const cryptoOn = () => !!ox.merchant;
export const payoutsOn = () => !!(ox.merchant && ox.payout);
export const coinText = n => Number(n).toFixed(9).replace(/\.?0+$/, '');

export class ServiceError extends Error { constructor(status, message) { super(message); this.status = status; } }
/** One request. `key` is the header of the OxaPay key it needs, if any. Status 0 means we don't know what happened. */
async function api(method, path, body, key) {
  let r, text, d;
  try {
    r = await fetch(ox.url + path, { method, signal: AbortSignal.timeout(20e3), headers: { 'Content-Type': 'application/json', ...key }, body: body && JSON.stringify(body) });
    text = await r.text();
  } catch (e) { throw new ServiceError(0, e.message); }
  try { d = JSON.parse(text); } catch { throw new ServiceError(r.ok ? 0 : r.status, 'Unreadable answer (' + r.status + ')'); }
  const status = r.ok ? Number(d?.status) || r.status : r.status;
  if (status >= 400) throw new ServiceError(status, String(d?.error?.message || d?.message || 'Error ' + status));
  return d?.data ?? {};
}
const merchant = () => ({ merchant_api_key: ox.merchant }), payout = () => ({ payout_api_key: ox.payout });
const down = () => fail('The payment service isn\'t answering right now. Please try again in a few minutes.');
/** For things people click on: a problem at OxaPay becomes a message they can read. */
async function ask(fn, what = down) {
  try { return await fn(); } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    console.error('OxaPay:', e.status, e.message);
    return what(e);
  }
}

let prices = { at: 0 }, limits = { at: 0 };
/** What one coin is worth in dollars. */
async function priceOf(coin) {
  if (Date.now() - prices.at > MINUTE / 2) prices = { at: Date.now(), data: await api('GET', '/common/prices') };
  const n = Number(prices.data[COINS[coin].short]);
  if (!(n > 0)) throw new ServiceError(0, 'No price for ' + coin);
  return n;
}
/** OxaPay's smallest amounts and network fee for a coin, in that coin. */
async function limitsOf(coin) {
  if (Date.now() - limits.at > 10 * MINUTE) limits = { at: Date.now(), data: await api('GET', '/common/currencies') };
  const n = limits.data[COINS[coin].short]?.networks?.[COINS[coin].network];
  if (!n) throw new ServiceError(0, 'No network for ' + coin);
  return { deposit: Number(n.deposit_min) || 0, withdraw: Number(n.withdraw_min) || 0, fee: Number(n.withdraw_fee) || 0 };
}

// ---- Adding funds ----

export async function startPayment(userId, cents, coin) {
  const c = COINS[coin];
  await ask(async () => {
    const least = (await limitsOf(coin)).deposit * await priceOf(coin) * 100;
    if (cents < least) fail(`The smallest amount for ${c.name} is ${money(Math.ceil(least / 100) * 100)} right now. Add more, or choose another coin.`);
  });
  const r = await ask(() => api('POST', '/payment/white-label', {
    amount: cents / 100, currency: 'USD', pay_currency: c.short, network: c.network, lifetime: LIFETIME / MINUTE,
    fee_paid_by_payer: 0, under_paid_coverage: 1, auto_withdrawal: false, description: 'Balance',
  }, merchant()), e => e.status === 400 && /min|small|less/i.test(e.message) ? fail(`That's below the smallest amount for ${c.name} right now. Add more, or choose another coin.`) : down());
  if (!r.track_id || !r.address || !(Number(r.pay_amount) > 0)) { console.error('OxaPay: incomplete payment'); down(); }
  const now = Date.now(), end = Number(r.expired_at) * 1000;
  return insert('crypto_payments', { user_id: userId, service: 'oxapay', remote_id: String(r.track_id), coin, address: String(r.address), pay_amount: Number(r.pay_amount), price: cents, created_at: now, expires_at: end > now ? Math.min(end, now + LIFETIME) : now + LIFETIME, next_at: now + MINUTE });
}

const BAD = ['failed', 'rejected', 'canceled', 'cancelled', 'expired'];
/** Asks OxaPay about one payment and adds the money once it has really arrived. */
export async function checkPayment(id) {
  let p = get('SELECT * FROM crypto_payments WHERE id=?', id);
  if (p.service !== 'oxapay') return;
  const r = await api('GET', '/payment/' + encodeURIComponent(p.remote_id), null, merchant()), status = String(r.status || '').toLowerCase(), now = Date.now();
  const txs = (Array.isArray(r.txs) ? r.txs : []).filter(t => !BAD.includes(String(t.status).toLowerCase())).map((t, i) => ({ hash: String(t.tx_hash || 'tx' + i), amount: Number(t.sent_amount ?? t.amount) || 0, coin: String(t.currency || '').toLowerCase() }));
  const got = txs.reduce((n, t) => n + t.amount, 0), odd = txs.some(t => t.coin !== p.coin);
  const price = txs.length ? await priceOf(p.coin) : 0;
  // The address works for a day. If the coin lost value before the money came, the old amount isn't worth the old price.
  let rate = p.rate;
  if (!rate && txs.length) { const worth = p.pay_amount * price * 100; rate = worth >= p.price * 0.98 ? 1 : worth / p.price; }

  tx(() => {
    p = get('SELECT * FROM crypto_payments WHERE id=?', id); // another check may have been faster
    const age = now - p.created_at, over = now > p.expires_at + HOUR, seen = new Set(JSON.parse(p.extras)), part = got / p.pay_amount;
    let state = p.state, credited = p.credited;
    const forStaff = (cents, why) => { state = 'check'; deposit(p.user_id, Math.max(1, Math.round(cents)), `${why} ${p.remote_id}. Look it up at OxaPay first, and only accept what arrived.`); };
    if (['paid', 'check'].includes(state)) {
      // More money to the same address after that. Staff look at it.
      for (const t of txs) if (!seen.has(t.hash)) deposit(p.user_id, Math.max(1, t.coin === p.coin ? Math.round(t.amount * price * 100) : 1), `Extra money for payment ${p.remote_id}. Look it up at OxaPay first, and only accept what arrived.`);
    } else if (status === 'paid') {
      if (!txs.length || odd || !(part > 0) || part > 3) forStaff(p.price, 'Unusual crypto payment');
      else {
        // OxaPay accepts 1% too little, and may report the amount after its own fee. Both count as paid in full.
        const cents = Math.round(p.price * (part >= 0.97 && part < 1.01 ? 1 : part) * rate);
        state = 'paid';
        if (cents > 0) { closeDeposit(deposit(p.user_id, cents, `${COINS[p.coin].name} payment ${p.remote_id}`), true); credited = cents; }
      }
    } else if (status === 'manual_accept') forStaff(txs.length && !odd ? p.price * part * rate : p.price, 'Crypto payment accepted by hand at OxaPay:');
    else if (status === 'refunding' || status === 'refunded') state = 'closed';
    else if (txs.length && (over && ['underpaid', 'expired'].includes(status) || age > WATCH)) forStaff(odd ? 1 : p.price * part * rate, 'Incomplete crypto payment');
    else if (txs.length || ['paying', 'underpaid'].includes(status)) state = 'seen';
    else if (status === 'expired' || age > WATCH) state = 'expired';
    if (['paid', 'check'].includes(state)) for (const t of txs) seen.add(t.hash);
    const open = state === 'waiting' || state === 'seen';
    run('UPDATE crypto_payments SET state=?, credited=?, rate=?, received=?, extras=?, next_at=? WHERE id=?', state, credited, rate, got, JSON.stringify([...seen]),
      open ? now + (age < 3 * HOUR ? MINUTE : 5 * MINUTE) : now < p.expires_at + DAY ? now + HOUR : null, id);
  });
}

// ---- Sending money ----

/** What the site earned and can still send to the owner's wallets. */
export function feesLeft() {
  const s = q => val(q) || 0;
  const moved = s('SELECT SUM(credited) FROM crypto_payments') + s(`SELECT SUM(cents) FROM transfers WHERE status<>'rejected'`), network = s(`SELECT SUM(fee) FROM transfers WHERE status<>'rejected'`);
  return Math.max(0, books().fees - s(`SELECT SUM(cents) FROM transfers WHERE withdrawal_id IS NULL AND status<>'rejected'`) - Math.ceil(moved * RESERVE_PCT / 100) - network);
}
/** Crypto withdrawals that wait for staff and aren't being sent yet. */
export const readyToSend = () => all(`SELECT w.*, u.username FROM withdrawals w JOIN users u ON u.id=w.user_id WHERE w.status='pending' AND w.coin<>'' AND NOT EXISTS(SELECT 1 FROM transfers t WHERE t.withdrawal_id=w.id AND t.status<>'rejected') ORDER BY w.id LIMIT 50`);

export function checkAddress(coin, address) {
  if (!validAddress(coin, address)) fail(`That isn't a ${COINS[coin].name} address. Copy it from your wallet again.`);
}

/** Prepares a payout. `rows` runs inside a transaction, so two clicks can't prepare the same thing twice. Nothing is sent yet. */
async function prepare(coins, rows) {
  if (!payoutsOn()) fail('Add your OxaPay payout key first (see DEPLOY.md).');
  const info = {};
  await ask(async () => { for (const c of new Set(coins)) info[c] = { price: await priceOf(c), ...await limitsOf(c) }; }, () => fail('OxaPay isn\'t answering. Nothing was sent.'));
  const batch = token(12);
  tx(() => {
    const list = rows();
    if (!list.length) fail('There\'s nothing to send.');
    for (const t of list) {
      const i = info[t.coin] || fail('Please try that again.'), amount = Math.floor(t.cents / 100 / i.price * 1e8 + 1e-4) / 1e8;
      if (!validAddress(t.coin, t.address)) fail(`${t.address} isn't a ${COINS[t.coin].name} address. Reject that withdrawal.`);
      if (!amount || amount < i.withdraw) fail(`${money(t.cents)} is below OxaPay's smallest payout for ${COINS[t.coin].name}.`);
      insert('transfers', { ...t, service: 'oxapay', status: 'code', batch, amount, fee: Math.ceil(i.fee * i.price * 100), created_at: Date.now() });
    }
  });
  return batch;
}
/** Every withdrawal is sent by an admin (Admin > Money), and confirmed with the code from their authenticator app. */
export const sendWithdrawals = only => {
  const pick = () => readyToSend().filter(w => !only || w.id === only);
  return prepare(pick().map(w => w.coin), () => pick().map(w => ({ withdrawal_id: w.id, coin: w.coin, address: w.pay_to, cents: w.amount })));
};
export const sendFees = (coin, cents) => prepare([coin], () => {
  if (cents > feesLeft()) fail(`You can send at most ${money(feesLeft())}.`);
  return [{ withdrawal_id: null, coin, address: config.wallets[coin] || fail('There\'s no wallet for that coin in config.js.'), cents }];
});

const tag = t => `rocketmart-${t.id}-${t.batch.slice(0, 8)}`;
/** Really sends a prepared batch. The admin's code was checked before this. Returns what OxaPay refused, as text. */
export async function confirmPayout(batch) {
  // Marked as on its way before OxaPay hears about it, so a second click or a restart can't send it again.
  const list = tx(() => {
    const rows = all(`SELECT * FROM transfers WHERE batch=? AND status='code' AND created_at>?`, batch, Date.now() - CODE_TIME);
    if (!rows.length) fail('This payout was already handled, or it took longer than 15 minutes. Start it again.');
    for (const t of rows) run(`UPDATE transfers SET status='sending' WHERE id=?`, t.id);
    return rows;
  });
  const refused = [];
  for (const t of list) {
    const c = COINS[t.coin];
    try {
      const r = await api('POST', '/payout', { address: t.address, currency: c.short, network: c.network, amount: t.amount, description: tag(t) }, payout());
      if (r.track_id) run('UPDATE transfers SET remote_id=? WHERE id=?', String(r.track_id), t.id);
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      console.error(`OxaPay payout ${tag(t)}:`, e.status, e.message);
      // A clear no: nothing was sent. Anything else may have gone out, so it stays locked until checkPayout() knows.
      if (e.status >= 400 && e.status < 500 && ![408, 409, 499].includes(e.status)) {
        run(`UPDATE transfers SET status='rejected', closed_at=? WHERE id=?`, Date.now(), t.id);
        refused.push(e.message);
      }
    }
  }
  return refused;
}
/** An admin changed their mind before typing the code. */
export const cancelPayout = batch => run(`UPDATE transfers SET status='rejected', closed_at=? WHERE batch=? AND status='code'`, Date.now(), batch);

function finish(t, sent, hash = '') {
  tx(() => {
    if (!run(`UPDATE transfers SET status=?, hash=?, closed_at=? WHERE id=? AND status IN ('sending','failed')`, sent ? 'done' : 'rejected', hash, Date.now(), t.id).changes) return;
    if (sent && t.withdrawal_id) closeWithdrawal(t.withdrawal_id, true);
  });
}
const SENT = ['confirmed', 'complete', 'completed', 'paid'], NOT_SENT = ['rejected', 'canceled', 'cancelled', 'failed'];
/** Asks OxaPay how one payout is going. Without a number from OxaPay, we look for ours in its list of payouts. */
export async function checkPayout(t) {
  if (t.service !== 'oxapay') return;
  let r;
  if (t.remote_id) r = await api('GET', '/payout/' + encodeURIComponent(t.remote_id), null, payout());
  else {
    const d = await api('GET', `/payout?size=200&currency=${COINS[t.coin].short}&from_date=${Math.floor(t.created_at / 1000) - 3600}`, null, payout());
    r = (Array.isArray(d.list) ? d.list : []).find(x => x.description === tag(t));
    if (!r) { if (Date.now() - t.created_at > 30 * MINUTE) run(`UPDATE transfers SET status='failed' WHERE id=? AND status='sending'`, t.id); return; }
    run('UPDATE transfers SET remote_id=? WHERE id=?', String(r.track_id), t.id);
  }
  const s = String(r.status || '').toLowerCase(), hash = String(r.tx_hash || '');
  if (SENT.includes(s)) finish(t, true, hash);
  else if (NOT_SENT.includes(s)) {
    if (hash) run(`UPDATE transfers SET status='failed', hash=? WHERE id=?`, hash, t.id); // it did reach the blockchain: staff look
    else finish(t, false);
  }
}
/** A stuck payout, settled by an admin who looked it up at OxaPay. */
export async function settleStuck(id, sent) {
  const find = () => get(`SELECT * FROM transfers WHERE id=? AND status='failed'`, id) || fail('This payout isn\'t stuck any more.');
  const t = find();
  await checkPayout(t).catch(e => console.error('OxaPay:', e.message)); // it may know by now
  finish(find(), sent, t.hash);
}

/** The coins OxaPay holds for the site: a list, null if it doesn't answer, or undefined without the general key. */
export async function heldCoins() {
  if (!ox.general) return undefined;
  try {
    const d = await api('GET', '/general/account/balance', null, { general_api_key: ox.general });
    return Object.entries(d).map(([coin, n]) => ({ coin: coin.toUpperCase(), amount: Number(n?.amount ?? n?.balance ?? n) })).filter(x => x.amount > 0).map(x => ({ ...x, amount: coinText(x.amount) }));
  } catch (e) { console.error('OxaPay:', e.message); return null; }
}

/** What was still open at NOWPayments, which this site used before. OxaPay knows nothing about it, so staff finish it. */
export const leaveOldService = () => tx(() => {
  for (const p of all(`SELECT * FROM crypto_payments WHERE service<>'oxapay' AND state='seen'`)) { deposit(p.user_id, p.price, `NOWPayments payment ${p.remote_id}, from before the switch to OxaPay. Look it up there first.`); run(`UPDATE crypto_payments SET state='check' WHERE id=?`, p.id); }
  run(`UPDATE crypto_payments SET state='expired' WHERE service<>'oxapay' AND state='waiting'`);
  run(`UPDATE crypto_payments SET next_at=NULL WHERE service<>'oxapay'`);
  run(`UPDATE transfers SET status='rejected', closed_at=? WHERE service<>'oxapay' AND status IN ('creating','code')`, Date.now()); // never sent without their code
  run(`UPDATE transfers SET status='failed' WHERE service<>'oxapay' AND status='sending'`);
});
leaveOldService();

let busy = false;
/** Runs every half minute. One payment that can't be checked never holds up the others. */
export async function cryptoTick() {
  run(`UPDATE transfers SET status='rejected', closed_at=?1 WHERE status='code' AND created_at<=?1-?2`, Date.now(), CODE_TIME);
  if (busy || !cryptoOn()) return;
  busy = true;
  try {
    for (const p of all(`SELECT id, created_at FROM crypto_payments WHERE service='oxapay' AND next_at<=? ORDER BY next_at LIMIT 20`, Date.now())) try { await checkPayment(p.id); } catch (e) {
      console.error(`Crypto payment ${p.id}:`, e.message);
      run('UPDATE crypto_payments SET next_at=? WHERE id=?', Date.now() + (Date.now() - p.created_at > WATCH ? DAY : 5 * MINUTE), p.id);
    }
    if (payoutsOn()) for (const t of all(`SELECT * FROM transfers WHERE service='oxapay' AND (status='sending' OR status='failed' AND created_at>?) ORDER BY id LIMIT 20`, Date.now() - 2 * DAY)) try { await checkPayout(t); } catch (e) { console.error(`Payout ${tag(t)}:`, e.message); }
  } finally { busy = false; }
}
