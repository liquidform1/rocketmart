// Paying with crypto, and the staff side of it. How it works is in lib/crypto.js.
import config from '../config.js';
import { all, get, val, setting } from '../lib/db.js';
import { html, money, ago, cents, oneOf, fail, limit, HOUR } from '../lib/util.js';
import { books } from '../lib/market.js';
import { options, act } from '../lib/layout.js';
import { COINS, RESERVE_PCT, cryptoOn, payoutsOn, coinText, startPayment, checkPayment, feesLeft, readyToSend, sendWithdrawals, sendFees, confirmPayout, heldCoins } from '../lib/crypto.js';
import { tabs } from './account.js';
import { adminPages } from './admin.js';

export const coinOptions = Object.entries(COINS).map(([k, x]) => [k, `${x.name} (${x.short})`]);
const STATE = { waiting: 'Waiting for your payment', seen: 'On its way', paid: 'Added to your balance', expired: 'Expired', closed: 'Didn\'t go through', check: 'Being checked by staff' };
const facts = pairs => html`<dl class="terms">${pairs.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`;
const SENDING = { creating: 'Being prepared', code: 'Needs your code', sending: 'On its way', done: 'Sent', rejected: 'Not sent', failed: 'Stuck. Ask NOWPayments support' };

export const payForm = c => html`<form method="post" action="/wallet/crypto">${c.csrf}<label>Amount in dollars<input name="amount" inputmode="decimal" required placeholder="25.00"></label><label>Pay with<select name="coin">${options(coinOptions, 'btc')}</select></label><button class="btn">Continue</button></form>`;
/** Payments that may still arrive, for the Wallet page. */
export const openPayments = userId => all(`SELECT * FROM crypto_payments WHERE user_id=? AND (state='seen' OR state='waiting' AND created_at>?) ORDER BY id DESC LIMIT 10`, userId, Date.now() - 24 * HOUR);

export default app => {
  const { post, log } = adminPages(app);
  const mine = c => get('SELECT * FROM crypto_payments WHERE id=? AND user_id=?', parseInt(c.p.id) || 0, c.user.id);

  app.post('/wallet/crypto', 'user', async c => {
    if (!cryptoOn()) fail('Crypto payments aren\'t set up yet.');
    const amount = cents(c.b.amount), coin = oneOf(c.b.coin, Object.keys(COINS), 'coin');
    if (amount < +setting('min_deposit')) fail(`The smallest deposit is ${money(+setting('min_deposit'))}.`);
    limit('crypto' + c.user.id, 10, HOUR);
    c.redirect('/wallet/pay/' + await startPayment(c.user.id, amount, coin));
  });
  app.get('/wallet/pay/:id', 'user', async c => {
    let p = mine(c);
    if (!p) return c.missing();
    if (['waiting', 'seen'].includes(p.state)) {
      // Opening the page asks NOWPayments, but not more than a few times a minute.
      try { limit('look' + p.id, 4, 60e3); await checkPayment(p.id); p = mine(c); } catch { /* the background check tries again */ }
    }
    const coin = COINS[p.coin], waiting = p.state === 'waiting';
    c.page('Pay with ' + coin.name, html`${tabs(c)}<p class="crumb"><a href="/wallet">Wallet</a></p><h1>Pay with ${coin.name}</h1>
<div class="two"><section><h2>${STATE[p.state]}</h2>${waiting ? html`<p>Send exactly this amount of ${coin.short}:</p><div class="secret"><pre>${coinText(p.pay_amount)}</pre><button type="button" class="link-btn" data-copy>Copy</button></div>
<p>To this address:</p><div class="secret"><pre>${p.address}</pre><button type="button" class="link-btn" data-copy>Copy</button></div>
<a class="btn plain" href="/wallet/pay/${p.id}">Check now</a>`
  : p.state === 'seen' ? html`<p>We can see your payment. It's added to your balance as soon as the ${coin.name} network has confirmed it.</p><a class="btn plain" href="/wallet/pay/${p.id}">Check now</a>`
  : p.state === 'paid' ? html`<p>${money(p.credited)} was added to your balance.</p><a class="btn" href="/buy">Go shopping</a>`
  : p.state === 'check' ? html`<p>Something about this payment is unusual, so staff check it. You get a notification.</p>`
  : html`<p>Don't send anything to the old address. <a href="/wallet">Start again</a> if you still want to pay.</p><p class="muted">Did you already send it? <a href="/support">Write to support</a> with the payment number.</p>`}</section>
<section><h2>Details</h2>${facts([['You get', money(p.state === 'paid' ? p.credited : p.price)], ['Network', coin.network], ['Started', ago(p.created_at)], ['Payment number', p.remote_id]])}
${waiting ? html`<ul><li>Send only ${coin.short}, and only on the ${coin.network} network. Anything else can be lost.</li><li>Pay soon. If ${coin.name} gets cheaper before your payment arrives, less is added.</li><li>Your wallet's network fee comes on top.</li><li>You can close this page. We keep checking.</li></ul>` : ''}</section></div>`, { active: 'wallet' });
  });

  post('/admin/crypto/withdrawals', async c => {
    const only = parseInt(c.b.id) || 0;
    await sendWithdrawals(only);
    log(c, only ? `Prepared withdrawal #${only} in crypto` : 'Prepared all crypto withdrawals');
    return 'Ready. Type the code from your authenticator app to send it.';
  });
  post('/admin/crypto/fees', async c => {
    const coin = oneOf(c.b.coin, Object.keys(COINS), 'coin'), amount = cents(c.b.amount);
    await sendFees(coin, amount);
    log(c, `Prepared ${money(amount)} of fees for the ${COINS[coin].name} wallet`);
    return 'Ready. Type the code from your authenticator app to send it.';
  });
  post('/admin/crypto/confirm', async c => {
    limit('payout' + c.user.id, 10, HOUR);
    const batch = String(c.b.batch || ''), total = val('SELECT SUM(cents) FROM transfers WHERE batch=?', batch) || 0;
    await confirmPayout(batch, c.b.code);
    log(c, `Confirmed ${money(total)} in crypto`);
    return 'Confirmed. NOWPayments is sending it.';
  });
};

