// Crypto payments against a fake OxaPay that runs inside this test, so no real money or account is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// The fake service. `payments` and `payouts` hold what it reports, `mode` how it answers a request to send money.
const coins = { BTC: 100000, ETH: 4000, SOL: 200 }, payments = {}, payouts = {};
let next = 1, sendCalls = 0, mode = 'ok';
const net = (name, min) => ({ networks: { [name]: { network: name, withdraw_fee: 0, withdraw_min: min, deposit_min: min } } });
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x'), p = url.pathname.replace('/v1', ''), b = body ? JSON.parse(body) : {}, last = p.split('/').pop();
    const send = (data, status = 200, message = '') => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data, message, error: {}, status })); };
    if (p === '/common/prices') return send(coins);
    if (p === '/common/currencies') return send({ BTC: net('Bitcoin', 0.00005), ETH: net('Ethereum', 0.0001), SOL: net('Solana', 0.001) });
    const key = p.startsWith('/payment') ? ['merchant_api_key', 'm-key'] : p.startsWith('/payout') ? ['payout_api_key', 'p-key'] : ['general_api_key', 'g-key'];
    if (req.headers[key[0]] !== key[1]) return send({}, 401, 'Invalid key');
    if (p === '/payment/white-label') {
      const id = String(5000 + next++);
      payments[id] = { track_id: id, status: 'waiting', txs: [] };
      return send({ track_id: id, address: 'addr-' + id, pay_amount: b.amount / coins[b.pay_currency], pay_currency: b.pay_currency, expired_at: Math.floor(Date.now() / 1000) + b.lifetime * 60 });
    }
    if (p.startsWith('/payment/')) return payments[last] ? send(payments[last]) : send({}, 404, 'Not found');
    if (p === '/payout' && req.method === 'POST') {
      sendCalls++;
      if (mode === 'refuse') return send({}, 400, 'Your balance is not enough.');
      if (mode === 'nothing') return req.socket.destroy();
      const id = String(9000 + next++);
      payouts[id] = { track_id: id, ...b, status: 'processing', tx_hash: '' };
      return mode === 'lost' ? req.socket.destroy() : send({ track_id: id, status: 'processing' });
    }
    if (p === '/payout') return send({ list: Object.values(payouts) });
    if (p.startsWith('/payout/')) return send(payouts[last]);
    if (p === '/general/account/balance') return send({ BTC: 0.01, ETH: 0 });
    send({}, 404, 'Unknown');
  });
});
await new Promise(r => fake.listen(47698, '127.0.0.1', r));

process.env.DB_PATH = ':memory:';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rocketmart-crypto-'));
process.env.HOST = '127.0.0.1';
process.env.PORT = '47614';
Object.assign(process.env, { OXAPAY_URL: 'http://127.0.0.1:47698/v1', OXAPAY_MERCHANT_KEY: 'm-key', OXAPAY_PAYOUT_KEY: 'p-key', OXAPAY_GENERAL_KEY: 'g-key' });
const { server } = await import('../server.js');
const db = await import('../lib/db.js');
const market = await import('../lib/market.js');
const crypto = await import('../lib/crypto.js');
const config = (await import('../config.js')).default;
const totp = await import('../lib/totp.js');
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
const arrived = (p, status, amount, coin = p.coin.toUpperCase()) => Object.assign(payments[p.remote_id], { status, txs: [...payments[p.remote_id].txs, { tx_hash: 'h' + next++, amount, currency: coin, status: status === 'paid' ? 'confirmed' : 'confirming' }] });
const stateOf = p => db.val('SELECT state FROM crypto_payments WHERE id=?', p.id);
const lastTransfer = () => db.get('SELECT * FROM transfers ORDER BY id DESC'), statusOf = t => db.val('SELECT status FROM transfers WHERE id=?', t.id);
const secret = 'JBSWY3DPEHPK3PXP';
/** A fresh code. Codes work once, so the test forgets that the last one was used. */
const code = () => { db.run('UPDATE users SET totp_step=0 WHERE id=?', boss.id); return totp.codeAt(secret, totp.stepNow()); };
const wrong = () => { const s = totp.stepNow(), good = [s - 1, s, s + 1, s + 2].map(x => totp.codeAt(secret, x)); return ['000000', '111111', '222222', '333333', '444444'].find(x => !good.includes(x)); };

