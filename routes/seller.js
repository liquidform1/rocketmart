
import { all, get, run, val, insert, tx, setting } from '../lib/db.js';
import { UserError, html, money, num, text, cents, int, fail, limit, HOUR } from '../lib/util.js';
import { readCategory, editionsById, sellerStats } from '../lib/catalog.js';
import { notify, DELIVER_HOURS } from '../lib/market.js';
import { checkName, checkWords } from '../lib/moderation.js';
import { saveImage } from '../lib/images.js';
import { subnav, options, checked, act, offerImage, rating, status, gamePicker } from '../lib/layout.js';
import { announce, tellSavers } from '../lib/shop.js';
import { orderTable, ordersOf, orderFilters } from './orders.js';

export const tabs = c => subnav(c, [['/sell', 'Overview'], ['/sell/orders', 'Sales', val(`SELECT COUNT(*) FROM orders WHERE seller_id=? AND status IN ('paid','disputed')`, c.user.id)], ['/sell/offers', 'My products'], ['/sell/stats', 'Statistics'], ['/sell/codes', 'Discount codes'], ['/sell/questions', 'Questions', val('SELECT COUNT(*) FROM questions q JOIN offers o ON o.id=q.offer_id WHERE o.seller_id=? AND q.answered_at IS NULL', c.user.id)], ['/sell/requests', 'Requests'], ['/sell/shop', 'Shop settings']], 'Selling');



const unsold = id => val('SELECT COUNT(*) FROM codes WHERE offer_id=? AND order_id IS NULL', id);
const MAX_ROWS = 500;

// Instant delivery is a set of blanks the seller names ("Username, Password, Email") and fills in once for every unit.
// A buyer gets one filled-in set per unit. With a single blank it's simply a list of codes.
const blankNames = s => {
  const names = [...new Set(String(s || '').split(',').map(x => x.replace(/[\u0000-\u001f:|]/g, '').trim()).filter(Boolean))];
  if (names.length > 8 || names.some(n => n.length > 40)) fail('Use at most 8 blanks, each up to 40 characters.');
  return names.length ? names : ['Code'];
};
export const defaultBlanks = kind => kind === 'accounts' ? 'Username, Password, Email' : 'Code';
/** Every filled-in set from the boxes and the paste field, as the text the buyer will get. */
function itemsFrom(b, names) {
  const sets = [];
  for (let i = 0; i < MAX_ROWS; i++) {
    const vals = names.map((_, j) => String(b[`b_${i}_${j}`] ?? '').replace(/[\r\n]+/g, ' ').trim());
    if (!vals.some(Boolean)) continue;
    if (!vals.every(Boolean)) fail(`Fill in every blank in row ${i + 1}, or empty the whole row.`);
    sets.push(vals);
  }
  String(b.codes || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean).forEach((line, n) => {
    const vals = names.length === 1 ? [line] : line.split('|').map(x => x.trim());
    if (vals.length !== names.length || !vals.every(Boolean)) fail(`Line ${n + 1} of the pasted list needs ${names.length} parts with | between them: ${names.join(' | ')}.`);
    sets.push(vals);
  });
  if (sets.some(v => v.some(x => x.length > 500))) fail('Each blank can be up to 500 characters.');
  return [...new Set(sets.map(v => names.length === 1 ? v[0] : names.map((n, j) => `${n}: ${v[j]}`).join('\n')))];
}
/** The boxes to fill in. app.js adds rows and follows changes to the names. */
const blankRows = (names, v, rows = 3) => html`<div class="blanks" data-blanks><p class="muted blanks-note">Fill in one row for each one you sell.</p>${Array.from({ length: Math.max(rows, ...Object.keys(v).map(k => k.match(/^b_(\d+)_/)?.[1]).filter(Boolean).map(n => +n + 1)) }, (_, i) => html`<div class="blank-row" style="--n:${names.length}">${names.map((n, j) => html`<input name="b_${i}_${j}" placeholder="${n}" aria-label="${n}, row ${i + 1}" maxlength="500" autocomplete="off" value="${v[`b_${i}_${j}`] ?? ''}">`)}</div>`)}<button type="button" class="link-btn" data-add-blank>Add another row</button></div>`;

