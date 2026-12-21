// Runs the real server on a spare port with an empty throwaway database, and uses it like a browser would.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DB_PATH = ':memory:';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rocketmart-'));
process.env.HOST = '127.0.0.1';
process.env.PORT = '47613';
const { server } = await import('../server.js');
const db = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const market = await import('../lib/market.js');
const { checkName } = await import('../lib/moderation.js');
const totp = await import('../lib/totp.js');
const { cartOf } = await import('../lib/shop.js');
const { csv } = await import('../lib/util.js');
const { DAY, HOUR, setMessageWait } = await import('../lib/util.js');
setMessageWait(0); // one test below checks the wait itself
if (!server.listening) await new Promise(r => server.once('listening', r));
db.run('DELETE FROM offers'); db.run('DELETE FROM users WHERE house=1'); // these tests start without the site's own boosts (see boosts.test.js)
const base = 'http://127.0.0.1:47613';
test.after(() => { server.close(); server.closeAllConnections(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

class Browser {
  jar = {};
  async go(url, body, headers = {}) {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams({ csrf: this.csrf, ...body }), headers: { cookie: Object.entries(this.jar).map(([k, v]) => k + '=' + v).join('; '), ...headers } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(), m = text.match(/name="csrf" value="([^"]+)"/);
    this.csrf = m ? m[1] : this.jar.rm_form || this.csrf;
    return { status: r.status, to: r.headers.get('location'), text };
  }
  /** Everyone signs in with Google, which test/google.test.js covers. Here people simply have an account and are signed in. */
  async join(name) {
    const friend = this.jar.rm_friend && db.val('SELECT id FROM users WHERE username=?', this.jar.rm_friend);
    this.id = db.insert('users', { email: name + '@example.com', username: name, pass: 'unknown:' + Math.random().toString(16).slice(2), google_sub: 'g-' + name, created_at: Date.now(), last_seen: Date.now(), referred_by: friend || null });
    this.jar.rm_session = auth.startSession(this.id, 'test');
    await this.go('/');
    return this;
  }
  get balance() { return db.val('SELECT balance FROM users WHERE id=?', this.id); }
}
const order = code => db.get('SELECT * FROM orders WHERE code=?', code);
const balanced = () => assert.equal(market.books().off, 0, 'the books must balance');

const boss = await new Browser().join('boss'), buyer = await new Browser().join('buyer'), seller = await new Browser().join('seller'), other = await new Browser().join('other');
db.run(`UPDATE users SET role='admin' WHERE id=?`, boss.id);
const game = db.get(`SELECT id FROM games WHERE slug='roblox'`).id;
const offer = { game: String(game), category: 'items', title: 'A test sword', description: 'A very nice test sword.', unit: 'item', price: '10.00', way: 'manual', stock: '50', hours: '24', min_qty: '1' };
let manual, instant;
const approve = (id, rev = '1') => boss.go('/admin/offers/' + id, { to: 'active', rev });

test('a seller applies, is approved and lists offers', async () => {
  assert.equal((await seller.go('/sell/offers/new', offer)).to, '/sell');
  await seller.go('/sell/apply', { note: 'I sell things that I found myself.', country: 'Spain', agree: '1' });
  assert.equal(db.val('SELECT seller FROM users WHERE id=?', seller.id), 'approved', 'anyone can start selling straight away');
  db.run(`UPDATE users SET seller='rejected' WHERE id=?`, other.id);
  await other.go('/sell/apply', { agree: '1' });
  assert.equal(db.val('SELECT seller FROM users WHERE id=?', other.id), 'rejected', 'someone staff stopped stays stopped');
  db.run(`UPDATE users SET seller='none' WHERE id=?`, other.id);
  assert.equal((await seller.go(`/admin/sellers/${seller.id}`, { to: 'approved' })).status, 404);
  await boss.go(`/admin/sellers/${seller.id}`, { to: 'approved' });
  let r = await seller.go('/sell/offers/new', offer);
  assert.match(r.to, /^\/offer\/\d+$/); manual = r.to;
  r = await seller.go('/sell/offers/new', { ...offer, title: 'Instant <b>code</b>', way: 'instant', codes: 'CODE-1\nCODE-2\nCODE-2\n', bulk_qty: '2', bulk_pct: '10' });
  instant = r.to;
  assert.equal((await buyer.go(instant)).status, 404, 'hidden until staff approve it');
  await seller.go('/sell/offers/1/toggle', {}); await seller.go('/sell/offers/1/toggle', {});
  assert.equal(db.val('SELECT status FROM offers WHERE id=1'), 'pending', 'a seller can\'t approve their own product');
  await approve(1); await approve(2);
  const page = (await buyer.go(instant)).text;
  assert.ok(page.includes('Instant &lt;b&gt;code&lt;/b&gt;') && !page.includes('<b>code</b>'));
  assert.ok(!page.includes('CODE-1'));
});

test('product names are moderated', async () => {
  for (const bad of ['Hacked Roblox account', 'join discord.gg/abc for robux', 'f.u.c.k this sword', 'sh1t sword', 'CHEAP ROBUX VERY FAST NOW', 'mail me at a@b.com', '$$$ 123 $$$']) assert.throws(() => checkName(bad), undefined, bad);
  for (const good of ['1,000 Robux by gamepass', 'Discord Nitro 1 year', '14x server boosts, 3 months', 'OG skin account, 2017', 'Shiitake mushroom hat', 'Knight sword 5000 damage', 'Scunthorpe sword']) checkName(good);
  const count = () => db.val('SELECT COUNT(*) FROM offers');
  await seller.go('/sell/offers/new', { ...offer, title: 'Hacked account' });
  await seller.go('/sell/offers/new', { ...offer, category: 'giftcards' });
  assert.equal(count(), 2, 'a bad name or a category the game doesn\'t have');

  await seller.go('/sell/offers/1', { ...offer, price: '10.00', stock: '49' });
  assert.equal(db.val('SELECT status FROM offers WHERE id=1'), 'active', 'stock can change freely');
  await seller.go('/sell/offers/1', { ...offer, title: 'A new sword' });
  assert.equal((await buyer.go('/offer/1')).status, 404, 'a new name is checked again');
  await approve(1, '1');
  assert.equal(db.val('SELECT status FROM offers WHERE id=1'), 'pending', 'staff can\'t approve a version they haven\'t seen');
  await boss.go('/admin/offers/1', { to: 'rejected', rev: '2', note: 'Too vague' });
  assert.ok((await seller.go('/sell/offers')).text.includes('Too vague'));
  await seller.go('/sell/offers/1', offer);
  await approve(1, '3');
  assert.equal(db.val('SELECT status FROM offers WHERE id=1'), 'active');
});

test('deposits need an admin, and nobody can spend more than they have', async () => {
  await boss.go('/admin/settings', { buyer_fee_pct: '5', seller_fee_pct: '8', min_deposit: '5', min_withdrawal: '10', payment_instructions: 'Send it here.', support_contact: '' });
  await buyer.go(manual + '/buy', { qty: '1' });
  assert.equal(db.val('SELECT COUNT(*) FROM orders'), 0);
  await buyer.go('/wallet/deposit', { amount: '200', reference: 'test payment' });
  assert.equal(buyer.balance, 0);
  await boss.go('/admin/deposits/1', { ok: '1' });
  await boss.go('/admin/deposits/1', { ok: '1' });
  assert.equal(buyer.balance, 20000);
  await buyer.go(manual + '/buy', { qty: '50' });
  assert.equal(buyer.balance, 20000); balanced();
});

test('a normal sale: the seller is paid when the buyer clicks Received, and never before', async () => {
  const code = (await buyer.go(manual + '/buy', { qty: '2', expected: '2100' })).to.split('/').pop();
  assert.equal(buyer.balance, 20000 - 2100);
  assert.equal((await other.go('/order/' + code)).status, 404);
  assert.equal((await other.go(`/order/${code}/deliver`, { delivery: 'nope' })).status, 404);
  await buyer.go(`/order/${code}/deliver`, { delivery: 'nope' });
  assert.equal(order(code).status, 'paid');
  await buyer.go(`/order/${code}/confirm`, {});
  assert.equal(order(code).status, 'paid', 'nothing to receive yet');
  await seller.go(`/order/${code}/deliver`, { delivery: 'Here you go' });
  market.tick(Date.now() + 400 * DAY);
  assert.equal(order(code).status, 'delivered');
  assert.equal(seller.balance, 0, 'time alone never pays the seller'); balanced();
  await seller.go(`/order/${code}/confirm`, {});
  assert.equal(seller.balance, 0, 'the seller can\'t click it');
  await buyer.go(`/order/${code}/confirm`, {});
  await buyer.go(`/order/${code}/confirm`, {});
  assert.equal(order(code).status, 'completed');
  assert.equal(seller.balance, 1840); balanced();
  await buyer.go(`/order/${code}/review`, { good: '1', text: 'Nice' });
  await buyer.go(`/order/${code}/review`, { good: '0', text: 'Twice' });
  assert.equal(db.val('SELECT COUNT(*) FROM reviews'), 1);
});

test('instant codes arrive at once and are never sold twice', async () => {
  const before = buyer.balance, code = (await buyer.go(instant + '/buy', { qty: '2' })).to.split('/').pop();
  assert.equal(order(code).delivery, 'CODE-1\nCODE-2');
  assert.equal(before - buyer.balance, 1890, '10% off 20.00, plus 5%');
  await buyer.go(instant + '/buy', { qty: '1' });
  assert.equal(before - buyer.balance, 1890); balanced();
});

test('a changed price is refused', async () => {
  const before = buyer.balance;
  await buyer.go(manual + '/buy', { qty: '1', expected: '999' });
  assert.equal(buyer.balance, before);
});

const buy = async () => (await buyer.go(manual + '/buy', { qty: '1' })).to.split('/').pop();
const details = 'This is not the sword I was promised.', reason = market.REASONS.buyer[1];

test('not delivered in 48 hours: the buyer is refunded automatically', async () => {
  const start = buyer.balance, stock = db.val('SELECT stock FROM offers WHERE id=1'), code = await buy();
  market.tick(Date.now() + 47 * HOUR); assert.equal(order(code).status, 'paid');
  market.tick(Date.now() + 48 * HOUR + 1000); assert.equal(order(code).status, 'canceled');
  market.tick(Date.now() + 49 * HOUR);
  assert.equal(buyer.balance, start); assert.equal(db.val('SELECT stock FROM offers WHERE id=1'), stock); balanced();
  await seller.go(`/order/${code}/deliver`, { delivery: 'Too late' });
  assert.equal(order(code).status, 'canceled');
});

test('a seller can open a dispute only after 48 hours without Received', async () => {
  const code = await buy(), open = () => seller.go(`/order/${code}/dispute`, { reason: market.REASONS.seller[0], details: 'I delivered it and they went quiet.' });
  await open(); assert.equal(order(code).status, 'paid');
  await seller.go(`/order/${code}/deliver`, { delivery: 'A sword' });
  await open(); assert.equal(order(code).status, 'delivered', 'too early');
  db.run('UPDATE orders SET delivered_at=? WHERE code=?', Date.now() - 48 * HOUR - 1000, code);
  await open(); assert.equal(order(code).status, 'disputed');
  const paid = seller.balance;
  await buyer.go(`/order/${code}/confirm`, {});
  assert.equal(order(code).status, 'completed', 'the buyer can still click Received');
  assert.equal(seller.balance - paid, 920); assert.equal(db.val(`SELECT COUNT(*) FROM disputes WHERE status='open'`), 0); balanced();
});

test('dispute tickets are private, and support decides', async () => {
  const start = buyer.balance, paid = seller.balance, code = await buy(), conv = db.val('SELECT id FROM conversations WHERE order_id=?', order(code).id), dm = market.conversationWith(buyer, seller);
  await buyer.go('/messages/' + conv, { text: 'Hello before' });
  assert.equal(db.val('SELECT COUNT(*) FROM messages'), 1, 'the order chat works before a dispute');
  await seller.go(`/order/${code}/deliver`, { delivery: 'A spoon' });
  await buyer.go(`/order/${code}/dispute`, { reason, details });
  assert.equal(order(code).status, 'disputed');
  const t = `/order/${code}/ticket`;
  await buyer.go(t, { text: 'BUYER-SECRET' });
  await seller.go(t, { text: 'SELLER-SECRET' });
  await boss.go(`/admin/disputes/${code}/say`, { side: 'buyer', text: 'SUPPORT-TO-BUYER' });
  await boss.go(`/admin/disputes/${code}/say`, { side: 'seller', text: 'SUPPORT-TO-SELLER' });
  for (const p of [t, t + '/poll', '/order/' + code, '/notifications']) {
    const b = (await buyer.go(p)).text, s = (await seller.go(p)).text;
    assert.ok(!/SELLER-SECRET|SUPPORT-TO-SELLER/.test(b), 'buyer must not see it on ' + p);
    assert.ok(!/BUYER-SECRET|SUPPORT-TO-BUYER|sword I was promised/.test(s), 'seller must not see it on ' + p);
  }
  assert.ok((await buyer.go(t)).text.includes('SUPPORT-TO-BUYER') && (await seller.go(t)).text.includes('SUPPORT-TO-SELLER'));
  const staffPage = (await boss.go('/admin/disputes/' + code)).text;
  assert.ok(['BUYER-SECRET', 'SELLER-SECRET', 'A spoon'].every(x => staffPage.includes(x)));
  assert.equal((await other.go(t)).status, 404); assert.equal((await other.go(t + '/poll')).status, 404); assert.equal((await other.go(t, { text: 'hi' })).status, 404);
  await buyer.go(`/admin/disputes/${code}/say`, { side: 'seller', text: 'hi' });
  for (const who of [buyer, seller]) for (const m of [conv, dm]) await who.go('/messages/' + m, { text: 'psst' });
  assert.equal(db.val('SELECT COUNT(*) FROM messages'), 1, 'no way to write to each other');
  assert.equal(db.val('SELECT COUNT(*) FROM ticket_messages WHERE text=?', 'hi'), 0);

  market.tick(Date.now() + 100 * DAY);
  assert.equal(order(code).status, 'disputed', 'only support or the buyer ends it');
  await buyer.go(`/admin/disputes/${code}`, { decision: 'refund' });
  assert.equal(order(code).status, 'disputed');
  await boss.go(`/admin/disputes/${code}`, { decision: 'part', amount: '5.25' });
  assert.equal(buyer.balance, start - 1050 + 525); assert.equal(seller.balance - paid, 460, 'half of 9.20'); balanced();
  await boss.go(`/admin/disputes/${code}`, { decision: 'refund' });
  assert.equal(buyer.balance, start - 525); balanced();

  const full = await buy();
  await seller.go(`/order/${full}/deliver`, { delivery: 'A fork' });
  await buyer.go(`/order/${full}/dispute`, { reason, details });
  await boss.go(`/admin/disputes/${full}`, { decision: 'refund' });
  assert.equal(order(full).status, 'refunded'); assert.equal(buyer.balance, start - 525); balanced();
});

test('requests: a bid is accepted and becomes a protected order', async () => {
  const start = buyer.balance, to = (await buyer.go('/requests/new', { game: String(game), category: 'accounts', title: 'Please help me win', details: 'I want to win ten rounds.', budget: '' })).to;
  await seller.go(to + '/bid', { price: '20', hours: '48', message: 'I can do this.' });
  const bid = String(db.val('SELECT id FROM bids'));
  await other.go(to + '/accept', { bid });
  assert.equal(db.val('SELECT status FROM requests'), 'open');
  const code = (await buyer.go(to + '/accept', { bid })).to.split('/').pop();
  await buyer.go(to + '/accept', { bid });
  assert.equal(start - buyer.balance, 2100);
  await seller.go(`/order/${code}/refund`, {});
  assert.equal(buyer.balance, start); balanced();
});

test('withdrawals are reserved, and come back if rejected', async () => {
  const start = seller.balance;
  await seller.go('/wallet/withdraw', { amount: '15', pay_to: 'somewhere' });
  assert.equal(seller.balance, start - 1500);
  await seller.go('/wallet/withdraw', { amount: '5000', pay_to: 'somewhere' });
  assert.equal(seller.balance, start - 1500); balanced();
  await boss.go('/admin/withdrawals/1', { ok: '0' });
  assert.equal(seller.balance, start); balanced();
});

test('forms, pictures and private pages are protected', async () => {
  const before = buyer.balance;
  await buyer.go(manual + '/buy', { qty: '1', csrf: 'wrong' });
  await buyer.go(manual + '/buy', { qty: '1' }, { origin: 'https://evil.example' });
  assert.equal(buyer.balance, before);
  const svg = 'data:image/png;base64,' + Buffer.from('<svg onload="alert(1)"></svg>').toString('base64');
  await seller.go('/sell/offers/new', { ...offer, title: 'Bad picture', image: svg });
  assert.equal(db.val(`SELECT COUNT(*) FROM offers WHERE title='Bad picture'`), 0);
  for (const p of ['/admin', '/admin/users', '/admin/money', '/admin/disputes']) assert.equal((await buyer.go(p)).status, 404);
  for (const p of ['/assets/..%2f..%2fconfig.js', '/assets/%2e%2e/server.js', '/uploads/..%2fmarket.sqlite']) assert.equal((await buyer.go(p)).status, 404);
  assert.match((await new Browser().go('/orders')).to, /^\/login/);
  await other.go('/logout', {});
  assert.match((await other.go('/wallet')).to, /^\/login/, 'signed out');
  other.jar.rm_session = auth.startSession(other.id, 'test'); await other.go('/');
  assert.match((await new Browser().go('/auth/google?next=//evil.example')).to || '', /^$|^https?:/, 'no Google keys here, so no button');
  assert.ok(!(await new Browser().go('/login')).text.includes('type="password"'), 'there is no password sign-in');
  assert.equal((await new Browser().go('/login', { email: 'other@example.com', password: 'x' })).status, 404);
  assert.equal((await new Browser().go('/demo-login')).status, 404);
});

test('nobody can buy from an offline seller', async () => {
  const before = buyer.balance, orders = () => db.val('SELECT COUNT(*) FROM orders'), n = orders(), away = t => db.run('UPDATE users SET last_seen=? WHERE id=?', Date.now() - t, seller.id);
  away(6 * 60e3);
  const page = (await buyer.go(manual)).text;
  assert.ok(page.includes('Seller is offline') && !page.includes('id="buyForm"'));
  await buyer.go('/offer/2');
  assert.throws(() => market.placeOrder({ id: buyer.id }, 1, 1), /offline/);
  assert.equal(orders(), n); assert.equal(buyer.balance, before); balanced();
  const item = db.get('SELECT game_id, kind FROM offers WHERE id=1'), req = db.insert('requests', { user_id: buyer.id, game_id: item.game_id, kind: item.kind, title: 'Offline test', details: 'Offline test', budget: 0, created_at: Date.now() });
  const bid = db.insert('bids', { request_id: req, seller_id: seller.id, price: 100, hours: 5, message: 'I can do it', created_at: Date.now() });
  await buyer.go(`/requests/${req}/accept`, { bid: String(bid) });
  assert.equal(orders(), n, 'no accepting an offline seller\'s offer either');
  await seller.go('/ping');
  assert.ok((await buyer.go(manual)).text.includes('id="buyForm"'), 'an open page brings them back online');
});

test('Minecraft accounts are Java or Bedrock, and buyers can filter them', async () => {
  const mc = String(db.val(`SELECT id FROM games WHERE slug='minecraft'`)), count = () => db.val('SELECT COUNT(*) FROM offers');
  const add = o => seller.go('/sell/offers/new', { ...offer, game: mc, category: 'accounts', ...o }), before = count();
  await add({ title: 'No edition' }); await add({ title: 'Wrong edition', edition: 'Xbox' });
  assert.equal(count(), before, 'an edition is required');
  for (const [title, edition] of [['Account number one', 'Java'], ['Account number two', 'Bedrock']]) { const r = await add({ title, edition }); await approve(r.to.split('/').pop()); }
  await add({ title: 'Donut money', category: 'currency', platform: 'Java' });
  assert.equal(count(), before + 3, 'other categories don\'t need one');
  const page = async q => (await buyer.go('/g/minecraft/accounts' + q)).text, java = await page('?platform=Java'), bedrock = await page('?platform=Bedrock'), both = await page('');
  assert.ok(java.includes('number one') && !java.includes('number two'));
  assert.ok(bedrock.includes('number two') && !bedrock.includes('number one'));
  assert.ok(both.includes('number one') && both.includes('number two') && both.includes('Java or Bedrock'));
  assert.ok(!(await buyer.go('/g/minecraft/currency')).text.includes('name="platform"'));
});

const add = async o => { const r = await seller.go('/sell/offers/new', { ...offer, ...o }), id = +r.to.split('/').pop(); await approve(id, String(db.val('SELECT rev FROM offers WHERE id=?', id))); return id; };
const notes = (who, like) => db.val('SELECT COUNT(*) FROM notifications WHERE user_id=? AND text LIKE ?', who.id, '%' + like + '%');
const PASSWORD = 'a long test password';

test('the cart buys everything at once, or nothing', async () => {
  const a = await add({ title: 'Cart sword', price: '3.33' }), b = await add({ title: 'Cart shield', price: '7.77', stock: '1' });
  await buyer.go(`/offer/${a}/cart`, { qty: '3', note: 'My name is Bob' }); await buyer.go(`/offer/${b}/cart`, { qty: '1' });
  const cart = cartOf(buyer), before = buyer.balance, orders = () => db.val('SELECT COUNT(*) FROM orders'), n = orders();
  assert.equal(cart.ready.length, 2); assert.equal(cart.total, 1049 + 816);
  assert.ok((await buyer.go('/cart')).text.includes('$18.65'));
  await buyer.go('/cart/checkout', { expected: '1', code: '' });
  assert.equal(orders(), n, 'a different total is refused');
  db.run('UPDATE offers SET price=1000000 WHERE id=?', b);
  await buyer.go('/cart/checkout', { expected: String(cartOf(buyer).total), code: '' });
  assert.equal(orders(), n, 'too expensive: the cheap one isn\'t bought either'); assert.equal(buyer.balance, before);
  db.run('UPDATE offers SET price=777 WHERE id=?', b);
  await buyer.go('/cart/checkout', { expected: String(cart.total), code: '' });
  assert.equal(orders(), n + 2); assert.equal(buyer.balance, before - cart.total); assert.equal(db.val('SELECT COUNT(*) FROM cart WHERE user_id=?', buyer.id), 0);
  assert.equal(db.val('SELECT note FROM orders WHERE offer_id=?', a), 'My name is Bob'); balanced();
  await seller.go(`/offer/${a}/cart`, { qty: '1' });
  assert.equal(db.val('SELECT COUNT(*) FROM cart WHERE user_id=?', seller.id), 0, 'not your own product');
});

test('discount codes: a seller pays for theirs, a site code only lowers the fee, and limits hold', async () => {
  const id = await add({ title: 'Code sword', price: '10.00' });
  await seller.go('/sell/codes', { code: 'half', pct: '50', max_uses: '1', days: '' });
  await seller.go('/sell/codes', { code: 'ALL', pct: '100', max_uses: '', days: '' });
  assert.equal(db.val(`SELECT COUNT(*) FROM coupons`), 1, 'at most 90% for sellers');
  await boss.go('/admin/codes', { code: 'NOFEE', pct: '100', max_uses: '', days: '' });
  await buyer.go('/admin/codes', { code: 'HACK', pct: '100' });
  assert.equal(db.val(`SELECT COUNT(*) FROM coupons`), 2);
  const buy = async code => { await buyer.go(`/offer/${id}/cart`, { qty: '1' }); const total = cartOf(buyer, code).total; await buyer.go('/cart/checkout', { expected: String(total), code }); return db.get('SELECT * FROM orders WHERE offer_id=? ORDER BY id DESC', id); };
  let o = await buy('HALF');
  assert.deepEqual([o.discount, o.subtotal, o.buyer_fee, o.total, o.coupon], [500, 500, 25, 525, 'half'.toUpperCase()]);
  o = await buy('half');
  assert.equal(o.total, 1050, 'used up, so full price');
  o = await buy('nofee');
  assert.deepEqual([o.subtotal, o.buyer_fee, o.total], [1000, 0, 1000]); balanced();
  assert.throws(() => market.placeOrder(buyer, id, 1, '', null, 'HALF'), /doesn't work/);
  db.run(`UPDATE coupons SET seller_id=?, max_uses=0 WHERE code='HALF'`, other.id);
  assert.throws(() => market.placeOrder(buyer, id, 1, '', null, 'HALF'), /doesn't work/, 'not for another seller\'s product');
  await seller.go(`/order/${o.code}/deliver`, { delivery: 'Here' }); await buyer.go(`/order/${o.code}/confirm`, {});
  assert.equal(order(o.code).seller_paid, 920); balanced();
});

test('levels lower the fee, and invites pay out of the fees', async () => {
  const guest = new Browser();
  assert.equal((await guest.go('/r/other')).to, '/register');
  await guest.join('friend');
  assert.equal(db.val('SELECT referred_by FROM users WHERE id=?', guest.id), other.id);
  db.setSetting('levels', '1'); db.setSetting('referral_pct', '10');
  market.closeDeposit(market.deposit(guest.id, 100000, 'x'), true);
  const id = await add({ title: 'Big sword', price: '500.00' }), start = other.balance;
  let code = (await guest.go(`/offer/${id}/buy`, { qty: '1', expected: '52500' })).to.split('/').pop();
  assert.equal(other.balance, start, 'nothing before the order is complete');
  await seller.go(`/order/${code}/deliver`, { delivery: 'Here' }); await guest.go(`/order/${code}/confirm`, {});
  assert.equal(other.balance - start, 650, '10% of 25.00 + 40.00'); balanced();
  assert.ok((await guest.go('/rewards')).text.includes('Gold'));
  assert.ok((await guest.go(`/offer/${id}`)).text.includes('data-fee="4"'));
  db.run('UPDATE offers SET price=1000 WHERE id=?', id);
  code = (await guest.go(`/offer/${id}/buy`, { qty: '1', expected: '1040' })).to.split('/').pop();
  assert.equal(order(code).buyer_fee, 40, '20% off the 5% fee');
  await seller.go(`/order/${code}/refund`, {});
  assert.equal(other.balance - start, 650, 'a refund pays nobody'); balanced();
});

test('followers, saved searches and savers hear about products once', async () => {
  await buyer.go('/u/seller/follow', {});
  await other.go('/saved/searches', { q: 'laser hat', game: String(game), kind: '', max: '5' });
  const id = await add({ title: 'Red laser hat', price: '4.00' });
  await add({ title: 'Blue laser hat', price: '6.00' });
  assert.equal(notes(buyer, 'Red laser hat'), 1); assert.equal(notes(other, 'Red laser hat'), 1); assert.equal(notes(other, 'Blue laser hat'), 0, 'too expensive');
  await seller.go('/sell/offers/' + id, { ...offer, title: 'Red laser hat!', price: '4.00' }); await approve(id, '2');
  assert.equal(notes(other, 'Red laser hat'), 1, 'only the first time');
  await other.go(`/offer/${id}/save`, {});
  await seller.go('/sell/bulk', { [`price_${id}`]: '2.50', [`stock_${id}`]: '50' });
  assert.equal(db.val('SELECT price FROM offers WHERE id=?', id), 250); assert.equal(notes(other, 'cheaper now'), 1);
  await other.go('/notifications/settings', { on_news: '1' });
  await seller.go('/sell/bulk', { [`price_${id}`]: '2.00', [`stock_${id}`]: '50' });
  assert.equal(notes(other, 'cheaper now'), 1, 'switched off');
  await other.go('/sell/bulk', { [`price_${id}`]: '0.01' });
  assert.equal(db.val('SELECT price FROM offers WHERE id=?', id), 200);
});

test('questions are public once answered, blocking works, and a break hides products', async () => {
  const id = db.val(`SELECT id FROM offers WHERE title='Red laser hat!'`), page = async who => (await who.go('/offer/' + id)).text;
  await buyer.go(`/offer/${id}/question`, { text: 'Does it glow in the dark?' });
  assert.ok((await page(buyer)).includes('glow in the dark') && !(await page(other)).includes('glow in the dark'));
  const q = db.val('SELECT id FROM questions');
  await other.go('/sell/questions/' + q, { answer: 'Not my product' });
  await seller.go('/sell/questions/' + q, { answer: 'join discord.gg/abc' });
  assert.equal(db.val('SELECT answer FROM questions'), '');
  await seller.go('/sell/questions/' + q, { answer: 'Yes, a little.' });
  assert.ok((await page(other)).includes('Yes, a little.'));
  await seller.go('/u/other/block', {});
  assert.throws(() => market.conversationWith(other, seller), /can't message/);
  assert.throws(() => market.placeOrder(other, id, 1), /doesn't take orders/);
  await seller.go('/u/other/block', {});
  await seller.go('/sell/shop', { away: '1', headline: 'Fast hats', welcome: 'Thanks for buying!' });
  assert.throws(() => market.placeOrder(buyer, id, 1), /isn't available/);
  await seller.go('/sell/shop', { headline: 'Fast hats', welcome: 'Thanks for buying!' });
  const o = market.placeOrder(buyer, id, 1);
  assert.equal(db.val('SELECT m.text FROM messages m JOIN conversations c ON c.id=m.conv_id WHERE c.order_id=?', o.id), 'Thanks for buying!'); balanced();
});

test('the Buy page sells at the seller\'s price, from online sellers only', async () => {
  const id = await add({ title: 'Golden crown', price: '6.00', min_qty: '2' }), list = async (q = '', who = buyer) => (await who.go('/buy' + q)).text, before = buyer.balance;
  const page = await list('?q=crown');
  assert.ok(page.includes(`action="/offer/${id}/buy"`)); assert.ok(page.includes('for $12.60, including'));
  assert.ok((await list('', seller)).includes('Your product'));
  assert.ok(!(await list('?q=crown&kind=accounts')).includes('Golden crown') && !(await list('?q=crown&game=discord')).includes('Golden crown'));
  assert.ok(!(await buyer.go('/requests')).text.includes('Buy now'));
  const [, qty, expected] = page.match(/name="qty" value="(\d+)"><input type="hidden" name="expected" value="(\d+)"/);
  const o = order((await buyer.go(`/offer/${id}/buy`, { qty, expected })).to.split('/').pop());
  assert.deepEqual([o.qty, o.total, before - buyer.balance], [2, 1260, 1260]); balanced();
  db.run('UPDATE users SET last_seen=? WHERE id=?', Date.now() - 6 * 60e3, seller.id);
  assert.ok(!(await list('?q=crown')).includes('Golden crown'));
  await seller.go('/ping');
});

test('importing products: all lines or none, and staff still check them', async () => {
  const count = () => db.val('SELECT COUNT(*) FROM offers'), n = count(), good = 'Roblox | In-game items | Imported hat | A very nice hat for you | 4.50 | item | 10 | 24';
  const r = await seller.go('/sell/import', { list: good + '\nRoblox | Nothing | Bad hat | A very bad hat | 1 | item | 1 | 1' });
  assert.ok(r.text.includes('Line 2')); assert.equal(count(), n);
  await seller.go('/sell/import', { list: good + '\n' + good.replaceAll(' | ', '\t').replace('Imported', 'Second') });
  assert.equal(count(), n + 2); assert.equal(db.val(`SELECT status FROM offers WHERE title='Imported hat'`), 'pending');
});

test('two-step sign-in guards signing in and withdrawing, and codes work once', async () => {
  db.run('UPDATE sessions SET created_at=? WHERE user_id=?', Date.now() - HOUR, other.id);
  await other.go('/account/security/start', {});
  assert.equal(db.val('SELECT totp_next FROM users WHERE id=?', other.id), '', 'a sign-in from an hour ago isn\'t enough');
  db.run('UPDATE sessions SET created_at=? WHERE user_id=?', Date.now(), other.id);
  await other.go('/account/security/start', {});
  const secret = db.val('SELECT totp_next FROM users WHERE id=?', other.id), now = totp.stepNow();
  assert.equal(totp.codeAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082', 'the example in RFC 6238');
  const recovery = (await other.go('/account/security/on', { code: totp.codeAt(secret, now - 1) })).text.match(/<pre>([^<]+)/)[1].split('\n');
  assert.equal(recovery.length, 8);
  const fresh = new Browser();
  fresh.jar.rm_step = totp.startStep(other.id, '/wallet'); // what Google sign-in leaves behind when the code is still missing
  assert.match((await fresh.go('/wallet')).to, /^\/login/, 'Google alone isn\'t enough');
  await fresh.go('/login/code');
  assert.equal((await fresh.go('/login/code', { code: '000000' })).to, '/login/code');
  assert.equal((await fresh.go('/login/code', { code: totp.codeAt(secret, now - 1) })).to, '/login/code', 'a used code');
  assert.equal((await fresh.go('/login/code', { code: recovery[0] })).to, '/wallet');
  assert.equal(totp.useCode(other.id, recovery[0]), false, 'recovery codes work once');
  market.closeDeposit(market.deposit(other.id, 5000, 'x'), true);
  const start = other.balance;
  await other.go('/wallet/withdraw', { amount: '10', pay_to: 'somewhere' });
  assert.equal(other.balance, start, 'no code, no money');
  await other.go('/wallet/withdraw', { amount: '10', pay_to: 'somewhere', code: recovery[1] });
  assert.equal(other.balance, start - 1000); balanced();
  await other.go('/account/security/devices', {});
  assert.match((await fresh.go('/wallet')).to, /^\/login/, 'signed out from another device');
  assert.equal((await other.go('/wallet')).status, 200);
});

test('support tickets are between one person and staff', async () => {
  const svg = 'data:image/png;base64,' + Buffer.from('<svg onload="alert(1)"></svg>').toString('base64');
  const ticket = { topic: 'An order', subject: 'Where is my sword', text: 'I have been waiting for a while.', order: '' };
  await buyer.go('/support', { ...ticket, image: svg }); await buyer.go('/support', { ...ticket, order: 'NOTMINE1' });
  assert.equal(db.val('SELECT COUNT(*) FROM support_tickets'), 0);
  const url = (await buyer.go('/support', ticket)).to;
  for (const p of [url, url + '/poll']) assert.equal((await seller.go(p)).status, 404);
  assert.equal((await seller.go(url, { text: 'hi' })).status, 404); assert.equal((await seller.go('/admin' + url)).status, 404);
  await boss.go('/admin' + url, { text: 'It is on its way.' });
  assert.ok((await buyer.go(url)).text.includes('It is on its way.')); assert.equal(notes(buyer, 'Support answered: '), 1);
  await buyer.go(url + '/close', {}); await buyer.go(url, { text: 'one more thing' });
  assert.equal(db.val('SELECT COUNT(*) FROM support_messages'), 2);
});

test('news, files and the public API', async () => {
  await boss.go('/admin/news', { title: 'We are <open>', text: 'Come in.', pinned: '1', tell: '1' });
  assert.ok((await buyer.go('/')).text.includes('We are &lt;open&gt;')); assert.equal(notes(buyer, 'We are'), 1);
  assert.equal(csv([['=1+1', 'a,b', '-5.00', 'say "hi"']]).slice(1), '\'=1+1,"a,b",-5.00,"say ""hi"""\r\n');
  for (const p of ['/orders.csv', '/wallet/history.csv', '/account/data.json']) { const r = await buyer.go(p); assert.equal(r.status, 200, p); assert.ok(!r.text.includes('scrypt') && !r.text.includes(db.val('SELECT pass FROM users WHERE id=?', buyer.id)), p); }
  assert.equal((await buyer.go('/admin/orders.csv')).status, 404);
  const api = JSON.parse((await new Browser().go('/api/v1/products?game=roblox')).text);
  assert.ok(api.total > 3 && api.products.every(p => p.price_cents > 0)); assert.ok(!JSON.stringify(api).includes('@example.com'));
  assert.equal((await new Browser().go('/api/v1/products/99999')).status, 404);
  const map = (await new Browser().go('/sitemap.xml')).text;
  assert.ok(map.includes('https://rocketmart.lol/g/roblox/items') && /<loc>https:\/\/rocketmart\.lol\/offer\/1<\/loc><lastmod>\d{4}-\d\d-\d\d<\/lastmod><image:image>/.test(map));
  const product = (await new Browser().go('/offer/1')).text, data = JSON.parse(product.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
  assert.equal(data.offers.priceCurrency, 'USD'); assert.ok(product.includes('<link rel="canonical" href="https://rocketmart.lol/offer/1">'));
  await boss.go('/admin/settings', { buyer_fee_pct: '5', seller_fee_pct: '8', min_deposit: '5', min_withdrawal: '10', payment_instructions: 'Send it here.', support_contact: '', google_verification: '<meta name="google-site-verification" content="abc_123" />' });
  assert.ok((await new Browser().go('/')).text.includes('<meta name="google-site-verification" content="abc_123">'));
});

test('an account can only be deleted when nothing is open, and the name goes away', async () => {
  const gone = await new Browser().join('leaver');
  market.closeDeposit(market.deposit(gone.id, 2000, 'x'), true);
  await gone.go('/account/delete', {});
  assert.equal(db.val('SELECT banned FROM users WHERE id=?', gone.id), 0, 'still has money');
  await boss.go(`/admin/users/${gone.id}/balance`, { amount: '-20', note: 'sent back' });
  db.run('UPDATE sessions SET created_at=? WHERE user_id=?', Date.now() - HOUR, gone.id);
  await gone.go('/account/delete', {});
  assert.equal(db.val('SELECT banned FROM users WHERE id=?', gone.id), 0, 'not without a fresh sign-in');
  db.run('UPDATE sessions SET created_at=? WHERE user_id=?', Date.now(), gone.id);
  await gone.go('/account/delete', {});
  const u = db.get('SELECT * FROM users WHERE id=?', gone.id);
  assert.ok(u.banned && u.username === 'deleted_' + gone.id && !u.email.includes('leaver'));
  await new Browser().go('/login'); assert.match((await gone.go('/wallet')).to, /^\/login/); balanced();
});

test('instant delivery with blanks: each buyer gets one filled-in set per unit', async () => {
  const acct = { ...offer, category: 'accounts', title: 'Starter account', way: 'instant', fields: 'Username, Password' };
  const count = () => db.val('SELECT COUNT(*) FROM offers');
  const before = count();
  await seller.go('/sell/offers/new', { ...acct, b_0_0: 'alpha', b_0_1: 'pw1', b_1_0: 'beta' });
  assert.equal(count(), before, 'a half-filled row is refused');
  await seller.go('/sell/offers/new', { ...acct, b_0_0: 'alpha', b_0_1: 'pw1', codes: 'beta | pw2\ngamma' });
  assert.equal(count(), before, 'a pasted line needs every blank');
  const id = +(await seller.go('/sell/offers/new', { ...acct, b_0_0: 'alpha', b_0_1: 'pw1', b_2_0: 'beta', b_2_1: 'pw2', codes: 'gamma | pw3' })).to.split('/').pop();
  await approve(id);
  const o = db.get('SELECT * FROM offers WHERE id=?', id);
  assert.equal(o.stock, 3); assert.equal(o.fields, 'Username,Password');
  assert.ok((await buyer.go('/offer/' + id)).text.includes('<dt>You get</dt><dd>Username, Password</dd>'));
  await seller.go('/sell');
  const code = (await buyer.go(`/offer/${id}/buy`, { qty: '2', expected: String(market.quoteFor(buyer.id, o, 2).total) })).to.split('/').pop();
  assert.equal(db.val('SELECT delivery FROM orders WHERE code=?', code), 'Username: alpha\nPassword: pw1\n\nUsername: beta\nPassword: pw2');
  assert.equal(db.val('SELECT stock FROM offers WHERE id=?', id), 1);
  assert.ok(!(await new Browser().go('/offer/' + id)).text.includes('gamma'), 'nobody sees what is left');
});

test('everyone waits 5 seconds between messages, on every kind of message', async () => {
  setMessageWait(5);
  const conv = market.conversationWith(buyer, seller), count = () => db.val('SELECT COUNT(*) FROM messages WHERE conv_id=?', conv);
  const before = count();
  await buyer.go('/messages/' + conv, { text: 'first' });
  await buyer.go('/messages/' + conv, { text: 'too soon' });
  assert.equal(count(), before + 1, 'the second one is refused');
  const n = db.val('SELECT COUNT(*) FROM support_messages');
  await buyer.go('/support/1', { text: 'also too soon' });
  assert.equal(db.val('SELECT COUNT(*) FROM support_messages'), n, 'the wait counts across the whole site');
  await seller.go('/messages/' + conv, { text: 'someone else can answer right away' });
  assert.equal(count(), before + 2);
  assert.match((await buyer.go('/messages/' + conv)).text, /data-wait="5"/);
  setMessageWait(0);
});

test('every page opens', async () => {
  const code = db.val('SELECT code FROM orders ORDER BY id LIMIT 1'), claimed = db.val('SELECT o.code FROM orders o JOIN disputes d ON d.order_id=o.id LIMIT 1'), conv = market.conversationWith(buyer, seller);
  const pages = [[buyer, ['/', '/games', '/g/roblox', '/g/roblox/items?min=1&sort=low&instant=1&page=2', '/g/discord/boosting', '/disputes', '/order/' + claimed + '/ticket', '/search?q=sword%25', '/search?kind=items', manual, instant, '/u/seller', '/u/buyer', '/requests', '/requests?mine=1', '/requests/1', '/requests/new', '/guarantee', '/how-it-works', '/fees', '/help', '/terms', '/privacy', '/account', '/wallet', '/saved', '/notifications', '/orders', '/orders?status=completed', '/messages', '/messages/' + conv, '/order/' + code, '/order/' + claimed, '/sell', '/buy', '/buy?game=roblox&kind=items&sort=new&max=20&instant=1', '/cart', '/cart?code=NOFEE', '/rewards', '/saved/following', '/saved/searches', '/saved/recent', '/saved/compare', '/notifications/settings', '/account/security', '/support', '/support/1', '/news', '/news/1', '/sellers', '/sellers?sort=new&online=1&q=s', '/prices', '/prices?game=' + game, '/u/seller/reviews', '/u/seller/reviews?show=bad', '/order/' + code + '/receipt', '/pages', '/rules', '/api', '/help?q=refund', '/help/levels', ...(await import('../lib/help.js')).ARTICLES.map(a => '/help/' + a.slug), '/wallet?type=purchase', '/orders?q=sword']],
    [seller, ['/sell', '/sell/orders', '/sell/offers', '/sell/offers/new', '/sell/offers/1', '/sell/offers/2', '/sell/offers/new?copy=1', '/sell/stats', '/sell/stats?days=90', '/sell/codes', '/sell/questions', '/sell/requests', '/sell/shop', '/sell/bulk', '/sell/import', '/sell/buyers', '/order/' + code + '/receipt', '/pages', '/order/' + code, '/order/' + claimed + '/ticket', '/disputes']],
    [boss, ['/admin', '/admin/disputes', '/admin/disputes/' + claimed, '/admin/disputes/' + code, '/admin/sellers', '/admin/money', '/admin/orders', '/admin/offers', '/admin/users', '/admin/games', '/admin/settings', '/admin/log', '/admin/support', '/admin/support?closed=1', '/admin/support/1', '/admin/codes', '/admin/news', '/admin/stats', '/admin/users/' + buyer.id, '/admin/users/' + seller.id]]];
  for (const [who, list] of pages) for (const p of list) { const r = await who.go(p); assert.equal(r.status, 200, p); assert.ok(!/undefined|\[object|NaN/.test(r.text), 'stray value on ' + p); }
  const links = new Set();
  for (const who of [buyer, seller]) for (const m of (await who.go('/pages')).text.matchAll(/href="(\/[^"?#]*)"/g)) if (!m[1].startsWith('/assets')) links.add(m[1]);
  for (const p of links) assert.notEqual((await seller.go(p)).status, 404, 'broken link ' + p);
  assert.equal((await buyer.go('/nothing')).status, 404);
  for (const g of db.all('SELECT slug FROM games')) assert.equal((await fetch(base + '/icons/game/' + g.slug)).status, 200, 'icon of ' + g.slug);
  const home = (await new Browser().go('/')).text, embed = home.match(/og:image" content="https:\/\/rocketmart\.lol([^"]+)"/)[1];
  for (const f of [embed, '/favicon.ico', '/assets/icon.png', '/assets/favicon.png', '/assets/logo.png']) assert.equal((await fetch(base + f)).status, 200, f);
});
