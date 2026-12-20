// Seller tools: statistics, discount codes, questions, shop settings, and changing many products at once.
import { all, get, run, val, insert, tx } from '../lib/db.js';
import { UserError, html, money, num, plural, ago, day, dayKey, text, cents, int, fail, limit, left, HOUR, DAY, messageWait } from '../lib/util.js';
import { sellerStats, isOnline } from '../lib/catalog.js';
import { notify } from '../lib/market.js';
import { tellSavers, announce } from '../lib/shop.js';
import { checkWords } from '../lib/moderation.js';
import { act, options, checked, rating, online } from '../lib/layout.js';
import { tabs, storeOffer } from './seller.js';
import { orderSheet } from './orders.js';

/** The fields of a new discount code, for sellers and for staff. */
export function readCoupon(b, most) {
  const code = String(b.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{3,20}$/.test(code)) fail('A code is 3 to 20 letters and numbers.');
  if (get('SELECT 1 FROM coupons WHERE code=?', code)) fail('That code is already taken. Choose another one.');
  const days = b.days ? int(b.days, 'The number of days', 1, 365) : 0;
  return { code, pct: int(b.pct, 'The discount', 1, most), max_uses: b.max_uses ? int(b.max_uses, 'The number of uses', 1, 1e6) : 0, ends_at: days ? Date.now() + days * DAY : null, created_at: Date.now() };
}
export const couponForm = (c, url, most, note) => html`<form method="post" action="${url}" class="panel narrow"><h2>New code</h2>${c.csrf}<label>Code<input name="code" required minlength="3" maxlength="20" pattern="[A-Za-z0-9]+" placeholder="SUMMER10"></label><label>Percent off<input type="number" name="pct" required min="1" max="${most}"><small class="muted">${note}</small></label><div class="pair"><label>Uses (optional)<input type="number" name="max_uses" min="1" placeholder="No limit"></label><label>Ends after days (optional)<input type="number" name="days" min="1" max="365" placeholder="Never"></label></div><button class="btn">Create code</button></form>`;
export const couponTable = (c, rows, url) => rows.length ? html`<table class="stack"><thead><tr><th>Code</th><th class="r">Off</th><th class="r">Used</th><th>Ends</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(x => { const over = x.ends_at && x.ends_at < Date.now(), full = x.max_uses && x.used >= x.max_uses; return html`<tr><td class="main">${x.code}</td><td class="r" data-label="Off">${x.pct}%</td><td class="r" data-label="Used">${num(x.used)}${x.max_uses ? ' of ' + num(x.max_uses) : ''}</td><td data-label="Ends">${x.ends_at ? day(x.ends_at) : 'Never'}</td><td data-label="Status">${over ? 'Ended' : full ? 'Used up' : x.active ? html`<span class="pos">Works</span>` : 'Off'}</td><td class="actions">${over || full ? '' : act(c, `${url}/${x.id}`, x.active ? 'Turn off' : 'Turn on')}</td></tr>`; })}</tbody></table>` : html`<p class="muted">No codes yet.</p>`;

const own = c => get(`SELECT * FROM offers WHERE id=? AND seller_id=?`, parseInt(c.p.id) || 0, c.user.id);