/** The crypto part of Admin > Money. */
export async function cryptoPanel(c) {
  if (!cryptoOn()) return html`<h2>Crypto</h2><p>Not connected yet. README.md explains how to connect NOWPayments, which holds the payments and pays them out.</p>`;
  const b = books(), left = feesLeft(), ready = readyToSend(), held = await heldCoins();
  const list = all(`SELECT t.*, u.username FROM transfers t LEFT JOIN withdrawals w ON w.id=t.withdrawal_id LEFT JOIN users u ON u.id=w.user_id ORDER BY t.id DESC LIMIT 30`), batches = [...new Set(list.filter(t => t.status === 'code').map(t => t.batch))];
  return html`${batches.map(x => html`<div class="panel narrow"><h2>Needs your code</h2><ul>${list.filter(t => t.batch === x).map(t => html`<li>${money(t.cents)} (${coinText(t.amount)} ${COINS[t.coin].short}) to ${t.username || 'your own wallet'}<small class="line muted">${t.address}</small></li>`)}</ul>
<form method="post" action="/admin/crypto/confirm">${c.csrf}<input type="hidden" name="batch" value="${x}"><label>Code from the authenticator app of your NOWPayments account<input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="7"></label><button class="btn">Send it</button></form><p class="muted after-form">Without the code, NOWPayments drops it after an hour and nothing is sent.</p></div>`)}
<h1>Crypto</h1><div class="two"><section><h2>Your fees</h2>${facts([['Ready to send', money(left)], ['Earned in total', money(b.fees)]])}
${!payoutsOn() ? html`<p class="muted">Add your NOWPayments sign-in to the .env file to send money from here.</p>` : left ? html`<form method="post" action="/admin/crypto/fees">${c.csrf}<label>Amount in dollars<input name="amount" inputmode="decimal" required value="${(left / 100).toFixed(2)}"></label><label>Send to<select name="coin">${options(coinOptions.filter(([k]) => config.wallets[k]), 'btc')}</select></label><button class="btn">Send to my wallet</button></form>` : ''}
<p class="muted">Fees are counted when an order is completed. ${RESERVE_PCT}% of everything that moves through NOWPayments stays there for its costs.</p></section>
<section><h2>Your wallets</h2>${facts(Object.entries(COINS).map(([k, x]) => [x.name, config.wallets[k] || 'None']))}<p class="muted">They can only be changed in config.js, so someone who gets into an admin account can't swap them.</p></section></div>
<h2>Held at NOWPayments</h2>${held?.length ? html`<table><thead><tr><th>Coin</th><th class="r">Available</th><th class="r">Arriving</th></tr></thead><tbody>${held.map(h => html`<tr><td>${h.coin}</td><td class="r">${h.amount}</td><td class="r">${h.pending}</td></tr>`)}</tbody></table>` : html`<p class="muted">${held ? 'Nothing yet.' : 'NOWPayments isn\'t answering right now.'}</p>`}
<p class="after-table">Owed to users and held for open orders: <b>${money(b.balances + b.held)}</b>. Keep at least that much there.</p>
${ready.length > 1 && payoutsOn() ? html`<p>${act(c, '/admin/crypto/withdrawals', `Send all ${ready.length} crypto withdrawals`, { cls: 'btn' })}</p>` : ''}
${list.length ? html`<h2>Sent in crypto</h2><table class="stack"><thead><tr><th>To</th><th>When</th><th class="r">Amount</th><th>Status</th></tr></thead><tbody>${list.map(t => html`<tr><td class="main">${t.username || 'Your wallet'}<small class="line muted">${t.address}</small></td><td data-label="When">${ago(t.created_at)}</td><td class="r" data-label="Amount">${money(t.cents)}${t.amount ? html`<small class="line muted">${coinText(t.amount)} ${COINS[t.coin].short}</small>` : ''}</td><td data-label="Status">${SENDING[t.status]}</td></tr>`)}</tbody></table>` : ''}`;
}