test('a crypto payment is only added once OxaPay says it arrived, and only once', async () => {
  const p = await pay('50');
  assert.equal(p.price, 5000); assert.equal(p.pay_amount, 0.0005); assert.equal(p.service, 'oxapay');
  const page = (await buyer.go('/wallet/pay/' + p.id)).text;
  assert.ok(page.includes('addr-' + p.remote_id) && page.includes('0.0005'));
  assert.equal((await other.go('/wallet/pay/' + p.id)).status, 404, 'nobody else sees it');
  await check(p.id); assert.equal(buyer.balance, 0);
  arrived(p, 'paying', 0.0005);
  await check(p.id); assert.equal(stateOf(p), 'seen'); assert.equal(buyer.balance, 0);
  payments[p.remote_id].status = 'paid';
  await check(p.id); await check(p.id); await crypto.cryptoTick();
  assert.equal(buyer.balance, 5000); balanced();
  assert.ok((await buyer.go('/wallet/pay/' + p.id)).text.includes('was added to your balance'));
  assert.equal(db.val('SELECT COUNT(*) FROM deposits'), 1);

  // An address that ran out is never shown as a place to send money to.
  const old = await pay('20');
  db.run('UPDATE crypto_payments SET expires_at=? WHERE id=?', Date.now() - 1000, old.id);
  assert.ok(!(await buyer.go('/wallet/pay/' + old.id)).text.includes('addr-' + old.remote_id));
  payments[old.remote_id].status = 'expired'; await check(old.id); assert.equal(stateOf(old), 'expired');
});

test('too little, a falling price, extra money and the wrong coin', async () => {
  const half = await pay('20');
  arrived(half, 'underpaid', half.pay_amount / 2);
  await check(half.id); assert.equal(stateOf(half), 'seen', 'the rest may still come');
  assert.ok((await buyer.go('/wallet/pay/' + half.id)).text.includes('missing 0.0001 BTC'));
  db.run('UPDATE crypto_payments SET expires_at=? WHERE id=?', Date.now() - 2 * 3600e3, half.id);
  await check(half.id); assert.equal(stateOf(half), 'check'); assert.equal(buyer.balance, 5000);
  assert.equal(db.val(`SELECT amount FROM deposits WHERE status='pending'`), 1000, 'staff are asked to add half');

  const late = await pay('100');
  const realNow = Date.now; Date.now = () => realNow() + 60e3; // a minute later, so the price is asked again
  try {
    coins.BTC = 90000; arrived(late, 'paying', late.pay_amount); // the coin fell 10% before the money arrived
    await check(late.id);
    coins.BTC = 100000; Date.now = () => realNow() + 120e3;
    payments[late.remote_id].status = 'paid';
    await check(late.id);
  } finally { Date.now = realNow; }
  assert.equal(buyer.balance, 5000 + 9000, 'it is worth what it was worth when it arrived');

  arrived(late, 'paid', 0.0001); await check(late.id); await check(late.id);
  assert.equal(buyer.balance, 14000, 'extra money waits for staff');
  assert.equal(db.val(`SELECT COUNT(*) FROM deposits WHERE status='pending'`), 2, 'and is only noted once');

  const odd = await pay('10');
  arrived(odd, 'paid', 10, 'USDT');
  await check(odd.id); assert.equal(buyer.balance, 14000); assert.equal(stateOf(odd), 'check');

  await buyer.go('/wallet/crypto', { amount: '1', coin: 'btc' });
  assert.match(buyer.flash, /smallest deposit|smallest amount/); balanced();
});

