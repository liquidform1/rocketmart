// Buyer pages: cart, saved things, seller directory, price guide, and questions about products.
import { all, get, run, val, insert, setting } from '../lib/db.js';
import { html, money, num, plural, ago, text, cents, int, fail, limit, HOUR, DAY, messageWait } from '../lib/util.js';
import { LIVE, ONLINE, KINDS, offerById, findOffers, sellerStats, isOnline, hasPrice } from '../lib/catalog.js';
import { notify, RECEIVE_HOURS } from '../lib/market.js';
import { feeFor, sellerLevel } from '../lib/deals.js';
import { cartOf, checkout, CART_MAX } from '../lib/shop.js';
import { checkWords } from '../lib/moderation.js';
import { offerImage, offerCards, priceText, gameIcon, kindIcon, pager, options, checked, rating, seller, delivery, online, review, act } from '../lib/layout.js';
import { tabs } from './account.js';

const userNamed = c => get('SELECT * FROM users WHERE username=? AND banned=0', c.p.name) || fail('That person doesn\'t have a page here.');
const shown = c => { const o = offerById(parseInt(c.p.id) || 0); return o && ['active', 'paused'].includes(o.status) ? o : fail('That product isn\'t here any more.'); };
export const savedTabs = c => html`${tabs(c)}<nav class="tabs" aria-label="Saved">${[['/saved', 'Products'], ['/saved/following', 'Sellers you follow'], ['/saved/searches', 'Searches'], ['/saved/recent', 'Recently viewed'], ['/saved/compare', 'Compare']].map(([href, label]) => html`<a href="${href}" class="${c.path === href ? 'active' : ''}">${label}</a>`)}</nav>`;

