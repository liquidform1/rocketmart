import fs from 'node:fs';
import path from 'node:path';
import config from '../config.js';
import { val, setting } from './db.js';
import { turnstileOn, TURNSTILE_ORIGIN } from './turnstile.js';
import { html, raw, money, num, plural, ago, hoursText } from './util.js';
import { isOnline, games, kindsOf, soldOut, hasPrice } from './catalog.js';

// Changes whenever a file in public/ changes, so browsers never keep an old copy.
const findVersion = () => Math.round(Math.max(...fs.readdirSync(path.join(config.root, 'public')).map(f => fs.statSync(path.join(config.root, 'public', f)).mtimeMs))).toString(36);
const version = findVersion();
const asset = f => `/assets/${f}?v=${version}`; // a new version after each restart, so browsers fetch changed files

export const unreadMessages = id => val(`SELECT COUNT(*) FROM conversations c WHERE (c.a_id=?1 OR c.b_id=?1)
  AND EXISTS(SELECT 1 FROM messages m WHERE m.conv_id=c.id AND m.sender_id<>?1 AND m.id > COALESCE((SELECT last_id FROM conv_reads r WHERE r.conv_id=c.id AND r.user_id=?1), 0))`, id);
const count = n => n ? html` <b class="count">${n > 99 ? '99+' : n}</b>` : '';

export function page(c, title, body, { active = '', wide = true, description = '', head = '' } = {}) {
  const u = c.user;
  const nav = (href, label, key, cls = '') => html`<a href="${href}" class="${(cls + (active === key ? ' active' : '')).trim()}"${active === key ? raw(' aria-current="page"') : ''}>${label}</a>`;
  const links = [['/buy', 'Buy'], ['/games', 'Browse'], ['/sellers', 'Sellers'], ['/prices', 'Price guide'], ['/requests', 'Requests'], ['/guarantee', 'Money back guarantee'], ['/how-it-works', 'How it works'], ['/fees', 'Fees'], ['/news', 'News'], ['/help', 'Help'], ['/support', 'Support'], ['/terms', 'Terms'], ['/privacy', 'Privacy'], ['/pages', 'All pages']];
  const cart = u ? val('SELECT COUNT(*) FROM cart WHERE user_id=?', u.id) : 0;
  const contact = setting('support_contact') ? contactLink() : '';
  return '<!DOCTYPE html>\n' + html`<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · ${config.siteName}</title>
<meta name="theme-color" content="#ffffff">
<meta name="description" content="${description || 'Buy and sell game currency, items, accounts and boosting. Every order is covered by a money back guarantee.'}">
<link rel="canonical" href="${config.siteUrl}${c.path}">${setting('google_verification') ? html`<meta name="google-site-verification" content="${setting('google_verification')}">` : ''}${head}
<meta property="og:type" content="website"><meta property="og:site_name" content="RocketMart">
<meta property="og:title" content="${c.path === '/' ? 'RocketMart' : title}"><meta property="og:description" content="${description || 'Buy and sell game currency, items, accounts and boosting. You get your money back if the seller doesn\'t deliver.'}">
<meta property="og:url" content="${config.siteUrl}${c.path}"><meta property="og:image" content="${config.siteUrl}/assets/embed.png">
<meta property="og:image:width" content="1280"><meta property="og:image:height" content="720"><meta property="og:image:alt" content="RocketMart logo"><meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="${asset('style.css')}"><link rel="stylesheet" href="${asset('market.css')}"><link rel="stylesheet" href="${asset('theme.css')}">
<link rel="icon" type="image/png" href="${asset('favicon.png')}"><link rel="apple-touch-icon" href="${asset('icon.png')}">
</head><body>
<div class="sky" aria-hidden="true"></div>
<header class="topbar"><div class="wrap">
<a class="brand" href="/"><img src="${asset('icon.png')}" alt="" width="52" height="52"><img class="brand-name" src="${asset('logo-text.png')}" alt="RocketMart" width="139" height="21"></a>
<button class="menu-btn" type="button" aria-expanded="false">Menu</button>
<nav>
${nav('/buy', 'Buy', 'buy')}${nav('/games', 'Browse', 'browse')}${nav('/requests', 'Requests', 'requests')}${nav('/sell', 'Sell', 'sell')}
<form class="nav-search" action="/search" role="search"><input type="search" name="q" placeholder="Search" aria-label="Search products" autocomplete="off" maxlength="80" value="${c.path === '/search' ? c.q.q || '' : ''}"></form>
${u ? html`${cart ? nav('/cart', html`Cart${count(cart)}`, 'cart') : ''}${nav('/orders', 'Orders', 'orders')}${nav('/messages', html`Messages${count(unreadMessages(u.id))}`, 'messages')}${u.role === 'admin' ? nav('/admin', 'Admin', 'admin') : ''}
${nav('/wallet', money(u.balance), 'wallet', 'balance')}${nav('/account', html`<img class="face" src="/icons/user/${u.username}.svg" alt="">${u.username}${count(val('SELECT COUNT(*) FROM notifications WHERE user_id=? AND seen=0', u.id))}`, 'account', 'me')}`
    : html`${nav('/guarantee', 'Guarantee', 'guarantee')}${nav('/login', 'Sign in', 'login', 'btn')}`}
</nav></div></header><main class="wrap">
${c.flashes.map(([type, msg]) => html`<div class="flash ${type === 'error' ? 'error' : 'success'}" role="${type === 'error' ? 'alert' : 'status'}">${msg}</div>`)}
${wide ? body : html`<div class="narrow">${body}</div>`}
</main><footer class="foot"><div class="wrap"><p class="foot-links">${links.map(([h, l]) => html`<a href="${h}">${l}</a> `)}</p>
<p>© ${new Date().getFullYear()} ${config.siteName}${contact ? html` · ${contact}` : ''} · Not affiliated with any game or publisher named here.</p></div></footer>
<script src="${asset('picker.js')}"></script><script src="${asset('app.js')}"></script><script src="${asset('nav.js')}"></script>${turnstileOn() ? html`<script src="${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit&amp;onload=rmHumanCheck" async defer></script>` : ''}</body></html>`;
}