test('withdrawals in crypto need an admin with a code, and are never sent twice', async () => {
  market.closeDeposit(market.deposit(seller.id, 3000, 'x'), true);
  await seller.go('/wallet/withdraw', { amount: '20', coin: 'btc', pay_to: 'bc1qc64chuqw53xpm7t0ngg4m9qq2vxjekhpen6u4k' }); // one letter wrong
  await seller.go('/wallet/withdraw', { amount: '20', coin: 'btc', pay_to: '0xbA36733dF904a8b7A773565F8FDA0f81afc2922F' });
  assert.equal(seller.balance, 3000, 'wrong addresses are refused');
  await seller.go('/wallet/withdraw', { amount: '20', coin: 'btc', pay_to: config.wallets.btc });
  assert.equal(seller.balance, 1000);
  const w = db.get('SELECT * FROM withdrawals ORDER BY id DESC');

  assert.equal((await seller.go('/admin/crypto/withdrawals', { id: String(w.id) })).status, 404);
  await boss.go('/admin/crypto/withdrawals', { id: String(w.id) }); await boss.go('/admin/crypto/withdrawals', { id: String(w.id) });
  assert.equal(db.val(`SELECT COUNT(*) FROM transfers WHERE status<>'rejected'`), 1, 'two clicks, one payout');
  const t = lastTransfer();
  assert.equal(t.status, 'code'); assert.equal(t.amount, 0.0002);
  await boss.go('/admin/withdrawals/' + w.id, { ok: '0' });
  assert.equal(db.val('SELECT status FROM withdrawals WHERE id=?', w.id), 'pending', 'can\'t be rejected while it is being sent');

  assert.ok((await boss.go('/admin/money')).text.includes('Payouts need two-step sign-in'));
  await boss.go('/admin/crypto/confirm', { batch: t.batch, code: '123456' });
  assert.equal(sendCalls, 0, 'not without two-step sign-in');
  db.run('UPDATE users SET totp=? WHERE id=?', secret, boss.id);
  await boss.go('/admin/crypto/confirm', { batch: t.batch, code: wrong() });
  assert.equal(statusOf(t), 'code'); assert.equal(sendCalls, 0, 'nor with a wrong code');
  await boss.go('/admin/crypto/confirm', { batch: t.batch, code: code() });
  assert.equal(statusOf(t), 'sending');
  await boss.go('/admin/crypto/confirm', { batch: t.batch, code: code() });
  assert.equal(sendCalls, 1, 'sent once');
  const sent = Object.values(payouts)[0];
  assert.deepEqual([sent.address, sent.currency, sent.network, sent.amount], [config.wallets.btc, 'BTC', 'Bitcoin', 0.0002]);
  Object.assign(sent, { status: 'confirmed', tx_hash: 'tx1' });
  await crypto.cryptoTick();
  assert.equal(db.val('SELECT status FROM withdrawals WHERE id=?', w.id), 'paid');
  assert.equal(db.val('SELECT hash FROM transfers WHERE id=?', t.id), 'tx1'); balanced();

  // One that OxaPay refuses, or rejects later, can be sent again.
  await seller.go('/wallet/withdraw', { amount: '10', coin: 'sol', pay_to: config.wallets.sol });
  const start = async () => { await boss.go('/admin/crypto/withdrawals', { id: '' }); const x = lastTransfer(); await boss.go('/admin/crypto/confirm', { batch: x.batch, code: code() }); return x; };
  mode = 'refuse'; const t2 = await start(); mode = 'ok';
  assert.equal(statusOf(t2), 'rejected'); assert.match(boss.flash, /balance is not enough/);
  const t3 = await start(); payouts[db.val('SELECT remote_id FROM transfers WHERE id=?', t3.id)].status = 'rejected';
  await crypto.cryptoTick(); assert.equal(statusOf(t3), 'rejected'); assert.equal(crypto.readyToSend().length, 1);

  // The answer got lost, but the money went out: found again, not sent again.
  mode = 'lost'; const t4 = await start(); mode = 'ok';
  assert.equal(statusOf(t4), 'sending'); assert.equal(crypto.readyToSend().length, 0, 'locked');
  Object.values(payouts).at(-1).status = 'confirmed';
  await crypto.cryptoTick(); assert.equal(statusOf(t4), 'done');
  assert.equal(db.val('SELECT status FROM withdrawals WHERE id=?', t4.withdrawal_id), 'paid'); balanced();
});

test('a payout that nobody can find waits for staff, and one without a code is dropped', async () => {
  market.closeDeposit(market.deposit(seller.id, 2000, 'x'), true);
  await seller.go('/wallet/withdraw', { amount: '10', coin: 'btc', pay_to: config.wallets.btc });
  const calls = sendCalls;
  await boss.go('/admin/crypto/withdrawals', { id: '' });
  const a = lastTransfer(); db.run('UPDATE transfers SET created_at=created_at-16*60000 WHERE id=?', a.id);
  await boss.go('/admin/crypto/confirm', { batch: a.batch, code: code() }); assert.equal(sendCalls, calls, 'too late');
  await crypto.cryptoTick(); assert.equal(statusOf(a), 'rejected');
  await boss.go('/admin/crypto/withdrawals', { id: '' }); const b = lastTransfer();
  await boss.go('/admin/crypto/cancel', { batch: b.batch }); assert.equal(statusOf(b), 'rejected');

  await boss.go('/admin/crypto/withdrawals', { id: '' }); const t = lastTransfer();
  mode = 'nothing'; await boss.go('/admin/crypto/confirm', { batch: t.batch, code: code() }); mode = 'ok';
  await crypto.cryptoTick(); assert.equal(statusOf(t), 'sending');
  db.run('UPDATE transfers SET created_at=created_at-31*60000 WHERE id=?', t.id);
  await crypto.cryptoTick(); assert.equal(statusOf(t), 'failed'); assert.equal(crypto.readyToSend().length, 0);
  assert.ok((await boss.go('/admin/money')).text.includes('It wasn&#39;t sent'));
  await boss.go('/admin/crypto/stuck', { id: String(t.id), sent: '0' });
  assert.equal(statusOf(t), 'rejected'); assert.equal(crypto.readyToSend().length, 1);
  await boss.go('/admin/withdrawals/' + t.withdrawal_id, { ok: '0' }); balanced();
});

