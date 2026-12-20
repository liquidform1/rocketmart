import { all, get, run, val, insert, setting } from '../lib/db.js';
import config from '../config.js';
import { html, raw, money, num, plural, ago, day, dayKey, hoursText, text, cents, int, fail, limit, left, HOUR } from '../lib/util.js';
import { feeFor, sellerLevel } from '../lib/deals.js';
import { ARTICLES } from '../lib/help.js';
import { KINDS, isOnline, readCategory, editionsOf, hasEditions, games, gameBySlug, kindsOf, findOffers, offerById, sellerStats } from '../lib/catalog.js';
import { placeOrder, quoteFor, acceptBid, conversationWith, notify, inDispute, blocked, DELIVER_HOURS, RECEIVE_HOURS } from '../lib/market.js';
import { kindIcon, gameIcon, offerImage, offerCards, pager, options, checked, rating, sellerLine, delivery, online, review, act, address, gamePicker } from '../lib/layout.js';

/** What Google reads to show a product with its price in search results (https://schema.org/Product). */
const productData = o => raw(`<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'Product', name: o.title, description: o.description.slice(0, 500), category: `${o.game} ${o.category}`,
  image: config.siteUrl + (o.image ? '/uploads/' + o.image : '/icons/game/' + o.slug),
  offers: { '@type': 'Offer', url: `${config.siteUrl}/offer/${o.id}`, priceCurrency: 'USD', price: (o.price / 100).toFixed(2), availability: `https://schema.org/${o.stock > 0 ? 'InStock' : 'OutOfStock'}`, seller: { '@type': 'Person', name: o.username } },
}).replace(/</g, '\\u003c')}</script>`);

const FAQ = [
  ['Why can\'t I buy this right now?', () => 'You can only buy while the seller is online. Use the "Seller online" filter to find someone who can sell to you now.'],
  ['What if my order never arrives?', () => `The seller has ${DELIVER_HOURS} hours to mark it as delivered. If they don't, you get everything back automatically.`],
  ['What if it\'s not what I paid for?', () => 'Don\'t click Received. Open a dispute on the order page and tell our support team what happened. They also hear the seller, and then decide about the refund.'],
  ['When does the seller get my money?', () => 'When you click Received. Until then we hold it, so only click it once you\'ve checked everything.'],
  ['I\'m a seller. What if the buyer never clicks Received?', () => `${RECEIVE_HOURS} hours after you deliver, you can open a dispute. Support checks what happened and can pay you.`],
  ['Does a refund include the fee?', () => 'Yes. A full refund returns the whole amount you paid, including the service fee.'],
  ['Can I talk to the seller first?', () => 'Yes. Press "Ask the seller" on any product. During a dispute, you both only talk to support. Keep the conversation and the payment on this site, because the guarantee only covers orders placed here.'],
];
const faq = list => html`<div class="faq">${list.map(([q, a]) => html`<details><summary>${q}</summary><p>${a()}</p></details>`)}</div>`;

const gameGrid = list => html`<div class="tiles">${list.map(g => html`<a class="tile" href="/g/${g.slug}">${gameIcon(g.slug, 'tile-icon')}<span>${g.name}${g.live ? html`<small class="line muted">${plural(g.live, 'product')}</small>` : ''}</span></a>`)}</div>`;

const SORT = [['', 'Best sellers first'], ['low', 'Lowest price'], ['high', 'Highest price'], ['sales', 'Most sales'], ['new', 'Newest']];
function filtersFrom(c) {
  const price = v => { const n = Math.round(Number(v) * 100); return n > 0 && n < 1e9 ? n : 0; };
  return { q: (c.q.q || '').slice(0, 80), min: price(c.q.min), max: price(c.q.max), instant: c.q.instant, online: c.q.online, platform: c.q.platform, sort: c.q.sort, page: Math.min(1e6, parseInt(c.q.page) || 1) };
}
function filterForm(c, platforms = [], any = 'Any platform') {
  return html`<form class="filters" action="${c.path}" data-auto>
    <input type="search" name="q" placeholder="Search these products" aria-label="Search these products" maxlength="80" value="${c.q.q || ''}">
    ${platforms.length ? html`<select name="platform" aria-label="${any}">${options([['', any], ...platforms.map(p => [p, p])], c.q.platform)}</select>` : ''}
    <input class="short" name="min" inputmode="decimal" placeholder="Min $" aria-label="Lowest price" value="${c.q.min || ''}"><input class="short" name="max" inputmode="decimal" placeholder="Max $" aria-label="Highest price" value="${c.q.max || ''}">
    <select name="sort" aria-label="Sort by">${options(SORT, c.q.sort)}</select>
    <label class="check"><input type="checkbox" name="instant" value="1"${checked(c.q.instant)}> Instant delivery</label>
    <label class="check"><input type="checkbox" name="online" value="1"${checked(c.q.online)}> Seller online</label>
    <button class="btn plain">Apply</button></form>`;
}
/** Save what is being searched for, so we can tell the person about new products that fit. */
const keepSearch = (c, f) => act(c, '/saved/searches', 'Tell me about new ones', { fields: { q: (c.q.q || '').slice(0, 80), game: f.game || '', kind: f.kind || '', max: /^\d+(\.\d{1,2})?$/.test(c.q.max || '') && +c.q.max ? c.q.max : '' } });
const results = (c, r, opts) => html`<div id="results"><div class="row-between"><span class="muted" role="status">${plural(r.total, 'product')}</span>${opts.q || opts.kind || opts.gameId ? keepSearch(c, { game: opts.gameId, kind: opts.kind }) : ''}</div>
  ${r.rows.length ? html`${offerCards(r.rows, opts)}${pager(c, r)}` : Object.keys(c.q).some(k => k !== 'kind') ? html`<p>Nothing matches. <a href="${c.path}">Clear the filters</a> or <a href="/requests/new">post a request</a> and let sellers come to you.</p>` : html`<p>Nothing for sale here yet. <a href="/sell/offers/new">List a product</a> or <a href="/requests/new">post a request</a>.</p>`}</div>`;

