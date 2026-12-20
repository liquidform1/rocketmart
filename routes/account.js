import config from '../config.js';
import { all, get, run, insert, setting } from '../lib/db.js';
import { UserError, html, raw, money, ago, when, dayKey, text, cents, fail, limit, localPath, messageWait, MESSAGE_WAIT, HOUR } from '../lib/util.js';
import { startSession, endSession } from '../lib/auth.js';
import { useCode, startStep, stepOf, endStep } from '../lib/totp.js';
import { deposit, closeDeposit, withdraw, say, inDispute, blocked, notify } from '../lib/market.js';
import { pager, options, act, subnav, online } from '../lib/layout.js';
import { COINS, cryptoOn, checkAddress, instantOn, sendInstantly } from '../lib/crypto.js';
import { payForm, openPayments, coinOptions } from './crypto.js';

export const tabs = c => subnav(c, [['/account', 'Profile'], ['/wallet', 'Wallet'], ['/rewards', 'Rewards'], ['/disputes', 'Disputes', get(`SELECT COUNT(*) AS n FROM orders WHERE status='disputed' AND (buyer_id=?1 OR seller_id=?1)`, c.user.id).n], ['/notifications', 'Notifications', get('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND seen=0', c.user.id).n], ['/saved', 'Saved'], ['/account/security', 'Security'], ['/support', 'Support', get(`SELECT COUNT(*) AS n FROM support_tickets WHERE user_id=? AND status='open' AND answered=1`, c.user.id).n]], 'Account');
export const enter = (c, id, next = c.b.next) => {
  if (c.cookies.rm_session) endSession(c.cookies.rm_session);
  // A sign-in from a kind of device we haven't seen on this account yet is worth a warning.
  const before = all('SELECT DISTINCT agent FROM logins WHERE user_id=? AND ok=1', id).map(l => l.agent);
  if (before.length && !before.includes(c.agent)) notify(id, `New sign-in from ${c.agent}. If that wasn't you, sign out everywhere under Security and check your Google account.`, '/account/security');
  insert('logins', { user_id: id, agent: c.agent, ok: 1, at: Date.now() });
  c.cookie('rm_session', startSession(id, c.agent), 30 * 86400);
  c.newCsrf();
  c.redirect(localPath(next));
};

export const messageItem = (m, me) => html`<li class="${m.staff ? 'staff' : m.sender_id === me ? 'me' : ''}" data-id="${m.id}"><p class="muted"><b>${m.staff ? 'Support' : m.sender_id === me ? 'You' : m.username}</b> · ${when(m.at)}</p><p class="pre">${m.text}</p>${m.image ? html`<a href="/uploads/${m.image}" target="_blank" rel="noopener"><img class="photo" src="/uploads/${m.image}" alt="Attached picture"></a>` : ''}</li>`;
/** One optional picture. app.js shrinks it and puts it in the hidden field. */
export const pictureField = () => html`<label>Picture (optional)<input type="file" accept="image/png,image/jpeg,image/webp" data-image="1600"></label><input type="hidden" name="image" value=""><img data-preview class="photo" alt="Your picture" hidden>`;
export const messagesOf = (convId, after = 0) => all('SELECT m.*, u.username FROM messages m LEFT JOIN users u ON u.id=m.sender_id WHERE m.conv_id=? AND m.id>? ORDER BY m.id DESC LIMIT 200', convId, after).reverse();
export function markRead(convId, userId) {
  run('INSERT INTO conv_reads(conv_id,user_id,last_id) SELECT ?1, ?2, COALESCE(MAX(id),0) FROM messages WHERE conv_id=?1 ON CONFLICT(conv_id,user_id) DO UPDATE SET last_id=excluded.last_id', convId, userId);
}
export const sayForm = (c, action, label = 'Write a message', fields = '', picture = false) => html`<form class="say" method="post" action="${action}" data-wait="${MESSAGE_WAIT}">${c.csrf}${fields}<label>${label}<textarea name="text" rows="3" required maxlength="2000"></textarea></label>${picture ? pictureField() : ''}<button class="btn">Send</button></form>`;
/** The chat window. `closed` is the reason nobody can write here, if there is one. app.js sends without reloading. */
export function chat(c, conv, state = '', closed = '', { title = 'Chat', top = '' } = {}) {
  const list = messagesOf(conv.id);
  return html`<section class="panel chatbox" id="chat"><h2>${title}</h2>${top}<ul class="thread" id="thread" data-poll="/messages/${conv.id}/poll" data-state="${state}" aria-live="polite">${list.map(m => messageItem(m, c.user.id))}</ul>${list.length ? '' : html`<p class="muted" id="noMessages">No messages yet. Say hello.</p>`}
${closed ? html`<p class="cover-note">${closed}</p>` : html`<form class="say" method="post" action="/messages/${conv.id}" data-chat data-wait="${MESSAGE_WAIT}">${c.csrf}<label><span class="sr-only">Write a message</span><textarea name="text" rows="2" required maxlength="2000" placeholder="Write a message" title="Enter sends. Shift+Enter starts a new line."></textarea></label><button class="btn">Send</button></form>`}</section>`;
}

