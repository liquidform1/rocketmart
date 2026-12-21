// Discord boosts bought from TokenU, against a stand-in for TokenU that runs inside this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// The stand-in. `tk` is what it answers: balance, stock per duration, and the status of each order.
const tk = { balance: 100, each: 0.64, available: { ONE_MONTH: 100, THREE_MONTH: 40 }, statuses: {}, orders: [] };
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x'), p = url.pathname.replace('/api/v1/reseller', ''), send = (d, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (req.headers.authorization !== 'tk-key') return send({ message: 'Invalid API key' }, 401);
    if (p === '/balance') return tk.down ? send({ message: 'Down' }, 503) : send({ balance: tk.balance });
    if (p === '/check') return send({ available: tk.available[url.searchParams.get('duration')] });
    if (p === '/order') {
      const b = JSON.parse(body);
      if (b.link === 'expired1') return send({ message: 'Invalid invite link' }, 400);
      const uniqid = 'TK-' + (tk.orders.length + 1);
      tk.orders.push(b); tk.statuses[uniqid] = 'NEW'; tk.balance -= b.amount * tk.each;
      return send({ uniqid, bot_invite: 'https://discord.com/oauth2/authorize?client_id=123&scope=bot', cost: b.amount * tk.each });
    }
    if (p === '/status') { const id = url.searchParams.get('uniqid'); return send({ uniqid: id, duration: 'ONE_MONTH', status: tk.statuses[id], details: tk.statuses[id] === 'ERROR' ? 'Server is full of boosts' : '' }); }
    send({ message: 'Not found' }, 404);
  });
});
await new Promise(r => fake.listen(47695, '127.0.0.1', r));