/** Products with a button that buys them straight away, at the seller's price. */
const buyNowTable = (c, rows) => html`<table class="stack offers"><thead><tr><th>Product</th><th>Seller</th><th>Delivery</th><th class="r">Price</th><th></th></tr></thead><tbody>${rows.map(o => { const q = quoteFor(c.user?.id, o, o.min_qty); return html`<tr><td class="main"><div class="offer-cell">${offerImage(o)}<span><a class="plain-link" href="/offer/${o.id}">${o.title}</a><small class="line muted">${o.game} · ${o.category}${o.platform ? ' · ' + o.platform : ''}</small></span></div></td><td data-label="Seller"><span>${sellerLine(o)}</span></td><td data-label="Delivery">${delivery(o)}</td><td class="r" data-label="Price"><span><b>${money(q.subtotal)}</b><small class="line muted">${o.min_qty > 1 ? num(o.min_qty) + ' × ' : ''}${o.unit}</small></span></td><td class="actions">${o.seller_id === c.user?.id ? html`<span class="muted">Your product</span>` : act(c, `/offer/${o.id}/buy`, 'Buy now', { cls: 'btn small', fields: { qty: o.min_qty, expected: q.total }, ask: c.user ? `Buy "${o.title}" from ${o.username} for ${money(q.total)}, including the service fee?` : '' })}</td></tr>`; })}</tbody></table>`;

