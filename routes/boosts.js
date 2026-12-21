// Discord boosts from TokenU: the staff page, and the boost box on an order. How it works is in lib/tokenu.js.
import { all, setting, setSetting, tx } from '../lib/db.js';
import { html, money, ago, cents, fail, int, num, plural } from '../lib/util.js';
import { status } from '../lib/layout.js';
import { PACKAGES, tokenuOn, stockInfo, refreshStock, packsLeft, whySoldOut, costOf, priceOf, syncPackages, costKey, priceKey, boostsOf } from '../lib/tokenu.js';
import { adminPages } from './admin.js';

const STATE = { NEW: 'Ordered', PROCESS: 'Being added', PROCESSING: 'Being added', PENDING: 'Waiting', COMPLETED: 'Done', COMPLETE: 'Done', SUCCESS: 'Done', DONE: 'Done', ERROR: 'Failed', INVALID: 'Failed', TERMINATED: 'Stopped', FAILED: 'Failed' };
const stateText = s => STATE[s] || (s ? s[0] + s.slice(1).toLowerCase() : 'Ordered');

/** The box on the order page: the bot to invite, and how far TokenU is. */
export function boostPanel(o, buyer) {
  const s = o.supplier && boostsOf(o.id);
  if (!s) return '';
  return html`<section class="panel boosts"><h2>Your Discord boosts</h2>
<p><b>${s.amount}x boosts for ${s.duration === 'THREE_MONTH' ? '3 months' : '1 month'}</b> to <a href="https://discord.gg/${s.invite}" target="_blank" rel="noopener">discord.gg/${s.invite}</a></p>
<p>Status: <b>${o.status === 'paid' ? stateText(s.status) : o.status === 'canceled' ? 'Refunded' : 'Done'}</b>${s.details ? html` <span class="muted">· ${s.details}</span>` : ''}</p>
${buyer && o.status === 'paid' && s.bot_invite ? html`<p>If the boosts don't start, add our bot to your server. It only needs to join.</p><a class="btn" href="${s.bot_invite}" target="_blank" rel="noopener">Invite bot</a>` : ''}
${buyer && o.status === 'paid' ? html`<p class="muted after-form">This page updates by itself. Keep the invite link working until the boosts are in.</p>` : ''}</section>`;
}

export default app => {
  const { page, post, log } = adminPages(app);

  page('/admin/boosts', 'Discord boosts', c => {
    const s = stockInfo(), on = tokenuOn();
    const orders = all(`SELECT s.*, o.code, o.total, o.status AS ostatus, u.username FROM supplier_orders s JOIN orders o ON o.id=s.order_id JOIN users u ON u.id=o.buyer_id ORDER BY s.id DESC LIMIT 50`);
    const left = p => { const n = packsLeft(p); return n <= +setting('boost_low') ? html`<span class="neg">${num(n)}</span>` : num(n); }, missing = PACKAGES.filter(p => !priceOf(p)).length;
    return html`<h1>Discord boosts</h1>
${on ? '' : html`<p class="flash">Not connected. Add TOKENU_API_KEY in Render > Environment (or in .env on your computer) and restart. Until then the boosts are shown as sold out.</p>`}
${on && missing ? html`<p class="flash error"><b>${missing === PACKAGES.length ? 'None of the packages can be bought yet.' : `${plural(missing, 'package')} can\'t be bought yet.`}</b> Type below what TokenU charges you for each one, then press Save. Your TokenU balance alone isn't enough, because TokenU doesn't tell the site its prices.</p>` : ''}
<p class="text muted">The site sells these itself and orders them from TokenU the moment someone pays. Type what TokenU charges you for the whole package (not for one boost), and the site sells it for that plus your markup. Packages without a cost are shown as sold out. To take one off the site, press Hide under Products. After each order the cost is updated to what TokenU really charged, and the price follows. Everything buyers pay shows up under Fees, and TokenU takes its cost from your TokenU balance. Nobody can buy a package that balance doesn't cover.</p>
<dl class="figures"><div><dt>TokenU balance</dt><dd>${s.balance === null ? '–' : '$' + s.balance.toFixed(2)}</dd></div><div><dt>Boosts in stock, 1 month</dt><dd>${s.available.ONE_MONTH ?? '–'}</dd></div><div><dt>Boosts in stock, 3 months</dt><dd>${s.available.THREE_MONTH ?? '–'}</dd></div></dl>
<p class="muted">${s.at ? html`Checked ${ago(s.at)}.${s.error ? html` <span class="neg">TokenU said: ${s.error}</span>` : ''}` : 'Not checked yet.'} ${on ? html`<form method="post" action="/admin/boosts/refresh" class="inline">${c.csrf}<button class="link-btn">Check now</button></form>` : ''}</p>
<form method="post" action="/admin/boosts" class="after-form">${c.csrf}<table class="stack"><thead><tr><th>Package</th><th class="r">TokenU cost ($)</th><th class="r">Your price</th><th class="r">You earn</th><th class="r">Left</th></tr></thead><tbody>${PACKAGES.map(p => html`<tr><td class="main">${p.title}</td><td class="r" data-label="TokenU cost ($)"><input name="${costKey(p)}" inputmode="decimal" class="short" aria-label="TokenU cost of ${p.title}" value="${costOf(p).known ? (costOf(p).cents / 100).toFixed(2) : ''}" placeholder="0.00"></td><td class="r" data-label="Your price">${priceOf(p) ? money(priceOf(p)) : html`<span class="muted">Sold out</span>`}${on && whySoldOut(p) ? html`<small class="line neg">${whySoldOut(p)}</small>` : ''}</td><td class="r" data-label="You earn">${costOf(p).known ? money(priceOf(p) - costOf(p).cents) : html`<span class="muted">${costOf(p).cents ? 'Type the cost' : '–'}</span>`}</td><td class="r" data-label="Left">${left(p)}</td></tr>`)}</tbody></table>
<label class="after-table narrow">Markup on TokenU's cost (%)<input type="number" name="boost_markup" min="0" max="500" required value="${setting('boost_markup')}"></label><label class="narrow">Warn me when a package has this many or fewer left<input type="number" name="boost_low" min="0" max="1000" required value="${setting('boost_low')}"></label><button class="btn">Save</button></form>
<h2>Boost orders</h2>${orders.length ? html`<table class="stack"><thead><tr><th>Order</th><th>Buyer</th><th>Server</th><th class="r">Paid</th><th class="r">TokenU cost</th><th>TokenU</th></tr></thead><tbody>${orders.map(o => html`<tr><td class="main"><a href="/admin/disputes/${o.code}">#${o.code}</a><small class="line muted">${o.amount}x, ${o.duration === 'THREE_MONTH' ? '3 months' : '1 month'} · ${ago(o.created_at)}</small></td><td data-label="Buyer">${o.username}</td><td data-label="Server">discord.gg/${o.invite}</td><td class="r" data-label="Paid">${money(o.total)}</td><td class="r" data-label="TokenU cost">${money(o.cost)}</td><td data-label="TokenU">${status(o.ostatus)}<small class="line muted">${o.uniqid} · ${stateText(o.status)}${o.details ? ' · ' + o.details : ''}</small></td></tr>`)}</tbody></table>` : html`<p class="muted">No boost orders yet.</p>`}`;
  });
  post('/admin/boosts', async c => {
    tx(() => {
      for (const p of PACKAGES) {
        const v = String(c.b[costKey(p)] ?? '').trim();
        setSetting(costKey(p), !v || +v === 0 ? 0 : cents(v, 'cost of ' + p.title, 100000));
        setSetting(priceKey(p), 0); // prices from before the markup are done with
      }
      setSetting('boost_markup', int(c.b.boost_markup ?? setting('boost_markup'), 'The markup', 0, 500));
      setSetting('boost_low', int(c.b.boost_low, 'The warning level', 0, 1000));
    });
    syncPackages(true);
    if (tokenuOn()) await refreshStock().catch(() => {});
    log(c, 'Changed the Discord boost packages');
    const s = stockInfo();
    if (tokenuOn() && s.balance === null) fail(`Saved, but TokenU didn't give your balance (${s.error}), so everything stays sold out. Check TOKENU_API_KEY in Render.`);
    return 'Saved. Packages with a cost are on sale while your TokenU balance covers them. The others are shown as sold out.';
  });
  post('/admin/boosts/refresh', async () => { await refreshStock(); return 'Checked with TokenU.'; });
};