test('what was open at NOWPayments is left to staff', () => {
  const old = (state, id) => db.insert('crypto_payments', { user_id: other.id, remote_id: id, coin: 'btc', address: 'x', pay_amount: 1, price: 700, state, created_at: Date.now(), next_at: Date.now() });
  const a = old('seen', 'np1'), b = old('waiting', 'np2'), t = db.insert('transfers', { coin: 'btc', address: 'x', cents: 100, status: 'sending', created_at: Date.now() });
  crypto.leaveOldService(); crypto.leaveOldService();
  assert.equal(stateOf({ id: a }), 'check'); assert.equal(stateOf({ id: b }), 'expired'); assert.equal(statusOf({ id: t }), 'failed');
  assert.equal(db.val(`SELECT COUNT(*) FROM deposits WHERE reference LIKE 'NOWPayments%'`), 1);
  db.run('DELETE FROM transfers WHERE id=?', t); balanced();
});

test('every withdrawal waits for an admin, even a small one', async () => {
  market.closeDeposit(market.deposit(other.id, 4000, 'x'), true);
  await other.go('/wallet/withdraw', { amount: '10', coin: 'eth', pay_to: config.wallets.eth });
  const w = db.get('SELECT * FROM withdrawals ORDER BY id DESC');
  assert.equal(w.status, 'pending'); assert.equal(other.balance, 3000, 'set aside at once');
  await crypto.cryptoTick();
  assert.ok(!db.get('SELECT 1 FROM transfers WHERE withdrawal_id=?', w.id), 'nothing is sent without an admin');
  assert.ok((await other.go('/wallet')).text.includes('An admin checks and approves every withdrawal'));
  assert.ok((await boss.go('/admin/money')).text.includes('Send with crypto'));
  await boss.go('/admin/withdrawals/' + w.id, { ok: '0' }); // given back, so the next tests start clean
  assert.equal(other.balance, 4000); balanced();
});
test('the site\'s fees go to the owner\'s wallet', async () => {
  await seller.go('/sell/apply', { note: 'I sell things that I found myself.', country: 'Spain', agree: '1' });
  await boss.go(`/admin/sellers/${seller.id}`, { to: 'approved' });
  const game = db.val(`SELECT id FROM games WHERE slug='roblox'`);
  const offer = (await seller.go('/sell/offers/new', { game: String(game), category: 'items', title: 'A test sword', description: 'A very nice test sword.', unit: 'item', price: '100.00', way: 'manual', stock: '50', hours: '24', min_qty: '1' })).to;
  await boss.go('/admin/offers/' + offer.split('/').pop(), { to: 'active', rev: '1' });
  await seller.go('/sell');
  const order = (await buyer.go(offer + '/buy', { qty: '1', expected: '10500' })).to.split('/').pop();
  await seller.go(`/order/${order}/deliver`, { delivery: 'Here it is' });
  await buyer.go(`/order/${order}/confirm`, {});
  assert.equal(db.val('SELECT status FROM orders WHERE code=?', order), 'completed');

  const left = crypto.feesLeft(), moved = 5000 + 9000 + 2000 + 1000;
  assert.equal(left, 500 + 800 - Math.ceil(moved / 100), 'fees minus what stays at OxaPay for its costs');
  assert.ok((await boss.go('/admin/money')).text.includes(config.wallets.eth));
  await boss.go('/admin/crypto/fees', { amount: '50', coin: 'eth' });
  assert.equal(db.val('SELECT COUNT(*) FROM transfers WHERE withdrawal_id IS NULL'), 0, 'not more than there is');
  await boss.go('/admin/crypto/fees', { amount: '5', coin: 'eth' });
  const t = db.get('SELECT * FROM transfers WHERE withdrawal_id IS NULL');
  assert.equal(t.address, config.wallets.eth); assert.equal(t.amount, 0.00125);
  assert.equal(crypto.feesLeft(), left - 500 - 5, 'what was sent, and its share of the costs');
  await boss.go('/admin/crypto/confirm', { batch: t.batch, code: code() });
  Object.values(payouts).at(-1).status = 'confirmed';
  await crypto.cryptoTick();
  assert.equal(db.val('SELECT status FROM transfers WHERE id=?', t.id), 'done'); balanced();

  for (const p of ['/wallet', '/admin/money', '/help/crypto', '/privacy']) { const who = p.startsWith('/admin') ? boss : buyer, r = await who.go(p); assert.equal(r.status, 200, p); assert.ok(!/undefined|\[object|NaN/.test(r.text), p); }
});