export default app => {
  app.get('/', c => {
    const list = games(), top = findOffers({ size: 6 }).rows, forSale = findOffers({ size: 60, sort: 'new' }), news = get('SELECT * FROM news WHERE pinned=1 ORDER BY id DESC LIMIT 1');
    c.page('Buy and sell game goods', html`${news ? html`<p class="flash"><a href="/news/${news.id}">${news.title}</a></p>` : ''}
<section class="intro hero"><div>
  <h1>Buy and sell game goods</h1>
  <p>The seller gets paid after you click Received. If they don't deliver, you get your money back.</p>
  <form class="hero-search" action="/search" role="search"><input type="search" name="q" placeholder="What are you looking for?" aria-label="What are you looking for?" maxlength="80" autocomplete="off" data-suggest><button class="btn">Search</button></form>
</div></section>
<section class="part rail"><div><h2>Products for sale</h2><span class="rail-nav">${forSale.rows.length > 1 ? html`<button type="button" class="rail-btn" data-rail="-1" aria-label="Scroll back">‹</button><button type="button" class="rail-btn" data-rail="1" aria-label="Scroll on">›</button>` : ''}<a href="/buy">See all${forSale.total > forSale.rows.length ? ` ${forSale.total}` : ''}</a></span></div>${forSale.rows.length ? offerCards(forSale.rows) : html`<p class="rail-empty muted">Nothing for sale yet. <a href="/sell">Be the first to sell something.</a></p>`}</section>
<section class="part"><div><h2>Games</h2><a href="/games">All games</a></div>${gameGrid(list)}</section>
<section class="part"><h2>Categories</h2><div class="tiles kinds">${Object.entries(KINDS).map(([k, x]) => html`<a class="tile" href="/search?kind=${k}"><img class="tile-icon" src="/assets/icons/${k}.webp" alt=""><span>${x.name}</span></a>`)}</div></section>
${top.length ? html`<section class="block"><div class="row-between"><h2>From top sellers</h2><a href="/search">See all products</a></div>${offerCards(top)}</section>` : ''}
<div class="two"><section><h2>Money back guarantee</h2><ol class="steps">
  <li>You pay, and we hold the money.</li><li>The seller delivers within ${DELIVER_HOURS} hours, or you get everything back automatically.</li>
  <li>You check it and click Received. Only then is the seller paid.</li><li>Something wrong? Don't click Received. Open a dispute and support steps in.</li></ol><p class="more"><a href="/guarantee">How you're covered</a></p></section>
<section><h2>Questions</h2>${faq(FAQ.slice(0, 5))}<p class="more"><a href="/help">All questions</a></p></section></div>`, { active: 'home' });
  });

  app.get('/games', c => c.page('All games', html`<h1>All games</h1>${gameGrid(games())}`, { active: 'browse' }));

  const gamePage = c => {
    const g = gameBySlug(c.p.slug);
    if (!g) return c.missing();
    const kinds = kindsOf(g.id), kind = c.p.kind;
    if (kind && !kinds.some(k => k.kind === kind)) return c.missing();
    // Games with editions only get that filter in the category where sellers choose one.
    const byEdition = hasEditions(g.slug), platforms = byEdition ? editionsOf(g.slug, kind) : g.platforms.split(',').filter(Boolean);
    const f = filtersFrom(c), r = findOffers({ ...f, platform: platforms.includes(f.platform) ? f.platform : '', game: g.id, kind });
    c.page(`${g.name}${kind ? ' ' + kinds.find(k => k.kind === kind).label : ''}`, html`
<p class="crumb"><a href="/games">All games</a></p>
<div class="game-head">${gameIcon(g.slug, 'game-icon')}<h1>${g.name}</h1></div>
<nav class="tabs" aria-label="Categories"><a href="/g/${g.slug}" class="${kind ? '' : 'active'}">Everything</a>${kinds.map(k => html`<a href="/g/${g.slug}/${k.kind}" class="${k.kind === kind ? 'active' : ''}">${kindIcon(k.kind)}${k.label}</a>`)}</nav>
${filterForm(c, platforms, byEdition ? platforms.join(' or ') : undefined)}${results(c, r, { game: false, gameId: g.id, kind })}`, { active: 'browse' });
  };
  app.get('/g/:slug', gamePage);
  app.get('/g/:slug/:kind', gamePage);

  // Direct purchases: everything that can be bought this minute, at the price the seller set.
  app.get('/buy', c => {
    const list = games(), f = filtersFrom(c), kind = KINDS[c.q.kind] ? c.q.kind : '', game = list.find(g => g.slug === c.q.game);
    const r = findOffers({ ...f, sort: f.sort || 'low', kind, game: game?.id, online: 1 });
    const tab = (k, label) => html`<a href="${address(c, { kind: k, page: '' })}" class="${k === kind ? 'active' : ''}">${k ? kindIcon(k) : ''}${label}</a>`;
    c.page('Buy', html`<h1>Buy now</h1><p class="text muted">Every seller here is online and sets their own price. Press Buy now to pay it straight away, or open a product to choose how many you want.</p>
<nav class="tabs" aria-label="Categories">${tab('', 'Everything')}${Object.entries(KINDS).map(([k, x]) => tab(k, x.name))}</nav>
<form class="filters" action="/buy" data-auto>${kind ? html`<input type="hidden" name="kind" value="${kind}">` : ''}<input type="search" name="q" placeholder="Search these products" aria-label="Search these products" maxlength="80" value="${c.q.q || ''}"><select name="game" aria-label="Game">${options([['', 'Every game'], ...list.map(g => [g.slug, g.name, '/icons/game/' + g.slug])], game?.slug || '')}</select><input class="short" name="max" inputmode="decimal" placeholder="Max $" aria-label="Highest price" value="${c.q.max || ''}"><select name="sort" aria-label="Sort by">${options([['', 'Lowest price'], ...SORT.filter(s => s[0] && s[0] !== 'low')], c.q.sort)}</select><label class="check"><input type="checkbox" name="instant" value="1"${checked(c.q.instant)}> Instant delivery</label><button class="btn plain">Apply</button></form>
<div id="results">${r.rows.length ? html`<p class="muted" role="status">${plural(r.total, 'product')}. The price doesn't include the ${feeFor(c.user?.id)}% service fee yet.</p>${buyNowTable(c, r.rows)}${pager(c, r)}` : html`<p>${Object.keys(c.q).length ? html`Nothing matches. <a href="/buy">Clear the filters</a>` : 'No seller with products is online right now. Check back soon'}, or <a href="/requests/new">post a request</a> and let sellers come to you.</p>`}</div>`, { active: 'buy' });
  });

  app.get('/search', c => {
    const f = filtersFrom(c), kind = KINDS[c.q.kind] ? c.q.kind : '';
    const r = findOffers({ ...f, kind });
    const tab = (k, label) => html`<a href="${address(c, { kind: k, page: '' })}" class="${k === kind ? 'active' : ''}">${k ? kindIcon(k) : ''}${label}</a>`;
    c.page(f.q ? `Search: ${f.q}` : 'All products', html`<h1>${f.q ? html`Results for “${f.q}”` : kind ? KINDS[kind].name : 'All products'}</h1>
<nav class="tabs" aria-label="Categories">${tab('', 'Everything')}${Object.entries(KINDS).map(([k, x]) => tab(k, x.name))}</nav>
${filterForm(c)}${results(c, r, { q: f.q, kind })}`, { active: 'browse' });
  });

  app.get('/ping', c => c.json({})); // open pages call this so people stay online; looking up the session does the rest
  app.get('/suggest', c => {
    const q = (c.q.q || '').trim().toLowerCase().slice(0, 40);
    if (q.length < 2) return c.json([]);
    c.json([...games().filter(g => g.name.toLowerCase().includes(q)).slice(0, 4).map(g => ({ text: g.name, note: g.live ? plural(g.live, 'product') : '', href: '/g/' + g.slug, icon: `/icons/game/${g.slug}` })),
      ...findOffers({ q, size: 5 }).rows.map(o => ({ text: o.title, note: money(o.price), href: '/offer/' + o.id, icon: `/icons/game/${o.slug}` }))]);
  });

  // Products that staff haven't accepted are only visible to their seller and to staff.
  const visible = c => {
    const o = offerById(parseInt(c.p.id) || 0);
    return o && (['active', 'paused'].includes(o.status) || c.user?.id === o.seller_id || c.user?.role === 'admin') ? o : null;
  };
  app.get('/offer/:id', c => {
    const o = visible(c), mine = o && c.user?.id === o.seller_id;
    if (!o) return c.missing('That product isn\'t here any more.');
    if (!mine) {
      run('UPDATE offers SET views=views+1 WHERE id=?', o.id);
      run('INSERT INTO offer_days(offer_id,day,views) VALUES(?,?,1) ON CONFLICT(offer_id,day) DO UPDATE SET views=views+1', o.id, dayKey());
      if (c.user) run('INSERT INTO recent(user_id,offer_id,at) VALUES(?,?,?) ON CONFLICT(user_id,offer_id) DO UPDATE SET at=excluded.at', c.user.id, o.id, Date.now());
    }
    const questions = all('SELECT q.*, u.username FROM questions q JOIN users u ON u.id=q.user_id WHERE q.offer_id=?1 AND (q.answered_at IS NOT NULL OR q.user_id=?2) ORDER BY q.id DESC LIMIT 20', o.id, c.user?.id || 0);
    const compared = c.user && get('SELECT 1 FROM compares WHERE user_id=? AND offer_id=?', c.user.id, o.id), fee = feeFor(c.user?.id);
    const others = findOffers({ game: o.game_id, kind: o.kind, not: o.id, size: 4, sort: 'low' }).rows, waiting = ['pending', 'rejected', 'removed'].includes(o.status);
    const reviews = all(`SELECT r.*, u.username, x.title FROM reviews r JOIN users u ON u.id=r.buyer_id JOIN orders x ON x.id=r.order_id WHERE r.seller_id=? ORDER BY r.id DESC LIMIT 5`, o.seller_id);
    const saved = c.user && get('SELECT 1 FROM saved WHERE user_id=? AND offer_id=?', c.user.id, o.id);
    const qty = Math.min(Math.max(parseInt(c.q.qty) || o.min_qty, o.min_qty), Math.max(o.stock, o.min_qty));

    c.page(o.title, html`
<p class="crumb"><a href="/g/${o.slug}">${o.game}</a> / <a href="/g/${o.slug}/${o.kind}">${o.category}</a></p>
<div class="product"><div>
  <div class="product-head">${offerImage(o, 'photo')}<div><h1>${o.title}</h1>
    <dl class="terms"><div><dt>Price</dt><dd>${money(o.price)} per ${o.unit}</dd></div><div><dt>Delivery</dt><dd>${delivery(o)}</dd></div>${o.instant && o.fields.includes(',') ? html`<div><dt>You get</dt><dd>${o.fields.split(',').join(', ')}</dd></div>` : ''}
    ${o.platform ? html`<div><dt>${editionsOf(o.slug, o.kind).length ? 'Edition' : 'Platform'}</dt><dd>${o.platform}</dd></div>` : ''}<div><dt>In stock</dt><dd>${num(o.stock)}</dd></div>
    ${o.min_qty > 1 ? html`<div><dt>Smallest order</dt><dd>${num(o.min_qty)}</dd></div>` : ''}
    ${o.bulk_qty ? html`<div><dt>Bulk price</dt><dd>${o.bulk_pct}% off from ${num(o.bulk_qty)}</dd></div>` : ''}<div><dt>Guarantee</dt><dd>Money back if it isn't delivered in ${DELIVER_HOURS} hours</dd></div></dl></div></div>
  <h2>Description</h2><p class="text pre">${o.description}</p>
  <h2>Seller</h2><div class="person"><img src="/icons/user/${o.username}.svg" alt=""><div>${sellerLine(o)}<small class="line">${online(o.last_seen)}</small></div>
    ${mine ? '' : act(c, `/offer/${o.id}/ask`, 'Ask the seller', { cls: 'btn plain small' })}</div>
  <h2>Reviews of ${o.username}</h2>${reviews.length ? html`<ul class="reviews">${reviews.map(review)}</ul><p><a href="/u/${o.username}/reviews">All reviews</a></p>` : html`<p class="muted">No reviews yet.</p>`}
  <h2>Questions</h2>${questions.length ? html`<ul class="reviews">${questions.map(q => html`<li><p class="muted">${q.username} · ${ago(q.created_at)}</p><p>${q.text}</p>${q.answer ? html`<p class="reply"><b>Seller's answer:</b> ${q.answer}</p>` : html`<p class="muted">Waiting for the seller's answer. Only you can see this for now.</p>`}</li>`)}</ul>` : html`<p class="muted">Nobody asked anything yet.</p>`}
  ${mine || waiting ? '' : c.user ? html`<form method="post" action="/offer/${o.id}/question">${c.csrf}<label>Ask something<input name="text" required minlength="8" maxlength="300"><small class="muted">Everyone can read the question and the answer.</small></label><button class="btn plain">Ask in public</button></form>` : html`<p><a href="/login?next=/offer/${o.id}">Sign in to ask something</a></p>`}
</div><aside>
  ${mine ? html`<div class="calc"><h2>Your product</h2><p>${o.status === 'pending' ? 'Staff are checking it. Buyers can\'t see it yet.' : o.status === 'rejected' ? 'It wasn\'t accepted: ' + o.moderation_note : o.live ? 'Buyers can see it.' : 'Buyers can\'t buy it right now.'} It has ${plural(o.views, 'view')}.</p><a class="btn" href="/sell/offers/${o.id}">Edit</a></div>`
    : waiting ? html`<div class="calc"><h2>Not public</h2><p>Only you and the seller can see this. <a href="/admin/offers">Go to the review list</a></p></div>`
    : !o.live ? html`<div class="calc"><h2>Not available</h2><p>${o.away ? `${o.username} is taking a break. Their products come back when they do.` : 'This is sold out or paused.'}</p><a class="btn plain" href="/g/${o.slug}/${o.kind}">See similar products</a></div>`
    : !isOnline(o.last_seen) ? html`<div class="calc"><h2>Seller is offline</h2><p>You can only buy while the seller is online. ${o.username} was last here ${ago(o.last_seen)}.</p><p>Save it for later, ask the seller when they'll be back, or buy from someone who's online.</p><a class="btn" href="/g/${o.slug}/${o.kind}?online=1">See online sellers</a></div>`
    : html`<form class="calc" id="buyForm" method="post" action="/offer/${o.id}/buy" data-price="${o.price}" data-fee="${fee}" data-bulk="${o.bulk_qty}" data-pct="${o.bulk_pct}">${c.csrf}
      <h2>Buy this</h2><input type="hidden" name="expected" value="">
      <label>Quantity<input type="number" name="qty" min="${o.min_qty}" max="${o.stock}" value="${qty}" required></label>
      ${o.instant ? '' : html`<label>Note for the seller<textarea name="note" rows="3" maxlength="500" placeholder="In-game name, server, good times to meet"></textarea><small class="muted">Never share your password unless the service needs it.</small></label>`}
      <div class="sum"><span>Price</span><span data-sum="subtotal">–</span></div><div class="sum muted"><span>Service fee (${fee}%)</span><span data-sum="fee">–</span></div>
      <div class="total"><span>Total</span><strong data-sum="total" aria-live="polite">–</strong></div>
      ${c.user ? html`<p class="muted">Your balance is ${money(c.user.balance)}. <a href="/wallet">Add funds</a></p><button class="btn full">Buy now</button><button class="btn plain full after-form" formaction="/offer/${o.id}/cart">Add to cart</button>` : html`<a class="btn full" href="/login?next=/offer/${o.id}">Sign in to buy</a>`}
      </form>`}
  <div class="cover"><img src="/assets/icons/guarantee.webp" alt="" width="40" height="40"><p><b>Money back guarantee.</b> We hold your payment until you click Received. <a href="/guarantee">How it works</a></p></div>
  ${c.user && !mine ? html`<div class="side-links">${act(c, `/offer/${o.id}/save`, saved ? 'Remove from saved' : 'Save for later')}${act(c, `/offer/${o.id}/compare`, compared ? 'Stop comparing' : 'Compare')}
    <details><summary>Report this product</summary><form method="post" action="/offer/${o.id}/report">${c.csrf}<label>What's wrong?<textarea name="reason" rows="3" required minlength="10" maxlength="500"></textarea></label><button class="btn plain">Send report</button></form></details></div>` : ''}
</aside></div>
${others.length ? html`<section class="block"><h2>Similar products</h2>${offerCards(others, { game: false })}</section>` : ''}`, { active: 'browse', description: `${o.title}: ${o.game} ${o.category.toLowerCase()} for ${money(o.price)} per ${o.unit}, with a money back guarantee.`, head: o.live ? productData(o) : '' });
  });

  app.post('/offer/:id/buy', 'user', c => {
    limit('buy' + c.user.id, 20, 10 * 60e3);
    const o = placeOrder(c.user, parseInt(c.p.id) || 0, int(c.b.qty, 'Quantity', 1, 1e6), text(c.b.note, 'The note', 0, 500), /^\d+$/.test(c.b.expected || '') ? +c.b.expected : null);
    c.flash('success', o.status === 'delivered' ? 'Paid and delivered. Your order is below.' : 'Paid. We\'ll tell you when the seller delivers.');
    c.redirect('/order/' + o.code);
  });
  app.post('/offer/:id/ask', 'user', c => {
    const o = visible(c);
    if (!o) return c.missing();
    if (o.seller_id === c.user.id) fail('That\'s your own product.');
    c.redirect('/messages/' + conversationWith(c.user, { id: o.seller_id }, o.id));
  });
  app.post('/offer/:id/save', 'user', c => {
    const id = parseInt(c.p.id) || 0;
    if (!visible(c)) return c.missing();
    if (!run('DELETE FROM saved WHERE user_id=? AND offer_id=?', c.user.id, id).changes) { insert('saved', { user_id: c.user.id, offer_id: id, at: Date.now() }); c.flash('success', 'Saved. Find it under your account.'); }
    c.back();
  });
  app.post('/offer/:id/report', 'user', c => {
    limit('report' + c.user.id, 5, 24 * HOUR);
    if (!visible(c)) return c.missing();
    insert('reports', { user_id: c.user.id, offer_id: parseInt(c.p.id), reason: text(c.b.reason, 'The report', 10, 500), created_at: Date.now() });
    c.flash('success', 'Thanks. Staff will look at it.');
    c.back();
  });

  app.get('/u/:name', c => {
    const u = get('SELECT * FROM users WHERE username=? AND banned=0', c.p.name);
    if (!u) return c.missing('That person doesn\'t have a page here.');
    const s = sellerStats(u.id), r = findOffers({ seller: u.id, page: parseInt(c.q.page) || 1 }), isSeller = u.seller === 'approved', me = c.user?.id === u.id;
    const followers = val('SELECT COUNT(*) FROM follows WHERE seller_id=?', u.id), follows = c.user && get('SELECT 1 FROM follows WHERE user_id=? AND seller_id=?', c.user.id, u.id), blocks = c.user && get('SELECT 1 FROM blocks WHERE user_id=? AND other_id=?', c.user.id, u.id);
    const reviews = all(`SELECT r.*, b.username, x.title FROM reviews r JOIN users b ON b.id=r.buyer_id JOIN orders x ON x.id=r.order_id WHERE r.seller_id=? ORDER BY r.id DESC LIMIT 20`, u.id);
    c.page(u.username, html`<div class="profile"><img src="/icons/user/${u.username}.svg" alt=""><div><h1>${u.username}${u.verified ? html` <img class="tick" src="/assets/icons/verified.webp" alt="Verified" title="Identity checked by staff" width="18" height="18">` : ''}</h1>
<p class="muted">${online(u.last_seen)} · Joined ${day(u.created_at)}${u.country ? ' · ' + u.country : ''}${isSeller ? ` · ${sellerLevel(s)} · ${plural(followers, 'follower')}` : ''}</p>${isSeller && u.headline ? html`<p><b>${u.headline}</b></p>` : ''}${u.bio ? html`<p class="text pre">${u.bio}</p>` : ''}
${me ? html`<a href="/account">Edit your profile</a>` : html`${isSeller ? act(c, `/u/${u.username}/follow`, follows ? 'Stop following' : 'Follow', { cls: 'btn plain' }) : ''}${act(c, `/u/${u.username}/message`, 'Send a message', { cls: 'btn plain' })}`}</div></div>
${isSeller && u.away ? html`<p class="cover-note">${u.username} is taking a break right now, so you can't buy from them.</p>` : ''}
${isSeller ? html`<dl class="figures four"><div><dt>Rating</dt><dd>${s.reviews ? Math.round(s.good / s.reviews * 100) + '%' : '–'}</dd></div><div><dt>Reviews</dt><dd>${num(s.reviews)}</dd></div><div><dt>Completed sales</dt><dd>${num(s.sales)}</dd></div><div><dt>Usual delivery</dt><dd>${s.speed == null ? '–' : s.speed < 60e3 ? 'Instant' : left(Date.now() + s.speed)}</dd></div></dl>
<div id="results"><h2>Products</h2>${r.rows.length ? html`${offerCards(r.rows)}${pager(c, r)}` : html`<p class="muted">Nothing for sale right now.</p>`}</div>
<h2>Reviews</h2>${reviews.length ? html`<ul class="reviews">${reviews.map(review)}</ul><p><a href="/u/${u.username}/reviews">All reviews</a></p>` : html`<p class="muted">No reviews yet.</p>`}` : ''}
${c.user && !me ? html`<div class="side-links after-form">${act(c, `/u/${u.username}/block`, blocks ? 'Unblock' : 'Block', { ask: blocks ? '' : `Block ${u.username}? You can't message each other, and they can't buy from you.` })}<details><summary>Report ${u.username}</summary><form class="narrow" method="post" action="/u/${u.username}/report">${c.csrf}<label>What happened?<textarea name="reason" rows="3" required minlength="10" maxlength="500"></textarea></label><button class="btn plain">Send report</button></form></details></div>` : ''}`);
  });
  app.post('/u/:name/message', 'user', c => {
    const u = get('SELECT id FROM users WHERE username=? AND banned=0', c.p.name);
    if (!u) return c.missing();
    if (u.id === c.user.id) fail('You can\'t message yourself.');
    if (inDispute(c.user.id, u.id)) fail('You have an open dispute with this person. Write to support in your ticket instead.');
    c.redirect('/messages/' + conversationWith(c.user, u));
  });

  // ---- Requests: buyers say what they want, sellers make offers ----
  app.get('/requests', c => {
    const kind = KINDS[c.q.kind] ? c.q.kind : '', mine = c.q.mine && c.user;
    const rows = all(`SELECT r.*, g.name AS game, g.slug, u.username, (SELECT label FROM game_kinds k WHERE k.game_id=r.game_id AND k.kind=r.kind) AS category, (SELECT COUNT(*) FROM bids WHERE request_id=r.id) AS bids FROM requests r JOIN games g ON g.id=r.game_id JOIN users u ON u.id=r.user_id
      WHERE (?1='' OR r.kind=?1) AND (CASE WHEN ?2 THEN r.user_id=?2 ELSE r.status='open' AND u.banned=0 END) ORDER BY r.id DESC LIMIT 100`, kind, mine ? c.user.id : 0);
    c.page('Requests', html`<div class="row-between"><h1>${mine ? 'My requests' : 'Requests'}</h1><a class="btn" href="/requests/new">Post a request</a></div>
<p class="muted text">Say what you want and what you'd pay. Sellers send you offers, and you pick one. We hold the money until you click Received.</p>
<nav class="tabs" aria-label="Categories"><a href="/requests" class="${kind || mine ? '' : 'active'}">Everything</a>${Object.entries(KINDS).map(([k, x]) => html`<a href="/requests?kind=${k}" class="${k === kind ? 'active' : ''}">${kindIcon(k)}${x.name}</a>`)}${c.user ? html`<a href="/requests?mine=1" class="${mine ? 'active' : ''}">Mine</a>` : ''}</nav>

${rows.length ? html`<table class="stack"><thead><tr><th>Request</th><th>From</th><th>Posted</th><th class="r">Offers</th><th class="r">Budget</th>${mine ? html`<th>Status</th>` : ''}</tr></thead><tbody>${rows.map(r => html`<tr><td class="main">${gameIcon(r.slug)}<a href="/requests/${r.id}">${r.title}</a><small class="line muted">${r.game} · ${r.category}</small></td><td data-label="From">${r.username}</td><td data-label="Posted">${ago(r.created_at)}</td><td class="r" data-label="Offers">${r.bids}</td><td class="r" data-label="Budget">${r.budget ? money(r.budget) : 'Open'}</td>${mine ? html`<td data-label="Status">${r.status === 'open' ? 'Open' : r.status === 'filled' ? 'Ordered' : 'Closed'}</td>` : ''}</tr>`)}</tbody></table>` : html`<p class="muted">No requests here yet.</p>`}`, { active: 'requests' });
  });
  const requestForm = (c, v = {}) => c.page('Post a request', html`<h1>Post a request</h1><form method="post" action="/requests/new">${c.csrf}
${gamePicker(v)}
<label>What do you want?<input name="title" required maxlength="90" value="${v.title || ''}" placeholder="Gold 2 to Diamond 1"></label>
<label>Details<textarea name="details" rows="5" required maxlength="2000">${v.details || ''}</textarea><small class="muted">Everyone can read this, so don't include passwords or private details.</small></label>
<label>Budget in dollars (optional)<input name="budget" inputmode="decimal" value="${v.budget || ''}"></label><button class="btn">Post request</button></form>`, { active: 'requests', wide: false });
  app.get('/requests/new', 'user', c => requestForm(c));
  app.post('/requests/new', 'user', c => {
    let id;
    try {
      const k = readCategory(c.b), row = { user_id: c.user.id, game_id: k.game_id, kind: k.kind, title: text(c.b.title, 'The title', 5, 90), details: text(c.b.details, 'Details', 10, 2000), budget: c.b.budget ? cents(c.b.budget, 'budget') : 0, created_at: Date.now() };
      limit('request' + c.user.id, 10, 24 * HOUR);
      id = insert('requests', row);
    } catch (e) { if (e.constructor.name !== 'UserError') throw e; c.flash('error', e.message); return requestForm(c, c.b); }
    c.flash('success', 'Posted. We\'ll tell you when a seller makes an offer.');
    c.redirect('/requests/' + id);
  });
  const request = c => get('SELECT r.*, g.name AS game, g.slug, u.username, (SELECT label FROM game_kinds k WHERE k.game_id=r.game_id AND k.kind=r.kind) AS category FROM requests r JOIN games g ON g.id=r.game_id JOIN users u ON u.id=r.user_id WHERE r.id=?', parseInt(c.p.id) || 0);
  app.get('/requests/:id', c => {
    const r = request(c);
    if (!r) return c.missing('That request doesn\'t exist.');
    const mine = c.user?.id === r.user_id, open = r.status === 'open', canBid = open && !mine && c.user?.seller === 'approved';
    const bids = all(`SELECT b.*, u.username, u.verified, u.last_seen, (SELECT COUNT(*) FROM orders WHERE seller_id=u.id AND status='completed') AS sales, (SELECT COUNT(*) FROM reviews WHERE seller_id=u.id) AS reviews,
      (SELECT COALESCE(SUM(good),0) FROM reviews WHERE seller_id=u.id) AS good FROM bids b JOIN users u ON u.id=b.seller_id WHERE b.request_id=? AND u.banned=0 ORDER BY b.price`, r.id);

    const own = bids.find(b => b.seller_id === c.user?.id), fee = feeFor(r.user_id);
    c.page(r.title, html`<p class="crumb"><a href="/requests">Requests</a></p><h1>${gameIcon(r.slug)}${r.title}</h1>
<dl class="terms details"><div><dt>Game</dt><dd>${r.game} · ${r.category}</dd></div><div><dt>Budget</dt><dd>${r.budget ? money(r.budget) : 'Open to offers'}</dd></div><div><dt>Posted</dt><dd>${r.username}, ${ago(r.created_at)}</dd></div><div><dt>Status</dt><dd>${open ? 'Open' : r.status === 'filled' ? 'Ordered' : 'Closed'}</dd></div></dl>
<p class="text pre">${r.details}</p>${mine && open ? act(c, `/requests/${r.id}/close`, 'Close this request', { cls: 'link-btn danger', ask: 'Close this request? Sellers can\'t make offers on it any more.' }) : ''}

<h2>Offers from sellers</h2>${!mine && !own ? html`<p class="muted">${bids.length ? plural(bids.length, 'seller has', 'sellers have') + ' made an offer. Only the buyer can read them.' : 'No offers yet.'}</p>`
  : bids.filter(b => mine || b === own).map(b => html`<div class="bid"><div><div>${sellerLine(b)}</div><p class="pre">${b.message}</p><p class="muted">${online(b.last_seen)} · Delivers within ${hoursText(b.hours)}</p></div><div class="bid-price"><strong class="price">${money(b.price)}</strong>
    ${mine ? html`<small class="line muted">${money(b.price + Math.round(b.price * fee / 100))} with fee</small>${open && !isOnline(b.last_seen) ? html`<small class="line muted">You can accept when they're online</small>` : open ? act(c, `/requests/${r.id}/accept`, 'Accept and pay', { cls: 'btn', fields: { bid: b.id }, ask: `Pay ${money(b.price + Math.round(b.price * fee / 100))} from your balance to accept this offer?` }) : b.status === 'accepted' ? html`<span class="pos">Accepted</span>` : ''}` : html`<small class="line muted">Your offer</small>`}</div></div>`)}
${mine && !bids.length ? html`<p class="muted">No offers yet.</p>` : ''}
${canBid ? html`<form class="narrow" method="post" action="/requests/${r.id}/bid"><h2>${own ? 'Change your offer' : 'Make an offer'}</h2>${c.csrf}<label>Your price in dollars<input name="price" inputmode="decimal" required value="${own ? (own.price / 100).toFixed(2) : ''}"></label><label>Delivery time in hours, up to ${DELIVER_HOURS}<input type="number" name="hours" min="1" max="${DELIVER_HOURS}" required value="${own?.hours || 24}"></label><label>Message<textarea name="message" rows="4" required maxlength="1000">${own?.message || ''}</textarea></label><button class="btn">${own ? 'Update offer' : 'Send offer'}</button></form>` : ''}
${open && !mine && !canBid ? html`<p><a href="/sell">Become a seller</a> to make an offer.</p>` : ''}`, { active: 'requests' });
  });
  app.post('/requests/:id/bid', 'seller', c => {
    const r = request(c);
    if (!r) return c.missing();
    if (r.status !== 'open') fail('This request is already closed.');
    if (r.user_id === c.user.id) fail('You can\'t make an offer on your own request.');
    const v = [cents(c.b.price, 'price'), int(c.b.hours, 'Delivery time', 1, DELIVER_HOURS), text(c.b.message, 'The message', 5, 1000)];
    run(`INSERT INTO bids(request_id,seller_id,price,hours,message,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(request_id,seller_id) DO UPDATE SET price=excluded.price, hours=excluded.hours, message=excluded.message`, r.id, c.user.id, ...v, Date.now());
    notify(r.user_id, `${c.user.username} offered ${money(v[0])} for "${r.title}"`, '/requests/' + r.id);
    c.flash('success', 'Your offer was sent.'); c.redirect('/requests/' + r.id);
  });
  app.post('/requests/:id/accept', 'user', c => { const o = acceptBid(c.user, parseInt(c.b.bid) || 0); c.flash('success', 'Paid. The seller has been told to start.'); c.redirect('/order/' + o.code); });
  app.post('/requests/:id/close', 'user', c => {
    if (!run(`UPDATE requests SET status='closed' WHERE id=? AND user_id=? AND status='open'`, parseInt(c.p.id) || 0, c.user.id).changes) fail('This request is already closed.');
    c.back();
  });

  // ---- Information pages ----
  const info = (path, title, body, active = '') => app.get(path, c => c.page(title, html`<div class="text"><h1>${title}</h1>${body(c)}</div>`, { active }));
  info('/guarantee', 'Money back guarantee', () => html`<p>We hold your payment on every order. The seller is only paid when you click Received.</p>
<h2>If nothing arrives</h2><p>The seller has ${DELIVER_HOURS} hours to mark your order as delivered. If they don't, the whole amount goes back to your balance automatically, including the service fee.</p>
<h2>If something's wrong</h2><ol class="steps"><li>Don't click Received. That pays the seller and ends the guarantee.</li><li>Press "Open a dispute" on the order page and say what happened.</li><li>You get a private ticket with our support team. The seller gets their own. You don't have to talk to each other, and neither of you can read the other's ticket.</li><li>Support decides. They can give back all of your money, part of it, or pay the seller. Until then we keep holding it.</li></ol>
<h2>If you're the seller</h2><p>Buyers sometimes forget to click Received. ${RECEIVE_HOURS} hours after you deliver, you can open a dispute too, and support can pay you.</p>
<h2>What isn't covered</h2><ul><li>Anything paid or agreed outside this site.</li><li>Orders where you already clicked Received.</li><li>Changing your mind after getting exactly what was described.</li></ul>`, 'guarantee');
  info('/how-it-works', 'How it works', () => html`<h2>Buying</h2><ol class="steps"><li>Add funds to your balance.</li><li>Choose a product from a seller who's online, check their reviews and buy.</li><li>The seller delivers on the order page within ${DELIVER_HOURS} hours, or you're refunded automatically.</li><li>Check it and click Received. If something's wrong, <a href="/guarantee">open a dispute</a> instead.</li></ol>
<h2>Selling</h2><ol class="steps"><li>Press Start selling on the Sell page.</li><li>List a product: choose the game and category, then add a name and description. Staff check it before it goes public.</li><li>Deliver and mark the order as delivered within ${DELIVER_HOURS} hours.</li><li>You're paid when the buyer clicks Received. Withdraw whenever you like.</li></ol>`);
  info('/fees', 'Fees', () => html`<table><thead><tr><th>What</th><th class="r">Fee</th></tr></thead><tbody><tr><td>Creating an account and listing products</td><td class="r">Free</td></tr><tr><td>Buying, on top of the price</td><td class="r">${setting('buyer_fee_pct')}%</td></tr><tr><td>Selling, taken from the price</td><td class="r">${setting('seller_fee_pct')}%</td></tr></tbody></table>${setting('levels') === '1' ? html`<p class="after-table">Regular buyers pay a lower service fee. See the <a href="/help/levels">buyer levels</a>.</p>` : ''}
<p class="after-table">Example: a product costs ${money(1000)}. The buyer pays ${money(1000 + 10 * setting('buyer_fee_pct'))} and the seller gets ${money(1000 - 10 * setting('seller_fee_pct'))}. A full refund returns everything the buyer paid.</p>`);
  const guides = list => [...new Set(list.map(a => a.topic))].map(t => html`<h2>${t}</h2><ul>${list.filter(a => a.topic === t).map(a => html`<li><a href="/help/${a.slug}">${a.title}</a></li>`)}</ul>`);
  app.get('/help', c => {
    const q = (c.q.q || '').trim().slice(0, 60), words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = q && ARTICLES.filter(a => { const t = (a.title + ' ' + a.topic + ' ' + String(a.body()).replace(/<[^>]+>/g, ' ')).toLowerCase(); return words.every(w => t.includes(w)); });
    c.page('Help', html`<div class="text"><h1>Help</h1><form class="hero-search" action="/help" role="search"><input type="search" name="q" placeholder="Search the help pages" aria-label="Search the help pages" maxlength="60" value="${q}"><button class="btn">Search</button></form>
${q ? html`${found.length ? guides(found) : html`<p>Nothing about “${q}”.</p>`}<p class="after-table"><a href="/help">All help pages</a></p>` : html`${faq(FAQ)}${guides(ARTICLES)}`}<p class="after-table">Still stuck? <a href="/support">Write to support</a>${setting('support_contact') ? ` or contact ${setting('support_contact')}` : ''}.</p></div>`);
  });
  app.get('/help/:slug', c => {
    const a = ARTICLES.find(x => x.slug === c.p.slug);
    if (!a) return c.missing('That help page doesn\'t exist.');
    const more = ARTICLES.filter(x => x.topic === a.topic && x !== a);
    c.page(a.title, html`<p class="crumb"><a href="/help">Help</a> / ${a.topic}</p><div class="text"><h1>${a.title}</h1>${a.body()}${more.length ? html`<h2>More about this</h2><ul>${more.map(x => html`<li><a href="/help/${x.slug}">${x.title}</a></li>`)}</ul>` : ''}</div>`);
  });
  info('/pages', 'All pages', c => [
    ['Marketplace', [['/buy', 'Buy now'], ['/games', 'All games'], ['/search', 'All products'], ['/sellers', 'Sellers'], ['/prices', 'Price guide'], ['/requests', 'Requests'], ['/news', 'News']]],
    ['Your account', [['/cart', 'Cart'], ['/orders', 'My orders'], ['/messages', 'Messages'], ['/wallet', 'Wallet'], ['/rewards', 'Rewards'], ['/saved', 'Saved products'], ['/saved/following', 'Sellers you follow'], ['/saved/searches', 'Saved searches'], ['/saved/recent', 'Recently viewed'], ['/saved/compare', 'Compare'], ['/notifications', 'Notifications'], ['/account/security', 'Security'], ['/disputes', 'Disputes']]],
    ['Selling', [['/sell', 'Start selling'], ...(c.user?.seller === 'approved' ? [['/sell/offers', 'My products'], ['/sell/orders', 'Sales'], ['/sell/stats', 'Statistics'], ['/sell/codes', 'Discount codes'], ['/sell/questions', 'Questions'], ['/sell/requests', 'My offers on requests'], ['/sell/shop', 'Shop settings'], ['/sell/import', 'Add many products'], ['/sell/bulk', 'Change prices and stock']] : [])]],
    ['Help and rules', [['/help', 'Help'], ['/support', 'Support'], ['/guarantee', 'Money back guarantee'], ['/how-it-works', 'How it works'], ['/fees', 'Fees'], ['/rules', 'Rules'], ['/api', 'For developers'], ['/terms', 'Terms'], ['/privacy', 'Privacy']]],
  ].map(([title, list]) => html`<h2>${title}</h2><ul>${list.map(([href, label]) => html`<li><a href="${href}">${label}</a></li>`)}</ul>`));
  info('/rules', 'Rules', () => html`<h2>For everyone</h2><ul><li>Keep every message and payment on this site. Nothing outside it is covered by the guarantee.</li><li>Be polite. No threats, insults or spam.</li><li>One person, one account.</li><li>Never send your password in a chat unless the service you bought needs it.</li></ul>
<h2>For sellers</h2><ul><li>Only sell what you own and can deliver within ${DELIVER_HOURS} hours.</li><li>Describe exactly what the buyer gets. Use your own pictures.</li><li>Only mark an order as delivered when the buyer really has everything.</li><li>Don't ask for a good review, and don't offer anything for one.</li></ul>
<h2>For buyers</h2><ul><li>Read the whole description before you pay.</li><li>Check your order soon and click Received when everything is right.</li><li>Don't open a dispute over something that was clearly described.</li></ul>
<h2>What happens if someone breaks them</h2><p>Staff can remove products, stop someone from selling, or suspend the account. You can report any product or person from their page.</p>`);
  info('/terms', 'Terms', () => html`<p class="flash">This is a starting draft. Have it checked before you open the site to real customers.</p>
<h2>What we do</h2><p>We run a marketplace. Products come from independent sellers, and each sale is between the buyer and the seller. We hold the payment and decide disputes.</p>
<h2>Your account</h2><p>You must be old enough to make a contract where you live. Keep your password to yourself. One person, one account.</p>
<h2>What can't be sold</h2><ul><li>Anything stolen, hacked, or bought with someone else's payment details.</li><li>Cheats, malware or tools for breaking into accounts.</li><li>Personal information, or real-world goods that are illegal.</li></ul>
<h2>Game rules</h2><p>Many games don't allow selling accounts, currency or boosting, and may suspend accounts that do. Check the rules of your game before you trade.</p>
<h2>Disputes and suspensions</h2><p>Support decisions on disputes follow the <a href="/guarantee">guarantee</a>. We may refuse or remove products and suspend accounts that break these terms.</p>`);
  info('/privacy', 'Privacy', () => html`<p class="flash">This is a starting draft. Have it checked before you open the site to real customers.</p>
<h2>What we store</h2><p>Your email, username, a scrambled copy of your password, your orders, messages, reviews and balance history. We also keep what you save, the products you recently looked at (you can clear that list), and the browser and time of your sign-ins, so you can spot one that isn't yours.</p>
<p>You can download your data or delete your account under <a href="/account/security">Security</a>.</p>
<h2>Crypto payments</h2><p>Crypto payments and withdrawals are handled by NOWPayments. They get the amount, the coin and the wallet addresses, but not your name or email. Payments on a blockchain are public and can't be deleted.</p>
<h2>Who can see it</h2><p>Your username, reviews, products and the time you were last online are public. Order chats are visible to the buyer and seller, and to support when there's a dispute. Support tickets are only visible to you and support. Your email is only visible to staff.</p>
<h2>Cookies</h2><p>We only use cookies that keep you signed in, protect forms, and remember who invited you if you came through an invite link. There is no advertising or tracking.</p>`);
};