// ---- Pieces used on many pages ----

export const kindIcon = k => html`<img class="logo" src="/assets/icons/${k}.webp" alt="" width="18" height="18">`;
export const gameIcon = (slug, cls = 'logo') => html`<img class="${cls}" src="/icons/game/${slug}" alt="" width="18" height="18">`;
export const offerImage = (o, cls = 'thumb') => o.image
  ? html`<img class="${cls}" src="/uploads/${o.image}" alt="" loading="lazy">`
  : html`<span class="${cls} art"><img src="/icons/game/${o.slug}" alt=""></span>`;

export const online = t => isOnline(t) ? html`<span class="dot">Online</span>` : html`<span class="muted">Seen ${ago(t)}</span>`;
export const rating = s => s.reviews ? `${Math.round(s.good / s.reviews * 100)}% positive` : 'No reviews yet';
export const seller = o => html`<a href="/u/${o.username}">${o.username}</a>${o.verified ? html` <img class="tick" src="/assets/icons/verified.webp" alt="Verified" title="Identity checked by staff" width="18" height="18">` : ''}`;
export const sellerLine = o => html`${seller(o)}<small class="line muted">${rating(o)} · ${plural(o.sales, 'sale')}</small>`;
export const delivery = o => o.instant ? html`<span class="pos">Instant</span>` : html`Within ${hoursText(o.hours)}`;
export const priceText = o => hasPrice(o) ? money(o.price) : 'Price coming soon';
export const price = o => html`<strong class="price">${priceText(o)}</strong>${hasPrice(o) ? html`<small class="line muted">per ${o.unit}</small>` : ''}`;

/** Product cards: the name on top, the game's icon in the middle, and the price and seller below. */
export const offerCards = (rows, { game = true } = {}) => html`<ul class="cards">${rows.map(o => html`<li>
  <a class="card" href="/offer/${o.id}" title="${o.title}"><span class="card-name"><b>${o.title}</b></span><span class="card-art"><img src="/icons/game/${o.slug}" alt="${o.game}" width="96" height="96" loading="lazy"></span></a>
  <p class="card-price"><strong class="price">${priceText(o)}</strong>${hasPrice(o) ? html` <span class="muted">per ${o.unit}</span>` : ''}</p>
  <p class="muted">${game ? o.game + ' · ' : ''}${o.category}${o.platform ? ' · ' + o.platform : ''}${o.featured ? html` · <span class="featured">Featured</span>` : ''}</p>
  <p class="muted">${seller(o)} · ${rating(o)}</p>
  <p class="muted">${isOnline(o.last_seen) ? html`<span class="dot">Online</span>` : 'Offline, can\'t buy now'}</p>
  <p class="muted">${soldOut(o) ? html`<b class="neg">Sold out</b>` : html`${delivery(o)} · ${num(o.stock)} in stock`}</p></li>`)}</ul>`;

