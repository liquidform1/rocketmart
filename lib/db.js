import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import config from '../config.js';

if (config.dbPath !== ':memory:') fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
const sqlite = new DatabaseSync(config.dbPath);
sqlite.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');

// Money is always whole cents. Times are milliseconds since 1970.
sqlite.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass TEXT NOT NULL, balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0),
  role TEXT NOT NULL DEFAULT 'user', banned INTEGER NOT NULL DEFAULT 0,
  seller TEXT NOT NULL DEFAULT 'none', seller_note TEXT NOT NULL DEFAULT '', verified INTEGER NOT NULL DEFAULT 0,
  bio TEXT NOT NULL DEFAULT '', country TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS games(
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT '',
  platforms TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 100, enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS game_kinds(game_id INTEGER NOT NULL REFERENCES games(id), kind TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY(game_id, kind));
CREATE TABLE IF NOT EXISTS offers(
  id INTEGER PRIMARY KEY, seller_id INTEGER NOT NULL REFERENCES users(id), game_id INTEGER NOT NULL REFERENCES games(id), kind TEXT NOT NULL,
  title TEXT NOT NULL, description TEXT NOT NULL, image TEXT NOT NULL DEFAULT '', platform TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'item', price INTEGER NOT NULL CHECK(price > 0), stock INTEGER NOT NULL CHECK(stock >= 0),
  min_qty INTEGER NOT NULL DEFAULT 1, bulk_qty INTEGER NOT NULL DEFAULT 0, bulk_pct INTEGER NOT NULL DEFAULT 0,
  instant INTEGER NOT NULL DEFAULT 0, hours INTEGER NOT NULL DEFAULT 24, status TEXT NOT NULL DEFAULT 'pending',
  moderation_note TEXT NOT NULL DEFAULT '', rev INTEGER NOT NULL DEFAULT 1,
  featured INTEGER NOT NULL DEFAULT 0, views INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS offers_game ON offers(game_id, kind, status);
CREATE INDEX IF NOT EXISTS offers_seller ON offers(seller_id);
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, buyer_id INTEGER NOT NULL REFERENCES users(id), seller_id INTEGER NOT NULL REFERENCES users(id),
  offer_id INTEGER REFERENCES offers(id), game_id INTEGER NOT NULL REFERENCES games(id), kind TEXT NOT NULL, title TEXT NOT NULL,
  unit TEXT NOT NULL, unit_price INTEGER NOT NULL, qty INTEGER NOT NULL, discount INTEGER NOT NULL DEFAULT 0,
  subtotal INTEGER NOT NULL, buyer_fee INTEGER NOT NULL, seller_fee INTEGER NOT NULL, total INTEGER NOT NULL CHECK(total > 0),
  note TEXT NOT NULL DEFAULT '', delivery TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'paid',
  created_at INTEGER NOT NULL, due_at INTEGER NOT NULL, delivered_at INTEGER,
  closed INTEGER NOT NULL DEFAULT 0, closed_at INTEGER, refunded INTEGER NOT NULL DEFAULT 0, seller_paid INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS orders_buyer ON orders(buyer_id);
CREATE INDEX IF NOT EXISTS orders_seller ON orders(seller_id, status);
CREATE INDEX IF NOT EXISTS orders_open ON orders(closed, status);
CREATE TABLE IF NOT EXISTS codes(id INTEGER PRIMARY KEY, offer_id INTEGER NOT NULL REFERENCES offers(id), code TEXT NOT NULL, order_id INTEGER REFERENCES orders(id));
CREATE INDEX IF NOT EXISTS codes_offer ON codes(offer_id, order_id);
CREATE TABLE IF NOT EXISTS order_events(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS events_order ON order_events(order_id);
CREATE TABLE IF NOT EXISTS disputes(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), opened_by TEXT NOT NULL, reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', outcome TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, closed_at INTEGER);
CREATE TABLE IF NOT EXISTS ticket_messages(
  id INTEGER PRIMARY KEY, dispute_id INTEGER NOT NULL REFERENCES disputes(id), side TEXT NOT NULL CHECK(side IN ('buyer','seller')),
  sender_id INTEGER NOT NULL REFERENCES users(id), staff INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ticket_dispute ON ticket_messages(dispute_id, side);
CREATE INDEX IF NOT EXISTS disputes_order ON disputes(order_id);
CREATE TABLE IF NOT EXISTS ledger(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount INTEGER NOT NULL, type TEXT NOT NULL,
  note TEXT NOT NULL, order_id INTEGER REFERENCES orders(id), balance_after INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id);
CREATE TABLE IF NOT EXISTS deposits(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount INTEGER NOT NULL, reference TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, closed_at INTEGER);
CREATE TABLE IF NOT EXISTS withdrawals(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), amount INTEGER NOT NULL, pay_to TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, closed_at INTEGER);
-- Crypto: a payment address handed to a buyer, and money sent out (to a user, or to the owner when withdrawal_id is NULL).
CREATE TABLE IF NOT EXISTS crypto_payments(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), remote_id TEXT NOT NULL UNIQUE, coin TEXT NOT NULL, address TEXT NOT NULL,
  pay_amount REAL NOT NULL, price INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'waiting', credited INTEGER NOT NULL DEFAULT 0, rate REAL,
  extras TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, next_at INTEGER);
CREATE INDEX IF NOT EXISTS crypto_payments_next ON crypto_payments(next_at);
CREATE INDEX IF NOT EXISTS crypto_payments_user ON crypto_payments(user_id);
CREATE TABLE IF NOT EXISTS transfers(
  id INTEGER PRIMARY KEY, withdrawal_id INTEGER REFERENCES withdrawals(id), coin TEXT NOT NULL, address TEXT NOT NULL, cents INTEGER NOT NULL,
  amount REAL NOT NULL DEFAULT 0, batch TEXT NOT NULL DEFAULT '', remote_id TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'creating', auto INTEGER NOT NULL DEFAULT 0,
  hash TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, closed_at INTEGER);
CREATE INDEX IF NOT EXISTS transfers_batch ON transfers(batch);
CREATE TABLE IF NOT EXISTS reviews(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id), seller_id INTEGER NOT NULL REFERENCES users(id), buyer_id INTEGER NOT NULL REFERENCES users(id),
  good INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '', reply TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS reviews_seller ON reviews(seller_id);
CREATE TABLE IF NOT EXISTS conversations(
  id INTEGER PRIMARY KEY, a_id INTEGER NOT NULL REFERENCES users(id), b_id INTEGER NOT NULL REFERENCES users(id), order_id INTEGER UNIQUE REFERENCES orders(id),
  offer_id INTEGER REFERENCES offers(id), last_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS conv_a ON conversations(a_id); CREATE INDEX IF NOT EXISTS conv_b ON conversations(b_id);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, conv_id INTEGER NOT NULL REFERENCES conversations(id), sender_id INTEGER REFERENCES users(id), text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_conv ON messages(conv_id);
CREATE TABLE IF NOT EXISTS conv_reads(conv_id INTEGER NOT NULL, user_id INTEGER NOT NULL, last_id INTEGER NOT NULL, PRIMARY KEY(conv_id, user_id));
CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL, link TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, seen);
CREATE TABLE IF NOT EXISTS saved(user_id INTEGER NOT NULL, offer_id INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(user_id, offer_id));
CREATE TABLE IF NOT EXISTS requests(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), game_id INTEGER NOT NULL REFERENCES games(id), kind TEXT NOT NULL,
  title TEXT NOT NULL, details TEXT NOT NULL, budget INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bids(
  id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL REFERENCES requests(id), seller_id INTEGER NOT NULL REFERENCES users(id), price INTEGER NOT NULL,
  hours INTEGER NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL, UNIQUE(request_id, seller_id));
CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), offer_id INTEGER NOT NULL REFERENCES offers(id), reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS admin_log(id INTEGER PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cart(user_id INTEGER NOT NULL REFERENCES users(id), offer_id INTEGER NOT NULL REFERENCES offers(id), qty INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, PRIMARY KEY(user_id, offer_id));
CREATE TABLE IF NOT EXISTS coupons(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, seller_id INTEGER REFERENCES users(id), pct INTEGER NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, ends_at INTEGER, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS follows(user_id INTEGER NOT NULL REFERENCES users(id), seller_id INTEGER NOT NULL REFERENCES users(id), at INTEGER NOT NULL, PRIMARY KEY(user_id, seller_id));
CREATE INDEX IF NOT EXISTS follows_seller ON follows(seller_id);
CREATE TABLE IF NOT EXISTS blocks(user_id INTEGER NOT NULL REFERENCES users(id), other_id INTEGER NOT NULL REFERENCES users(id), at INTEGER NOT NULL, PRIMARY KEY(user_id, other_id));
CREATE TABLE IF NOT EXISTS searches(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), q TEXT NOT NULL, game_id INTEGER REFERENCES games(id), kind TEXT NOT NULL, max INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recent(user_id INTEGER NOT NULL, offer_id INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(user_id, offer_id));
CREATE TABLE IF NOT EXISTS compares(user_id INTEGER NOT NULL, offer_id INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(user_id, offer_id));
CREATE TABLE IF NOT EXISTS offer_days(offer_id INTEGER NOT NULL, day TEXT NOT NULL, views INTEGER NOT NULL, PRIMARY KEY(offer_id, day));
CREATE TABLE IF NOT EXISTS questions(
  id INTEGER PRIMARY KEY, offer_id INTEGER NOT NULL REFERENCES offers(id), user_id INTEGER NOT NULL REFERENCES users(id),
  text TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, answered_at INTEGER);
CREATE INDEX IF NOT EXISTS questions_offer ON questions(offer_id);
CREATE TABLE IF NOT EXISTS replies(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS support_tickets(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), topic TEXT NOT NULL, subject TEXT NOT NULL, order_id INTEGER REFERENCES orders(id),
  status TEXT NOT NULL DEFAULT 'open', answered INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS support_messages(id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES support_tickets(id), sender_id INTEGER NOT NULL REFERENCES users(id), staff INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL, image TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS support_messages_ticket ON support_messages(ticket_id);
CREATE TABLE IF NOT EXISTS news(id INTEGER PRIMARY KEY, title TEXT NOT NULL, text TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS user_reports(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), about_id INTEGER NOT NULL REFERENCES users(id), reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recovery_codes(user_id INTEGER NOT NULL REFERENCES users(id), hash TEXT NOT NULL, PRIMARY KEY(user_id, hash));
CREATE TABLE IF NOT EXISTS logins(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), agent TEXT NOT NULL, ok INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS logins_user ON logins(user_id);
`);

/** Columns that were added after the first version, so an existing database keeps working. */
const column = (table, name, type) => {
  if (sqlite.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === name)) return false;
  sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  return true;
};
for (const name of ['headline', 'welcome', 'muted', 'totp', 'totp_next', 'staff_note']) column('users', name, `TEXT NOT NULL DEFAULT ''`);
column('users', 'away', 'INTEGER NOT NULL DEFAULT 0');
column('withdrawals', 'coin', `TEXT NOT NULL DEFAULT ''`);
column('offers', 'fields', `TEXT NOT NULL DEFAULT ''`);
column('transfers', 'auto', 'INTEGER NOT NULL DEFAULT 0'); // no longer used: every withdrawal is sent by an admin
column('crypto_payments', 'service', `TEXT NOT NULL DEFAULT 'nowpayments'`); // who handles it. Rows from before OxaPay get the old name
column('crypto_payments', 'expires_at', 'INTEGER NOT NULL DEFAULT 0');
column('crypto_payments', 'received', 'REAL NOT NULL DEFAULT 0');
column('transfers', 'service', `TEXT NOT NULL DEFAULT 'nowpayments'`);
column('transfers', 'fee', 'INTEGER NOT NULL DEFAULT 0'); // the network fee in cents, paid from the OxaPay balance
column('users', 'google_sub', 'TEXT');
column('users', 'house', 'INTEGER NOT NULL DEFAULT 0'); // the site's own shop account (lib/tokenu.js)
column('offers', 'supplier', `TEXT NOT NULL DEFAULT ''`); // like "tokenu:ONE_MONTH:8" for products the site buys in automatically
column('orders', 'supplier', `TEXT NOT NULL DEFAULT ''`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS supplier_orders(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id), supplier TEXT NOT NULL, uniqid TEXT NOT NULL, bot_invite TEXT NOT NULL DEFAULT '',
  cost INTEGER NOT NULL DEFAULT 0, duration TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL DEFAULT 0, invite TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, next_at INTEGER)`); // who they are at Google, when they sign in with Google
column('users', 'has_password', 'INTEGER NOT NULL DEFAULT 1'); // 0 for accounts made with Google, until they set one
sqlite.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users(google_sub)'); // the blanks of instant delivery, like "Username,Password"
column('users', 'totp_step', 'INTEGER NOT NULL DEFAULT 0');
column('users', 'referred_by', 'INTEGER REFERENCES users(id)');
column('sessions', 'agent', `TEXT NOT NULL DEFAULT ''`);
column('sessions', 'created_at', 'INTEGER NOT NULL DEFAULT 0');
column('sessions', 'seen_at', 'INTEGER NOT NULL DEFAULT 0');
column('orders', 'coupon', `TEXT NOT NULL DEFAULT ''`);
column('ticket_messages', 'image', `TEXT NOT NULL DEFAULT ''`);
if (column('offers', 'announced', 'INTEGER NOT NULL DEFAULT 0')) sqlite.exec(`UPDATE offers SET announced=1 WHERE status IN ('active','paused')`);

const cache = new Map();
function prep(sql) {
  let st = cache.get(sql);
  if (!st) { st = sqlite.prepare(sql); cache.set(sql, st); }
  return st;
}
export const all = (sql, ...a) => prep(sql).all(...a);
export const get = (sql, ...a) => prep(sql).get(...a);
export const run = (sql, ...a) => prep(sql).run(...a);
export const val = (sql, ...a) => { const r = prep(sql).get(...a); return r ? Object.values(r)[0] : undefined; };

/** Insert a plain object and return the new row id. Column names always come from our own code. */
export function insert(table, row) {
  const k = Object.keys(row);
  return Number(run(`INSERT INTO ${table}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...Object.values(row)).lastInsertRowid);
}

let depth = 0;
/** Run fn in one transaction. Everything inside is saved, or nothing is. */
export function tx(fn) {
  if (depth) return fn();
  sqlite.exec('BEGIN IMMEDIATE');
  depth = 1;
  try { const r = fn(); sqlite.exec('COMMIT'); return r; }
  catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  finally { depth = 0; }
}

const DEFAULTS = {
  buyer_fee_pct: '5', seller_fee_pct: '8', min_deposit: '500', min_withdrawal: '1000', auto_approve_sellers: '0', auto_approve_offers: '0',
  payment_instructions: '', support_contact: 'support@rocketmart.lol', levels: '1', referral_pct: '10', banned_words: '', google_verification: '', max_offers: '15', legal_name: '', legal_country: '', legal_address: '',
  // Discord boosts from TokenU: what each package costs there in cents (0 = not for sale), and what we add on top in percent.
  boost_cost_ONE_MONTH_8: '0', boost_cost_THREE_MONTH_8: '0', boost_cost_ONE_MONTH_14: '0', boost_cost_THREE_MONTH_14: '0', boost_cost_ONE_MONTH_30: '0', boost_cost_THREE_MONTH_30: '0', boost_markup: '20',
  // Prices typed in before the markup existed. Used until the cost is known.
  boost_price_ONE_MONTH_8: '0', boost_price_THREE_MONTH_8: '0', boost_price_ONE_MONTH_14: '0', boost_price_THREE_MONTH_14: '0', boost_price_ONE_MONTH_30: '0', boost_price_THREE_MONTH_30: '0', boost_low: '3', boost_alerted: '',
};
// A site whose support contact was saved empty gets the support address too.
run(`UPDATE settings SET value='support@rocketmart.lol' WHERE key='support_contact' AND value=''`);
export const setting = k => get('SELECT value FROM settings WHERE key=?', k)?.value ?? DEFAULTS[k];
export const setSetting = (k, v) => run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));
