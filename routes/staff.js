// More staff pages: support tickets, reported people, site codes, news, statistics and one page per user.
import { all, get, run, val, insert, tx } from '../lib/db.js';
import { html, money, num, plural, ago, when, day, dayKey, text, fail, DAY, messageWait } from '../lib/util.js';
import { notify, books } from '../lib/market.js';
import { levelOf, spent } from '../lib/deals.js';
import { act, status, rating, gameIcon } from '../lib/layout.js';
import { sellerStats } from '../lib/catalog.js';
import { messageItem, sayForm } from './account.js';
import { adminPages, banButton } from './admin.js';
import { supportMessages, ticketState, write } from './support.js';
import { readCoupon, couponForm, couponTable } from './studio.js';

export default app => {
  const { page, post, log } = adminPages(app);

  page('/admin/support', 'Support', c => {
    const rows = all(`SELECT t.*, u.username FROM support_tickets t JOIN users u ON u.id=t.user_id WHERE (?1=1 AND t.status='closed') OR (?1=0 AND t.status='open') ORDER BY t.answered, t.last_at ${c.q.closed ? 'DESC' : ''} LIMIT 200`, c.q.closed ? 1 : 0);
    const reports = all(`SELECT r.*, u.username, x.username AS about FROM user_reports r JOIN users u ON u.id=r.user_id JOIN users x ON x.id=r.about_id WHERE r.status='open' ORDER BY r.id`);
    return html`<h1>Support</h1><nav class="tabs" aria-label="Tickets"><a href="/admin/support" class="${c.q.closed ? '' : 'active'}">Open</a><a href="/admin/support?closed=1" class="${c.q.closed ? 'active' : ''}">Closed</a></nav>
${rows.length ? html`<table class="stack"><thead><tr><th>Ticket</th><th>From</th><th>About</th><th>Last message</th><th>Status</th></tr></thead><tbody>${rows.map(t => html`<tr><td class="main"><a href="/admin/support/${t.id}">${t.subject}</a></td><td data-label="From">${t.username}</td><td data-label="About">${t.topic}</td><td data-label="Last message">${ago(t.last_at)}</td><td data-label="Status">${ticketState(t)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No tickets here.</p>`}
${reports.length ? html`<h2>Reported people</h2><table class="stack"><thead><tr><th>Person</th><th>Report</th><th>From</th><th>When</th><th></th></tr></thead><tbody>${reports.map(r => html`<tr><td class="main"><a href="/admin/users/${r.about_id}">${r.about}</a></td><td data-label="Report">${r.reason}</td><td data-label="From">${r.username}</td><td data-label="When">${ago(r.created_at)}</td><td class="actions">${act(c, `/admin/people/${r.id}`, 'Done')}</td></tr>`)}</tbody></table>` : ''}`;
  });
  post('/admin/people/:id', c => { run(`UPDATE user_reports SET status='closed' WHERE id=?`, parseInt(c.p.id) || 0); return 'Report closed.'; });
  const ticket = c => get('SELECT t.*, u.username, o.code FROM support_tickets t JOIN users u ON u.id=t.user_id LEFT JOIN orders o ON o.id=t.order_id WHERE t.id=?', parseInt(c.p.id) || 0);
  page('/admin/support/:id', 'Support ticket', c => {
    const t = ticket(c);
    if (!t) return c.missing();
    return html`<p class="crumb"><a href="/admin/support">Support</a></p><h1>${t.subject}</h1><dl class="terms details"><div><dt>From</dt><dd><a href="/admin/users/${t.user_id}">${t.username}</a></dd></div><div><dt>About</dt><dd>${t.topic}</dd></div>${t.code ? html`<div><dt>Order</dt><dd><a href="/admin/disputes/${t.code}">#${t.code}</a></dd></div>` : ''}<div><dt>Status</dt><dd>${ticketState(t)}</dd></div></dl>
<ul class="thread">${supportMessages(t.id).map(m => messageItem(m, 0))}</ul>${t.status === 'open' ? html`${sayForm(c, `/admin/support/${t.id}`, `Answer ${t.username}`)}<p class="after-form">${act(c, `/admin/support/${t.id}/close`, 'Close this ticket')}</p>` : act(c, `/admin/support/${t.id}/close`, 'Open it again')}`;
  });
  post('/admin/support/:id', c => { const t = ticket(c); if (!t) return c.missing(); const body = text(c.b.text, 'The answer', 1, 4000); messageWait(c.user.id); write(t, c.user, body, true); return 'Sent.'; });
  post('/admin/support/:id/close', c => {
    const t = ticket(c);
    if (!t) return c.missing();
    run('UPDATE support_tickets SET status=? WHERE id=?', t.status === 'open' ? 'closed' : 'open', t.id);
    if (t.status === 'open') notify(t.user_id, `Support closed your ticket: ${t.subject}`, '/support/' + t.id);
    log(c, `${t.status === 'open' ? 'Closed' : 'Opened'} support ticket "${t.subject}"`); return 'Saved.';
  });

  // Site codes lower the service fee, so they never cost a seller anything and the site can't lose money on an order.
  page('/admin/codes', 'Discount codes', c => {
    const sellers = all('SELECT x.*, u.username FROM coupons x JOIN users u ON u.id=x.seller_id ORDER BY x.id DESC LIMIT 100');
    return html`<h1>Discount codes</h1><p class="text muted">These take a percentage off the service fee of any order.</p>${couponTable(c, all('SELECT * FROM coupons WHERE seller_id IS NULL ORDER BY id DESC'), '/admin/codes')}${couponForm(c, '/admin/codes', 100, '100 means no service fee at all.')}
${sellers.length ? html`<h2>Codes of sellers</h2><table class="stack"><thead><tr><th>Code</th><th>Seller</th><th class="r">Off</th><th class="r">Used</th></tr></thead><tbody>${sellers.map(x => html`<tr><td class="main">${x.code}</td><td data-label="Seller">${x.username}</td><td class="r" data-label="Off">${x.pct}%</td><td class="r" data-label="Used">${num(x.used)}</td></tr>`)}</tbody></table>` : ''}`;
  });
  post('/admin/codes', c => { const row = readCoupon(c.b, 100); insert('coupons', { ...row, seller_id: null }); log(c, `Created the code ${row.code} (${row.pct}% off the service fee)`); return `${row.code} works now.`; });
  post('/admin/codes/:id', c => { const x = get('SELECT * FROM coupons WHERE id=? AND seller_id IS NULL', parseInt(c.p.id) || 0) || fail('That code doesn\'t exist.'); run('UPDATE coupons SET active=1-active WHERE id=?', x.id); log(c, `Turned ${x.active ? 'off' : 'on'} the code ${x.code}`); return 'Saved.'; });

  page('/admin/news', 'News', c => {
    const rows = all('SELECT * FROM news ORDER BY id DESC LIMIT 100');
    return html`<h1>News</h1>${rows.length ? html`<table class="stack"><thead><tr><th>Title</th><th>Posted</th><th>Home page</th><th></th></tr></thead><tbody>${rows.map(n => html`<tr><td class="main"><a href="/news/${n.id}">${n.title}</a></td><td data-label="Posted">${day(n.created_at)}</td><td data-label="Home page">${n.pinned ? 'Shown' : 'No'}</td><td class="actions">${act(c, `/admin/news/${n.id}`, n.pinned ? 'Take off the home page' : 'Show on the home page', { fields: { to: 'pin' } })}${act(c, `/admin/news/${n.id}`, 'Delete', { cls: 'link-btn danger', fields: { to: 'delete' }, ask: `Delete "${n.title}"?` })}</td></tr>`)}</tbody></table>` : html`<p class="muted">Nothing posted yet.</p>`}
<form method="post" action="/admin/news" class="panel narrow"><h2>Post news</h2>${c.csrf}<label>Title<input name="title" required maxlength="100"></label><label>Text<textarea name="text" rows="7" required maxlength="8000"></textarea></label><label class="check"><input type="checkbox" name="pinned" value="1"> Show it on the home page</label><label class="check"><input type="checkbox" name="tell" value="1"> Send everyone a notification</label><button class="btn">Post</button></form>`;
  });
  post('/admin/news', c => {
    const title = text(c.b.title, 'The title', 3, 100), body = text(c.b.text, 'The text', 3, 8000);
    tx(() => {
      const id = insert('news', { title, text: body, pinned: c.b.pinned ? 1 : 0, created_at: Date.now() });
      if (c.b.pinned) run('UPDATE news SET pinned=0 WHERE id<>?', id);
      if (c.b.tell) run(`INSERT INTO notifications(user_id,text,link,at) SELECT id, ?1, ?2, ?3 FROM users WHERE banned=0 AND id<>?4 AND ',' || muted || ',' NOT LIKE '%,news,%'`, title, '/news/' + id, Date.now(), c.user.id);
      log(c, `Posted news: ${title}`);
    });
    return 'Posted.';
  });
  post('/admin/news/:id', c => {
    const n = get('SELECT * FROM news WHERE id=?', parseInt(c.p.id) || 0) || fail('That piece of news doesn\'t exist.');
    if (c.b.to === 'delete') { run('DELETE FROM news WHERE id=?', n.id); run('DELETE FROM notifications WHERE link=?', '/news/' + n.id); log(c, `Deleted news: ${n.title}`); return 'Deleted.'; }
    tx(() => { run('UPDATE news SET pinned=0'); if (!n.pinned) run('UPDATE news SET pinned=1 WHERE id=?', n.id); }); return 'Saved.';
  });

  page('/admin/stats', 'Statistics', () => {
    const from = Date.now() - 30 * DAY, d = sql => new Map(all(`SELECT strftime('%Y-%m-%d', created_at/1000, 'unixepoch') AS day, ${sql} AND created_at>? GROUP BY 1`, from).map(r => [r.day, r]));
    const orders = d('COUNT(*) AS n, SUM(total) AS total, SUM(CASE WHEN closed=1 THEN total-refunded-seller_paid ELSE 0 END) AS fees FROM orders WHERE 1=1'), people = d(`COUNT(*) AS n FROM users WHERE username NOT LIKE 'deleted\\_%' ESCAPE '\\'`);
    const days = [...new Set([...orders.keys(), ...people.keys()])].sort().reverse();
    const byGame = all(`SELECT g.name, g.slug, COUNT(*) AS n, SUM(o.total-o.refunded) AS total, SUM(CASE WHEN o.closed=1 THEN o.total-o.refunded-o.seller_paid ELSE 0 END) AS fees FROM orders o JOIN games g ON g.id=o.game_id WHERE o.created_at>? GROUP BY g.id ORDER BY total DESC`, from);
    const sellers = all(`SELECT u.id, u.username, COUNT(*) AS n, SUM(o.total-o.refunded) AS total, SUM(o.status IN ('refunded','canceled')) AS lost FROM orders o JOIN users u ON u.id=o.seller_id WHERE o.created_at>? GROUP BY u.id ORDER BY total DESC LIMIT 15`, from);
    const b = books(), ds = get(`SELECT COUNT(*) AS n, AVG(closed_at-created_at) AS t FROM disputes WHERE created_at>? AND status='closed'`, from), n = val('SELECT COUNT(*) FROM orders WHERE created_at>?', from);
    return html`<div class="row-between"><h1>Last 30 days</h1><a href="/admin/orders.csv" download>All orders as a spreadsheet</a></div><dl class="figures"><div><dt>Orders</dt><dd>${num(n)}</dd></div><div><dt>Average order</dt><dd>${n ? money(Math.round(val('SELECT AVG(total) FROM orders WHERE created_at>?', from))) : '–'}</dd></div><div><dt>Fees earned, all time</dt><dd>${money(b.fees)}</dd></div><div><dt>Disputes settled</dt><dd>${num(ds.n)}</dd></div><div><dt>Average time to settle</dt><dd>${ds.n ? (ds.t / 3600e3).toFixed(1) + ' h' : '–'}</dd></div><div><dt>Paid for invites, all time</dt><dd>${money(val(`SELECT COALESCE(SUM(amount),0) FROM ledger WHERE type='reward'`))}</dd></div></dl>
<h2>By day</h2>${days.length ? html`<table class="stack"><thead><tr><th>Day (UTC)</th><th class="r">New people</th><th class="r">Orders</th><th class="r">Paid by buyers</th><th class="r">Fees</th></tr></thead><tbody>${days.map(k => html`<tr><td class="main">${k}</td><td class="r" data-label="New people">${num(people.get(k)?.n)}</td><td class="r" data-label="Orders">${num(orders.get(k)?.n)}</td><td class="r" data-label="Paid by buyers">${money(orders.get(k)?.total || 0)}</td><td class="r" data-label="Fees">${money(orders.get(k)?.fees || 0)}</td></tr>`)}</tbody></table>` : html`<p class="muted">Nothing yet.</p>`}
${byGame.length ? html`<h2>By game</h2><table class="stack"><thead><tr><th>Game</th><th class="r">Orders</th><th class="r">Paid, minus refunds</th><th class="r">Fees</th></tr></thead><tbody>${byGame.map(g => html`<tr><td class="main">${gameIcon(g.slug)}${g.name}</td><td class="r" data-label="Orders">${num(g.n)}</td><td class="r" data-label="Paid, minus refunds">${money(g.total)}</td><td class="r" data-label="Fees">${money(g.fees)}</td></tr>`)}</tbody></table>` : ''}
${sellers.length ? html`<h2>Biggest sellers</h2><table class="stack"><thead><tr><th>Seller</th><th class="r">Orders</th><th class="r">Refunded or canceled</th><th class="r">Paid, minus refunds</th></tr></thead><tbody>${sellers.map(s => html`<tr><td class="main"><a href="/admin/users/${s.id}">${s.username}</a></td><td class="r" data-label="Orders">${num(s.n)}</td><td class="r" data-label="Refunded or canceled">${num(s.lost)}</td><td class="r" data-label="Paid, minus refunds">${money(s.total)}</td></tr>`)}</tbody></table>` : ''}`;
  });
  app.get('/admin/orders.csv', 'admin', c => {
    const d = n => (n / 100).toFixed(2);
    log(c, 'Downloaded all orders');
    c.download(`all-orders-${dayKey()}.csv`, [['Order', 'Date', 'Product', 'Game', 'Buyer', 'Seller', 'Quantity', 'Total', 'Refunded', 'Seller paid', 'Code', 'Status'], ...all('SELECT o.*, g.name AS game, b.username AS buyer, s.username AS seller FROM orders o JOIN games g ON g.id=o.game_id JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=o.seller_id ORDER BY o.id DESC').map(o => [o.code, new Date(o.created_at).toISOString(), o.title, o.game, o.buyer, o.seller, o.qty, d(o.total), d(o.refunded), d(o.seller_paid), o.coupon, o.status])], true);
  });

  page('/admin/users/:id', 'User', c => {
    const u = get('SELECT * FROM users WHERE id=?', parseInt(c.p.id) || 0);
    if (!u) return c.missing();
    const s = sellerStats(u.id), friend = u.referred_by && val('SELECT username FROM users WHERE id=?', u.referred_by), orders = all('SELECT o.*, b.username AS buyer, s.username AS seller FROM orders o JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=o.seller_id WHERE o.buyer_id=?1 OR o.seller_id=?1 ORDER BY o.id DESC LIMIT 25', u.id);
    const money_ = all('SELECT * FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 25', u.id), logins = all('SELECT * FROM logins WHERE user_id=? ORDER BY id DESC LIMIT 10', u.id), reports = all('SELECT r.*, x.username FROM user_reports r JOIN users x ON x.id=r.user_id WHERE r.about_id=? ORDER BY r.id DESC LIMIT 20', u.id);
    return html`<p class="crumb"><a href="/admin/users">Users</a></p><h1>${u.username}</h1><dl class="terms details"><div><dt>Email</dt><dd>${u.email}</dd></div><div><dt>Joined</dt><dd>${day(u.created_at)}${friend ? `, invited by ${friend}` : ''}</dd></div><div><dt>Last seen</dt><dd>${u.last_seen ? ago(u.last_seen) : 'Never'}</dd></div><div><dt>Status</dt><dd>${u.banned ? html`<span class="neg">Banned</span>` : u.role === 'admin' ? 'Admin' : html`<span class="pos">Active</span>`} ${banButton(c, u)}</dd></div><div><dt>Balance</dt><dd>${money(u.balance)}</dd></div><div><dt>Two-step sign-in</dt><dd>${u.totp ? 'On' : 'Off'}${u.totp ? act(c, `/admin/users/${u.id}/reset-code`, 'Turn off', { cls: 'link-btn danger', ask: `Turn off two-step sign-in for ${u.username}? Only do this if you're sure it's really them.` }) : ''}</dd></div><div><dt>Buying</dt><dd>${levelOf(u.id).name}, ${money(spent(u.id))} spent</dd></div>${u.seller !== 'none' ? html`<div><dt>Selling</dt><dd>${status(u.seller)} · ${rating(s)}, ${plural(s.sales, 'sale')} · <a href="/u/${u.username}">Public page</a></dd></div>` : ''}</dl>
<form method="post" action="/admin/users/${u.id}/note" class="panel narrow"><h2>Notes for staff</h2>${c.csrf}<label>Only staff can read this<textarea name="note" rows="4" maxlength="2000">${u.staff_note}</textarea></label><button class="btn plain">Save</button></form>
${reports.length ? html`<h2>Reports about them</h2><ul class="reviews">${reports.map(r => html`<li><p class="muted">${r.username} · ${ago(r.created_at)}</p><p>${r.reason}</p></li>`)}</ul>` : ''}
<h2>Orders</h2>${orders.length ? html`<table class="stack"><thead><tr><th>Order</th><th>Buyer</th><th>Seller</th><th>When</th><th class="r">Total</th><th>Status</th></tr></thead><tbody>${orders.map(o => html`<tr><td class="main"><a href="/admin/disputes/${o.code}">${o.title}</a></td><td data-label="Buyer">${o.buyer}</td><td data-label="Seller">${o.seller}</td><td data-label="When">${ago(o.created_at)}</td><td class="r" data-label="Total">${money(o.total)}</td><td data-label="Status">${status(o.status)}</td></tr>`)}</tbody></table>` : html`<p class="muted">None.</p>`}
<h2>Money</h2>${money_.length ? html`<table class="stack"><thead><tr><th>What</th><th>When</th><th class="r">Amount</th><th class="r">Balance</th></tr></thead><tbody>${money_.map(l => html`<tr><td class="main">${l.note}</td><td data-label="When">${when(l.at)}</td><td class="r" data-label="Amount">${money(l.amount)}</td><td class="r" data-label="Balance">${money(l.balance_after)}</td></tr>`)}</tbody></table>` : html`<p class="muted">Nothing yet.</p>`}
${logins.length ? html`<h2>Sign-ins</h2><table><tbody>${logins.map(l => html`<tr><td>${l.agent}</td><td>${l.ok ? 'Signed in' : html`<span class="neg">Failed</span>`}</td><td class="r muted">${when(l.at)}</td></tr>`)}</tbody></table>` : ''}`;
  });
  const user = c => get('SELECT * FROM users WHERE id=?', parseInt(c.p.id) || 0) || fail('That user doesn\'t exist.');
  post('/admin/users/:id/note', c => { const u = user(c); run('UPDATE users SET staff_note=? WHERE id=?', text(c.b.note, 'The note', 0, 2000), u.id); log(c, `Changed the note on ${u.username}`); return 'Saved.'; });
  post('/admin/users/:id/reset-code', c => {
    const u = user(c);
    if (u.role === 'admin') fail('Admins have to do this themselves.');
    tx(() => { run(`UPDATE users SET totp='', totp_next='', totp_step=0 WHERE id=?`, u.id); run('DELETE FROM recovery_codes WHERE user_id=?', u.id); notify(u.id, 'Staff turned off your two-step sign-in. If you didn\'t ask for that, write to support.', '/account/security'); });
    log(c, `Turned off two-step sign-in for ${u.username}`); return 'Two-step sign-in is off.';
  });
};