export function address(c, changes = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...c.q, ...changes })) if (v !== '' && v != null) q.set(k, v);
  const s = q.toString();
  return c.path + (s ? '?' + s : '');
}
export const pager = (c, r) => r.pages < 2 ? '' : html`<nav class="pager" aria-label="Pages">
  ${r.page > 1 ? html`<a data-turn href="${address(c, { page: r.page - 1 })}">Previous</a>` : html`<span></span>`}<span class="muted">Page ${r.page} of ${r.pages}</span>
  ${r.page < r.pages ? html`<a data-turn href="${address(c, { page: r.page + 1 })}">Next</a>` : html`<span></span>`}</nav>`;
/** The support contact from Settings. An email address becomes a link that opens the person's email app. */
export const contactLink = () => { const c = setting('support_contact'); return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(c) ? html`<a href="mailto:${c}">${c}</a>` : c; };
export const options = (list, chosen) => list.map(([v, l, icon]) => html`<option value="${v}"${String(v) === String(chosen ?? '') ? raw(' selected') : ''}${icon ? html` data-logo="${icon}"` : ''}>${l}</option>`);
export const checked = v => v ? raw(' checked') : '';

const STATUS = { paid: ['Waiting for delivery', 'pending'], delivered: ['Delivered', 'in-progress'], completed: ['Completed', 'completed'], disputed: ['In dispute', 'failed'], refunded: ['Refunded', ''], canceled: ['Canceled', ''], pending: ['Waiting for review', 'pending'], rejected: ['Not accepted', 'failed'] };
export const status = s => html`<span class="status ${STATUS[s]?.[1] || ''}">${STATUS[s]?.[0] || s[0].toUpperCase() + s.slice(1)}</span>`;
export const review = r => html`<li><p class="muted"><span class="${r.good ? 'pos' : 'neg'}">${r.good ? 'Positive' : 'Negative'}</span> · ${r.username} · ${ago(r.created_at)}${r.title ? html` · ${r.title}` : ''}</p>${r.text ? html`<p>${r.text}</p>` : ''}${r.reply ? html`<p class="reply"><b>Seller's answer:</b> ${r.reply}</p>` : ''}</li>`;
export const subnav = (c, items, label) => html`<nav class="subnav" aria-label="${label}">${items.map(([href, text, n]) => { const on = c.path === href || (items[0][0] !== href && c.path.startsWith(href + '/')); return html`<a href="${href}" class="${on ? 'active' : ''}"${on ? raw(' aria-current="page"') : ''}>${text}${count(n)}</a>`; })}</nav>`;
/** Game and category fields. The categories follow the chosen game (see categories() in app.js). */
export function gamePicker(v) {
  const list = games().map(g => ({ ...g, kinds: kindsOf(g.id).map(k => [k.kind, k.label]) })), chosen = list.find(g => String(g.id) === String(v.game));
  return html`<div class="pair" data-categories="${JSON.stringify(Object.fromEntries(list.map(g => [g.id, g.kinds])))}">
<label>Game<select name="game" required>${options([['', 'Choose a game'], ...list.map(g => [g.id, g.name, '/icons/game/' + g.slug])], v.game)}</select></label>
<label>Category<select name="category" required>${options([['', chosen ? 'Choose a category' : 'Choose a game first'], ...(chosen?.kinds || [])], v.category)}</select></label></div>`;
}
/** A one-button form. */
export const act = (c, url, label, { cls = 'link-btn', ask = '', fields = {} } = {}) => html`<form method="post" action="${url}" class="inline"${ask ? html` data-ask="${ask}"` : ''}>${c.csrf}${Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}<button class="${cls}">${label}</button></form>`;
