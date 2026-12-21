// A read-only public API, and the files that search engines ask for.
import config from '../config.js';
import { all } from '../lib/db.js';
import { UserError, html, limit, esc } from '../lib/util.js';
import { SHOWN, KINDS, games, gameBySlug, kindsOf, findOffers, offerById, sellerStats, isOnline, hasPrice } from '../lib/catalog.js';
import { sellerLevel } from '../lib/deals.js';
import { get } from '../lib/db.js';
import { ARTICLES } from '../lib/help.js';

const site = config.siteUrl;
const product = o => ({ id: o.id, name: o.title, game: o.slug, category: o.kind, category_name: o.category, platform: o.platform || null, price_cents: hasPrice(o) ? o.price : null, unit: o.unit, stock: o.stock, smallest_order: o.min_qty, instant: !!o.instant, delivery_hours: o.hours, seller: o.username, seller_online: isOnline(o.last_seen), url: `${site}/offer/${o.id}` });

export default app => {
  const answer = (c, status, data) => c.send(status, 'application/json; charset=utf-8', JSON.stringify(data), { 'Access-Control-Allow-Origin': '*' });
  /** Nobody can change anything here, so it needs no key. It only shows what's already public. */
  const api = (path, fn) => app.get('/api/v1' + path, c => {
    try { limit('api' + c.ip, 120, 60e3); } catch (e) { if (!(e instanceof UserError)) throw e; return answer(c, 429, { error: 'Too many requests. At most 120 a minute.' }); }
    const data = fn(c);
    answer(c, data ? 200 : 404, data || { error: 'Not found.' });
  });
  api('/games', () => ({ games: games().map(g => ({ id: g.slug, name: g.name, products: g.live, categories: kindsOf(g.id).map(k => ({ id: k.kind, name: k.label })), url: `${site}/g/${g.slug}` })) }));
  api('/products', c => {
    const g = c.q.game ? gameBySlug(c.q.game) : null;
    if (c.q.game && !g) return null;
    const r = findOffers({ q: (c.q.q || '').slice(0, 80), game: g?.id, kind: KINDS[c.q.category] ? c.q.category : '', online: c.q.online === '1', sort: c.q.sort, size: 50, page: Math.min(1e6, parseInt(c.q.page) || 1) });
    return { total: r.total, page: r.page, pages: r.pages, products: r.rows.map(product) };
  });
  api('/products/:id', c => { const o = offerById(parseInt(c.p.id) || 0); return o && o.shown ? { ...product(o), description: o.description } : null; });
  api('/sellers/:name', c => {
    const u = get(`SELECT * FROM users WHERE username=? AND banned=0 AND seller='approved'`, c.p.name);
    if (!u) return null;
    const s = sellerStats(u.id);
    return { name: u.username, level: sellerLevel(s), checked: !!u.verified, online: isOnline(u.last_seen), sales: s.sales, reviews: s.reviews, positive_reviews: s.good, url: `${site}/u/${u.username}` };
  });

  app.get('/api', c => c.page('For developers', html`<div class="text"><h1>For developers</h1><p>Read games, products and sellers from your own tools. You don't need a key, and you can ask 120 times a minute. Prices are in cents.</p>
${[['Games and their categories', '/api/v1/games'], ['Products', '/api/v1/products?game=roblox&category=items&sort=low&page=1'], ['One product', '/api/v1/products/1'], ['One seller', '/api/v1/sellers/name']].map(([label, url]) => html`<h2>${label}</h2><div class="secret"><pre>GET ${site}${url}</pre></div>`)}
<h2>Filters for products</h2><dl class="terms"><div><dt>game</dt><dd>The id of a game, like minecraft</dd></div><div><dt>category</dt><dd>${Object.keys(KINDS).join(', ')}</dd></div><div><dt>q</dt><dd>Words to search for</dd></div><div><dt>online</dt><dd>1 for sellers who are online</dd></div><div><dt>sort</dt><dd>low, high, sales or new</dd></div><div><dt>page</dt><dd>50 products on each page</dd></div></dl></div>`));

  const PRIVATE = ['/admin', '/account', '/order', '/messages', '/search', '/r/', '/wallet', '/cart', '/sell/', '/saved', '/notifications', '/disputes', '/support/', '/rewards', '/login', '/register'];
  app.get('/robots.txt', c => c.send(200, 'text/plain; charset=utf-8', `User-agent: *\n${PRIVATE.map(p => 'Disallow: ' + p + '\n').join('')}Sitemap: ${config.siteUrl}/sitemap.xml\n`));
  app.get('/sitemap.xml', c => {
    // Pages Google should know about, with the date they last changed where we know it, and each product's picture.
    const offers = all(`SELECT o.id, o.image, o.created_at, g.slug FROM offers o JOIN users u ON u.id=o.seller_id JOIN games g ON g.id=o.game_id WHERE ${SHOWN} ORDER BY o.id DESC LIMIT 30000`);
    const newest = offers.reduce((t, o) => Math.max(t, o.created_at), 0) || null;
    const list = [['/', newest], ['/buy', newest], ...['/games', '/sellers', '/prices', '/requests', '/guarantee', '/how-it-works', '/fees', '/rules', '/help', '/news', '/terms', '/privacy', '/api'].map(p => [p]), ...ARTICLES.map(a => ['/help/' + a.slug]),
      ...games().flatMap(g => [['/g/' + g.slug], ...kindsOf(g.id).map(k => [`/g/${g.slug}/${k.kind}`])]), ...all('SELECT id, created_at FROM news').map(n => ['/news/' + n.id, n.created_at]),
      ...all(`SELECT username FROM users WHERE seller='approved' AND banned=0 LIMIT 10000`).map(u => ['/u/' + u.username]),
      ...offers.map(o => ['/offer/' + o.id, o.created_at, o.image ? '/uploads/' + o.image : '/icons/game/' + o.slug])];
    c.send(200, 'application/xml; charset=utf-8', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${list.map(([p, at, img]) => `<url><loc>${esc(config.siteUrl + p)}</loc>${at ? `<lastmod>${new Date(at).toISOString().slice(0, 10)}</lastmod>` : ''}${img ? `<image:image><image:loc>${esc(config.siteUrl + img)}</image:loc></image:image>` : ''}</url>`).join('\n')}\n</urlset>`);
  });
};
