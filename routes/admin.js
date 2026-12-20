import config from '../config.js';
import { all, get, run, val, insert, tx, setting, setSetting } from '../lib/db.js';
import { html, money, num, ago, when, text, cents, int, oneOf, fail, DAY, messageWait } from '../lib/util.js';
import { KINDS, sellerStats } from '../lib/catalog.js';
import { saveImage } from '../lib/images.js';
import { books, orderByCode, resolve, ticketSay, ticketMessages, closeDeposit, closeWithdrawal, ledger, notify } from '../lib/market.js';
import { endAllSessions } from '../lib/auth.js';
import { announce } from '../lib/shop.js';
import { subnav, options, checked, act, status, gameIcon, offerImage, rating } from '../lib/layout.js';
import { messagesOf, messageItem, sayForm } from './account.js';
import { FILTERS, statusFilter } from './orders.js';
import { cryptoPanel } from './crypto.js';
import { cryptoOn, payoutsOn } from '../lib/crypto.js';

const n = sql => val('SELECT COUNT(*) FROM ' + sql);
const tabs = c => subnav(c, [['/admin', 'Overview'], ['/admin/disputes', 'Disputes', n(`disputes WHERE status='open'`)], ['/admin/sellers', 'Sellers', n(`users WHERE seller='pending'`)], ['/admin/money', 'Money', n(`deposits WHERE status='pending'`) + n(`withdrawals WHERE status='pending'`)],
  ['/admin/orders', 'Orders'], ['/admin/offers', 'Products', n(`reports WHERE status='open'`) + n(`offers WHERE status='pending'`)], ['/admin/users', 'Users'], ['/admin/games', 'Games'], ['/admin/support', 'Support', n(`support_tickets WHERE status='open' AND answered=0`) + n(`user_reports WHERE status='open'`)], ['/admin/codes', 'Codes'], ['/admin/news', 'News'], ['/admin/stats', 'Statistics'], ['/admin/settings', 'Settings'], ['/admin/log', 'Log']], 'Admin');
const log = (c, t) => insert('admin_log', { admin_id: c.user.id, text: t, at: Date.now() });
/** Ban or unban, on the list of users and on each user's page. */
export const banButton = (c, u) => u.role === 'admin' ? '' : act(c, `/admin/users/${u.id}/ban`, u.banned ? 'Unban' : 'Ban', { cls: u.banned ? 'link-btn' : 'link-btn danger', ask: u.banned ? '' : `Ban ${u.username}? They're signed out, can't sign in, and their products are hidden. Open orders carry on.` });

/** How staff pages are made: the menu on top, and after an action a message and the same page again. */
export const adminPages = app => ({
  page: (path, title, body) => app.get(path, 'admin', async c => { const b = await body(c); if (b) c.page(title, html`${tabs(c)}${b}`, { active: 'admin' }); }),
  post: (path, fn) => app.post(path, 'admin', async c => { const msg = await fn(c); if (msg) c.flash('success', msg); if (!c.done) c.back('/admin'); }),
  log,
});

