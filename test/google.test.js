// Sign in with Google against a fake Google that runs inside this test, plus the product limit, deleting and banning.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

// The fake Google. `person` is who signs in next, `claims` lets a test spoil the answer.
let person = { sub: 'g-1', email: 'ana@gmail.com', given_name: 'Ana' }, extra = {};
const codes = new Map();
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const b = Object.fromEntries(new URLSearchParams(body)), c = codes.get(b.code);
    const send = (d, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (!c || b.client_secret !== 'shh' || b.client_id !== 'cid' || b.grant_type !== 'authorization_code') return send({ error: 'invalid_grant' }, 400);
    if (crypto.createHash('sha256').update(b.code_verifier || '').digest('base64url') !== c.challenge) return send({ error: 'invalid_grant' }, 400);
    codes.delete(b.code);
    send({ id_token: b64({ alg: 'RS256' }) + '.' + b64({ iss: 'https://accounts.google.com', aud: 'cid', exp: Date.now() / 1000 + 600, nonce: c.nonce, email_verified: true, ...c.person, ...extra }) + '.sig' });
  });
});
await new Promise(r => fake.listen(47697, '127.0.0.1', r));

process.env.DB_PATH = ':memory:';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rocketmart-google-'));
Object.assign(process.env, { HOST: '127.0.0.1', PORT: '47616', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'shh', GOOGLE_AUTH_URL: 'https://accounts.google.test/auth', GOOGLE_TOKEN_URL: 'http://127.0.0.1:47697/token', ADMIN_EMAILS: 'Owner@Gmail.com' });
const { server } = await import('../server.js');
const db = await import('../lib/db.js');
if (!server.listening) await new Promise(r => server.once('listening', r));
db.run('DELETE FROM offers'); db.run('DELETE FROM users WHERE house=1'); // these tests start without the site's own boosts (see boosts.test.js)
const base = 'http://127.0.0.1:47616';
test.after(() => { server.close(); server.closeAllConnections(); fake.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

class Browser {
  jar = {};
  async go(url, body) {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams({ csrf: this.csrf, ...body }), headers: { cookie: Object.entries(this.jar).map(([k, v]) => k + '=' + v).join('; ') } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(), m = text.match(/name="csrf" value="([^"]+)"/);
    this.csrf = m ? m[1] : this.jar.rm_form || this.csrf;
    this.flash = this.jar.rm_flash ? Buffer.from(this.jar.rm_flash, 'base64url').toString() : '';
    return { status: r.status, to: r.headers.get('location'), text };
  }
  /** Goes to Google and back, the way a browser would, and says where the site sent it. */
  async google(link = false, spoil = null) {
    await this.go('/login');
    const to = new URL((await this.go('/auth/google?next=/buy' + (link ? '&link=1' : ''))).to);
    assert.equal(to.origin + to.pathname, 'https://accounts.google.test/auth');
    assert.equal(to.searchParams.get('redirect_uri'), 'https://rocketmart.lol/auth/google/callback');
    const code = crypto.randomUUID();
    codes.set(code, { challenge: to.searchParams.get('code_challenge'), nonce: to.searchParams.get('nonce'), person });
    return (await this.go(`/auth/google/callback?code=${code}&state=${spoil === 'state' ? 'wrong' : to.searchParams.get('state')}`)).to;
  }
  get me() { return db.get('SELECT * FROM users WHERE id=(SELECT user_id FROM sessions ORDER BY rowid DESC LIMIT 1)'); }
}
const signedIn = async b => (await b.go('/account')).status === 200;

test('a new person signs up with Google, chooses a username, and comes back later with one press', async () => {
  const ana = new Browser();
  const login = (await ana.go('/login')).text;
  assert.ok(login.includes('Continue with Google') && !login.includes('type="password"'));
  assert.equal((await ana.go('/register')).to, '/login');
  assert.equal(await ana.google(), '/welcome');
  assert.ok(!await signedIn(ana), 'not before they chose a username');
  const page = (await ana.go('/welcome')).text;
  assert.ok(page.includes('ana@gmail.com') && page.includes('value="Ana"'));
  await ana.go('/welcome', { username: 'admin_ana', agree: '1' });
  assert.ok(!await signedIn(ana), 'reserved names are refused');
  assert.equal((await ana.go('/welcome', { username: 'ana_plays', agree: '1' })).to, '/buy');
  const u = db.get(`SELECT * FROM users WHERE username='ana_plays'`);
  assert.equal(u.email, 'ana@gmail.com'); assert.equal(u.google_sub, 'g-1'); assert.equal(u.has_password, 0);

  const again = new Browser();
  assert.equal(await again.google(), '/buy');
  assert.ok(await signedIn(again)); assert.equal(db.val('SELECT COUNT(*) FROM users WHERE google_sub=?', 'g-1'), 1);

  assert.ok((await again.go('/account/security')).text.includes('You sign in with Google as'));

  person = { sub: 'g-owner', email: 'owner@gmail.com', given_name: 'Owner' };
  const owner = new Browser();
  await owner.google(); await owner.go('/welcome', { username: 'the_owner', agree: '1' });
  assert.equal(db.val(`SELECT role FROM users WHERE username='the_owner'`), 'admin', 'ADMIN_EMAILS makes the owner staff');
  assert.equal((await owner.go('/admin')).status, 200);
});

test('an account from before Google is found by its email, and a spoiled answer is refused', async () => {
  db.insert('users', { email: 'Bob@gmail.com', username: 'bob', pass: 'unknown:' + Math.random().toString(16).slice(2), created_at: Date.now(), last_seen: Date.now() });
  person = { sub: 'g-2', email: 'bob@gmail.com', given_name: 'Bob' };
  assert.equal(await new Browser().google(), '/buy');
  assert.equal(db.val(`SELECT google_sub FROM users WHERE username='bob'`), 'g-2');
  person = { sub: 'g-other', email: 'bob@gmail.com' };
  const other = new Browser();
  assert.equal(await other.google(), '/login', 'another Google account with the same email can\'t take it');
  assert.ok(!await signedIn(other));

  person = { sub: 'g-3', email: 'eve@gmail.com' };
  for (const [what, spoil] of [['wrong state', 'state'], ['other site', { aud: 'someone-else' }], ['old answer', { exp: 1 }], ['unverified email', { email_verified: false }], ['wrong issuer', { iss: 'https://evil.test' }]]) {
    extra = typeof spoil === 'object' ? spoil : {};
    const eve = new Browser();
    assert.equal(await eve.google(false, spoil), '/login', what);
    assert.ok(!eve.jar.rm_welcome && !await signedIn(eve), what);
  }
  extra = {};
  db.run(`UPDATE users SET banned=1 WHERE username='bob'`);
  person = { sub: 'g-2', email: 'bob@gmail.com' };
  const banned = new Browser();
  assert.equal(await banned.google(), '/login'); assert.match(banned.flash, /banned/);
});

test('sellers can have 15 products, and staff can delete products and ban people', async () => {
  const boss = new Browser(), sam = new Browser();
  const auth = await import('../lib/auth.js');
  for (const [b, name] of [[boss, 'boss'], [sam, 'sam']]) { b.jar.rm_session = auth.startSession(db.insert('users', { email: name + '@example.com', username: name, pass: 'unknown:' + Math.random().toString(16).slice(2), google_sub: 'g-' + name, created_at: Date.now(), last_seen: Date.now() })); await b.go('/'); }
  db.run(`UPDATE users SET role='admin' WHERE username='boss'`); db.run(`UPDATE users SET seller='approved' WHERE username='sam'`);
  const game = String(db.val(`SELECT id FROM games WHERE slug='roblox'`)), offer = n => ({ game, category: 'items', title: 'Test sword number ' + n, description: 'A very nice test sword.', unit: 'item', price: '1.00', way: 'manual', stock: '5', hours: '24', min_qty: '1' });
  let last;
  for (let i = 1; i <= 16; i++) last = await sam.go('/sell/offers/new', offer(i));
  const count = () => db.val(`SELECT COUNT(*) FROM offers WHERE status<>'deleted'`);
  assert.equal(count(), 15); assert.match(last.text, /up to 15 products/);
  assert.ok((await sam.go('/sell/offers')).text.includes('15 of 15 products'));

  const id = db.val('SELECT id FROM offers ORDER BY id LIMIT 1');
  assert.equal((await sam.go('/admin/offers/' + id, { to: 'deleted' })).status, 404, 'only staff');
  await boss.go('/admin/offers/' + id, { to: 'deleted' });
  assert.equal(db.val('SELECT status FROM offers WHERE id=?', id), 'deleted'); assert.equal(count(), 14);
  assert.ok(db.get(`SELECT 1 FROM notifications WHERE text LIKE 'Staff deleted your product%'`));
  await sam.go('/sell/offers/new', offer(17)); assert.equal(count(), 15, 'a deleted one frees a place');

  const samId = db.val(`SELECT id FROM users WHERE username='sam'`);
  assert.ok((await boss.go('/admin/users')).text.includes(`/admin/users/${samId}/ban`));
  await boss.go(`/admin/users/${samId}/ban`, {});
  assert.equal(db.val('SELECT banned FROM users WHERE id=?', samId), 1);
  assert.equal((await sam.go('/account')).status, 303, 'signed out');
  person = { sub: 'g-sam', email: 'sam@example.com' };
  const back = new Browser();
  assert.equal(await back.google(), '/login'); assert.match(back.flash, /banned/);
  await boss.go(`/admin/users/${samId}/ban`, {});
  assert.equal(db.val('SELECT banned FROM users WHERE id=?', samId), 0);
  assert.equal((await new Browser().go('/')).text.includes('Products for sale'), true);
});
