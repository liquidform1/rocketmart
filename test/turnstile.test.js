// Cloudflare Turnstile (the "verify you are human" box) against a stand-in for Cloudflare's checking service.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// The stand-in. "good" passes, "down" acts as if Cloudflare didn't answer, anything else fails.
const asked = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const b = Object.fromEntries(new URLSearchParams(body));
    asked.push(b);
    if (b.response === 'down') return req.socket.destroy();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(b.secret === 'cf-secret' && b.response === 'good' ? { success: true, hostname: 'rocketmart.lol' } : { success: false, 'error-codes': ['invalid-input-response'] }));
  });
});
await new Promise(r => fake.listen(47696, '127.0.0.1', r));

process.env.DB_PATH = ':memory:';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rocketmart-turnstile-'));
Object.assign(process.env, { HOST: '127.0.0.1', PORT: '47617', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'shh', TURNSTILE_SITE_KEY: 'cf-site', TURNSTILE_SECRET_KEY: 'cf-secret', TURNSTILE_VERIFY_URL: 'http://127.0.0.1:47696/siteverify' });
const { server } = await import('../server.js');
const db = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
if (!server.listening) await new Promise(r => server.once('listening', r));
const base = 'http://127.0.0.1:47617';
test.after(() => { server.close(); server.closeAllConnections(); fake.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

class Browser {
  jar = {};
  async go(url, body) {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams({ csrf: this.csrf, ...body }), headers: { cookie: Object.entries(this.jar).map(([k, v]) => k + '=' + v).join('; ') } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(), m = text.match(/name="csrf" value="([^"]+)"/);
    this.csrf = m ? m[1] : this.jar.rm_form || this.csrf;
    this.flash = this.jar.rm_flash ? Buffer.from(this.jar.rm_flash, 'base64url').toString() : '';
    return { status: r.status, to: r.headers.get('location') || '', text, csp: r.headers.get('content-security-policy') };
  }
}

test('signing in goes through the human check first', async () => {
  const b = new Browser(), page = await b.go('/login');
  assert.ok(page.text.includes('class="human-check" data-sitekey="cf-site" data-action="signin"'));
  assert.ok(page.text.includes('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&amp;onload=rmHumanCheck'));
  assert.match(page.csp, /script-src 'self' https:\/\/challenges\.cloudflare\.com; frame-src https:\/\/challenges\.cloudflare\.com/);
  assert.match(page.csp, /form-action 'self' https:\/\/accounts\.google\.com;/, 'the sign-in form may lead on to Google, and only there');
  assert.equal((await b.go('/auth/google?next=/buy')).to, '/login?next=%2Fbuy', 'no way around the form');

  assert.equal((await b.go('/auth/google', { next: '/buy' })).to, '/login?next=%2Fbuy', 'no check, no Google');
  assert.match(b.flash, /verify you are human/);
  assert.equal((await b.go('/auth/google', { next: '/buy', 'cf-turnstile-response': 'bot' })).to, '/login?next=%2Fbuy');
  const ok = await b.go('/auth/google', { next: '/buy', 'cf-turnstile-response': 'good' });
  assert.match(ok.to, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  assert.deepEqual(asked.at(-1), { secret: 'cf-secret', response: 'good', remoteip: '127.0.0.1' });
  assert.equal((await b.go('/auth/google', { next: '//evil.example', 'cf-turnstile-response': 'down' })).to.startsWith('https://accounts.google.com/'), true, 'if Cloudflare is down, people can still sign in');
});

test('new support tickets and requests need the check too', async () => {
  const b = new Browser();
  b.jar.rm_session = auth.startSession(db.insert('users', { email: 'ana@gmail.com', username: 'ana', pass: 'unknown:1', google_sub: 'g-ana', created_at: Date.now(), last_seen: Date.now() }));
  assert.ok((await b.go('/support')).text.includes('data-action="support"'));
  const ticket = { topic: 'Something else', subject: 'Hello there', text: 'I have a question about selling.' };
  await b.go('/support', ticket);
  assert.equal(db.val('SELECT COUNT(*) FROM support_tickets'), 0);
  await b.go('/support', { ...ticket, 'cf-turnstile-response': 'good' });
  assert.equal(db.val('SELECT COUNT(*) FROM support_tickets'), 1);

  assert.ok((await b.go('/requests/new')).text.includes('data-action="request"'));
  const r = await b.go('/requests/new', { game: '1', category: 'items', title: 'Looking for a sword', details: 'A strong sword, delivered today please.', budget: '5' });
  assert.ok(r.text.includes('verify you are human')); assert.equal(db.val('SELECT COUNT(*) FROM requests'), 0);
});