const TYPES = [['', 'Everything'], ['deposit', 'Deposits'], ['purchase', 'Purchases'], ['refund', 'Refunds'], ['sale', 'Sales'], ['withdrawal', 'Withdrawals'], ['reward', 'Rewards'], ['adjustment', 'Changes by staff']];

export default app => {
  // The second step, for accounts that turned it on.
  app.get('/login/code', c => {
    if (c.user || !stepOf(c.cookies.rm_step)) return c.redirect(c.user ? '/' : '/login');
    c.page('Enter your code', html`<h1>Enter your code</h1><form method="post" action="/login/code">${c.csrf}<label>The six numbers from your app<input name="code" required autocomplete="one-time-code" maxlength="20" autofocus><small class="muted">Lost your phone? Type one of your recovery codes.</small></label><button class="btn">Sign in</button></form><p class="after-form"><a href="/login">Start again</a></p>`, { active: 'login', wide: false });
  });
  app.post('/login/code', c => {
    const s = stepOf(c.cookies.rm_step);
    if (!s) { c.flash('error', 'That took too long or had too many tries. Sign in again.'); return c.redirect('/login'); }
    limit('code' + s.userId, 10, 15 * 60e3);
    s.tries++;
    if (!useCode(s.userId, c.b.code)) { insert('logins', { user_id: s.userId, agent: c.agent, ok: 0, at: Date.now() }); c.flash('error', 'That code isn\'t right. Try the next one.'); return c.redirect('/login/code'); }
    endStep(c.cookies.rm_step); c.cookie('rm_step', '', 0);
    enter(c, s.userId, s.next);
  });
  app.post('/logout', c => { if (c.cookies.rm_session) endSession(c.cookies.rm_session); c.cookie('rm_session', '', 0); c.newCsrf(); c.redirect('/'); });

  app.get('/account', 'user', c => {
    const u = c.user;
    c.page('Account', html`${tabs(c)}<div class="row-between"><h1>${u.username}</h1>${act(c, '/logout', 'Log out', { cls: 'btn plain' })}</div><div class="narrow">
<p class="muted">${u.email} · <a href="/u/${u.username}">See your public page</a></p>
<form method="post" action="/account">${c.csrf}<label>About you<textarea name="bio" rows="4" maxlength="600">${u.bio}</textarea><small class="muted">Shown on your public page.</small></label><label>Country<input name="country" maxlength="40" value="${u.country}"></label><button class="btn">Save</button></form>
<h2>Signing in</h2><p class="muted">You sign in with Google as ${u.email}. Two-step sign-in and your devices are under <a href="/account/security">Security</a>.</p></div>`, { active: 'account' });
  });
  app.post('/account', 'user', c => { run('UPDATE users SET bio=?, country=? WHERE id=?', text(c.b.bio, 'About you', 0, 600), text(c.b.country, 'Country', 0, 40), c.user.id); c.flash('success', 'Saved.'); c.redirect('/account'); });

  app.get('/wallet', 'user', c => {
    const u = c.user, id = u.id, how = setting('payment_instructions');
    const held = get('SELECT COALESCE(SUM(total),0) AS n FROM orders WHERE buyer_id=? AND closed=0', id).n, coming = get('SELECT COALESCE(SUM(subtotal-seller_fee),0) AS n FROM orders WHERE seller_id=? AND closed=0', id).n;
    const waiting = [...openPayments(id).map(p => ({ what: html`<a href="/wallet/pay/${p.id}">${COINS[p.coin].name} payment</a>`, amount: p.price, created_at: p.created_at })),
      ...all(`SELECT 'Deposit' AS what, amount, created_at FROM deposits WHERE user_id=?1 AND status='pending' UNION ALL SELECT 'Withdrawal', amount, created_at FROM withdrawals WHERE user_id=?1 AND status='pending'`, id)];
    const manual = how ? html`<p class="pre">${how}</p><p class="muted">Send the payment first, then fill this in. Staff add it after checking.</p>
<form method="post" action="/wallet/deposit">${c.csrf}<label>Amount in dollars<input name="amount" inputmode="decimal" required placeholder="25.00"></label><label>Payment reference<input name="reference" required maxlength="200"></label><button class="btn ${cryptoOn() ? 'plain' : ''}">I've paid</button></form>` : '';
    const crypto = cryptoOn();
    const type = TYPES.some(t => t[0] === c.q.type) ? c.q.type || '' : '', size = 50, page = Math.min(1e6, Math.max(1, parseInt(c.q.page) || 1)), total = get(`SELECT COUNT(*) AS n FROM ledger WHERE user_id=?1 AND (?2='' OR type=?2)`, id, type).n;
    const log = all(`SELECT l.*, o.code FROM ledger l LEFT JOIN orders o ON o.id=l.order_id WHERE l.user_id=?1 AND (?2='' OR l.type=?2) ORDER BY l.id DESC LIMIT ?3 OFFSET ?4`, id, type, size, (page - 1) * size);
    c.page('Wallet', html`${tabs(c)}<h1>Wallet</h1><dl class="figures"><div><dt>Balance</dt><dd>${money(u.balance)}</dd></div><div><dt>Held for your purchases</dt><dd>${money(held)}</dd></div><div><dt>On its way from sales</dt><dd>${money(coming)}</dd></div></dl>
<div class="two"><section><h2>Add funds</h2>${crypto ? html`<p class="muted">Pay with Bitcoin, Ethereum or Solana. It's added as soon as the network has confirmed it.</p>${payForm(c)}${manual ? html`<details class="after-form"><summary>Another way to pay</summary>${manual}</details>` : ''}` : manual || html`<p class="muted">Payments aren't set up yet.</p>`}</section>
<section><h2>Withdraw</h2><p class="muted">At least ${money(+setting('min_withdrawal'))}. ${instantOn() ? `Crypto withdrawals up to ${money(+setting('instant_withdraw_max'))} a day are sent straight away. Anything more is checked by staff first.` : 'Staff check every withdrawal before it\'s sent.'}</p><form method="post" action="/wallet/withdraw">${c.csrf}<label>Amount in dollars<input name="amount" inputmode="decimal" required></label>${crypto ? html`<label>Send it as<select name="coin">${options([...coinOptions, ['', 'Another way, by hand']], 'btc')}</select></label><label>Your wallet address<input name="pay_to" required maxlength="200" placeholder="Copy it from your wallet"><small class="muted">It must be for the coin you chose. Money sent to a wrong address is gone.</small></label>` : html`<label>Where should we send it?<input name="pay_to" required maxlength="200" placeholder="PayPal email or wallet address"></label>`}${u.totp ? html`<label>Code from your authenticator app<input name="code" required autocomplete="one-time-code" maxlength="20"></label>` : ''}<button class="btn plain">Request withdrawal</button></form></section></div>
${waiting.length ? html`<h2>Waiting</h2><table><tbody>${waiting.map(w => html`<tr><td>${w.what}</td><td>${ago(w.created_at)}</td><td class="r">${money(w.amount)}</td></tr>`)}</tbody></table>` : ''}
<div class="row-between after-form"><h2>History</h2>${log.length || type ? html`<form action="/wallet" data-auto><select name="type" aria-label="Show">${options(TYPES, type)}</select><noscript><button class="btn plain">Show</button></noscript></form>` : ''}</div>${log.length ? html`<div id="results"><table class="stack"><thead><tr><th>What</th><th>When</th><th class="r">Amount</th><th class="r">Balance</th></tr></thead><tbody>${log.map(l => html`<tr><td class="main">${l.code ? html`<a href="/order/${l.code}">${l.note}</a>` : l.note}</td><td data-label="When">${when(l.at)}</td><td class="r ${l.amount > 0 ? 'pos' : ''}" data-label="Amount">${l.amount > 0 ? '+' : ''}${money(l.amount)}</td><td class="r" data-label="Balance">${money(l.balance_after)}</td></tr>`)}</tbody></table>${pager(c, { page, pages: Math.max(1, Math.ceil(total / size)) })}</div><p class="after-table"><a href="/wallet/history.csv" download>Download as a spreadsheet</a></p>` : html`<p class="muted">Nothing yet.</p>`}`, { active: 'wallet' });
  });
  app.get('/wallet/history.csv', 'user', c => {
    limit('export' + c.user.id, 10, HOUR);
    c.download(`balance-${dayKey()}.csv`, [['Date', 'Type', 'What', 'Amount', 'Balance'], ...all('SELECT * FROM ledger WHERE user_id=? ORDER BY id DESC', c.user.id).map(l => [new Date(l.at).toISOString(), l.type, l.note, (l.amount / 100).toFixed(2), (l.balance_after / 100).toFixed(2)])], true);
  });
  app.post('/wallet/deposit', 'user', c => {
    limit('deposit' + c.user.id, 10, HOUR);
    const amount = cents(c.b.amount);
    if (!setting('payment_instructions')) fail('Payments aren\'t set up yet.');
    if (amount < +setting('min_deposit')) fail(`The smallest deposit is ${money(+setting('min_deposit'))}.`);
    deposit(c.user.id, amount, text(c.b.reference, 'The payment reference', 3, 200));
    c.flash('success', 'Thanks. We\'ll add it as soon as we\'ve checked the payment.');
    c.redirect('/wallet');
  });
  app.post('/wallet/withdraw', 'user', async c => {
    limit('withdraw' + c.user.id, 10, HOUR);
    const amount = cents(c.b.amount), coin = cryptoOn() && COINS[c.b.coin] ? c.b.coin : '';
    if (amount < +setting('min_withdrawal')) fail(`The smallest withdrawal is ${money(+setting('min_withdrawal'))}.`);
    const to = text(c.b.pay_to, 'Where to send it', 4, 200);
    if (amount > c.user.balance) fail('There isn\'t enough balance for that.');
    if (coin) await checkAddress(coin, to);
    if (c.user.totp) { limit('code' + c.user.id, 10, 15 * 60e3); if (!useCode(c.user.id, c.b.code)) fail('That code isn\'t right. Wait for the next one and try again.'); }
    const id = withdraw(c.user.id, amount, to, coin);
    if (coin && await sendInstantly(id)) { c.flash('success', `Sent. It reaches your wallet as soon as the ${COINS[coin].name} network confirms it, usually within minutes.`); return c.redirect('/wallet'); }
    c.flash('success', 'Requested. We\'ll tell you when it\'s sent.'); c.redirect('/wallet');
  });


  app.get('/notifications', 'user', c => {
    const list = all('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100', c.user.id);
    run('UPDATE notifications SET seen=1 WHERE user_id=? AND seen=0', c.user.id);
    c.page('Notifications', html`${tabs(c)}<div class="row-between"><h1>Notifications</h1><span><a href="/notifications/settings">Choose what you hear about</a></span></div>${list.length ? html`<table><tbody>${list.map(n => html`<tr><td>${n.seen ? '' : html`<span class="new">New</span> `}<a href="${n.link}">${n.text}</a></td><td class="r muted">${ago(n.at)}</td></tr>`)}</tbody></table><p class="after-table">${act(c, '/notifications/clear', 'Clear the list')}</p>` : html`<p class="muted">Nothing yet.</p>`}`, { active: 'account' });
  });

  // ---- Messages ----
  const conversation = c => {
    const x = get(`SELECT c.*, a.username AS a_name, b.username AS b_name, a.last_seen AS a_seen, b.last_seen AS b_seen, o.code, o.status, o.title, f.title AS offer_title FROM conversations c
      JOIN users a ON a.id=c.a_id JOIN users b ON b.id=c.b_id LEFT JOIN orders o ON o.id=c.order_id LEFT JOIN offers f ON f.id=c.offer_id WHERE c.id=?`, parseInt(c.p.id) || 0);
    if (!x) return null;
    x.member = [x.a_id, x.b_id].includes(c.user.id);
    return x.member ? x : null;
  };
  app.get('/messages', 'user', c => {
    const list = all(`SELECT c.*, u.username, u.last_seen, o.title, o.code, o.status, f.title AS offer_title, (SELECT text FROM messages WHERE conv_id=c.id ORDER BY id DESC LIMIT 1) AS last,
      EXISTS(SELECT 1 FROM messages m WHERE m.conv_id=c.id AND m.sender_id<>?1 AND m.id>COALESCE((SELECT last_id FROM conv_reads WHERE conv_id=c.id AND user_id=?1),0)) AS unread
      FROM conversations c JOIN users u ON u.id=CASE WHEN c.a_id=?1 THEN c.b_id ELSE c.a_id END LEFT JOIN orders o ON o.id=c.order_id LEFT JOIN offers f ON f.id=c.offer_id
      WHERE (c.a_id=?1 OR c.b_id=?1) AND EXISTS(SELECT 1 FROM messages WHERE conv_id=c.id) ORDER BY c.last_at DESC LIMIT 100`, c.user.id);
    c.page('Messages', html`<h1>Messages</h1>${list.length ? html`<ul class="inbox">${list.map(m => html`<li><a href="${m.code ? '/order/' + m.code + '#chat' : '/messages/' + m.id}"><img src="/icons/user/${m.username}.svg" alt=""><span class="inbox-text"><b>${m.username}</b>${m.unread ? html` <span class="new">New</span>` : ''}<small class="line muted">${m.title ? 'Order: ' + m.title : m.offer_title || 'Chat'}</small><span class="last">${m.last}</span></span><small class="muted nowrap">${ago(m.last_at)}</small></a></li>`)}</ul>` : html`<p class="muted">No messages yet. Ask a seller something from any product page.</p>`}`, { active: 'messages' });
  });
  app.get('/messages/:id', 'user', c => {
    const x = conversation(c);
    if (!x) return c.missing();
    if (x.code) return c.redirect(`/order/${x.code}#chat`);
    markRead(x.id, c.user.id);
    const a = x.a_id === c.user.id;
    c.page('Chat with ' + (a ? x.b_name : x.a_name), html`<p class="crumb"><a href="/messages">Messages</a></p><h1>${a ? x.b_name : x.a_name}</h1><p>${online(a ? x.b_seen : x.a_seen)}${x.offer_title ? html` · About <a href="/offer/${x.offer_id}">${x.offer_title}</a>` : ''}</p><p class="cover-note">Keep payments on this site. Anything paid elsewhere isn't covered by the money back guarantee.</p>${chat(c, x, '', inDispute(x.a_id, x.b_id) ? 'You have an open dispute with this person, so messages are off. Write to support in your ticket instead.' : blocked(x.a_id, x.b_id) ? 'One of you blocked the other, so messages are off.' : '')}`, { active: 'messages' });
  });
  app.get('/messages/:id/poll', 'user', c => {
    const x = conversation(c);
    if (!x) return c.missing();
    const list = messagesOf(x.id, parseInt(c.q.after) || 0);
    if (list.length) markRead(x.id, c.user.id);
    c.json({ html: String(html`${list.map(m => messageItem(m, c.user.id))}`), state: x.status || '' });
  });
  app.post('/messages/:id', 'user', c => {
    const x = conversation(c);
    if (!x) return c.missing();
    limit('say' + c.user.id, 30, 5 * 60e3);
    if (inDispute(x.a_id, x.b_id)) fail('You have an open dispute with this person. Write to support in your ticket instead.');
    if (!x.order_id && blocked(x.a_id, x.b_id)) fail('You can\'t message this person.');
    if (x.order_id && get('SELECT 1 FROM disputes WHERE order_id=?', x.order_id)) fail('This chat is closed.');
    const body = text(c.b.text, 'The message', 1, 2000);
    messageWait(c.user.id);
    say(x, c.user, body);
    if (c.req.headers['x-chat']) return c.json({ ok: true }); // sent from the chat window, which shows it by itself
    c.redirect(x.code ? '/order/' + x.code : '/messages/' + x.id);
  });
};