export default app => {
  const { page, post } = adminPages(app);

  page('/admin', 'Admin', () => {
    const b = books(), since = Date.now() - 30 * DAY;
    const todo = [!setting('payment_instructions') && !cryptoOn() && 'Connect NOWPayments (see README.md) or write payment instructions in Settings, or nobody can add funds.', !setting('support_contact') && 'Add a support contact in Settings.'].filter(Boolean);
    const recent = all('SELECT o.code, o.title, o.total, o.status, o.created_at, b.username AS buyer, s.username AS seller FROM orders o JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=o.seller_id ORDER BY o.id DESC LIMIT 12');
    return html`<h1>Overview</h1>${todo.length ? html`<div class="flash"><b>Still to set up</b><ul>${todo.map(t => html`<li>${t}</li>`)}</ul></div>` : ''}
${b.off ? html`<div class="flash error">The books are off by ${money(b.off)}. Stop withdrawals and check the ledger.</div>` : ''}
<dl class="figures"><div><dt>Fees earned</dt><dd>${money(b.fees)}</dd></div><div><dt>Held in open orders</dt><dd>${money(b.held)}</dd></div><div><dt>User balances</dt><dd>${money(b.balances)}</dd></div>
<div><dt>Sales, last 30 days</dt><dd>${money(val('SELECT COALESCE(SUM(total-refunded),0) FROM orders WHERE created_at>?', since))}</dd></div><div><dt>Orders, last 30 days</dt><dd>${num(val('SELECT COUNT(*) FROM orders WHERE created_at>?', since))}</dd></div><div><dt>Users</dt><dd>${num(n('users'))}</dd></div></dl>
${b.off ? '' : html`<p class="muted">The books balance: balances, held orders and fees match the money that came in and went out.</p>`}
<h2>Latest orders</h2><table class="stack"><thead><tr><th>Order</th><th>Buyer</th><th>Seller</th><th>When</th><th class="r">Total</th><th>Status</th></tr></thead><tbody>${recent.map(o => html`<tr><td class="main"><a href="/admin/disputes/${o.code}">${o.title}</a></td><td data-label="Buyer">${o.buyer}</td><td data-label="Seller">${o.seller}</td><td data-label="When">${ago(o.created_at)}</td><td class="r" data-label="Total">${money(o.total)}</td><td data-label="Status">${status(o.status)}</td></tr>`)}</tbody></table>`;
  });

  page('/admin/disputes', 'Disputes', () => {
    const rows = all(`SELECT d.*, o.code, o.title, o.total, b.username AS buyer, s.username AS seller, (SELECT staff FROM ticket_messages WHERE dispute_id=d.id ORDER BY id DESC LIMIT 1) AS answered FROM disputes d JOIN orders o ON o.id=d.order_id JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=o.seller_id ORDER BY d.status='open' DESC, d.id DESC LIMIT 100`);
    return html`<h1>Disputes</h1>${rows.length ? html`<table class="stack"><thead><tr><th>Order</th><th>Reason</th><th>Buyer</th><th>Seller</th><th class="r">Total</th><th>State</th></tr></thead><tbody>${rows.map(d => html`<tr><td class="main"><a href="/admin/disputes/${d.code}">${d.title}</a><small class="line muted">#${d.code} · ${ago(d.created_at)}</small></td><td data-label="Reason">${d.reason}<small class="line muted">Opened by the ${d.opened_by}</small></td><td data-label="Buyer">${d.buyer}</td><td data-label="Seller">${d.seller}</td><td class="r" data-label="Total">${money(d.total)}</td><td data-label="State">${d.status === 'open' ? html`<span class="status pending">${d.answered ? 'Waiting for them' : 'Needs an answer'}</span>` : d.outcome}</td></tr>`)}</tbody></table>` : html`<p class="muted">No disputes.</p>`}`;
  });
  page('/admin/disputes/:code', 'Order', c => {
    const o = orderByCode(c.p.code);
    if (!o) return c.missing();
    const d = get('SELECT * FROM disputes WHERE order_id=? ORDER BY id DESC', o.id), open = d?.status === 'open', conv = get('SELECT id FROM conversations WHERE order_id=?', o.id), s = sellerStats(o.seller_id), old = d ? messagesOf(conv.id) : [];
    const lost = val(`SELECT COUNT(*) FROM orders WHERE seller_id=? AND status='refunded'`, o.seller_id), bought = val('SELECT COUNT(*) FROM orders WHERE buyer_id=?', o.buyer_id), opened = val(`SELECT COUNT(*) FROM disputes d JOIN orders o ON o.id=d.order_id WHERE o.buyer_id=? AND d.opened_by='buyer'`, o.buyer_id);
    const side = (who, name) => { const list = ticketMessages(d.id, who); return html`<section><h2>${who === 'buyer' ? 'Buyer' : 'Seller'}: ${name}</h2><ul class="thread ticket">${list.map(m => messageItem(m, 0))}</ul>${list.length ? '' : html`<p class="muted">Nothing written yet.</p>`}${open ? sayForm(c, `/admin/disputes/${o.code}/say`, `Write to the ${who}`, html`<input type="hidden" name="side" value="${who}">`) : ''}</section>`; };
    return html`<h1>${gameIcon(o.slug)}${o.title}</h1><dl class="terms details"><div><dt>Order</dt><dd>#${o.code} · ${status(o.status)}</dd></div><div><dt>Buyer</dt><dd>${o.buyer} · ${num(bought)} orders, opened ${num(opened)} disputes</dd></div><div><dt>Seller</dt><dd><a href="/u/${o.seller}">${o.seller}</a> · ${rating(s)}, ${num(s.sales)} sales, ${num(lost)} refunded</dd></div><div><dt>Total paid</dt><dd>${money(o.total)} (${num(o.qty)} × ${o.unit}, fee ${money(o.buyer_fee)})</dd></div><div><dt>Placed</dt><dd>${when(o.created_at)}${o.delivered_at ? ', delivered ' + when(o.delivered_at) : ''}</dd></div>${o.note ? html`<div><dt>Buyer's note</dt><dd class="pre">${o.note}</dd></div>` : ''}
${d ? html`<div><dt>Dispute</dt><dd>${d.reason}. Opened by the ${d.opened_by}, ${ago(d.created_at)}.</dd></div>${d.outcome ? html`<div><dt>Outcome</dt><dd>${d.outcome}</dd></div>` : ''}` : ''}</dl>
${d ? html`<p class="muted">The buyer and seller can't see each other's ticket.</p><div class="two">${side('buyer', o.buyer)}${side('seller', o.seller)}</div>
${o.delivery ? html`<h2>What was delivered</h2><div class="secret"><button type="button" class="btn plain" data-reveal>Show delivery</button><pre hidden>${o.delivery}</pre><button type="button" class="link-btn" data-copy hidden>Copy</button></div>` : ''}
${old.length ? html`<h2>Order chat before the dispute</h2><ul class="thread ticket">${old.map(m => messageItem(m, 0))}</ul>` : ''}` : ''}
${open ? html`<form class="panel narrow" method="post" action="/admin/disputes/${o.code}" data-ask="Settle this dispute? You can't undo it.">${c.csrf}<h2>Decide</h2><label>Decision<select name="decision">${options([['refund', `Refund the buyer (${money(o.total)})`], ['part', 'Refund part of it'], ['release', `Pay the seller (${money(o.subtotal - o.seller_fee)})`]])}</select></label><label>Refund for "part of it", in dollars<input name="amount" inputmode="decimal"></label><button class="btn">Settle dispute</button></form>` : ''}`;
  });
  const notMine = (c, o) => { if ([o.buyer_id, o.seller_id].includes(c.user.id)) fail('This is your own order. Another admin has to handle it.'); };
  post('/admin/disputes/:code/say', c => {
    const o = orderByCode(c.p.code), d = o && get(`SELECT * FROM disputes WHERE order_id=? AND status='open'`, o.id);
    if (!d) fail('This dispute is closed.');
    notMine(c, o);
    const side = oneOf(c.b.side, ['buyer', 'seller'], 'side'), body = text(c.b.text, 'The message', 1, 2000);
    messageWait(c.user.id);
    ticketSay(d, side, c.user, body, true);
    return `Sent to the ${c.b.side}.`;
  });
  post('/admin/disputes/:code', c => {
    const o = orderByCode(c.p.code);
    if (!o) return c.missing();
    notMine(c, o);
    const what = oneOf(c.b.decision, ['refund', 'part', 'release'], 'decision'), refund = what === 'refund' ? o.total : what === 'release' ? 0 : cents(c.b.amount, 'refund', o.total - 1);
    resolve(o.id, refund); log(c, `Settled the dispute on #${o.code}: ${money(refund)} of ${money(o.total)} refunded`);
    return 'Dispute settled.';
  });

  page('/admin/sellers', 'Sellers', c => {
    const rows = all(`SELECT u.*, (SELECT COUNT(*) FROM orders WHERE seller_id=u.id) AS orders, (SELECT COUNT(*) FROM orders WHERE seller_id=u.id AND status='refunded') AS refunds FROM users u WHERE u.seller<>'none' ORDER BY u.seller='pending' DESC, u.id DESC LIMIT 200`);
    return html`<h1>Sellers</h1>${rows.length ? html`<table class="stack"><thead><tr><th>Seller</th><th>Application</th><th>Status</th><th class="r">Orders</th><th class="r">Refunded</th><th></th></tr></thead><tbody>${rows.map(u => html`<tr><td class="main"><a href="/u/${u.username}">${u.username}</a><small class="line muted">${u.country}</small></td><td data-label="Application">${u.seller_note}</td><td data-label="Status">${u.banned ? html`<span class="neg">Suspended</span>` : status(u.seller)}</td><td class="r" data-label="Orders">${num(u.orders)}</td><td class="r" data-label="Refunded">${num(u.refunds)}</td>
<td class="actions">${u.seller === 'pending' ? html`${act(c, `/admin/sellers/${u.id}`, 'Approve', { fields: { to: 'approved' } })}${act(c, `/admin/sellers/${u.id}`, 'Reject', { cls: 'link-btn danger', fields: { to: 'rejected' } })}` : u.seller === 'approved' ? html`${act(c, `/admin/sellers/${u.id}`, u.verified ? 'Remove check mark' : 'Give check mark', { fields: { to: 'verify' } })}${act(c, `/admin/sellers/${u.id}`, 'Stop selling', { cls: 'link-btn danger', fields: { to: 'rejected' }, ask: `Stop ${u.username} from selling? Their products are hidden.` })}` : act(c, `/admin/sellers/${u.id}`, 'Approve', { fields: { to: 'approved' } })}</td></tr>`)}</tbody></table>` : html`<p class="muted">No sellers yet.</p>`}`;
  });
  post('/admin/sellers/:id', c => {
    const u = get(`SELECT * FROM users WHERE id=? AND seller<>'none'`, parseInt(c.p.id) || 0) || fail('That seller doesn\'t exist.'), to = oneOf(c.b.to, ['approved', 'rejected', 'verify'], 'decision');
    if (to === 'verify') run('UPDATE users SET verified=1-verified WHERE id=?', u.id);
    else { run('UPDATE users SET seller=? WHERE id=?', to, u.id); notify(u.id, to === 'approved' ? 'You can sell now. Add your first product.' : 'Your seller account isn\'t approved.', '/sell'); }
    log(c, `${to === 'verify' ? (u.verified ? 'Removed the check mark from' : 'Gave a check mark to') : to === 'approved' ? 'Approved seller' : 'Rejected seller'} ${u.username}`);
    return 'Saved.';
  });

  page('/admin/money', 'Money', async c => {
    const q = t => all(`SELECT x.*, u.username, u.email FROM ${t} x JOIN users u ON u.id=x.user_id ORDER BY x.status='pending' DESC, x.id DESC LIMIT 60`);
    const table = (rows, col, kind, ok) => rows.length ? html`<table class="stack"><thead><tr><th>User</th><th>${kind === 'deposits' ? 'Reference' : 'Send to'}</th><th>When</th><th class="r">Amount</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(r => html`<tr><td class="main">${r.username}<small class="line muted">${r.email}</small></td><td data-label="${kind === 'deposits' ? 'Reference' : 'Send to'}">${r.coin ? html`<b>${r.coin.toUpperCase()}</b> ` : ''}${r[col]}</td><td data-label="When">${ago(r.created_at)}</td><td class="r" data-label="Amount">${money(r.amount)}</td><td data-label="Status">${status(r.status)}</td><td class="actions">${r.status === 'pending' && r.coin && payoutsOn() && !get(`SELECT 1 FROM transfers WHERE withdrawal_id=? AND status<>'rejected'`, r.id) ? act(c, '/admin/crypto/withdrawals', 'Send with crypto', { fields: { id: r.id } }) : ''}${r.status === 'pending' ? html`${act(c, `/admin/${kind}/${r.id}`, ok, { fields: { ok: 1 }, ask: kind === 'deposits' ? `Did ${money(r.amount)} really arrive? It's added to their balance.` : `Did you already send ${money(r.amount)}? This site doesn't send it for you.` })}${act(c, `/admin/${kind}/${r.id}`, 'Reject', { cls: 'link-btn danger', fields: { ok: 0 } })}` : ''}</td></tr>`)}</tbody></table>` : html`<p class="muted">None.</p>`;
    return html`${await cryptoPanel(c)}<h1 class="after-form">Withdrawals</h1>${table(q('withdrawals'), 'pay_to', 'withdrawals', 'Mark as sent')}<h2>Deposits</h2>${table(q('deposits'), 'reference', 'deposits', 'It arrived')}`;
  });
  post('/admin/deposits/:id', c => { closeDeposit(parseInt(c.p.id) || 0, c.b.ok === '1'); log(c, `${c.b.ok === '1' ? 'Accepted' : 'Rejected'} deposit #${parseInt(c.p.id)}`); return 'Saved.'; });
  post('/admin/withdrawals/:id', c => { closeWithdrawal(parseInt(c.p.id) || 0, c.b.ok === '1'); log(c, `${c.b.ok === '1' ? 'Sent' : 'Rejected'} withdrawal #${parseInt(c.p.id)}`); return 'Saved.'; });

  page('/admin/orders', 'Orders', c => {
    const st = FILTERS.some(f => f[0] === c.q.status) ? c.q.status : '';
    const rows = all(`SELECT o.*, b.username AS buyer, s.username AS seller FROM orders o JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=o.seller_id WHERE ?1='' OR o.status=?1 ORDER BY o.id DESC LIMIT 300`, st);
    return html`<div class="row-between"><h1>Orders</h1>${statusFilter(c)}</div><table class="stack"><thead><tr><th>Order</th><th>Buyer</th><th>Seller</th><th>When</th><th class="r">Total</th><th class="r">Refunded</th><th>Status</th></tr></thead><tbody>${rows.map(o => html`<tr><td class="main"><a href="/admin/disputes/${o.code}">${o.title}</a><small class="line muted">#${o.code}</small></td><td data-label="Buyer">${o.buyer}</td><td data-label="Seller">${o.seller}</td><td data-label="When">${ago(o.created_at)}</td><td class="r" data-label="Total">${money(o.total)}</td><td class="r" data-label="Refunded">${money(o.refunded)}</td><td data-label="Status">${status(o.status)}</td></tr>`)}</tbody></table>`;
  });

  page('/admin/offers', 'Products', c => {
    const queue = all(`SELECT o.*, u.username, g.name AS game, g.slug, (SELECT label FROM game_kinds k WHERE k.game_id=o.game_id AND k.kind=o.kind) AS category FROM offers o JOIN users u ON u.id=o.seller_id JOIN games g ON g.id=o.game_id WHERE o.status='pending' ORDER BY o.id LIMIT 50`);
    const reports = all(`SELECT r.*, o.title, u.username, s.username AS seller FROM reports r JOIN offers o ON o.id=r.offer_id JOIN users u ON u.id=r.user_id JOIN users s ON s.id=o.seller_id WHERE r.status='open' ORDER BY r.id`);
    const like = '%' + (c.q.q || '').slice(0, 60).replace(/[\\%_]/g, '\\$&') + '%';
    const rows = all(`SELECT o.*, u.username, g.name AS game, g.slug FROM offers o JOIN users u ON u.id=o.seller_id JOIN games g ON g.id=o.game_id WHERE o.status<>'deleted' AND (o.title LIKE ?1 ESCAPE '\\' OR u.username LIKE ?1 ESCAPE '\\') ORDER BY o.id DESC LIMIT 200`, like);
    return html`<h1>Products</h1><h2>Waiting for review</h2>${queue.length ? queue.map(o => html`<div class="bid review">${offerImage(o, 'photo')}<div><b><a class="plain-link" href="/offer/${o.id}">${o.title}</a></b><small class="line muted">${o.game} · ${o.category}${o.platform ? ' · ' + o.platform : ''} · ${money(o.price)} per ${o.unit} · by ${o.username}</small><p class="pre">${o.description}</p>
<div class="decide">${act(c, `/admin/offers/${o.id}`, 'Approve', { cls: 'btn', fields: { to: 'active', rev: o.rev } })}${act(c, `/admin/offers/${o.id}`, 'Delete', { cls: 'link-btn danger', fields: { to: 'deleted' }, ask: `Delete "${o.title}" for good?` })}<form method="post" action="/admin/offers/${o.id}" class="inline funds">${c.csrf}<input type="hidden" name="to" value="rejected"><input type="hidden" name="rev" value="${o.rev}"><input name="note" required maxlength="200" placeholder="Why not?" aria-label="Reason"><button class="link-btn danger">Reject</button></form></div></div></div>`) : html`<p class="muted">Nothing to check.</p>`}<h2>All products</h2>${reports.length ? html`<h2>Reports</h2><table class="stack"><thead><tr><th>Product</th><th>Report</th><th>From</th><th></th></tr></thead><tbody>${reports.map(r => html`<tr><td class="main"><a href="/offer/${r.offer_id}">${r.title}</a><small class="line muted">${r.seller}</small></td><td data-label="Report">${r.reason}</td><td data-label="From">${r.username}</td><td class="actions">${act(c, `/admin/offers/${r.offer_id}`, 'Remove product', { cls: 'link-btn danger', fields: { to: 'removed' } })}${act(c, `/admin/offers/${r.offer_id}`, 'Delete', { cls: 'link-btn danger', fields: { to: 'deleted' }, ask: `Delete "${r.title}" for good?` })}${act(c, `/admin/reports/${r.id}`, 'Dismiss')}</td></tr>`)}</tbody></table>` : ''}
<form class="filters" action="/admin/offers"><input type="search" name="q" aria-label="Search products" placeholder="Product or seller" value="${c.q.q || ''}"><button class="btn plain">Search</button></form>
<table class="stack"><thead><tr><th>Product</th><th>Seller</th><th>Status</th><th class="r">Price</th><th></th></tr></thead><tbody>${rows.map(o => html`<tr><td class="main">${gameIcon(o.slug)}<a href="/offer/${o.id}">${o.title}</a></td><td data-label="Seller">${o.username}</td><td data-label="Status">${status(o.status)}${o.featured ? ', featured' : ''}</td><td class="r" data-label="Price">${money(o.price)}</td><td class="actions">${act(c, `/admin/offers/${o.id}`, o.featured ? 'Stop featuring' : 'Feature', { fields: { to: 'feature' } })}${['pending', 'rejected'].includes(o.status) ? '' : o.status === 'removed' ? act(c, `/admin/offers/${o.id}`, 'Put back', { fields: { to: 'active' } }) : act(c, `/admin/offers/${o.id}`, 'Hide', { cls: 'link-btn', fields: { to: 'removed' } })}${act(c, `/admin/offers/${o.id}`, 'Delete', { cls: 'link-btn danger', fields: { to: 'deleted' }, ask: `Delete "${o.title}" for good? The seller is told.` })}</td></tr>`)}</tbody></table>`;
  });
  post('/admin/offers/:id', c => {
    const o = get(`SELECT * FROM offers WHERE id=? AND status<>'deleted'`, parseInt(c.p.id) || 0) || fail('That product doesn\'t exist.'), to = oneOf(c.b.to, ['feature', 'active', 'rejected', 'removed', 'deleted'], 'change');
    if (to === 'deleted') {
      run(`UPDATE offers SET status='deleted', featured=0 WHERE id=?`, o.id);
      run(`UPDATE reports SET status='closed' WHERE offer_id=?`, o.id);
      run('DELETE FROM cart WHERE offer_id=?', o.id);
      notify(o.seller_id, `Staff deleted your product: ${o.title}`, '/sell/offers');
      log(c, `Deleted product "${o.title}" of seller #${o.seller_id}`);
      return 'Deleted. Orders that were already placed stay as they are.';
    }
    if (o.status === 'pending' && to === 'active' || to === 'rejected') {
      if (o.status !== 'pending') fail('This product was already checked.');
      if (String(o.rev) !== c.b.rev) fail('The seller changed this while you were looking. Check it again.');
      const note = to === 'rejected' ? text(c.b.note, 'The reason', 3, 200) : '';
      run('UPDATE offers SET status=?, moderation_note=? WHERE id=?', to, note, o.id);
      notify(o.seller_id, note ? `"${o.title}" wasn't accepted: ${note}` : `"${o.title}" was accepted and is live.`, '/sell/offers');
      if (!note) announce(o.id);
      log(c, `${note ? 'Rejected' : 'Accepted'} product "${o.title}"${note ? ': ' + note : ''}`);
      return note ? 'Rejected. The seller was told why.' : 'Approved. Buyers can see it now.';
    }
    if (to === 'feature') run('UPDATE offers SET featured=1-featured WHERE id=?', o.id);
    else { run('UPDATE offers SET status=? WHERE id=?', to, o.id); if (to === 'removed') { run(`UPDATE reports SET status='closed' WHERE offer_id=?`, o.id); notify(o.seller_id, `Staff removed your product: ${o.title}`, '/sell/offers'); } }
    log(c, `${to === 'feature' ? 'Changed featuring of' : to === 'removed' ? 'Removed' : 'Put back'} product "${o.title}"`); return 'Saved.';
  });
  post('/admin/reports/:id', c => { run(`UPDATE reports SET status='closed' WHERE id=?`, parseInt(c.p.id) || 0); return 'Report dismissed.'; });

  page('/admin/users', 'Users', c => {
    const like = '%' + (c.q.q || '').slice(0, 60).replace(/[\\%_]/g, '\\$&') + '%', rows = all(`SELECT * FROM users WHERE username LIKE ?1 ESCAPE '\\' OR email LIKE ?1 ESCAPE '\\' ORDER BY id DESC LIMIT 200`, like);
    return html`<h1>Users</h1><form class="filters" action="/admin/users"><input type="search" name="q" aria-label="Search users" placeholder="Username or email" value="${c.q.q || ''}"><button class="btn plain">Search</button></form>
<table class="stack"><thead><tr><th>User</th><th>Joined</th><th>Last seen</th><th class="r">Balance</th><th>Change balance</th><th></th></tr></thead><tbody>${rows.map(u => html`<tr><td class="main"><a href="/admin/users/${u.id}">${u.username}</a>${u.role === 'admin' ? ' (admin)' : ''}<small class="line muted">${u.email}</small></td><td data-label="Joined">${ago(u.created_at)}</td><td data-label="Last seen">${ago(u.last_seen)}</td><td class="r" data-label="Balance">${money(u.balance)}</td>
<td data-label="Change balance"><form method="post" action="/admin/users/${u.id}/balance" class="inline funds" data-ask="Change the balance of ${u.username}?">${c.csrf}<input name="amount" aria-label="Amount, minus to take away" placeholder="-5.00" required><input name="note" aria-label="Reason" placeholder="Reason" required maxlength="100"><button class="link-btn">Apply</button></form></td>
<td class="actions">${banButton(c, u)}</td></tr>`)}</tbody></table>`;
  });
  const user = c => get('SELECT * FROM users WHERE id=?', parseInt(c.p.id) || 0) || fail('That user doesn\'t exist.');
  post('/admin/users/:id/balance', c => {
    const u = user(c), s = String(c.b.amount || '').trim(), amount = (s[0] === '-' ? -1 : 1) * cents(s.replace(/^[-+]/, '')), note = text(c.b.note, 'The reason', 3, 100);
    tx(() => { ledger(u.id, amount, 'adjustment', `Changed by staff: ${note}`); log(c, `Changed the balance of ${u.username} by ${money(amount)}: ${note}`); }); return 'Balance changed.';
  });
  post('/admin/users/:id/ban', c => {
    const u = user(c);
    if (u.role === 'admin') fail('Admins can\'t be banned.');
    run('UPDATE users SET banned=1-banned WHERE id=?', u.id); endAllSessions(u.id);
    if (!u.banned) run('DELETE FROM cart WHERE offer_id IN (SELECT id FROM offers WHERE seller_id=?)', u.id);
    log(c, `${u.banned ? 'Unbanned' : 'Banned'} ${u.username}`);
    return u.banned ? `${u.username} can sign in again.` : `${u.username} is banned. They're signed out, and their products are hidden.`;
  });

  page('/admin/games', 'Games', c => {
    const rows = all('SELECT g.*, (SELECT GROUP_CONCAT(kind) FROM game_kinds WHERE game_id=g.id) AS kinds, (SELECT COUNT(*) FROM offers WHERE game_id=g.id) AS offers FROM games g ORDER BY g.sort, g.name');
    return html`<h1>Games</h1><table class="stack"><thead><tr><th>Game</th><th>Types</th><th class="r">Products</th><th></th></tr></thead><tbody>${rows.map(g => html`<tr><td class="main">${gameIcon(g.slug)}${g.name}</td><td data-label="Types">${(g.kinds || '').split(',').filter(k => KINDS[k]).map(k => KINDS[k].name).join(', ')}</td><td class="r" data-label="Products">${num(g.offers)}</td><td class="actions">${act(c, `/admin/games/${g.id}/toggle`, g.enabled ? 'Hide' : 'Show')}</td></tr>`)}</tbody></table>
<form class="narrow" method="post" action="/admin/games"><h2>Add a game</h2>${c.csrf}<label>Name<input name="name" required maxlength="50"></label><label>Icon<input type="file" accept="image/png,image/jpeg,image/webp" data-image="192" required></label><input type="hidden" name="image" value=""><img data-preview class="thumb" alt="The icon" hidden>

<label>Platforms or regions, separated by commas<input name="platforms" maxlength="200" placeholder="PC,PlayStation,Xbox"></label><fieldset><legend>What can be sold?</legend>${Object.entries(KINDS).map(([k, x]) => html`<label class="check"><input type="checkbox" name="kind_${k}" value="1"> ${x.name}</label>`)}</fieldset><button class="btn">Add game</button></form>`;
  });
  post('/admin/games', c => {
    const name = text(c.b.name, 'The name', 2, 50), slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), kinds = Object.keys(KINDS).filter(k => c.b['kind_' + k]);
    if (!slug) fail('Use letters or numbers in the name.');
    if (!kinds.length) fail('Choose at least one thing that can be sold.');
    if (get('SELECT 1 FROM games WHERE slug=?', slug)) fail('That game already exists.');
    if (!c.b.image) fail('Choose an icon.');
    const platforms = text(c.b.platforms, 'Platforms', 0, 200).split(',').map(x => x.trim()).filter(Boolean).join(',');
    tx(() => { const id = insert('games', { slug, name, icon: saveImage(c.b.image), platforms }); for (const k of kinds) insert('game_kinds', { game_id: id, kind: k, label: KINDS[k].name }); });
    log(c, `Added game ${name}`); return `${name} was added.`;
  });
  post('/admin/games/:id/toggle', c => { run('UPDATE games SET enabled=1-enabled WHERE id=?', parseInt(c.p.id) || 0); return 'Saved.'; });

  page('/admin/settings', 'Settings', c => html`<h1>Settings</h1><form class="narrow" method="post" action="/admin/settings">${c.csrf}
<div class="pair"><label>Buyer fee (%)<input type="number" name="buyer_fee_pct" min="0" max="50" required value="${setting('buyer_fee_pct')}"></label><label>Seller fee (%)<input type="number" name="seller_fee_pct" min="0" max="50" required value="${setting('seller_fee_pct')}"></label></div>
<div class="pair"><label>Smallest deposit ($)<input name="min_deposit" inputmode="decimal" required value="${(setting('min_deposit') / 100).toFixed(2)}"></label><label>Smallest withdrawal ($)<input name="min_withdrawal" inputmode="decimal" required value="${(setting('min_withdrawal') / 100).toFixed(2)}"></label></div>
<label>Payment instructions<textarea name="payment_instructions" rows="5" maxlength="2000" placeholder="Where should customers send money?">${setting('payment_instructions')}</textarea><small class="muted">Shown on the Wallet page. You confirm each deposit under Money.</small></label>
<label>Support contact<input name="support_contact" maxlength="200" value="${setting('support_contact')}"><small class="muted">An email address people can write to. It's in the footer, the Terms and the Privacy Policy.</small></label>
<h2>For the Terms and Privacy Policy</h2><label>Business name<input name="legal_name" maxlength="120" value="${setting('legal_name')}" placeholder="Your name or your company's"></label><label>Country whose laws apply<input name="legal_country" maxlength="80" value="${setting('legal_country')}" placeholder="Where you or your company are based"></label><label>Postal address (optional)<input name="legal_address" maxlength="200" value="${setting('legal_address')}"></label>
<label>Instant crypto withdrawals, per person per day ($)<input name="instant_withdraw_max" inputmode="decimal" required value="${(setting('instant_withdraw_max') / 100).toFixed(2)}"><small class="muted">${config.nowpayments.totp ? 'Up to this much is sent without you. 0 makes staff check every withdrawal.' : 'Only works once NOWPAYMENTS_2FA_SECRET is in the .env file. Until then, staff send every withdrawal.'}</small></label>
<label>Products per seller<input type="number" name="max_offers" min="1" max="10000" required value="${setting('max_offers')}"><small class="muted">Products they deleted don't count.</small></label>
<label>Google Search Console code<input name="google_verification" maxlength="100" value="${setting('google_verification')}" placeholder="Only the code, from content=&quot;...&quot;"><small class="muted">Google shows it when you add the site with the "HTML tag" method. Then submit ${config.siteUrl}/sitemap.xml there.</small></label><label class="check"><input type="checkbox" name="auto_approve_offers" value="1"${checked(setting('auto_approve_offers') === '1')}> Show new products without a staff check (the word filter still applies)</label>
<label>Words that aren't allowed in listings<textarea name="banned_words" rows="3" maxlength="4000" placeholder="word one, word two">${setting('banned_words')}</textarea><small class="muted">Separated by commas, on top of the built-in list.</small></label>
<label>Share of the fees for whoever invited the buyer (%)<input type="number" name="referral_pct" min="0" max="50" required value="${setting('referral_pct')}"><small class="muted">0 switches it off.</small></label><label class="check"><input type="checkbox" name="levels" value="1"${checked(setting('levels') === '1')}> Regular buyers pay less service fee (up to 40% off it)</label><button class="btn">Save</button><p class="muted after-form">New fees only apply to new orders.</p></form>`);
  post('/admin/settings', c => {
    const v = { buyer_fee_pct: int(c.b.buyer_fee_pct, 'The buyer fee', 0, 50), seller_fee_pct: int(c.b.seller_fee_pct, 'The seller fee', 0, 50), min_deposit: cents(c.b.min_deposit, 'smallest deposit'), min_withdrawal: cents(c.b.min_withdrawal, 'smallest withdrawal'),
      payment_instructions: text(c.b.payment_instructions, 'Payment instructions', 0, 2000), support_contact: text(c.b.support_contact, 'The support contact', 0, 200), legal_name: text(c.b.legal_name ?? setting('legal_name'), 'The business name', 0, 120), legal_country: text(c.b.legal_country ?? setting('legal_country'), 'The country', 0, 80), legal_address: text(c.b.legal_address ?? setting('legal_address'), 'The address', 0, 200), auto_approve_offers: c.b.auto_approve_offers ? 1 : 0,
      banned_words: text(c.b.banned_words, 'The words', 0, 4000), instant_withdraw_max: c.b.instant_withdraw_max === undefined ? setting('instant_withdraw_max') : String(c.b.instant_withdraw_max).trim() === '0' ? 0 : cents(c.b.instant_withdraw_max, 'instant withdrawal limit', 10000000), max_offers: c.b.max_offers === undefined ? setting('max_offers') : int(c.b.max_offers, 'Products per seller', 1, 10000), google_verification: text(c.b.google_verification ?? setting('google_verification'), 'The Google code', 0, 100).replace(/^.*content="([^"]*)".*$/s, '$1'), referral_pct: int(c.b.referral_pct ?? setting('referral_pct'), 'The share for invites', 0, 50), levels: c.b.levels ? 1 : 0 };
    tx(() => { for (const [k, x] of Object.entries(v)) if (String(x) !== setting(k)) { setSetting(k, x); log(c, `Changed setting ${k}`); } });
    return 'Saved.';
  });
  page('/admin/log', 'Log', () => html`<h1>Staff log</h1><table><tbody>${all('SELECT l.*, u.username FROM admin_log l JOIN users u ON u.id=l.admin_id ORDER BY l.id DESC LIMIT 300').map(l => html`<tr><td class="nowrap muted">${when(l.at)}</td><td>${l.username}</td><td>${l.text}</td></tr>`)}</tbody></table>`);
};
