// Crypto payments against a fake NOWPayments that runs inside this test, so no real money or account is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// The fake service. `coin` holds what it reports for each payment, `payouts` for each batch.
const coins = { btc: 100000, eth: 4000, sol: 200 }, payments = {}, payouts = {};
let next = 1, seen = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x'), p = url.pathname.replace('/v1', ''), q = url.searchParams, b = body ? JSON.parse(body) : {};
    const send = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    seen.push(req.method + ' ' + p);
    if (req.headers['x-api-key'] !== 'test-key') return send({ message: 'Invalid api key' }, 403);
    const needsToken = p === '/payout' || p.endsWith('/verify');
    if (needsToken && req.headers.authorization !== 'Bearer jwt') return send({ message: 'Authorization required' }, 401);
    if (p === '/auth') return b.email === 'owner@example.com' && b.password === 'secret' ? send({ token: 'jwt' }) : send({ message: 'Wrong' }, 401);
    if (p === '/estimate') { const from = q.get('currency_from'), to = q.get('currency_to'), n = +q.get('amount'); return send({ estimated_amount: from === 'usd' ? n / coins[to] : n * coins[from] }); }
    if (p === '/payment' && req.method === 'POST') {
      if (b.price_amount < 2) return send({ message: 'amountTo is too small' }, 400);
      const id = String(5000 + next++);
      payments[id] = { payment_id: id, payment_status: 'waiting', pay_currency: b.pay_currency, pay_amount: b.price_amount / coins[b.pay_currency], actually_paid: 0 };
      return send({ ...payments[id], pay_address: 'addr-' + id, price_amount: b.price_amount });
    }
    if (p.startsWith('/payment/')) return payments[p.split('/')[2]] ? send(payments[p.split('/')[2]]) : send({ message: 'Not found' }, 404);
    if (p === '/payout/validate-address') return b.address.includes('bad') ? send({ message: 'Invalid payout_address' }, 400) : (res.writeHead(200), res.end('OK'));
    if (p === '/payout') {
      const id = 'batch' + next++;
      payouts[id] = b.withdrawals.map((w, i) => ({ id: id + '-' + i, ...w, status: 'CREATING' }));
      return send({ id, withdrawals: payouts[id] });
    }
    if (p.endsWith('/verify')) { const step = Math.floor(Date.now() / 30e3); if (b.verification_code !== '123456' && ![step - 1, step, step + 1].some(s => totp.codeAt('JBSWY3DPEHPK3PXP', s) === b.verification_code)) return send({ message: 'Wrong 2FA code' }, 400); for (const w of payouts[p.split('/')[2]]) w.status = 'WAITING'; return send('OK'); }
    if (p.startsWith('/payout/')) return send({ id: p.split('/')[2], withdrawals: payouts[p.split('/')[2]] || [] });
    if (p === '/balance') return send({ btc: { amount: 0.01, pendingAmount: 0 } });
    send({ message: 'Unknown' }, 404);
  });
});
await new Promise(r => fake.listen(47698, '127.0.0.1', r));