function readOffer(b, old) {
  const gk = readCategory(b), editions = editionsById()[gk.game_id]?.[gk.kind];
  if (editions && !editions.includes(b.edition)) fail(`Choose ${editions.join(' or ')}.`);
  const instant = old ? old.instant : b.way === 'instant' ? 1 : 0, names = instant ? blankNames(b.fields) : [], codes = instant ? itemsFrom(b, names) : [];
  if (codes.length > 2000) fail('Add at most 2,000 at a time.');
  if (instant && !old && !codes.length) fail('Fill in at least one row for instant delivery.');
  const bulk_qty = b.bulk_qty ? int(b.bulk_qty, 'The bulk quantity', 2, 1e6) : 0;
  const row = {
    game_id: gk.game_id, kind: gk.kind, title: checkName(text(b.title, 'The product name', 5, 90)), description: checkWords(text(b.description, 'The description', 10, 4000), 'The description'), platform: editions ? b.edition : text(b.platform, 'The platform', 0, 30),
    unit: text(b.unit, 'The unit', 1, 30), price: cents(b.price, 'price'), min_qty: int(b.min_qty || 1, 'The smallest order', 1, 1e6),
    bulk_qty, bulk_pct: bulk_qty ? int(b.bulk_pct, 'The bulk discount', 1, 50) : 0, hours: instant ? 1 : int(b.hours, 'Delivery time', 1, DELIVER_HOURS),
  };
  if (!instant) row.stock = int(b.stock, 'Stock', 0, 1e6);
  else row.fields = names.join(',');
  return { row, instant, codes };
}

/** Save a new product, or changes to `old`. Says whether staff have to check it first. Use it inside a transaction or on its own. */
export function storeOffer(user, b, old = null) {
  const { row, instant, codes } = readOffer(b, old);
  if (!old) limit('offer' + user.id, 120, HOUR);
  if (b.image) row.image = saveImage(b.image);
  else if (!old && b.copy) row.image = get('SELECT image FROM offers WHERE id=? AND seller_id=?', parseInt(b.copy) || 0, user.id)?.image || '';
  return tx(() => {
    const max = +setting('max_offers');
    if (!old && val(`SELECT COUNT(*) FROM offers WHERE seller_id=? AND status<>'deleted'`, user.id) >= max) fail(`You can have up to ${max} products. Delete one to add another.`);
    // Anything buyers can read has to be checked again when it changes. Prices and stock don't.
    const changed = !old || ['title', 'description', 'platform', 'unit', 'game_id', 'kind'].some(k => row[k] !== old[k]) || !!row.image;
    const review = changed && old?.status !== 'removed' && setting('auto_approve_offers') !== '1';
    if (review) Object.assign(row, { status: 'pending', moderation_note: '' });
    else if (!old || old.status === 'rejected' && changed) row.status = 'active';
    if (old && changed) row.rev = old.rev + 1;
    const keys = Object.keys(row);
    const id = old ? old.id : insert('offers', { seller_id: user.id, instant, stock: 0, ...row, created_at: Date.now() });
    if (old) run(`UPDATE offers SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`, ...Object.values(row), id);
    for (const code of codes) insert('codes', { offer_id: id, code });
    if (instant) run('UPDATE offers SET stock=? WHERE id=?', unsold(id), id);
    if (review && old?.status !== 'pending') for (const a of all(`SELECT id FROM users WHERE role='admin'`)) notify(a.id, `${user.username} sent in a product: ${row.title}`, '/admin/offers');
    if (old) tellSavers(old, get('SELECT * FROM offers WHERE id=?', id));
    return { id, review };
  });
}