export default app => {
  // ---- Cart ----
  app.get('/cart', 'user', c => {
    const code = (c.q.code || '').trim().slice(0, 30), cart = cartOf(c.user, code);
    c.page('Cart', html`<h1>Cart</h1>${cart.items.length ? html`<div class="product"><div>
${cart.items.map(i => html`<div class="bid"><div><div class="offer-cell">${offerImage(i.o)}<span><a class="plain-link" href="/offer/${i.offer_id}">${i.o.title}</a><small class="line muted">${i.o.game} · ${i.o.category} · ${i.o.username} · ${online(i.o.last_seen)}</small></span></div>
<form method="post" action="/cart/${i.offer_id}" class="after-form">${c.csrf}<label>Quantity<input type="number" name="qty" min="${i.o.min_qty}" max="${Math.max(i.o.stock, i.o.min_qty)}" value="${i.qty}" required></label>${i.o.instant ? '' : html`<label>Note for the seller<input name="note" maxlength="500" value="${i.note}" placeholder="In-game name, server"></label>`}<button class="btn plain small">Update</button></form></div>
<div class="bid-price">${i.q ? html`<strong class="price">${money(i.q.subtotal)}</strong><small class="line muted">${money(i.o.price)} per ${i.o.unit}</small>${i.q.discount ? html`<small class="line pos">${money(i.q.discount)} off</small>` : ''}` : html`<span class="neg">${i.problem}</span>`}${act(c, `/cart/${i.offer_id}/remove`, 'Remove', { cls: 'link-btn danger' })}</div></div>`)}
</div><aside><div class="calc"><h2>Summary</h2>
<form action="/cart"><label>Discount code<input name="code" maxlength="30" value="${code}" autocomplete="off"></label><button class="btn plain small">Apply</button></form>
${code ? html`<p class="after-form ${cart.applied ? 'pos' : 'neg'}">${cart.applied ? `${code.toUpperCase()}: ${cart.coupon.pct}% off ${cart.coupon.seller_id ? 'this seller\'s products' : 'the service fee'}` : 'This code doesn\'t work for anything in your cart.'}</p>` : ''}
<div class="sum after-form"><span>${plural(cart.ready.length, 'product')}</span><span>${money(cart.subtotal)}</span></div><div class="sum muted"><span>Service fee (${feeFor(c.user.id, cart.applied && !cart.coupon.seller_id ? cart.coupon.pct : 0)}%)</span><span>${money(cart.fee)}</span></div><div class="total"><span>Total</span><strong>${money(cart.total)}</strong></div>
<p class="muted">Your balance is ${money(c.user.balance)}. <a href="/wallet">Add funds</a></p>
${cart.ready.length ? html`<form method="post" action="/cart/checkout">${c.csrf}<input type="hidden" name="expected" value="${cart.total}"><input type="hidden" name="code" value="${cart.applied ? code : ''}"><button class="btn full">Buy ${cart.ready.length === 1 ? 'now' : 'all ' + cart.ready.length}</button></form>` : html`<p class="neg">Nothing here can be bought right now.</p>`}
${cart.ready.length && cart.ready.length < cart.items.length ? html`<p class="muted after-form">The products that can't be bought now stay in your cart.</p>` : ''}</div>
<div class="cover"><img src="/assets/icons/guarantee.webp" alt="" width="40" height="40"><p><b>Money back guarantee.</b> Each product becomes its own order, and we hold the money for each until you click Received.</p></div></aside></div>`
  : html`<p class="muted">Your cart is empty. <a href="/games">Browse the marketplace</a></p>`}`, { active: 'cart' });
  });
  app.post('/offer/:id/cart', 'user', c => {
    const o = shown(c);
    if (o.seller_id === c.user.id) fail('That\'s your own product.');
    if (o.supplier) fail('Buy this one on its own page, with your server\'s invite link.');
    if (val('SELECT COUNT(*) FROM cart WHERE user_id=? AND offer_id<>?', c.user.id, o.id) >= CART_MAX) fail(`A cart holds at most ${CART_MAX} products.`);
    run('INSERT INTO cart(user_id,offer_id,qty,note,at) VALUES(?,?,?,?,?) ON CONFLICT(user_id,offer_id) DO UPDATE SET qty=excluded.qty, note=excluded.note', c.user.id, o.id, int(c.b.qty, 'Quantity', 1, 1e6), text(c.b.note, 'The note', 0, 500), Date.now());
    c.flash('success', 'Added to your cart.'); c.redirect('/cart');
  });
  app.post('/cart/checkout', 'user', c => {
    limit('buy' + c.user.id, 20, 10 * 60e3);
    const orders = checkout(c.user, text(c.b.code, 'The code', 0, 30), int(c.b.expected, 'The total', 1, 999999999));
    c.flash('success', orders.length === 1 ? 'Paid. Your order is below.' : `Paid. You placed ${orders.length} orders.`);
    c.redirect(orders.length === 1 ? '/order/' + orders[0].code : '/orders');
  });
  app.post('/cart/:id', 'user', c => {
    run('UPDATE cart SET qty=?, note=? WHERE user_id=? AND offer_id=?', int(c.b.qty, 'Quantity', 1, 1e6), text(c.b.note, 'The note', 0, 500), c.user.id, parseInt(c.p.id) || 0);
    c.back('/cart');
  });
  app.post('/cart/:id/remove', 'user', c => { run('DELETE FROM cart WHERE user_id=? AND offer_id=?', c.user.id, parseInt(c.p.id) || 0); c.back('/cart'); });

  // ---- Saved things ----
  app.get('/saved', 'user', c => {
    const r = findOffers({ savedBy: c.user.id, page: parseInt(c.q.page) || 1, sort: 'new' }), hidden = val('SELECT COUNT(*) FROM saved WHERE user_id=?', c.user.id) - r.total;
    c.page('Saved', html`${savedTabs(c)}<h1>Saved products</h1><p class="muted">We tell you when one gets cheaper or comes back in stock.</p><div id="results">${r.rows.length ? html`${offerCards(r.rows)}${pager(c, r)}` : html`<p>Nothing to show. <a href="/games">Browse the marketplace</a></p>`}${hidden > 0 ? html`<p class="muted">${plural(hidden, 'saved product')} not shown, because nobody can buy ${hidden === 1 ? 'it' : 'them'} right now.</p>` : ''}</div>`, { active: 'account' });
  });
  app.get('/saved/following', 'user', c => {
    const rows = all(`SELECT u.*, f.at AS since, (SELECT COUNT(*) FROM offers o WHERE o.seller_id=u.id AND ${LIVE}) AS live FROM follows f JOIN users u ON u.id=f.seller_id WHERE f.user_id=? AND u.banned=0 ORDER BY u.last_seen DESC`, c.user.id);
    c.page('Sellers you follow', html`${savedTabs(c)}<h1>Sellers you follow</h1>${rows.length ? html`<table class="stack"><thead><tr><th>Seller</th><th>Last online</th><th class="r">Products</th><th></th></tr></thead><tbody>${rows.map(u => html`<tr><td class="main"><img class="face" src="/icons/user/${u.username}.svg" alt="">${seller(u)}</td><td data-label="Last online">${online(u.last_seen)}</td><td class="r" data-label="Products">${num(u.live)}</td><td class="actions">${act(c, `/u/${u.username}/follow`, 'Stop following')}</td></tr>`)}</tbody></table>` : html`<p class="muted">Nobody yet. Press Follow on a seller's page and we'll tell you about their new products. <a href="/sellers">Find sellers</a></p>`}`, { active: 'account' });
  });
  app.get('/saved/searches', 'user', c => {
    const rows = all('SELECT s.*, g.name AS game, g.slug FROM searches s LEFT JOIN games g ON g.id=s.game_id WHERE s.user_id=? ORDER BY s.id DESC', c.user.id);
    const link = s => (s.slug ? `/g/${s.slug}${s.kind ? '/' + s.kind : ''}` : '/search') + '?' + new URLSearchParams({ ...(s.q && { q: s.q }), ...(s.max && { max: (s.max / 100).toFixed(2) }), ...(!s.slug && s.kind && { kind: s.kind }) });
    c.page('Saved searches', html`${savedTabs(c)}<h1>Saved searches</h1><p class="muted">Search for something and press "Tell me about new ones". We'll write to you when a seller lists a match.</p>${rows.length ? html`<table class="stack"><thead><tr><th>Search</th><th>Category</th><th class="r">Up to</th><th>Saved</th><th></th></tr></thead><tbody>${rows.map(s => html`<tr><td class="main">${s.slug ? gameIcon(s.slug) : ''}<a href="${link(s)}">${[s.q && `"${s.q}"`, s.game].filter(Boolean).join(' in ') || 'Everything'}</a></td><td data-label="Category">${KINDS[s.kind]?.name || 'Any'}</td><td class="r" data-label="Up to">${s.max ? money(s.max) : 'Any price'}</td><td data-label="Saved">${ago(s.created_at)}</td><td class="actions">${act(c, `/saved/searches/${s.id}/remove`, 'Remove', { cls: 'link-btn danger' })}</td></tr>`)}</tbody></table>` : html`<p>No saved searches yet. <a href="/search">Search products</a></p>`}`, { active: 'account' });
  });
  app.post('/saved/searches', 'user', c => {
    const q = text(c.b.q, 'The search', 0, 80), kind = KINDS[c.b.kind] ? c.b.kind : '', game_id = c.b.game ? get('SELECT id FROM games WHERE id=? AND enabled=1', parseInt(c.b.game) || 0)?.id || fail('That game doesn\'t exist.') : null;
    const max = c.b.max ? cents(c.b.max, 'highest price') : 0;
    if (!q && !kind && !game_id) fail('Search for something, or choose a game or category first.');
    if (val('SELECT COUNT(*) FROM searches WHERE user_id=?', c.user.id) >= 25) fail('You can save 25 searches. Remove one first.');
    if (!get('SELECT 1 FROM searches WHERE user_id=? AND q=? AND kind=? AND game_id IS ? AND max=?', c.user.id, q, kind, game_id, max)) insert('searches', { user_id: c.user.id, q, game_id, kind, max, created_at: Date.now() });
    c.flash('success', 'Saved. We\'ll tell you when a seller lists a match.'); c.redirect('/saved/searches');
  });
  app.post('/saved/searches/:id/remove', 'user', c => { run('DELETE FROM searches WHERE id=? AND user_id=?', parseInt(c.p.id) || 0, c.user.id); c.back('/saved/searches'); });

  /** Products from a list table, whatever state they're in. */
  const listed = (table, userId, max) => all(`SELECT offer_id FROM ${table} WHERE user_id=? ORDER BY at DESC LIMIT ?`, userId, max).map(r => offerById(r.offer_id)).filter(o => o && ['active', 'paused'].includes(o.status));
  app.get('/saved/recent', 'user', c => {
    const rows = listed('recent', c.user.id, 30);
    c.page('Recently viewed', html`${savedTabs(c)}<div class="row-between"><h1>Recently viewed</h1>${rows.length ? act(c, '/saved/recent/clear', 'Clear the list', { cls: 'btn plain' }) : ''}</div>${rows.length ? offerCards(rows) : html`<p class="muted">Products you look at show up here. Only you can see this list.</p>`}`, { active: 'account' });
  });
  app.post('/saved/recent/clear', 'user', c => { run('DELETE FROM recent WHERE user_id=?', c.user.id); c.back('/saved/recent'); });

  app.get('/saved/compare', 'user', c => {
    const rows = listed('compares', c.user.id, 4);
    const line = (label, f) => html`<tr><td class="muted">${label}</td>${rows.map(o => html`<td>${f(o)}</td>`)}</tr>`;
    c.page('Compare', html`${savedTabs(c)}<h1>Compare products</h1>${rows.length ? html`<div class="table-wrap"><table><thead><tr><th></th>${rows.map(o => html`<th>${o.game}</th>`)}</tr></thead><tbody>
${line('Product', o => html`<a href="/offer/${o.id}">${o.title}</a>`)}${line('Price', o => html`<b>${priceText(o)}</b>${hasPrice(o) ? ` per ${o.unit}` : ''}`)}${line('Category', o => o.category + (o.platform ? ' · ' + o.platform : ''))}${line('Delivery', delivery)}${line('In stock', o => o.live ? num(o.stock) : html`<span class="neg">${o.shown ? 'Sold out' : 'Not available'}</span>`)}
${line('Smallest order', o => num(o.min_qty))}${line('Bulk price', o => o.bulk_qty ? `${o.bulk_pct}% off from ${num(o.bulk_qty)}` : 'None')}${line('Seller', o => seller(o))}${line('Rating', o => `${rating(o)} (${num(o.reviews)})`)}${line('Sales', o => num(o.sales))}${line('Right now', o => online(o.last_seen))}${line('', o => act(c, `/offer/${o.id}/compare`, 'Remove', { cls: 'link-btn danger' }))}</tbody></table></div>` : html`<p class="muted">Press "Compare" on up to four products to see them side by side.</p>`}`, { active: 'account' });
  });
  app.post('/offer/:id/compare', 'user', c => {
    const id = parseInt(c.p.id) || 0;
    if (run('DELETE FROM compares WHERE user_id=? AND offer_id=?', c.user.id, id).changes) return c.back('/saved/compare');
    shown(c);
    if (val('SELECT COUNT(*) FROM compares WHERE user_id=?', c.user.id) >= 4) fail('You can compare four products at once. Remove one first.');
    insert('compares', { user_id: c.user.id, offer_id: id, at: Date.now() }); c.redirect('/saved/compare');
  });

  // ---- Other people ----
  app.post('/u/:name/follow', 'user', c => {
    const u = userNamed(c);
    if (!run('DELETE FROM follows WHERE user_id=? AND seller_id=?', c.user.id, u.id).changes) {
      if (u.id === c.user.id) fail('You can\'t follow yourself.');
      if (u.seller !== 'approved') fail('You can only follow sellers.');
      insert('follows', { user_id: c.user.id, seller_id: u.id, at: Date.now() }); c.flash('success', `We'll tell you when ${u.username} lists something new.`);
    }
    c.back('/u/' + u.username);
  });
  app.post('/u/:name/block', 'user', c => {
    const u = userNamed(c);
    if (u.id === c.user.id) fail('You can\'t block yourself.');
    if (run('DELETE FROM blocks WHERE user_id=? AND other_id=?', c.user.id, u.id).changes) c.flash('success', `${u.username} isn't blocked any more.`);
    else { insert('blocks', { user_id: c.user.id, other_id: u.id, at: Date.now() }); run('DELETE FROM follows WHERE user_id=? AND seller_id=?', c.user.id, u.id); c.flash('success', `${u.username} is blocked. You can't message each other, and they can't buy from you. Open orders stay as they are.`); }
    c.back('/u/' + u.username);
  });
  app.post('/u/:name/report', 'user', c => {
    const u = userNamed(c);
    if (u.id === c.user.id) fail('You can\'t report yourself.');
    limit('report' + c.user.id, 5, 24 * HOUR);
    insert('user_reports', { user_id: c.user.id, about_id: u.id, reason: text(c.b.reason, 'The report', 10, 500), created_at: Date.now() });
    c.flash('success', 'Thanks. Staff will look at it.'); c.back('/u/' + u.username);
  });
  app.get('/u/:name/reviews', c => {
    const u = get(`SELECT * FROM users WHERE username=? AND banned=0 AND seller='approved'`, c.p.name);
    if (!u) return c.missing('That seller doesn\'t have a page here.');
    const s = sellerStats(u.id), want = c.q.show === 'good' ? 1 : c.q.show === 'bad' ? 0 : -1, size = 30, total = val('SELECT COUNT(*) FROM reviews WHERE seller_id=?1 AND (?2=-1 OR good=?2)', u.id, want), page = Math.min(1e6, Math.max(1, parseInt(c.q.page) || 1));
    const rows = all('SELECT r.*, b.username, x.title FROM reviews r JOIN users b ON b.id=r.buyer_id JOIN orders x ON x.id=r.order_id WHERE r.seller_id=?1 AND (?2=-1 OR r.good=?2) ORDER BY r.id DESC LIMIT ?3 OFFSET ?4', u.id, want, size, (page - 1) * size);
    c.page(`Reviews of ${u.username}`, html`<p class="crumb"><a href="/u/${u.username}">${u.username}</a></p><h1>Reviews of ${u.username}</h1>
<nav class="tabs" aria-label="Reviews">${[['', 'All', s.reviews], ['good', 'Positive', s.good], ['bad', 'Negative', s.reviews - s.good]].map(([k, label, n]) => html`<a href="${c.path}${k ? '?show=' + k : ''}" class="${k === (c.q.show || '') ? 'active' : ''}">${label} (${num(n)})</a>`)}</nav>
<div id="results">${rows.length ? html`<ul class="reviews">${rows.map(review)}</ul>${pager(c, { page, pages: Math.max(1, Math.ceil(total / size)) })}` : html`<p class="muted">No reviews here yet.</p>`}</div>`, { active: 'browse' });
  });

  // ---- Sellers and prices ----
  const SORTS = { '': ['Best rated', '(good + 2.0) / (reviews + 3.0) DESC, sales DESC'], sales: ['Most sales', 'sales DESC'], followers: ['Most followers', 'followers DESC'], new: ['Newest', 'u.id DESC'] };
  app.get('/sellers', c => {
    const size = 30, page = Math.min(1e6, Math.max(1, parseInt(c.q.page) || 1)), sort = SORTS[c.q.sort] ? c.q.sort : '', q = (c.q.q || '').trim().slice(0, 20);
    const where = `u.seller='approved' AND u.banned=0 AND u.username LIKE ? ESCAPE '\\' AND u.last_seen>?`, args = ['%' + q.replace(/[\\%_]/g, '\\$&') + '%', c.q.online ? Date.now() - ONLINE : -1];
    const total = val(`SELECT COUNT(*) FROM users u WHERE ${where}`, ...args);
    const rows = all(`SELECT u.id, u.username, u.verified, u.last_seen, u.headline, (SELECT COUNT(*) FROM orders WHERE seller_id=u.id AND status='completed') AS sales, (SELECT COUNT(*) FROM reviews WHERE seller_id=u.id) AS reviews, (SELECT COALESCE(SUM(good),0) FROM reviews WHERE seller_id=u.id) AS good,
      (SELECT COUNT(*) FROM follows WHERE seller_id=u.id) AS followers, (SELECT COUNT(*) FROM offers o WHERE o.seller_id=u.id AND ${LIVE}) AS live FROM users u WHERE ${where} ORDER BY ${SORTS[sort][1]}, u.id LIMIT ? OFFSET ?`, ...args, size, (page - 1) * size);
    c.page('Sellers', html`<h1>Sellers</h1><form class="filters" action="/sellers" data-auto><input type="search" name="q" placeholder="Find a seller" aria-label="Find a seller" maxlength="20" value="${q}"><select name="sort" aria-label="Sort by">${options(Object.entries(SORTS).map(([k, v]) => [k, v[0]]), sort)}</select><label class="check"><input type="checkbox" name="online" value="1"${checked(c.q.online)}> Online now</label><button class="btn plain">Apply</button></form>
<div id="results">${rows.length ? html`<table class="stack"><thead><tr><th>Seller</th><th>Level</th><th>Rating</th><th class="r">Sales</th><th class="r">Products</th><th class="r">Followers</th><th>Last online</th></tr></thead><tbody>${rows.map(u => html`<tr><td class="main"><img class="face" src="/icons/user/${u.username}.svg" alt="">${seller(u)}${u.headline ? html`<small class="line muted">${u.headline}</small>` : ''}</td><td data-label="Level">${sellerLevel(u)}</td><td data-label="Rating">${rating(u)}</td><td class="r" data-label="Sales">${num(u.sales)}</td><td class="r" data-label="Products">${num(u.live)}</td><td class="r" data-label="Followers">${num(u.followers)}</td><td data-label="Last online">${online(u.last_seen)}</td></tr>`)}</tbody></table>${pager(c, { page, pages: Math.max(1, Math.ceil(total / size)) })}` : html`<p>No sellers here yet. <a href="/sell">Become one</a></p>`}</div>`, { active: 'browse' });
  });

  app.get('/prices', c => {
    const game = parseInt(c.q.game) || 0, since = Date.now() - 90 * DAY, map = new Map(), key = r => [r.game_id, r.kind, r.unit.toLowerCase()].join('|');
    for (const r of all(`SELECT o.game_id, o.kind, MIN(o.unit) AS unit, MIN(o.price) AS low, COUNT(*) AS live FROM offers o JOIN users u ON u.id=o.seller_id WHERE ${LIVE} AND (?1=0 OR o.game_id=?1) GROUP BY o.game_id, o.kind, LOWER(o.unit)`, game)) map.set(key(r), r);
    for (const r of all(`SELECT game_id, kind, MIN(unit) AS unit, SUM(subtotal)*1.0/SUM(qty) AS average, COUNT(*) AS sold FROM orders WHERE status='completed' AND offer_id IS NOT NULL AND created_at>?2 AND (?1=0 OR game_id=?1) GROUP BY game_id, kind, LOWER(unit)`, game, since)) map.set(key(r), { ...r, ...map.get(key(r)), average: r.average, sold: r.sold });
    const list = all('SELECT id, name, slug FROM games WHERE enabled=1 ORDER BY sort, name'), labels = new Map(all('SELECT * FROM game_kinds').map(k => [k.game_id + k.kind, k.label]));
    const rows = [...map.values()].map(r => ({ ...r, g: list.find(g => g.id === r.game_id) })).filter(r => r.g).sort((a, b) => list.indexOf(a.g) - list.indexOf(b.g) || a.kind.localeCompare(b.kind) || a.unit.localeCompare(b.unit));
    c.page('Price guide', html`<h1>Price guide</h1><p class="text muted">What things cost now and what buyers really paid in the last 90 days. Use it to spot a fair price.</p>
<form class="filters" action="/prices" data-auto><select name="game" aria-label="Game">${options([['', 'Every game'], ...list.map(g => [g.id, g.name, '/icons/game/' + g.slug])], game || '')}</select><noscript><button class="btn plain">Show</button></noscript></form>
${rows.length ? html`<table class="stack"><thead><tr><th>Game</th><th>Category</th><th>Price is per</th><th class="r">Cheapest now</th><th class="r">Usually sold for</th><th class="r">Sold</th></tr></thead><tbody>${rows.map(r => html`<tr><td class="main">${gameIcon(r.g.slug)}<a href="/g/${r.g.slug}/${r.kind}?sort=low">${r.g.name}</a></td><td data-label="Category">${labels.get(r.game_id + r.kind) || KINDS[r.kind]?.name}</td><td data-label="Price is per">${r.unit}</td><td class="r" data-label="Cheapest now">${r.low ? money(r.low) : '–'}</td><td class="r" data-label="Usually sold for">${r.sold ? money(Math.round(r.average)) : '–'}</td><td class="r" data-label="Sold">${num(r.sold)}</td></tr>`)}</tbody></table>` : html`<p>No prices yet. They show up as soon as sellers list products.</p>`}`, { active: 'browse' });
  });

  // ---- Public questions on a product ----
  app.post('/offer/:id/question', 'user', c => {
    const o = shown(c);
    if (o.seller_id === c.user.id) fail('That\'s your own product.');
    const body = checkWords(text(c.b.text, 'The question', 8, 300), 'The question');
    if (get('SELECT 1 FROM questions WHERE offer_id=? AND user_id=? AND answered_at IS NULL', o.id, c.user.id)) fail('You already asked something here. Wait for the answer first.');
    limit('question' + c.user.id, 15, 24 * HOUR);
    messageWait(c.user.id);
    insert('questions', { offer_id: o.id, user_id: c.user.id, text: body, created_at: Date.now() });
    notify(o.seller_id, `${c.user.username} asked about "${o.title}"`, '/sell/questions', 'question');
    c.flash('success', 'Asked. Everyone can see it once the seller answers.'); c.back('/offer/' + o.id);
  });
};