export default app => {
  app.get('/sell/orders.csv', 'seller', c => orderSheet(c, 'seller'));

  app.get('/sell/stats', 'seller', c => {
    const days = [7, 30, 90].includes(+c.q.days) ? +c.q.days : 30, id = c.user.id, from = Date.now() - days * DAY, s = sellerStats(id);
    const o = get(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN closed=1 THEN seller_paid ELSE subtotal-seller_fee END),0) AS income, COUNT(DISTINCT buyer_id) AS buyers, COALESCE(SUM(status IN ('refunded','canceled')),0) AS lost FROM orders WHERE seller_id=? AND created_at>?`, id, from);
    const views = val('SELECT COALESCE(SUM(d.views),0) FROM offer_days d JOIN offers o ON o.id=d.offer_id WHERE o.seller_id=? AND d.day>=?', id, dayKey(from));
    const byDay = new Map();
    const at = k => byDay.get(k) || byDay.set(k, { views: 0, n: 0, income: 0 }).get(k);
    for (const r of all('SELECT d.day, SUM(d.views) AS views FROM offer_days d JOIN offers o ON o.id=d.offer_id WHERE o.seller_id=? AND d.day>=? GROUP BY d.day', id, dayKey(from))) at(r.day).views = r.views;
    for (const r of all(`SELECT strftime('%Y-%m-%d', created_at/1000, 'unixepoch') AS day, COUNT(*) AS n, SUM(CASE WHEN closed=1 THEN seller_paid ELSE subtotal-seller_fee END) AS income FROM orders WHERE seller_id=? AND created_at>? GROUP BY 1`, id, from)) Object.assign(at(r.day), { n: r.n, income: r.income });
    const products = all(`SELECT o.id, o.title, (SELECT COALESCE(SUM(views),0) FROM offer_days WHERE offer_id=o.id AND day>=?2) AS views, COUNT(x.id) AS n, COALESCE(SUM(CASE WHEN x.closed=1 THEN x.seller_paid ELSE x.subtotal-x.seller_fee END),0) AS income, (SELECT COUNT(*) FROM saved WHERE offer_id=o.id) AS saved
      FROM offers o LEFT JOIN orders x ON x.offer_id=o.id AND x.created_at>?3 WHERE o.seller_id=?1 AND o.status<>'deleted' GROUP BY o.id ORDER BY income DESC, views DESC LIMIT 50`, id, dayKey(from), from);
    const again = val('SELECT COUNT(*) FROM (SELECT buyer_id FROM orders WHERE seller_id=? GROUP BY buyer_id HAVING COUNT(*)>1)', id);
    c.page('Statistics', html`${tabs(c)}<div class="row-between"><h1>Statistics</h1><form action="/sell/stats" data-auto><select name="days" aria-label="Period">${options([[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']], days)}</select><noscript><button class="btn plain">Show</button></noscript></form></div>
<dl class="figures"><div><dt>Income</dt><dd>${money(o.income)}</dd></div><div><dt>Orders</dt><dd>${num(o.n)}</dd></div><div><dt>Views</dt><dd>${num(views)}</dd></div><div><dt>Orders per 100 views</dt><dd>${views ? (o.n / views * 100).toFixed(1) : '–'}</dd></div><div><dt>Buyers</dt><dd>${num(o.buyers)}</dd></div><div><dt>Refunded or canceled</dt><dd>${o.n ? Math.round(o.lost / o.n * 100) + '%' : '–'}</dd></div></dl>
<p class="muted">Since you started: ${rating(s).toLowerCase()}, ${plural(again, 'buyer')} came back for more, and you usually deliver in ${s.speed == null ? 'no time yet' : s.speed < 60e3 ? 'seconds' : left(Date.now() + s.speed)}. Income counts orders that are still waiting for Received. Days are in UTC.</p>
<h2>Products</h2>${products.length ? html`<table class="stack"><thead><tr><th>Product</th><th class="r">Views</th><th class="r">Saved</th><th class="r">Orders</th><th class="r">Income</th></tr></thead><tbody>${products.map(p => html`<tr><td class="main"><a href="/sell/offers/${p.id}">${p.title}</a></td><td class="r" data-label="Views">${num(p.views)}</td><td class="r" data-label="Saved">${num(p.saved)}</td><td class="r" data-label="Orders">${num(p.n)}</td><td class="r" data-label="Income">${money(p.income)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No products yet.</p>`}
<h2>Day by day</h2>${byDay.size ? html`<table class="stack"><thead><tr><th>Day</th><th class="r">Views</th><th class="r">Orders</th><th class="r">Income</th></tr></thead><tbody>${[...byDay].sort((a, b) => b[0].localeCompare(a[0])).map(([k, d]) => html`<tr><td class="main">${new Date(k + 'T12:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}</td><td class="r" data-label="Views">${num(d.views)}</td><td class="r" data-label="Orders">${num(d.n)}</td><td class="r" data-label="Income">${money(d.income)}</td></tr>`)}</tbody></table>` : html`<p class="muted">Nothing happened in this period yet.</p>`}`, { active: 'sell' });
  });

  // ---- Discount codes ----
  app.get('/sell/codes', 'seller', c => c.page('Discount codes', html`${tabs(c)}<h1>Discount codes</h1><p class="text muted">Buyers type the code in their cart. It only works on your products, and the discount comes out of your price.</p>${couponTable(c, all('SELECT * FROM coupons WHERE seller_id=? ORDER BY id DESC', c.user.id), '/sell/codes')}${couponForm(c, '/sell/codes', 90, 'Off your price, on top of any bulk discount.')}`, { active: 'sell' }));
  app.post('/sell/codes', 'seller', c => {
    if (val('SELECT COUNT(*) FROM coupons WHERE seller_id=?', c.user.id) >= 50) fail('You can have 50 codes.');
    const row = readCoupon(c.b, 90);
    checkWords(row.code, 'The code');
    insert('coupons', { ...row, seller_id: c.user.id }); c.flash('success', `${row.code} works now.`); c.redirect('/sell/codes');
  });
  app.post('/sell/codes/:id', 'seller', c => { run('UPDATE coupons SET active=1-active WHERE id=? AND seller_id=?', parseInt(c.p.id) || 0, c.user.id); c.redirect('/sell/codes'); });

  // ---- Questions on products ----
  app.get('/sell/questions', 'seller', c => {
    const rows = all(`SELECT q.*, u.username, o.title FROM questions q JOIN users u ON u.id=q.user_id JOIN offers o ON o.id=q.offer_id WHERE o.seller_id=? AND o.status<>'deleted' ORDER BY q.answered_at IS NOT NULL, q.id DESC LIMIT 100`, c.user.id);
    c.page('Questions', html`${tabs(c)}<h1>Questions</h1><p class="muted">A question becomes public on the product page when you answer it.</p>${rows.length ? rows.map(q => html`<div class="bid"><div><p class="muted">${q.username} · ${ago(q.created_at)} · <a href="/offer/${q.offer_id}">${q.title}</a></p><p>${q.text}</p>${q.answer ? html`<p class="reply"><b>Your answer:</b> ${q.answer}</p>` : html`<form method="post" action="/sell/questions/${q.id}" class="after-form">${c.csrf}<label>Your answer<textarea name="answer" rows="2" required maxlength="500"></textarea></label><button class="btn">Answer in public</button></form>`}</div><div class="bid-price">${act(c, `/sell/questions/${q.id}/remove`, 'Remove', { cls: 'link-btn danger', ask: 'Remove this question?' })}</div></div>`) : html`<p>No questions yet.</p>`}`, { active: 'sell' });
  });
  const question = c => get('SELECT q.*, o.title FROM questions q JOIN offers o ON o.id=q.offer_id WHERE q.id=? AND o.seller_id=?', parseInt(c.p.id) || 0, c.user.id) || fail('That question doesn\'t exist.');
  app.post('/sell/questions/:id', 'seller', c => {
    const q = question(c);
    if (q.answered_at) fail('You already answered this.');
    const answer = checkWords(text(c.b.answer, 'The answer', 2, 500), 'The answer');
    messageWait(c.user.id);
    run('UPDATE questions SET answer=?, answered_at=? WHERE id=?', answer, Date.now(), q.id);
    notify(q.user_id, `Your question about "${q.title}" was answered`, '/offer/' + q.offer_id, 'question');
    c.flash('success', 'Your answer is public now.'); c.redirect('/sell/questions');
  });
  app.post('/sell/questions/:id/remove', 'seller', c => { run('DELETE FROM questions WHERE id=?', question(c).id); c.redirect('/sell/questions'); });

  app.get('/sell/requests', 'seller', c => {
    const rows = all(`SELECT b.*, r.title, r.status AS rstatus, u.username, u.last_seen FROM bids b JOIN requests r ON r.id=b.request_id JOIN users u ON u.id=r.user_id WHERE b.seller_id=? ORDER BY b.id DESC LIMIT 100`, c.user.id);
    c.page('My offers on requests', html`${tabs(c)}<div class="row-between"><h1>My offers on requests</h1><a class="btn" href="/requests">See open requests</a></div>${rows.length ? html`<table class="stack"><thead><tr><th>Request</th><th>From</th><th>Sent</th><th class="r">Your price</th><th>Status</th></tr></thead><tbody>${rows.map(b => html`<tr><td class="main"><a href="/requests/${b.request_id}">${b.title}</a></td><td data-label="From">${b.username}</td><td data-label="Sent">${ago(b.created_at)}</td><td class="r" data-label="Your price">${money(b.price)}</td><td data-label="Status">${b.status === 'accepted' ? html`<span class="pos">Accepted</span>` : b.rstatus === 'open' ? 'Waiting for the buyer' : 'Closed'}</td></tr>`)}</tbody></table>` : html`<p class="muted">You haven't made an offer yet.</p>`}`, { active: 'sell' });
  });

  // ---- Shop settings ----
  app.get('/sell/shop', 'seller', c => {
    const u = c.user, replies = all('SELECT * FROM replies WHERE user_id=? ORDER BY id', u.id);
    c.page('Shop settings', html`${tabs(c)}<h1>Shop settings</h1><div class="two"><section><h2>Your shop</h2><form method="post" action="/sell/shop">${c.csrf}
<label class="check"><input type="checkbox" name="away" value="1"${checked(u.away)}> I'm taking a break. Hide my products.</label>
<label>Headline<input name="headline" maxlength="80" value="${u.headline}" placeholder="Fast delivery, every evening"><small class="muted">Shown on your page and in the list of sellers.</small></label>
<label>Welcome message<textarea name="welcome" rows="4" maxlength="600" placeholder="Thanks for your order! I usually deliver within an hour.">${u.welcome}</textarea><small class="muted">Sent in the chat of every new order.</small></label><button class="btn">Save</button></form></section>
<section><h2>Saved answers</h2><p>They show up as buttons above the chat of your orders. You can still change the text before you send it.</p>${replies.length ? html`<dl class="terms">${replies.map(r => html`<div><dt>${r.title}</dt><dd class="pre">${r.text}<small class="line">${act(c, `/sell/replies/${r.id}/remove`, 'Remove', { cls: 'link-btn danger' })}</small></dd></div>`)}</dl>` : ''}
<form method="post" action="/sell/replies" class="after-form">${c.csrf}<label>Name<input name="title" required maxlength="30" placeholder="Ask for username"></label><label>Text<textarea name="text" rows="3" required maxlength="1000"></textarea></label><button class="btn plain">Add answer</button></form></section></div>`, { active: 'sell' });
  });
  app.post('/sell/shop', 'seller', c => {
    const headline = text(c.b.headline, 'The headline', 0, 80), welcome = text(c.b.welcome, 'The welcome message', 0, 600);
    run('UPDATE users SET away=?, headline=?, welcome=? WHERE id=?', c.b.away ? 1 : 0, headline && checkWords(headline, 'The headline'), welcome && checkWords(welcome, 'The welcome message'), c.user.id);
    c.flash('success', c.b.away ? 'Saved. Your products are hidden until you come back.' : 'Saved.'); c.redirect('/sell/shop');
  });
  app.post('/sell/replies', 'seller', c => {
    if (val('SELECT COUNT(*) FROM replies WHERE user_id=?', c.user.id) >= 12) fail('You can save 12 answers.');
    insert('replies', { user_id: c.user.id, title: text(c.b.title, 'The name', 2, 30), text: text(c.b.text, 'The text', 2, 1000) }); c.redirect('/sell/shop');
  });
  app.post('/sell/replies/:id/remove', 'seller', c => { run('DELETE FROM replies WHERE id=? AND user_id=?', parseInt(c.p.id) || 0, c.user.id); c.redirect('/sell/shop'); });

  // ---- Many products at once ----
  app.get('/sell/bulk', 'seller', c => {
    const rows = all(`SELECT * FROM offers WHERE seller_id=? AND status IN ('active','paused','pending') ORDER BY title LIMIT 300`, c.user.id);
    c.page('Change prices and stock', html`${tabs(c)}<p class="crumb"><a href="/sell/offers">My products</a></p><h1>Change prices and stock</h1>${rows.length ? html`<form method="post" action="/sell/bulk">${c.csrf}<table class="stack"><thead><tr><th>Product</th><th class="r">Price in dollars</th><th class="r">In stock</th></tr></thead><tbody>${rows.map(o => html`<tr><td class="main">${o.title}<small class="line muted">per ${o.unit}</small></td><td class="r" data-label="Price in dollars"><input class="rate" name="price_${o.id}" inputmode="decimal" required aria-label="Price of ${o.title}" value="${(o.price / 100).toFixed(2)}"></td><td class="r" data-label="In stock">${o.instant ? html`${num(o.stock)} codes` : html`<input class="rate" name="stock_${o.id}" inputmode="numeric" required aria-label="Stock of ${o.title}" value="${o.stock}">`}</td></tr>`)}</tbody></table><p class="after-table"><button class="btn">Save all</button></p></form>` : html`<p class="muted">You have no products to change.</p>`}`, { active: 'sell' });
  });
  app.post('/sell/bulk', 'seller', c => {
    const n = tx(() => all(`SELECT * FROM offers WHERE seller_id=? AND status IN ('active','paused','pending')`, c.user.id).filter(o => {
      if (c.b['price_' + o.id] === undefined) return false;
      const price = cents(c.b['price_' + o.id], `price of "${o.title}"`), stock = o.instant || c.b['stock_' + o.id] === undefined ? o.stock : int(c.b['stock_' + o.id], `The stock of "${o.title}"`, 0, 1e6);
      if (price === o.price && stock === o.stock) return false;
      run('UPDATE offers SET price=?, stock=? WHERE id=?', price, stock, o.id);
      tellSavers(o, { ...o, price, stock });
      return true;
    }).length);
    c.flash('success', n ? `Changed ${plural(n, 'product')}.` : 'Nothing was different.'); c.redirect('/sell/bulk');
  });

  const importForm = (c, list = '') => c.page('Add many products', html`${tabs(c)}<p class="crumb"><a href="/sell/offers">My products</a></p><h1>Add many products</h1><div class="two"><section><h2>Your list</h2><form method="post" action="/sell/import">${c.csrf}<label>One product per line<textarea name="list" rows="12" required maxlength="200000" spellcheck="false">${list}</textarea></label><button class="btn">Send for review</button></form></section>
<section><h2>How to write it</h2><p>Copy the rows from a spreadsheet and paste them, or put | between the parts. The order is:</p><ol class="steps"><li>Game, like Roblox</li><li>Category, like Accounts</li><li>Product name</li><li>Description</li><li>Price in dollars</li><li>What the price is for, like item</li><li>How many you have</li><li>Hours you need to deliver</li><li>Platform, or Java or Bedrock for Minecraft accounts (optional)</li></ol><div class="secret after-form"><pre>Roblox | In-game items | Name of the product | What the buyer gets | 4.50 | item | 10 | 24</pre></div><p class="muted after-form">Up to 50 at a time, delivered by hand. If one line is wrong, nothing is added and we tell you which one.</p></section></div>`, { active: 'sell' });
  app.get('/sell/import', 'seller', c => importForm(c));
  app.post('/sell/import', 'seller', c => {
    let made;
    try {
      const lines = String(c.b.list || '').split(/\r?\n/).filter(l => l.trim());
      if (!lines.length) fail('Add at least one product.');
      if (lines.length > 50) fail('Add at most 50 products at a time.');
      limit('import' + c.user.id, 10, HOUR);
      made = tx(() => lines.map((l, i) => {
        try {
          const [game, category, title, description, price, unit, stock, hours, platform = ''] = l.split(l.includes('\t') ? '\t' : '|').map(x => x.trim());
          const g = get('SELECT id FROM games WHERE enabled=1 AND name=? COLLATE NOCASE', game || '') || fail(`there is no game called "${game || ''}".`);
          const k = get('SELECT kind FROM game_kinds WHERE game_id=?1 AND (label=?2 COLLATE NOCASE OR kind=?2 COLLATE NOCASE)', g.id, category || '') || fail(`${game} has no category called "${category || ''}".`);
          return storeOffer(c.user, { game: g.id, category: k.kind, title, description, price, unit: unit || 'item', stock: stock || '1', hours: hours || '24', platform, edition: platform, way: 'manual' });
        } catch (e) { if (e instanceof UserError) fail(`Line ${i + 1}: ${e.message}`); throw e; }
      }));
    } catch (e) { if (!(e instanceof UserError)) throw e; c.flash('error', e.message); return importForm(c, c.b.list); }
    for (const m of made) if (!m.review) announce(m.id);
    c.flash('success', `${plural(made.length, 'product')} added. ${made[0].review ? 'Staff check them before buyers can see them.' : ''}`); c.redirect('/sell/offers');
  });

  /** Who saved or follows isn't shown by name, only how many, so buyers stay private. */
  app.get('/sell/buyers', 'seller', c => {
    const rows = all(`SELECT u.username, u.last_seen, COUNT(*) AS n, SUM(x.seller_paid) AS paid, MAX(x.created_at) AS last FROM orders x JOIN users u ON u.id=x.buyer_id WHERE x.seller_id=? GROUP BY u.id ORDER BY paid DESC LIMIT 200`, c.user.id);
    c.page('Buyers', html`${tabs(c)}<p class="crumb"><a href="/sell/stats">Statistics</a></p><h1>Buyers</h1>${rows.length ? html`<table class="stack"><thead><tr><th>Buyer</th><th class="r">Orders</th><th class="r">You earned</th><th>Last order</th><th>Right now</th></tr></thead><tbody>${rows.map(r => html`<tr><td class="main"><a href="/u/${r.username}">${r.username}</a></td><td class="r" data-label="Orders">${num(r.n)}</td><td class="r" data-label="You earned">${money(r.paid)}</td><td data-label="Last order">${ago(r.last)}</td><td data-label="Right now">${isOnline(r.last_seen) ? online(r.last_seen) : 'Offline'}</td></tr>`)}</tbody></table>` : html`<p class="muted">Nobody has bought from you yet.</p>`}`, { active: 'sell' });
  });
};