process.env.DB_PATH = ':memory:';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rocketmart-boosts-'));
Object.assign(process.env, { HOST: '127.0.0.1', PORT: '47618', TOKENU_API_KEY: 'tk-key', TOKENU_URL: 'http://127.0.0.1:47695/api/v1/reseller' });
const { server } = await import('../server.js');
const db = await import('../lib/db.js');
const auth = await import('../lib/auth.js');
const market = await import('../lib/market.js');
const tokenu = await import('../lib/tokenu.js');
const { HOUR } = await import('../lib/util.js');
if (!server.listening) await new Promise(r => server.once('listening', r));
const base = 'http://127.0.0.1:47618';
test.after(() => { server.close(); server.closeAllConnections(); fake.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

class Browser {
  jar = {};
  async go(url, body) {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams({ csrf: this.csrf, ...body }), headers: { cookie: Object.entries(this.jar).map(([k, v]) => k + '=' + v).join('; ') } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(), m = text.match(/name="csrf" value="([^"]+)"/);
    this.csrf = m ? m[1] : this.jar.rm_form || this.csrf;
    this.flash = this.jar.rm_flash ? Buffer.from(this.jar.rm_flash, 'base64url').toString() : '';
    return { status: r.status, to: r.headers.get('location') || '', text };
  }
  async join(name, more = {}) {
    this.id = db.insert('users', { email: name + '@example.com', username: name, pass: 'unknown:' + Math.random(), google_sub: 'g-' + name, created_at: Date.now(), last_seen: Date.now(), ...more });
    this.jar.rm_session = auth.startSession(this.id, 'test'); await this.go('/');
    return this;
  }
  get balance() { return db.val('SELECT balance FROM users WHERE id=?', this.id); }
}
const balanced = () => assert.equal(market.books().off, 0, 'the books must balance');
const boss = await new Browser().join('boss', { role: 'admin' }), ana = await new Browser().join('ana');
market.closeDeposit(market.deposit(ana.id, 20000, 'x'), true);
const offerOf = key => db.get('SELECT * FROM offers WHERE supplier=?', 'tokenu:' + key);
const tick = async () => { db.run('UPDATE supplier_orders SET next_at=0'); await tokenu.boostTick(); };

test('staff set prices, and the packages go on sale with the stock TokenU has', async () => {
  // Before anyone has set a cost, all six are there, sold out, and nobody can buy them.
  assert.equal(db.val("SELECT COUNT(*) FROM offers WHERE supplier<>'' AND status='active' AND stock=0"), 6);
  const early = offerOf('ONE_MONTH:14').id, guest = new Browser();
  for (const p of ['/', '/g/discord/boosting', '/buy', '/search?q=boosts', '/offer/' + early]) {
    const t = (await guest.go(p)).text;
    assert.ok(t.includes('14x Discord Server Boosts, 1 month') && t.includes('Sold out') && t.includes('Price coming soon') && !t.includes('$0.01'), p);
  }
  await ana.go(`/offer/${early}/buy`, { invite: 'discord.gg/abc123' });
  assert.equal(db.val('SELECT COUNT(*) FROM orders'), 0); assert.equal(tk.orders.length, 0); assert.match(ana.flash, /sold out/);
  assert.equal((await ana.go('/admin/boosts')).status, 404);
  await tokenu.refreshStock();
  const empty = (await boss.go('/admin/boosts')).text;
  assert.ok(empty.includes('$100.00') && empty.includes('None of the packages can be bought yet') && empty.includes('Type the cost'), 'money at TokenU but no costs: staff see what to do');
  await boss.go('/admin/boosts', { boost_cost_ONE_MONTH_8: '5.12', boost_cost_ONE_MONTH_14: '8.96', boost_cost_ONE_MONTH_30: '19.20', boost_cost_THREE_MONTH_14: '20.00', boost_low: '3' });
  for (const k of ['ONE_MONTH:8', 'ONE_MONTH:14', 'ONE_MONTH:30', 'THREE_MONTH:14']) assert.equal(offerOf(k).status, 'active', k);
  assert.equal(offerOf('THREE_MONTH:8').stock, 0, 'no cost, still sold out');
  assert.deepEqual(['ONE_MONTH:8', 'ONE_MONTH:14', 'ONE_MONTH:30', 'THREE_MONTH:14'].map(k => offerOf(k).price), [615, 1076, 2304, 2400], '20% on top of what TokenU charges');
  assert.equal(offerOf('ONE_MONTH:14').stock, 7, '100 boosts make 7 packages of 14');
  assert.equal(offerOf('ONE_MONTH:30').stock, 3);
  assert.ok(db.get(`SELECT 1 FROM notifications WHERE user_id=? AND text LIKE 'Discord boosts running low: 30x%'`, boss.id), 'staff hear when a package runs low');
  const shop = db.get('SELECT * FROM users WHERE house=1');
  assert.equal(shop.username, 'RocketMart'); assert.equal(shop.verified, 1);
  const page = (await boss.go('/admin/boosts')).text;
  assert.ok(page.includes('$100.00') && page.includes('$10.76') && page.includes('$1.80'));

  const product = (await ana.go('/offer/' + offerOf('ONE_MONTH:14').id)).text;
  assert.ok(product.includes('name="invite"') && !product.includes('Add to cart') && product.includes('<dt>In stock</dt><dd>7</dd>'));
  await ana.go(`/offer/${offerOf('ONE_MONTH:14').id}/cart`, { qty: '1' });
  assert.equal(db.val('SELECT COUNT(*) FROM cart'), 0, 'boosts are bought on their own page, with an invite link');
  assert.ok((await ana.go('/buy?game=' + db.val(`SELECT id FROM games WHERE slug='discord'`))).text.includes('Choose server'));
});

test('paying orders the boosts at once; done means delivered, and it all counts as income', async () => {
  const offer = offerOf('ONE_MONTH:14'), feesBefore = market.books().fees;
  await ana.go(`/offer/${offer.id}/buy`, { invite: 'not a link!!' });
  assert.equal(db.val('SELECT COUNT(*) FROM orders'), 0, 'a wrong link costs nothing');
  const r = await ana.go(`/offer/${offer.id}/buy`, { invite: 'https://discord.gg/abc123' });
  const o = db.get('SELECT * FROM orders WHERE code=?', r.to.split('/').pop());
  assert.deepEqual(tk.orders.at(-1), { service: 'NITRO', duration: 'ONE_MONTH', amount: 14, link: 'abc123' });
  assert.equal(o.status, 'paid'); assert.equal(o.seller_fee, o.subtotal); assert.equal(ana.balance, 20000 - o.total);
  const page = (await ana.go(r.to)).text;
  assert.ok(page.includes('Invite bot') && page.includes('https://discord.com/oauth2/authorize?client_id=123&amp;scope=bot') && page.includes('discord.gg/abc123'));

  tk.statuses['TK-1'] = 'PROCESS'; await tick();
  assert.equal(db.val('SELECT status FROM orders WHERE id=?', o.id), 'paid');
  tk.statuses['TK-1'] = 'COMPLETED'; await tick();
  assert.equal(db.val('SELECT status FROM orders WHERE id=?', o.id), 'delivered');
  assert.match(db.val('SELECT delivery FROM orders WHERE id=?', o.id), /14 boosts were added to the server discord\.gg\/abc123/);
  market.tick(Date.now() + 49 * HOUR);
  assert.equal(db.val('SELECT status FROM orders WHERE id=?', o.id), 'completed', 'completes by itself after 48 hours');
  assert.equal(market.books().fees - feesBefore, o.total, 'the whole price is income');
  assert.equal(db.val('SELECT balance FROM users WHERE house=1'), 0); balanced();
});

test('if TokenU says no, or fails later, the buyer gets everything back', async () => {
  const start = ana.balance, offer = offerOf('ONE_MONTH:8');
  await ana.go(`/offer/${offer.id}/buy`, { invite: 'discord.gg/expired1' });
  assert.equal(ana.balance, start, 'refused at once');
  assert.match(ana.flash, /Invalid invite link/);
  assert.equal(db.val(`SELECT status FROM orders ORDER BY id DESC LIMIT 1`), 'canceled');

  await ana.go(`/offer/${offer.id}/buy`, { invite: 'discord.com/invite/xyz789' });
  assert.ok(ana.balance < start);
  tk.statuses[db.val('SELECT uniqid FROM supplier_orders ORDER BY id DESC LIMIT 1')] = 'ERROR'; await tick();
  assert.equal(ana.balance, start, 'refunded when the boosts fail');
  assert.match(db.val(`SELECT text FROM order_events ORDER BY id DESC LIMIT 1`), /Server is full of boosts/); balanced();
});

test('stock also follows the TokenU balance, using the cost of earlier orders', async () => {
  tk.balance = 10; delete tk.available.ONE_MONTH;
  await tokenu.refreshStock();
  // Earlier orders cost $0.64 a boost: $10 buys 15 boosts, so one package of 14 and no package of 30.
  assert.equal(offerOf('ONE_MONTH:14').stock, 1);
  assert.equal(offerOf('ONE_MONTH:30').stock, 0);
  assert.equal(offerOf('THREE_MONTH:14').stock, 0, 'costs $20, more than the balance');
  assert.ok((await boss.go('/admin/boosts')).text.includes('Balance too low'));
  const n = db.val('SELECT COUNT(*) FROM orders');
  await ana.go(`/offer/${offerOf('ONE_MONTH:30').id}/buy`, { invite: 'discord.gg/abc123' });
  assert.equal(db.val('SELECT COUNT(*) FROM orders'), n, 'sold out can\'t be bought'); assert.equal(tk.orders.length, 2, 'and TokenU isn\'t asked');
  for (const p of ['/admin/boosts', '/admin', '/admin/offers']) assert.equal((await boss.go(p)).status, 200, p);
});

test('an order never goes over the TokenU balance, not even two at the same moment', async () => {
  const buy = (who, key) => who.go(`/offer/${offerOf(key).id}/buy`, { invite: 'discord.gg/abc123' }), counts = () => [db.val('SELECT COUNT(*) FROM orders'), tk.orders.length];
  const bob = await new Browser().join('bob');
  market.closeDeposit(market.deposit(bob.id, 20000, 'x'), true);

  // The balance drops after the last stock check, so the page still says there is one left.
  tk.balance = 100; await tokenu.refreshStock();
  assert.ok(offerOf('ONE_MONTH:14').stock > 0);
  tk.balance = 8.95;
  let before = counts(), money = ana.balance;
  await buy(ana, 'ONE_MONTH:14');
  assert.deepEqual(counts(), before, 'one cent short: no order, and TokenU isn\'t asked');
  assert.equal(ana.balance, money); assert.equal(offerOf('ONE_MONTH:14').stock, 0);

  // Enough for exactly one, and two people press Buy now together.
  tk.balance = 8.96; await tokenu.refreshStock();
  before = counts();
  await Promise.all([buy(ana, 'ONE_MONTH:14'), buy(bob, 'ONE_MONTH:14')]);
  assert.deepEqual(counts(), [before[0] + 1, before[1] + 1], 'only one goes through');
  assert.ok(tk.balance > -0.001);
  assert.equal(ana.balance + bob.balance, money + 20000 - db.val('SELECT total FROM orders ORDER BY id DESC LIMIT 1'), 'the other one keeps their money');

  // TokenU doesn't say what the balance is.
  tk.balance = 100; await tokenu.refreshStock(); tk.down = true;
  before = counts(); money = ana.balance;
  await buy(ana, 'ONE_MONTH:8');
  assert.deepEqual(counts(), before); assert.equal(ana.balance, money);
  assert.match(ana.flash, /weren't charged/);
  await tokenu.refreshStock();
  assert.ok((await boss.go('/admin/boosts')).text.includes('give a balance'));
  assert.equal(offerOf('ONE_MONTH:8').stock, 0, 'an unknown balance sells nothing');
  tk.down = false; balanced();
});

test('prices stay 20% above what TokenU charges, also when TokenU changes it', async () => {
  tk.balance = 100; tk.each = 0.7; await tokenu.refreshStock();
  const price = offerOf('ONE_MONTH:14').price;
  await ana.go(`/offer/${offerOf('ONE_MONTH:14').id}/buy`, { invite: 'discord.gg/abc123' });
  assert.equal(db.val('SELECT subtotal FROM orders ORDER BY id DESC LIMIT 1'), price, 'this buyer pays the price they saw');
  assert.equal(offerOf('ONE_MONTH:14').price, 1176, '$9.80 plus 20%');
  assert.equal(offerOf('ONE_MONTH:8').price, 615, 'the others wait for their own order');

  // A product staff have hidden stays hidden, and a deleted one doesn't come back by itself.
  db.run("UPDATE offers SET status='removed' WHERE supplier='tokenu:ONE_MONTH:8'"); db.run("UPDATE offers SET status='deleted' WHERE supplier='tokenu:THREE_MONTH:14'");
  tokenu.syncPackages();
  assert.equal(offerOf('ONE_MONTH:8').status, 'removed');
  assert.equal(db.val("SELECT COUNT(*) FROM offers WHERE supplier='tokenu:THREE_MONTH:14'"), 1);

  await boss.go('/admin/boosts', { boost_cost_ONE_MONTH_14: '10', boost_markup: '50', boost_low: '3' });
  assert.equal(offerOf('ONE_MONTH:14').price, 1500); assert.equal(offerOf('ONE_MONTH:30').stock, 0, 'no cost, sold out');

  // A price from before the markup keeps working until its cost is known.
  db.setSetting('boost_price_ONE_MONTH_30', 1999); tokenu.syncPackages();
  assert.equal(offerOf('ONE_MONTH:30').price, 1999); assert.equal(offerOf('ONE_MONTH:30').status, 'active');
  assert.equal((await boss.go('/admin/boosts')).status, 200); balanced();
});

test('sold-out boosts stay in the lists with a label, and savers hear when they are back', async () => {
  tk.each = 0.64; tk.balance = 0;
  await boss.go('/admin/boosts', { boost_cost_ONE_MONTH_14: '8.96', boost_cost_ONE_MONTH_30: '19.20', boost_low: '3' });
  const id = offerOf('ONE_MONTH:14').id, guest = new Browser(), game = db.val("SELECT id FROM games WHERE slug='discord'");
  for (const p of ['/', '/g/discord/boosting', '/buy?game=' + game, '/search?q=boosts', '/offer/' + id]) {
    const r = await guest.go(p);
    assert.equal(r.status, 200, p); assert.ok(r.text.includes('14x Discord Server Boosts, 1 month') && r.text.includes('Sold out'), p);
    assert.ok(!r.text.includes('Choose server') && !r.text.includes('name="invite"'), p);
  }
  await ana.go('/offer/' + id); await ana.go(`/offer/${id}/save`, {});
  tk.balance = 10; await tokenu.refreshStock();
  assert.ok(db.get("SELECT 1 FROM notifications WHERE user_id=? AND text LIKE '%14x Discord Server Boosts%back in stock%'", ana.id));
  const page = (await guest.go('/g/discord/boosting')).text;
  assert.ok(page.indexOf('/offer/' + id + '"') < page.indexOf('/offer/' + offerOf('ONE_MONTH:30').id + '"'), 'sold out comes last');
  // Another seller's sold-out product is still hidden.
  db.insert('offers', { seller_id: (await new Browser().join('sam', { seller: 'approved' })).id, game_id: game, kind: 'boosting', title: 'Sold out by a seller', description: 'x', price: 100, stock: 0, status: 'active', created_at: Date.now() });
  assert.ok(!(await guest.go('/g/discord/boosting')).text.includes('Sold out by a seller'));
});
