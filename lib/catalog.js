import crypto from 'node:crypto';
import { all, get } from './db.js';
import { fail } from './util.js';

/** The types of product. Each game picks some of these and can give them its own name, like "Robux". */
export const KINDS = {
  currency: { name: 'Currency' }, accounts: { name: 'Accounts' }, items: { name: 'Items' },
  boosting: { name: 'Boosting' }, topups: { name: 'Top-ups' }, giftcards: { name: 'Gift cards' },
}; // their icons are in public/icons
const svg = (n, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * 10}" height="${n * 10}" shape-rendering="crispEdges">${body}</svg>`;

/** A small pixel face made from the username, so everyone has their own picture. */
export function avatarSvg(name) {
  const h = crypto.createHash('sha256').update(name.toLowerCase()).digest(), hue = h[0] * 360 / 256;
  let d = '', e = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) {
    const b = h[1 + (y * 4 + x) % 30];
    if (b < 108) continue;
    const add = `M${x + 1} ${y + 1}h1v1h-1zM${8 - x} ${y + 1}h1v1h-1z`;
    if (b > 205) e += add; else d += add;
  }
  return svg(10, `<path fill="hsl(${hue} 45% 16%)" d="M0 0h10v10h-10z"/><path fill="hsl(${hue} 75% 70%)" d="${d}"/><path fill="hsl(${(hue + 45) % 360} 85% 85%)" d="${e}"/>`);
}

export const games = () => all(`SELECT g.*, (SELECT COUNT(*) FROM offers o JOIN users u ON u.id=o.seller_id WHERE o.game_id=g.id AND ${SHOWN}) AS live
  FROM games g WHERE g.enabled=1 ORDER BY g.sort, g.name`);
export const gameBySlug = slug => get('SELECT * FROM games WHERE slug=? AND enabled=1', slug);
export const kindsOf = gameId => all('SELECT kind, label FROM game_kinds WHERE game_id=? ORDER BY rowid', gameId)
  .filter(k => KINDS[k.kind]);

/** The game and category chosen in a form. Only pairs that the game really has are accepted. */
export const readCategory = b => get('SELECT k.* FROM game_kinds k JOIN games g ON g.id=k.game_id WHERE k.game_id=? AND k.kind=? AND g.enabled=1', parseInt(b.game) || 0, String(b.category || ''))
  || fail('Choose a game and a category.');

/** Categories where the seller must say which edition it is, by game. It's stored as the product's platform. */
const EDITIONS = { minecraft: { accounts: ['Java', 'Bedrock'] } };
export const editionsOf = (slug, kind) => EDITIONS[slug]?.[kind] || [];
export const hasEditions = slug => !!EDITIONS[slug];
/** The same, by game id, for the listing form. */
export const editionsById = () => Object.fromEntries(Object.entries(EDITIONS).map(([slug, kinds]) => [get('SELECT id FROM games WHERE slug=?', slug)?.id, kinds]));

/** SQL: the offer (o) of seller (u) can be bought right now. */
export const LIVE = `o.status='active' AND o.stock >= o.min_qty AND u.banned=0 AND u.away=0 AND u.seller='approved'`;
/** What the lists show. The site's own products (Discord boosts) stay visible when they're sold out. */
export const SHOWN = LIVE.replace('o.stock >= o.min_qty', "(o.stock >= o.min_qty OR o.supplier<>'')");
export const soldOut = o => o.stock < o.min_qty;
/** The site's own packages are saved with a price of 1 cent until staff type in what they cost. */
export const hasPrice = o => !(o.supplier && o.price < 2);
const COLUMNS = `o.*, (SELECT label FROM game_kinds k WHERE k.game_id=o.game_id AND k.kind=o.kind) AS category, u.username, u.last_seen, u.verified, u.away, g.name AS game, g.slug,
  (SELECT COUNT(*) FROM orders x WHERE x.seller_id=o.seller_id AND x.status='completed') AS sales,
  (SELECT COUNT(*) FROM reviews r WHERE r.seller_id=o.seller_id) AS reviews,
  (SELECT COALESCE(SUM(good),0) FROM reviews r WHERE r.seller_id=o.seller_id) AS good`;
const FROM = 'FROM offers o JOIN users u ON u.id=o.seller_id JOIN games g ON g.id=o.game_id';
const SORTS = {
  best: `u.last_seen > unixepoch() * 1000 - ${5 * 60e3} DESC, o.featured DESC, (good + 2.0) / (reviews + 3.0) DESC, o.price`, low: 'o.price', high: 'o.price DESC', new: 'o.id DESC', sales: 'sales DESC, o.price',
};
/** Someone is online for this long after their last request. Open pages send one every two minutes. */
export const ONLINE = 5 * 60e3;
export const isOnline = t => Date.now() - t < ONLINE;

/** Find live offers. Every filter is optional. */
export function findOffers(f = {}) {
  const where = [SHOWN, 'g.enabled=1'], a = [];
  const add = (sql, ...v) => { where.push(sql); a.push(...v); };
  if (f.game) add('o.game_id=?', f.game);
  if (f.kind) add('o.kind=?', f.kind);
  if (f.seller) add('o.seller_id=?', f.seller);
  if (f.not) add('o.id<>?', f.not);
  if (f.min) add('o.price>=?', f.min);
  if (f.max) add('o.price<=?', f.max);
  if (f.instant) add('o.instant=1');
  if (f.online) add('u.last_seen>?', Date.now() - ONLINE);
  if (f.platform) add(`(o.platform=? OR o.platform='')`, f.platform);
  if (f.savedBy) add('o.id IN (SELECT offer_id FROM saved WHERE user_id=?)', f.savedBy);
  for (const w of String(f.q || '').trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
    const like = '%' + w.replace(/[\\%_]/g, '\\$&') + '%';
    add(`(o.title LIKE ? ESCAPE '\\' OR g.name LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')`, like, like, like);
  }
  const size = f.size || 20, page = Math.max(1, f.page || 1), cond = where.join(' AND ');
  const total = get(`SELECT COUNT(*) AS n ${FROM} WHERE ${cond}`, ...a).n;
  const rows = all(`SELECT ${COLUMNS} ${FROM} WHERE ${cond} ORDER BY o.stock < o.min_qty, ${SORTS[f.sort] || SORTS.best} LIMIT ? OFFSET ?`, ...a, size, (page - 1) * size);
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / size)) };
}
export const offerById = id => get(`SELECT ${COLUMNS}, (${LIVE}) AS live, (${SHOWN}) AS shown ${FROM} WHERE o.id=?`, id);
export const sellerStats = id => get(`SELECT
  (SELECT COUNT(*) FROM orders WHERE seller_id=?1 AND status='completed') AS sales,
  (SELECT COUNT(*) FROM reviews WHERE seller_id=?1) AS reviews,
  (SELECT COALESCE(SUM(good),0) FROM reviews WHERE seller_id=?1) AS good,
  (SELECT CAST(AVG(delivered_at - created_at) AS INTEGER) FROM orders WHERE seller_id=?1 AND delivered_at IS NOT NULL) AS speed`, id);
