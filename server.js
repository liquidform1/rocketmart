import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import config from './config.js';
import { get, val } from './lib/db.js';
import { UserError, html, token, localPath, csv, device } from './lib/util.js';
import { userFromSession } from './lib/auth.js';
import { avatarSvg } from './lib/catalog.js';
import { page } from './lib/layout.js';
import { tick } from './lib/market.js';
import publicRoutes from './routes/public.js';
import accountRoutes from './routes/account.js';
import orderRoutes from './routes/orders.js';
import sellerRoutes from './routes/seller.js';
import adminRoutes from './routes/admin.js';
import shopRoutes from './routes/shop.js';
import securityRoutes from './routes/security.js';
import supportRoutes from './routes/support.js';
import studioRoutes from './routes/studio.js';
import staffRoutes from './routes/staff.js';
import apiRoutes from './routes/api.js';
import cryptoRoutes from './routes/crypto.js';
import googleRoutes from './routes/google.js';
import boostRoutes from './routes/boosts.js';
import { boostTick, startBoosts } from './lib/tokenu.js';
import { cryptoTick } from './lib/crypto.js';
import { turnstileOn, TURNSTILE_ORIGIN } from './lib/turnstile.js';

const MAX_BODY = 2 * 1024 * 1024;
const routes = [];
const add = method => (pattern, need, fn) => {
  if (!fn) { fn = need; need = null; }
  const names = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => (names.push(n), '([^/]+)')) + '$');
  routes.push({ method, re, names, need, fn });
};
const app = { get: add('GET'), post: add('POST') };
for (const r of [cryptoRoutes, googleRoutes, boostRoutes, publicRoutes, accountRoutes, shopRoutes, securityRoutes, supportRoutes, orderRoutes, studioRoutes, sellerRoutes, staffRoutes, adminRoutes, apiRoutes]) r(app);

const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

function sendFile(res, dir, name, cache) {
  const root = path.resolve(dir), file = path.resolve(root, name), type = TYPES[path.extname(file)];
  if (!file.startsWith(root + path.sep) || !type) return false;
  let data;
  try { data = fs.readFileSync(file); } catch { return false; }
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache });
  res.end(data);
  return true;
}
function sendSvg(res, body) {
  res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' });
  res.end(body);
}
function assets(res, p) {
  if (p.startsWith('/assets/')) return sendFile(res, path.join(config.root, 'public'), p.slice(8), 'public, max-age=86400');
  if (p.startsWith('/uploads/')) return sendFile(res, path.join(config.dataDir, 'uploads'), p.slice(9), 'public, max-age=31536000, immutable');
  let m;
  if (p === '/favicon.ico') return sendFile(res, path.join(config.root, 'public'), 'favicon.ico', 'public, max-age=86400');
  if (m = p.match(/^\/icons\/game\/([\w-]+)$/)) {
    const g = get('SELECT icon FROM games WHERE slug=?', m[1]), cache = 'public, max-age=3600';
    if (g?.icon) return sendFile(res, path.join(config.dataDir, 'uploads'), g.icon, cache);
    return ['.webp', '.svg', '.png'].some(x => sendFile(res, path.join(config.root, 'public', 'games'), m[1] + x, cache));
  }
  if (m = p.match(/^\/icons\/user\/(\w{1,20})\.svg$/)) return sendSvg(res, avatarSvg(m[1])), true;
  return false;
}

function readBody(req) {
  return new Promise((ok, no) => {
    const parts = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { no(new UserError('That was too large to send.')); req.resume(); parts.length = 0; } else parts.push(c); });
    req.on('end', () => ok(Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString('utf8')))));
    req.on('error', no);
  });
}
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