process.env.DB_PATH = ':memory:';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rocketmart-crypto-'));
process.env.HOST = '127.0.0.1';
process.env.PORT = '47614';
Object.assign(process.env, { NOWPAYMENTS_URL: 'http://127.0.0.1:47698/v1', NOWPAYMENTS_API_KEY: 'test-key', NOWPAYMENTS_EMAIL: 'owner@example.com', NOWPAYMENTS_PASSWORD: 'secret', NOWPAYMENTS_2FA_SECRET: 'JBSW Y3DP EHPK 3PXP' });
const { server } = await import('../server.js');
const db = await import('../lib/db.js');
const market = await import('../lib/market.js');
const crypto = await import('../lib/crypto.js');
const config = (await import('../config.js')).default;
const totp = await import('../lib/totp.js');
db.setSetting('instant_withdraw_max', 0); // staff send everything, until the test about instant withdrawals
if (!server.listening) await new Promise(r => server.once('listening', r));
const base = 'http://127.0.0.1:47614';
test.after(() => { server.close(); server.closeAllConnections(); fake.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

class Browser {
  jar = {};
  async go(url, body) {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams({ csrf: this.csrf, ...body }), headers: { cookie: Object.entries(this.jar).map(([k, v]) => k + '=' + v).join('; ') } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'), i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await r.text(), m = text.match(/name="csrf" value="([^"]+)"/);
    this.csrf = m ? m[1] : this.jar.rm_form || this.csrf;
    if (this.jar.rm_flash) this.flash = Buffer.from(this.jar.rm_flash, 'base64url').toString();
    return { status: r.status, to: r.headers.get('location'), text };
  }
  async join(name) {
    this.id = db.insert('users', { email: name + '@example.com', username: name, pass: 'unknown:' + Math.random().toString(16).slice(2), google_sub: 'g-' + name, created_at: Date.now(), last_seen: Date.now() });
    this.jar.rm_session = (await import('../lib/auth.js')).startSession(this.id, 'test');
    await this.go('/');
    return this;
  }
  get balance() { return db.val('SELECT balance FROM users WHERE id=?', this.id); }
}
const balanced = () => assert.equal(market.books().off, 0, 'the books must balance');
const boss = await new Browser().join('boss'), buyer = await new Browser().join('buyer'), seller = await new Browser().join('seller'), other = await new Browser().join('other');
db.run(`UPDATE users SET role='admin' WHERE id=?`, boss.id);
const pay = async (dollars, coin = 'btc') => { const r = await buyer.go('/wallet/crypto', { amount: dollars, coin }); return db.get('SELECT * FROM crypto_payments WHERE id=?', +r.to.split('/').pop()); };
const check = id => crypto.checkPayment(id);

test('a crypto payment is only added once NOWPayments says it arrived, and only once', async () => {
  const p = await pay('50');
  assert.equal(p.price, 5000); assert.equal(p.pay_amount, 0.0005);
  const page = (await buyer.go('/wallet/pay/' + p.id)).text;
  assert.ok(page.includes('addr-' + p.remote_id) && page.includes('0.0005'));
  assert.equal((await other.go('/wallet/pay/' + p.id)).status, 404, 'nobody else sees it');
  await check(p.id); assert.equal(buyer.balance, 0);
  Object.assign(payments[p.remote_id], { payment_status: 'confirming' });
  await check(p.id); assert.equal(db.val('SELECT state FROM crypto_payments WHERE id=?', p.id), 'seen'); assert.equal(buyer.balance, 0);
  Object.assign(payments[p.remote_id], { payment_status: 'finished', actually_paid: 0.0005 });
  await check(p.id); await check(p.id); await crypto.cryptoTick();
  assert.equal(buyer.balance, 5000); balanced();
  assert.ok((await buyer.go('/wallet/pay/' + p.id)).text.includes('was added to your balance'));
});

test('too little, a falling price and the wrong coin', async () => {
  const half = await pay('20');
  Object.assign(payments[half.remote_id], { payment_status: 'partially_paid', actually_paid: half.pay_amount / 2 });
  await check(half.id); assert.equal(buyer.balance, 5000 + 1000, 'half of it is added');

  const late = await pay('100');
  coins.btc = 90000; // the coin fell 10% before the money arrived
  Object.assign(payments[late.remote_id], { payment_status: 'confirming' });
  await check(late.id); coins.btc = 100000;
  Object.assign(payments[late.remote_id], { payment_status: 'finished', actually_paid: late.pay_amount });
  await check(late.id); assert.equal(buyer.balance, 6000 + 9000, 'it is worth what it was worth when it arrived');

  const odd = await pay('10');
  Object.assign(payments[odd.remote_id], { payment_status: 'finished', pay_currency: 'usdterc20', actually_paid: 10 });
  await check(odd.id);
  assert.equal(buyer.balance, 15000, 'a strange payment waits for staff');
  assert.equal(db.val(`SELECT state FROM crypto_payments WHERE id=?`, odd.id), 'check');
  assert.equal(db.val(`SELECT COUNT(*) FROM deposits WHERE status='pending'`), 1);

  await buyer.go('/wallet/crypto', { amount: '1', coin: 'btc' });
  assert.match(buyer.flash, /smallest deposit|smallest amount/); balanced();
});

test('withdrawals in crypto need staff and the NOWPayments code, and are never sent twice', async () => {
  market.closeDeposit(market.deposit(seller.id, 3000, 'x'), true);
  await seller.go('/wallet/withdraw', { amount: '20', coin: 'btc', pay_to: 'bc1-bad-address-that-is-long-enough' });
  await seller.go('/wallet/withdraw', { amount: '20', coin: 'btc', pay_to: '0xbA36733dF904a8b7A773565F8FDA0f81afc2922F' });
  assert.equal(seller.balance, 3000, 'wrong addresses are refused');
  await seller.go('/wallet/withdraw', { amount: '20', coin: 'btc', pay_to: config.wallets.btc });
  assert.equal(seller.balance, 1000);
  const w = db.get('SELECT * FROM withdrawals ORDER BY id DESC');
  assert.equal(w.coin, 'btc');

  assert.equal((await seller.go('/admin/crypto/withdrawals', { id: String(w.id) })).status, 404);
  await boss.go('/admin/crypto/withdrawals', { id: String(w.id) }); await boss.go('/admin/crypto/withdrawals', { id: String(w.id) });
  assert.equal(db.val(`SELECT COUNT(*) FROM transfers WHERE status<>'rejected'`), 1, 'two clicks, one payout');
  const t = db.get('SELECT * FROM transfers ORDER BY id DESC');
  assert.equal(t.status, 'code'); assert.equal(t.amount, 0.0002);
  assert.ok((await boss.go('/admin/money')).text.includes('Needs your code'));
  await boss.go('/admin/withdrawals/' + w.id, { ok: '0' });
  assert.equal(db.val('SELECT status FROM withdrawals WHERE id=?', w.id), 'pending', 'can\'t be rejected while it is being sent');

  await boss.go('/admin/crypto/confirm', { batch: t.batch, code: '000000' });
  assert.equal(db.val('SELECT status FROM transfers WHERE id=?', t.id), 'code');
  await boss.go('/admin/crypto/confirm', { batch: t.batch, code: '123456' });
  assert.equal(db.val('SELECT status FROM transfers WHERE id=?', t.id), 'sending');
  payouts[t.batch][0].status = 'FINISHED'; payouts[t.batch][0].hash = 'tx1';
  await crypto.cryptoTick();
  assert.equal(db.val('SELECT status FROM withdrawals WHERE id=?', w.id), 'paid');
  assert.equal(db.val('SELECT hash FROM transfers WHERE id=?', t.id), 'tx1'); balanced();

  // A payout that NOWPayments drops can be sent again.
  await seller.go('/wallet/withdraw', { amount: '10', coin: 'sol', pay_to: config.wallets.sol });
  await boss.go('/admin/crypto/withdrawals', { id: '' });
  const t2 = db.get('SELECT * FROM transfers ORDER BY id DESC');
  payouts[t2.batch][0].status = 'REJECTED';
  await crypto.cryptoTick();
  assert.equal(db.val('SELECT status FROM transfers WHERE id=?', t2.id), 'rejected');
  assert.equal(crypto.readyToSend().length, 1); balanced();
});

test('small crypto withdrawals go out at once, bigger ones wait for staff', async () => {
  db.setSetting('instant_withdraw_max', 1500);
  market.closeDeposit(market.deposit(other.id, 4000, 'x'), true);
  await other.go('/wallet/withdraw', { amount: '10', coin: 'eth', pay_to: config.wallets.eth });
  const w = db.get('SELECT * FROM withdrawals ORDER BY id DESC'), t = db.get('SELECT * FROM transfers WHERE withdrawal_id=?', w.id);
  assert.equal(t.status, 'sending', 'the site typed the code itself'); assert.equal(t.auto, 1);
  assert.match(other.flash, /Sent/);
  payouts[t.batch][0].status = 'FINISHED';
  await crypto.cryptoTick();
  assert.equal(db.val('SELECT status FROM withdrawals WHERE id=?', w.id), 'paid');
  await other.go('/wallet/withdraw', { amount: '10', coin: 'eth', pay_to: config.wallets.eth });
  const w2 = db.get('SELECT * FROM withdrawals ORDER BY id DESC');
  assert.equal(w2.status, 'pending'); assert.ok(!db.get('SELECT 1 FROM transfers WHERE withdrawal_id=?', w2.id), 'over the daily limit: staff check it');
  assert.ok((await other.go('/wallet')).text.includes('sent straight away')); balanced();
  db.setSetting('instant_withdraw_max', 0);
});

test('the site\'s fees go to the owner\'s wallet', async () => {
  await seller.go('/sell/apply', { note: 'I sell things that I found myself.', country: 'Spain', agree: '1' });
  await boss.go(`/admin/sellers/${seller.id}`, { to: 'approved' });
  const game = db.val(`SELECT id FROM games WHERE slug='roblox'`);
  const offer = (await seller.go('/sell/offers/new', { game: String(game), category: 'items', title: 'A test sword', description: 'A very nice test sword.', unit: 'item', price: '100.00', way: 'manual', stock: '50', hours: '24', min_qty: '1' })).to;
  await boss.go('/admin/offers/' + offer.split('/').pop(), { to: 'active', rev: '1' });
  await seller.go('/sell');
  const code = (await buyer.go(offer + '/buy', { qty: '1', expected: '10500' })).to.split('/').pop();
  await seller.go(`/order/${code}/deliver`, { delivery: 'Here it is' });
  await buyer.go(`/order/${code}/confirm`, {});
  assert.equal(db.val('SELECT status FROM orders WHERE code=?', code), 'completed');

  const left = crypto.feesLeft(), moved = 5000 + 1000 + 9000 + 2000 + 1000;
  assert.equal(left, 500 + 800 - Math.ceil(moved / 100), 'fees minus what stays at NOWPayments for its costs');
  assert.ok((await boss.go('/admin/money')).text.includes(config.wallets.eth));
  await boss.go('/admin/crypto/fees', { amount: '50', coin: 'eth' });
  assert.equal(db.val('SELECT COUNT(*) FROM transfers WHERE withdrawal_id IS NULL'), 0, 'not more than there is');
  await boss.go('/admin/crypto/fees', { amount: '5', coin: 'eth' });
  const t = db.get('SELECT * FROM transfers WHERE withdrawal_id IS NULL');
  assert.equal(t.address, config.wallets.eth); assert.equal(t.amount, 0.00125);
  assert.equal(crypto.feesLeft(), left - 500 - 5, 'what was sent, and its share of the costs');
  await boss.go('/admin/crypto/confirm', { batch: t.batch, code: '123456' });
  payouts[t.batch][0].status = 'FINISHED';
  await crypto.cryptoTick();
  assert.equal(db.val('SELECT status FROM transfers WHERE id=?', t.id), 'done'); balanced();

  for (const p of ['/wallet', '/admin/money', '/help/crypto', '/privacy']) { const who = p.startsWith('/admin') ? boss : buyer, r = await who.go(p); assert.equal(r.status, 200, p); assert.ok(!/undefined|\[object|NaN/.test(r.text), p); }
});