export default app => {
  app.get('/sell', c => {
    const u = c.user;
    if (u?.seller === 'approved') {
      const s = sellerStats(u.id), rows = ordersOf('seller', u.id, '').filter(o => ['paid', 'disputed'].includes(o.status));
      const coming = val('SELECT COALESCE(SUM(subtotal-seller_fee),0) FROM orders WHERE seller_id=? AND closed=0', u.id), earned = val('SELECT COALESCE(SUM(seller_paid),0) FROM orders WHERE seller_id=?', u.id);
      return c.page('Selling', html`${tabs(c)}<div class="row-between"><h1>Overview</h1><a class="btn" href="/sell/offers/new">New product</a></div>
<dl class="figures"><div><dt>Balance</dt><dd>${money(u.balance)}</dd></div><div><dt>On its way</dt><dd>${money(coming)}</dd></div><div><dt>Earned in total</dt><dd>${money(earned)}</dd></div><div><dt>Completed sales</dt><dd>${num(s.sales)}</dd></div><div><dt>Rating</dt><dd>${rating(s)}</dd></div><div><dt>Live products</dt><dd>${num(val(`SELECT COUNT(*) FROM offers WHERE seller_id=? AND status='active' AND stock>=min_qty`, u.id))}</dd></div></dl>
<p class="muted">Buyers can only buy from you while you're online. Keep this site open in a tab.</p><h2>Needs your attention</h2>${rows.length ? orderTable(rows, 'buyer') : html`<p class="muted">Nothing right now. New orders and disputes show up here.</p>`}`, { active: 'sell' });
    }
    c.page('Start selling', html`<section class="intro"><div><h1>Sell what you've earned in game</h1><p>List for free and get paid to your balance. We take ${setting('seller_fee_pct')}% when something sells.</p>
<ol class="steps"><li>Press Start selling.</li><li>Add a product. Staff check it before it goes public.</li><li>Deliver within ${DELIVER_HOURS} hours of each order.</li><li>Stay online. Buyers can only buy while you have the site open.</li><li>You're paid when the buyer clicks Received.</li></ol></div>
<div class="calc">${!u ? html`<h2>Become a seller</h2><p>You need an account first.</p><a class="btn" href="/register?next=/sell">Create account</a><p class="after-form"><a href="/login?next=/sell">Sign in</a></p>`
      : u.seller === 'rejected' ? html`<h2>Selling is stopped</h2><p>Staff stopped your seller account. <a href="/support">Write to support</a> if you think that's a mistake.</p>`
      : html`<h2>Become a seller</h2><p>Anyone can sell. Every product is checked by staff before buyers see it.</p><form method="post" action="/sell/apply">${c.csrf}<label class="check"><input type="checkbox" name="agree" value="1" required> I've read the <a href="/terms">terms</a> and <a href="/rules">rules</a></label><button class="btn">Start selling</button></form>`}</div></section>`, { active: 'sell' });
  });
  app.post('/sell/apply', 'user', c => {
    // Anyone can start selling. Staff still check every product, and can stop a seller under Admin > Sellers.
    if (c.user.seller === 'rejected') fail('Staff stopped your seller account. Write to support.');
    if (c.user.seller === 'approved') return c.redirect('/sell');
    if (!c.b.agree) fail('Read and accept the terms first.');
    run(`UPDATE users SET seller='approved' WHERE id=?`, c.user.id);
    c.flash('success', 'You can sell now. Add your first product.'); c.redirect('/sell');
  });

  app.get('/sell/orders', 'seller', c => {
    const rows = ordersOf('seller', c.user.id, c.q.status || '', c.q.q || '');
    c.page('Sales', html`${tabs(c)}<div class="row-between"><h1>Sales</h1><span><a href="/sell/buyers">Your buyers</a>${rows.length ? html` · <a href="/sell/orders.csv" download>Download as a spreadsheet</a>` : ''}</span></div>${orderFilters(c)}${rows.length ? orderTable(rows, 'buyer') : html`<p class="muted">No orders here.</p>`}`, { active: 'sell' });
  });

  app.get('/sell/offers', 'seller', c => {
    const rows = all(`SELECT o.*, g.name AS game, g.slug, (SELECT label FROM game_kinds k WHERE k.game_id=o.game_id AND k.kind=o.kind) AS category, (SELECT COUNT(*) FROM orders x WHERE x.offer_id=o.id) AS sold FROM offers o JOIN games g ON g.id=o.game_id WHERE o.seller_id=? AND o.status<>'deleted' ORDER BY o.id DESC`, c.user.id);
    const max = +setting('max_offers'), full = rows.length >= max;
    c.page('My products', html`${tabs(c)}<div class="row-between"><h1>My products</h1>${full ? '' : html`<a class="btn" href="/sell/offers/new">New product</a>`}</div><p class="muted">${rows.length} of ${max} products.${full ? ' Delete one to add another.' : ''}</p><p>${rows.length ? html`<a href="/sell/bulk">Change prices and stock</a> · ` : ''}<a href="/sell/import">Add many products</a></p>${rows.length ? html`<table class="stack offers"><thead><tr><th>Product</th><th>Status</th><th class="r">Stock</th><th class="r">Views</th><th class="r">Orders</th><th class="r">Price</th><th></th></tr></thead><tbody>${rows.map(o => html`<tr><td class="main"><div class="offer-cell">${offerImage(o)}<span><a class="plain-link" href="/sell/offers/${o.id}">${o.title}</a><small class="line muted">${o.game} · ${o.category}</small></span></div></td>
<td data-label="Status">${o.status === 'removed' ? html`<span class="neg">Removed by staff</span>` : ['pending', 'rejected'].includes(o.status) ? html`<span>${status(o.status)}${o.moderation_note ? html`<small class="line muted">${o.moderation_note}</small>` : ''}</span>` : o.status === 'paused' ? 'Paused' : o.stock < o.min_qty ? html`<span class="neg">Sold out</span>` : html`<span class="pos">Live</span>`}</td><td class="r" data-label="Stock">${num(o.stock)}</td><td class="r" data-label="Views">${num(o.views)}</td><td class="r" data-label="Orders">${num(o.sold)}</td><td class="r" data-label="Price">${money(o.price)}</td>
<td class="actions">${!['active', 'paused'].includes(o.status) ? '' : act(c, `/sell/offers/${o.id}/toggle`, o.status === 'paused' ? 'Resume' : 'Pause')}<a href="/sell/offers/new?copy=${o.id}">Copy</a></td></tr>`)}</tbody></table>` : html`<p class="muted">You haven't listed anything yet.</p>`}`, { active: 'sell' });
  });

  const form = (c, old, v) => {
    const all = editionsById(), editions = all[v.game]?.[v.category];
    const instant = old ? old.instant : v.way === 'instant', f = (name, label, attrs = '', note = '') => html`<label>${label}<input name="${name}" value="${v[name] ?? ''}" ${attrs}>${note ? html`<small class="muted">${note}</small>` : ''}</label>`;
    c.page(old ? 'Edit product' : 'New product', html`${tabs(c)}<div class="row-between"><h1>${old ? 'Edit product' : 'New product'}</h1>${old ? html`<a href="/offer/${old.id}">See it as a buyer</a>` : ''}</div>
<p class="muted">${old?.status === 'rejected' ? html`<span class="neg">Not accepted: ${old.moderation_note}</span> Change it and save to send it in again.` : 'Staff check the name, description and picture before buyers can see them.'}</p>
<form method="post" action="/sell/offers/${old ? old.id : 'new'}" id="offerForm" class="offer-form" data-fee="${setting('seller_fee_pct')}">${c.csrf}${!old && v.copy ? html`<input type="hidden" name="copy" value="${v.copy}">` : ''}<div>
${gamePicker(v)}
<label data-editions="${JSON.stringify(all)}"${editions ? '' : html` hidden`}>Edition<select name="edition" required${editions ? '' : html` disabled`}>${options([['', 'Choose an edition'], ...(editions || []).map(e => [e, e])], v.edition ?? v.platform)}</select></label>
<label>Product name<input name="title" required minlength="5" maxlength="90" value="${v.title ?? ''}" placeholder="What you're selling, in a few words"><small class="muted">No contact details or links.</small></label>
<label>Description<textarea name="description" rows="7" required minlength="10" maxlength="4000" placeholder="What exactly does the buyer get? What do you need from them?">${v.description ?? ''}</textarea></label>
<label id="platformField"${editions ? html` hidden` : ''}>Platform or region (optional)<input name="platform" maxlength="30" value="${editions ? '' : v.platform ?? ''}" placeholder="PC, EU West"></label>
<label>Picture (optional)<input type="file" accept="image/png,image/jpeg,image/webp" data-image><small class="muted">Use your own screenshot. Without one, we show the game's icon.</small></label><input type="hidden" name="image" value=""><img data-preview class="photo" alt="Your picture"${old?.image ? html` src="/uploads/${old.image}"` : html` hidden`}>
</div><div><div class="pair"><label>Price in dollars<input name="price" inputmode="decimal" required value="${v.price ?? ''}"></label><label>Price is per<input name="unit" required maxlength="30" value="${v.unit ?? 'item'}" placeholder="1,000 gold"></label></div>
<p class="muted" id="youGet"></p>
${old ? html`<p>Delivery: <b>${old.instant ? 'instant' : 'by hand'}</b></p>` : html`<div class="choice"><span class="choice-title">Delivery</span><label class="check"><input type="radio" name="way" value="manual"${checked(!instant)}> I deliver by hand</label><label class="check"><input type="radio" name="way" value="instant"${checked(instant)}> Instant: I fill it in now, buyers get it right away</label></div>`}
${!old || old.instant ? html`<div data-way="instant">${old ? html`<p class="muted">${num(unsold(old.id))} ready to sell. Add more below.</p>` : ''}
<label>What each buyer gets<input name="fields" maxlength="200" value="${v.fields?.replace(/,/g, ', ') || defaultBlanks(v.category)}" data-blank-names${v.fields ? html` data-touched="1"` : ''}><small class="muted">The blanks, separated by commas. For codes or keys, keep just "Code".</small></label>
${blankRows(blankNames(v.fields || defaultBlanks(v.category)), v)}
<details class="after-form"><summary>Paste many at once</summary><label>One per line, with | between the blanks<textarea name="codes" rows="5" placeholder="${blankNames(v.fields || defaultBlanks(v.category)).join(' | ')}">${v.codes ?? ''}</textarea></label></details>
<p class="muted">Each buyer gets the next unused row for every one they buy. Only they can see it.</p></div>` : ''}
${!old || !old.instant ? html`<div data-way="manual" class="pair"><label>In stock<input type="number" name="stock" min="0" max="1000000" value="${v.stock ?? 1}"></label><label>Deliver within (hours)<input type="number" name="hours" min="1" max="${DELIVER_HOURS}" value="${v.hours ?? 24}"></label></div>` : ''}
<label>Smallest order<input type="number" name="min_qty" min="1" value="${v.min_qty ?? 1}"></label>
<div class="pair"><label>Bulk discount from<input type="number" name="bulk_qty" min="2" value="${v.bulk_qty || ''}" placeholder="10"></label><label>Percent off<input type="number" name="bulk_pct" min="1" max="50" value="${v.bulk_pct || ''}" placeholder="5"></label></div>
<button class="btn">${old ? 'Save changes' : 'Send for review'}</button></div></form>
${old ? html`<p class="after-form">${act(c, `/sell/offers/${old.id}/delete`, 'Delete this product', { cls: 'link-btn danger', ask: 'Delete this product? Orders that were already placed stay as they are.' })}</p>` : ''}`, { active: 'sell' });
  };
  const own = c => get(`SELECT * FROM offers WHERE id=? AND seller_id=? AND status<>'deleted'`, parseInt(c.p.id) || 0, c.user.id);
  const save = (c, old) => {
    let id, review;
    try { ({ id, review } = storeOffer(c.user, c.b, old)); }
    catch (e) { if (!(e instanceof UserError)) throw e; c.flash('error', e.message); return form(c, old, c.b); }
    if (!review) announce(id);

    c.flash('success', review ? 'Sent for review. We\'ll tell you when staff have checked it.' : old ? 'Saved.' : 'Your product is live.'); c.redirect(old ? '/sell/offers/' + id : '/offer/' + id);
  };
  const values = o => ({ ...o, game: o.game_id, category: o.kind, price: (o.price / 100).toFixed(2) });
  app.get('/sell/offers/new', 'seller', c => {
    const from = c.q.copy && get(`SELECT * FROM offers WHERE id=? AND seller_id=? AND status<>'deleted'`, parseInt(c.q.copy) || 0, c.user.id);
    form(c, null, from ? { ...values(from), way: from.instant ? 'instant' : 'manual', copy: from.id } : {});
  });
  app.post('/sell/offers/new', 'seller', c => save(c, null));
  app.get('/sell/offers/:id', 'seller', c => { const o = own(c); if (!o) return c.missing(); form(c, o, values(o)); });
  app.post('/sell/offers/:id', 'seller', c => { const o = own(c); if (!o) return c.missing(); save(c, o); });
  app.post('/sell/offers/:id/toggle', 'seller', c => {
    const o = own(c);
    if (!o) return c.missing();
    if (!['active', 'paused'].includes(o.status)) fail('Staff haven\'t accepted this product, so it can\'t be shown.');
    run('UPDATE offers SET status=? WHERE id=?', o.status === 'paused' ? 'active' : 'paused', o.id); c.back('/sell/offers');
  });
  app.post('/sell/offers/:id/delete', 'seller', c => { const o = own(c); if (!o) return c.missing(); run(`UPDATE offers SET status='deleted' WHERE id=?`, o.id); c.flash('success', 'Product deleted.'); c.redirect('/sell/offers'); });
};
