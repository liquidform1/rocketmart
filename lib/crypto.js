// Crypto payments through NOWPayments (https://nowpayments.io), which holds the coins until they are paid out.
//
// - Adding funds: we ask for a payment address, and look every minute whether the money arrived. Nothing is ever
//   credited because a visitor says so, only because NOWPayments does.
// - Sending money (withdrawals, and the site's own fees to config.wallets): a member of staff starts it here and then
//   types the code from the authenticator app of the NOWPayments account. That code is never stored on this site, so
//   someone who breaks into the site still can't send money.
// - A payout nobody confirms with a code is dropped by NOWPayments after an hour.

import config from '../config.js';
import { all, get, run, val, insert, tx, setting } from './db.js';
import { books, deposit, closeDeposit, closeWithdrawal } from './market.js';
import { fail, money, HOUR, DAY } from './util.js';
import { codeAt, stepNow } from './totp.js';

export const COINS = {
  btc: { name: 'Bitcoin', short: 'BTC', network: 'Bitcoin', address: /^(bc1[a-z0-9]{25,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/ },
  eth: { name: 'Ethereum', short: 'ETH', network: 'Ethereum', address: /^0x[0-9a-fA-F]{40}$/ },
  sol: { name: 'Solana', short: 'SOL', network: 'Solana', address: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ },
};
/** Part of everything that moves through NOWPayments that stays there for its costs, in percent. */
export const RESERVE_PCT = 1;
const MINUTE = 60e3, WATCH = 14 * DAY;

const np = config.nowpayments;
export const cryptoOn = () => !!np.key;
export const payoutsOn = () => !!(np.key && np.email && np.password);
export const coinText = n => Number(n).toFixed(9).replace(/\.?0+$/, '');
const sixDecimals = n => Math.floor(Number(n) * 1e6) / 1e6;

export class ServiceError extends Error { constructor(status, message) { super(message); this.status = status; } }
async function realApi(method, path, body, jwt) {
  let r, data;
  try {
    r = await fetch(np.url + path, { method, signal: AbortSignal.timeout(15e3), headers: { 'x-api-key': np.key, ...(jwt ? { Authorization: 'Bearer ' + jwt } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    data = await r.text();
  } catch (e) { throw new ServiceError(0, e.message); }
  try { data = JSON.parse(data); } catch { data = { message: data.slice(0, 200) }; }
  if (!r.ok) throw new ServiceError(r.status, String(data?.message || 'Error ' + r.status));
  return data;
}

const api = realApi;
const down = () => fail('The payment service isn\'t answering right now. Please try again in a few minutes.');
/** For things people click on: a problem at NOWPayments becomes a message they can read. */
async function ask(fn, what = down) {
  try { return await fn(); } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    console.error('NOWPayments:', e.status, e.message);
    return what(e);
  }
}
const signIn = async () => (await api('POST', '/auth', { email: np.email, password: np.password })).token;
async function estimate(amount, from, to) {
  const n = Number((await api('GET', `/estimate?amount=${amount}&currency_from=${from}&currency_to=${to}`)).estimated_amount);
  if (!(n > 0)) throw new ServiceError(0, `No price for ${from} to ${to}`);
  return n;
}

// ---- Adding funds ----

export async function startPayment(userId, cents, coin) {
  const r = await ask(() => api('POST', '/payment', { price_amount: cents / 100, price_currency: 'usd', pay_currency: coin, order_description: 'Balance' }),
    e => e.status === 400 && /min|small|less/i.test(e.message) ? fail(`That's below the smallest amount for ${COINS[coin].name} right now. Add more, or choose another coin.`) : down());
  if (!r.payment_id || !r.pay_address || !(Number(r.pay_amount) > 0)) { console.error('NOWPayments: incomplete payment'); down(); }
  return insert('crypto_payments', { user_id: userId, remote_id: String(r.payment_id), coin, address: String(r.pay_address), pay_amount: Number(r.pay_amount), price: cents, created_at: Date.now(), next_at: Date.now() + MINUTE });
}

const ARRIVING = ['confirming', 'confirmed', 'sending', 'partially_paid', 'finished'];
/** Asks NOWPayments about one payment and adds the money once it has really arrived. */
export async function checkPayment(id) {
  let p = get('SELECT * FROM crypto_payments WHERE id=?', id);
  const r = await api('GET', '/payment/' + encodeURIComponent(p.remote_id)), status = String(r.payment_status || '').toLowerCase(), now = Date.now();

  // An address stays valid for days. If the coin lost value since, the old amount isn't worth the old price any more.
  let rate = p.rate;
  if (!rate && ARRIVING.includes(status)) {
    const worth = await estimate(p.pay_amount, p.coin, 'usd') * 100;
    rate = worth >= p.price * 0.98 ? 1 : worth / p.price;
  }
  // More money sent to the same address later is a payment of its own. Staff look at those.
  const known = JSON.parse(p.extras), extra = [];
  let more = false;
  for (const x of Array.isArray(r.payment_extra_ids) ? r.payment_extra_ids.map(String) : []) {
    if (x === p.remote_id || known.includes(x)) continue;
    const e = await api('GET', '/payment/' + encodeURIComponent(x));
    if (!['finished', 'partially_paid'].includes(String(e.payment_status).toLowerCase())) { more = true; continue; }
    let worth = 0;
    try { worth = Math.round(await estimate(Number(e.actually_paid), String(e.pay_currency).toLowerCase(), 'usd') * 100); } catch { /* staff look it up */ }
    extra.push([x, worth]);
  }

  tx(() => {
    p = get('SELECT * FROM crypto_payments WHERE id=?', id); // another check may have been faster
    const age = now - p.created_at, seen = new Set(JSON.parse(p.extras));
    for (const [x, worth] of extra) if (!seen.has(x)) { seen.add(x); deposit(p.user_id, Math.max(1, worth), `Extra crypto payment ${x} to the address of payment ${p.remote_id}. Check the amount at NOWPayments.`); }
    let state = p.state, credited = p.credited;
    if (!['paid', 'check'].includes(state)) {
      if (status === 'finished' || status === 'partially_paid') {
        const part = Number(r.actually_paid) / p.pay_amount, cents = Math.round(p.price * (part >= 0.995 && part < 1.005 ? 1 : part) * rate);
        if (String(r.pay_currency).toLowerCase() !== p.coin || !(part > 0) || part > 3) {
          state = 'check';
          deposit(p.user_id, p.price, `Unusual crypto payment ${p.remote_id}. Look it up at NOWPayments first.`);
        } else {
          state = 'paid';
          if (cents > 0) { closeDeposit(deposit(p.user_id, cents, `${COINS[p.coin].name} payment ${p.remote_id}`), true); credited = cents; }
        }
      } else if (ARRIVING.includes(status)) state = 'seen';
      else if (status === 'failed' || status === 'refunded') state = 'closed';
      else if (status === 'expired' || age > WATCH) state = 'expired';
    }
    const open = state === 'waiting' || state === 'seen';
    run('UPDATE crypto_payments SET state=?, credited=?, rate=?, extras=?, next_at=? WHERE id=?', state, credited, rate, JSON.stringify([...seen]),
      age > WATCH && !more ? null : now + (open && age < 3 * HOUR ? MINUTE : open || more ? 15 * MINUTE : 12 * HOUR), id);
  });
}

// ---- Sending money ----

/** What the site earned and can still send to the owner's wallets. */
export function feesLeft() {
  const s = q => val(q) || 0;
  const moved = s('SELECT SUM(credited) FROM crypto_payments') + s(`SELECT SUM(cents) FROM transfers WHERE status<>'rejected'`);
  return Math.max(0, books().fees - s(`SELECT SUM(cents) FROM transfers WHERE withdrawal_id IS NULL AND status<>'rejected'`) - Math.ceil(moved * RESERVE_PCT / 100));
}
/** Crypto withdrawals that wait for staff and aren't being sent yet. */
export const readyToSend = () => all(`SELECT w.*, u.username FROM withdrawals w JOIN users u ON u.id=w.user_id WHERE w.status='pending' AND w.coin<>'' AND NOT EXISTS(SELECT 1 FROM transfers t WHERE t.withdrawal_id=w.id AND t.status<>'rejected') ORDER BY w.id LIMIT 50`);
/** A withdrawal that is on its way can't also be marked as sent or rejected by hand. */
export const sending = withdrawalId => !!get(`SELECT 1 FROM transfers WHERE withdrawal_id=? AND status NOT IN ('rejected','done')`, withdrawalId);

export async function checkAddress(coin, address) {
  const wrong = () => fail(`That isn't a ${COINS[coin].name} address. Copy it from your wallet again.`);
  if (!COINS[coin].address.test(address)) wrong();
  await ask(() => api('POST', '/payout/validate-address', { address, currency: coin, extra_id: null }), e => e.status === 400 ? wrong() : down());
}

/** Prepares a payout. `rows` runs inside a transaction, so two clicks can't send the same thing twice. */
async function prepare(rows) {
  if (!payoutsOn()) fail('Add your NOWPayments sign-in to the .env file first.');
  const ids = tx(() => rows().map(t => insert('transfers', { ...t, created_at: Date.now() })));
  if (!ids.length) fail('There\'s nothing to send.');
  // Nothing leaves without the code in confirmPayout(), so after a problem here it's safe to start again.
  try {
    const list = ids.map(id => get('SELECT * FROM transfers WHERE id=?', id));
    for (const t of list) { t.amount = sixDecimals(await estimate(t.cents / 100, 'usd', t.coin)); if (!t.amount) throw new ServiceError(400, 'The amount is too small for ' + COINS[t.coin].name); }
    const r = await api('POST', '/payout', { withdrawals: list.map(t => ({ address: t.address, currency: t.coin, amount: t.amount, unique_external_id: 'rocketmart-' + t.id })) }, await signIn());
    if (!r.id || r.withdrawals?.length !== list.length) throw new ServiceError(0, 'Incomplete answer to a payout');
    tx(() => list.forEach((t, i) => run(`UPDATE transfers SET status='code', batch=?, remote_id=?, amount=? WHERE id=?`, String(r.id), String((r.withdrawals.find(w => w.unique_external_id === 'rocketmart-' + t.id) || r.withdrawals[i]).id), t.amount, t.id)));
    return String(r.id);
  } catch (e) {
    run(`UPDATE transfers SET status='rejected', closed_at=? WHERE status='creating' AND id IN (${ids.join(',')})`, Date.now());
    if (!(e instanceof ServiceError)) throw e;
    console.error('NOWPayments:', e.status, e.message);
    fail(e.status ? `NOWPayments refused it: ${e.message}` : 'NOWPayments isn\'t answering. Nothing was sent.');
  }
}
export const sendWithdrawals = (only, auto = 0) => prepare(() => readyToSend().filter(w => !only || w.id === only).map(w => ({ withdrawal_id: w.id, coin: w.coin, address: w.pay_to, cents: w.amount, auto })));

// ---- Instant withdrawals ----
// With the NOWPayments 2FA secret in .env, the site types the code itself, so a crypto withdrawal goes out at once.
// Only up to instant_withdraw_max per person per day. Anything over it waits for staff, as before.
export const instantOn = () => payoutsOn() && !!np.totp && +setting('instant_withdraw_max') > 0;
const ownCode = () => codeAt(np.totp, stepNow());
/** Sends withdrawal `id` without staff if it may. Says whether it went out. Never fails: if not, staff send it. */
export async function sendInstantly(id) {
  const w = get('SELECT * FROM withdrawals WHERE id=?', id);
  if (!instantOn() || !w?.coin) return false;
  const today = val(`SELECT COALESCE(SUM(t.cents),0) FROM transfers t JOIN withdrawals x ON x.id=t.withdrawal_id WHERE x.user_id=? AND t.auto=1 AND t.status<>'rejected' AND t.created_at>?`, w.user_id, Date.now() - DAY);
  if (today + w.amount > +setting('instant_withdraw_max')) return false;
  try {
    await confirmPayout(await sendWithdrawals(id, 1), ownCode());
    return true;
  } catch (e) { console.error(`Instant withdrawal #${id}:`, e.message); return false; }
}
export const sendFees = (coin, cents) => prepare(() => {
  if (cents > feesLeft()) fail(`You can send at most ${money(feesLeft())}.`);
  return [{ withdrawal_id: null, coin, address: config.wallets[coin] || fail('There\'s no wallet for that coin in config.js.'), cents }];
});

export async function confirmPayout(batch, code) {
  if (!get(`SELECT 1 FROM transfers WHERE batch=? AND status='code'`, batch)) fail('This payout doesn\'t need a code any more.');
  code = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) fail('Type the six numbers from your authenticator app.');
  const jwt = await ask(signIn);
  try { await api('POST', `/payout/${encodeURIComponent(batch)}/verify`, { verification_code: code }, jwt); } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    console.error('NOWPayments:', e.status, e.message);
    if (e.status >= 400 && e.status < 500) fail(`NOWPayments didn't accept that: ${e.message}`);
    // No clear answer. It may be on its way, so it stays locked until checkPayout() knows.
  }
  run(`UPDATE transfers SET status='sending' WHERE batch=? AND status='code'`, batch);
  await checkPayout(batch).catch(e => console.error('NOWPayments:', e.message));
}

/** Only "finished" and "rejected" are final. Anything else stays locked, so nothing is ever sent twice. */
export async function checkPayout(batch) {
  const r = await api('GET', '/payout/' + encodeURIComponent(batch)), list = [].concat(r).flatMap(x => x?.withdrawals || [x]);
  tx(() => {
    for (const t of all(`SELECT * FROM transfers WHERE batch=? AND status IN ('code','sending','failed')`, batch)) {
      const w = list.find(x => String(x?.id) === t.remote_id), s = String(w?.status || '').toLowerCase();
      if (s === 'finished') {
        run(`UPDATE transfers SET status='done', hash=?, closed_at=? WHERE id=?`, String(w.hash || ''), Date.now(), t.id);
        if (t.withdrawal_id) closeWithdrawal(t.withdrawal_id, true);
      } else if (s === 'rejected') run(`UPDATE transfers SET status='rejected', closed_at=? WHERE id=?`, Date.now(), t.id);
      else if (s === 'failed') run(`UPDATE transfers SET status='failed' WHERE id=?`, t.id);
      else if (['waiting', 'processing', 'sending'].includes(s)) run(`UPDATE transfers SET status='sending' WHERE id=?`, t.id);
    }
  });
}

/** The coins NOWPayments holds for the site, or null if it doesn't answer. */
export async function heldCoins() {
  if (!np.key) return null;
  try { return Object.entries(await api('GET', '/balance')).filter(([, b]) => b?.amount > 0 || b?.pendingAmount > 0).map(([coin, b]) => ({ coin: coin.toUpperCase(), amount: coinText(b.amount), pending: coinText(b.pendingAmount || 0) })); } catch (e) { console.error('NOWPayments:', e.message); return null; }
}

let busy = false;
/** Runs every half minute. One payment that can't be checked never holds up the others. */
export async function cryptoTick() {
  if (busy || !cryptoOn()) return;
  busy = true;
  try {
    run(`UPDATE transfers SET status='rejected', closed_at=?1 WHERE status='creating' AND created_at<?1-?2`, Date.now(), 10 * MINUTE); // the server stopped halfway
    for (const p of all('SELECT id FROM crypto_payments WHERE next_at<=? ORDER BY next_at LIMIT 20', Date.now())) try { await checkPayment(p.id); } catch (e) {
      console.error(`Crypto payment ${p.id}:`, e.message);
      run('UPDATE crypto_payments SET next_at=? WHERE id=?', Date.now() + 5 * MINUTE, p.id);
    }
    if (payoutsOn()) for (const t of all(`SELECT DISTINCT batch FROM transfers WHERE status IN ('code','sending','failed') LIMIT 20`)) try { await checkPayout(t.batch); } catch (e) { console.error(`Payout ${t.batch}:`, e.message); }
    // An instant withdrawal whose code didn't go through gets another try with the next code, within NOWPayments' hour.
    if (instantOn()) for (const t of all(`SELECT DISTINCT batch FROM transfers WHERE status='code' AND auto=1 AND created_at>? LIMIT 5`, Date.now() - 50 * MINUTE)) try { await confirmPayout(t.batch, ownCode()); } catch (e) { console.error(`Instant payout ${t.batch}:`, e.message); }
  } finally { busy = false; }
}