class Context {
  constructor(req, res, url) {
    this.req = req; this.res = res; this.url = url; this.path = url.pathname;
    this.q = Object.fromEntries(url.searchParams); this.b = {}; this.p = {};
    this.set = [];
    this.cookies = {};
    for (const x of (req.headers.cookie || '').split(';')) { const i = x.indexOf('='); if (i > 0) this.cookies[x.slice(0, i).trim()] = x.slice(i + 1).trim(); }
    this.https = config.trustProxy && req.headers['x-forwarded-proto'] === 'https';
    this.ip = (config.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim()) || req.socket.remoteAddress;
    this.agent = device(req.headers['user-agent']);
    this.user = userFromSession(this.cookies.rm_session);
    this.csrfToken = /^[\w-]{30,}$/.test(this.cookies.rm_form || '') ? this.cookies.rm_form : this.newCsrf();
    this.csrf = html`<input type="hidden" name="csrf" value="${this.csrfToken}">`;
    this.flashes = [];
    try { if (this.cookies.rm_flash) this.flashes = JSON.parse(Buffer.from(this.cookies.rm_flash, 'base64url')); } catch { /* ignore a broken cookie */ }
    if (!Array.isArray(this.flashes)) this.flashes = [];
  }
  cookie(name, value, maxAge) { this.set.push(`${name}=${value}; Path=/; HttpOnly; SameSite=Lax${this.https ? '; Secure' : ''}${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`); }
  newCsrf() { const t = token(); this.cookie('rm_form', t); return this.csrfToken = t; }
  flash(type, msg) { this.flashes.push([type, msg]); }
  send(status, type, body, headers = {}) {
    this.done = true;
    if (this.set.length) headers['Set-Cookie'] = this.set;
    this.res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
    this.res.end(body);
  }
  redirect(to) {
    if (this.flashes.length) this.cookie('rm_flash', Buffer.from(JSON.stringify(this.flashes)).toString('base64url'), 60);
    this.send(303, 'text/plain', '', { Location: to });
  }
  /** Back to the page the form was on. */
  back(fallback = '/') {
    let to = fallback;
    try { const r = new URL(this.req.headers.referer); if (r.host === this.req.headers.host) to = localPath(r.pathname + r.search); } catch { /* no referrer */ }
    this.redirect(to);
  }
  json(data) { this.send(200, 'application/json', JSON.stringify(data)); }
  /** A file to save. Rows become a CSV that opens in any spreadsheet, and anything else becomes JSON. */
  download(name, data, rows = false) { this.send(200, rows ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8', rows ? csv(data) : JSON.stringify(data, null, 2), { 'Content-Disposition': `attachment; filename="${name}"` }); }
  page(title, body, opts = {}) {
    if (this.cookies.rm_flash) this.cookie('rm_flash', '', 0);
    this.send(opts.status || 200, 'text/html; charset=utf-8', page(this, title, body, opts));
  }
  missing(msg = 'That page doesn\'t exist. It may have been removed.') {
    this.page('Not found', html`<h1>Not found</h1><p>${msg}</p><p><a href="/games">Browse the marketplace</a></p>`, { status: 404 });
  }
}

async function handle(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  // Cloudflare's script and its box (a frame) are the only things from elsewhere, and only when Turnstile is on.
  const cf = turnstileOn() ? `; script-src 'self' ${TURNSTILE_ORIGIN}; frame-src ${TURNSTILE_ORIGIN}` : '';
  // The sign-in form sends the browser on to Google, and browsers check where a form ends up, not only where it starts.
  const signIn = config.google.id ? ' ' + new URL(config.google.authUrl).origin : '';
  res.setHeader('Content-Security-Policy', `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'${signIn}; frame-ancestors 'none'${cf}`);
  let url, p;
  try { url = new URL(req.url, 'http://x'); p = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end('Bad address'); return; }
  if (p === '/health') { val('SELECT 1'); res.writeHead(200).end('ok'); return; }
  const method = req.method === 'HEAD' ? 'GET' : req.method;
  if (method === 'GET' && assets(res, p)) return;

  const c = new Context(req, res, url);
  let found;
  for (const r of routes) { const m = r.method === method && p.match(r.re); if (m) { found = r; r.names.forEach((n, i) => { c.p[n] = m[i + 1]; }); break; } }
  if (!found) return c.missing();
  try {
    if (method === 'POST') {
      let origin = true;
      if (req.headers.origin) try { origin = new URL(req.headers.origin).host === req.headers.host; } catch { origin = false; }
      c.b = await readBody(req);
      if (!origin || !same(c.b.csrf, c.csrfToken)) { c.flash('error', 'That form had expired. Please try again.'); return c.back(); }
    }
    if (found.need && !c.user) return c.redirect('/login?next=' + encodeURIComponent(method === 'GET' ? url.pathname + url.search : '/'));
    if (found.need === 'admin' && c.user.role !== 'admin') return c.missing();
    if (found.need === 'seller' && c.user.seller !== 'approved') return c.redirect('/sell');
    await found.fn(c);
    if (!c.done) throw new Error('No answer was sent for ' + p);
  } catch (e) {
    if (c.done) { console.error(e); return; }
    if (e instanceof UserError) { c.flash('error', e.message); if (method === 'POST') return c.back(); return c.page('Something\'s not right', html`<h1>Something's not right</h1><p><a href="/">Go to the home page</a></p>`, { status: 400 }); }
    console.error(e);
    c.page('Something went wrong', html`<h1>Something went wrong</h1><p>It's a problem on our side. Please try again in a moment.</p>`, { status: 500 });
  }
}

if (!val('SELECT COUNT(*) FROM games')) (await import('./lib/starter-games.js')).addGames();

export const server = http.createServer((req, res) => handle(req, res).catch(e => { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); }));
server.listen(config.port, config.host, () => console.log(`${config.siteName} is running at http://localhost:${server.address().port}`));
tick();
setInterval(tick, 30e3).unref();
setInterval(() => cryptoTick().catch(e => console.error('Crypto check:', e.message)), 30e3).unref();
startBoosts();
setInterval(() => boostTick().catch(e => console.error('Boost check:', e.message)), 30e3).unref();
