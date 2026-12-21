import { all, get, run, insert } from '../lib/db.js';
import { html, money, num, when, ago, left, dayKey, text, oneOf, fail, limit, HOUR, messageWait } from '../lib/util.js';
import { saveImage } from '../lib/images.js';
import { orderByCode, deliver, confirm, sellerRefund, openTicket, ticketSay, ticketMessages, disputeFrom, notify, REASONS, RECEIVE_HOURS } from '../lib/market.js';

import { status, gameIcon, options, act, online } from '../lib/layout.js';
import { chat, markRead, messageItem, sayForm, tabs } from './account.js';
import { boostPanel } from './boosts.js';

export const orderTable = (rows, who) => html`<table class="stack"><thead><tr><th>Order</th><th>${who === 'seller' ? 'Seller' : 'Buyer'}</th><th>Date</th><th class="r">Quantity</th><th class="r">${who === 'seller' ? 'Paid' : 'You get'}</th><th>Status</th></tr></thead><tbody>${rows.map(o => html`<tr>
<td class="main">${gameIcon(o.slug)}<a href="/order/${o.code}">${o.title}</a><small class="line muted">#${o.code} · ${o.game}</small></td><td data-label="${who === 'seller' ? 'Seller' : 'Buyer'}">${o.person}</td><td class="nowrap" data-label="Date">${when(o.created_at)}</td><td class="r" data-label="Quantity">${num(o.qty)}</td>
<td class="r" data-label="${who === 'seller' ? 'Paid' : 'You get'}"><span>${money(who === 'seller' ? o.total : o.closed ? o.seller_paid : o.subtotal - o.seller_fee)}${o.refunded ? html`<small class="line muted">${money(o.refunded)} refunded</small>` : ''}</span></td>
<td data-label="Status"><span>${status(o.status)}${o.status === 'paid' ? html`<small class="line ${o.due_at < Date.now() ? 'neg' : 'muted'}">${o.due_at < Date.now() ? 'Late' : 'Due in ' + left(o.due_at)}</small>` : ''}</span></td></tr>`)}</tbody></table>`;
export const FILTERS = [['', 'All orders'], ['paid', 'Waiting for delivery'], ['delivered', 'Delivered'], ['completed', 'Completed'], ['disputed', 'In dispute'], ['refunded', 'Refunded'], ['canceled', 'Canceled']];
/** Orders of one person, as the buyer or as the seller. */
export function ordersOf(side, userId, st, q = '') {
  const other = side === 'buyer' ? 'seller' : 'buyer';
  return all(`SELECT o.*, u.username AS person, g.name AS game, g.slug FROM orders o JOIN users u ON u.id=o.${other}_id JOIN games g ON g.id=o.game_id WHERE o.${side}_id=?1 AND (?2='' OR o.status=?2) AND (o.title LIKE ?3 ESCAPE '\\' OR o.code LIKE ?3 ESCAPE '\\' OR u.username LIKE ?3 ESCAPE '\\' OR g.name LIKE ?3 ESCAPE '\\') ORDER BY o.id DESC LIMIT 200`, userId, FILTERS.some(f => f[0] === st) ? st : '', '%' + String(q).slice(0, 60).replace(/^#/, '').replace(/[\\%_]/g, '\\$&') + '%');
}
export const statusFilter = c => html`<form action="${c.path}" data-auto><select name="status" aria-label="Filter by status">${options(FILTERS, c.q.status)}</select><noscript><button class="btn plain">Filter</button></noscript></form>`;

/** Search and status in one form, for lists that can get long. */
export const orderFilters = c => html`<form class="filters" action="${c.path}" data-auto><input type="search" name="q" placeholder="Product, person or number" aria-label="Search orders" maxlength="60" value="${c.q.q || ''}"><select name="status" aria-label="Filter by status">${options(FILTERS, c.q.status)}</select><button class="btn plain">Search</button></form>`;
/** One side's orders as a spreadsheet. */
export function orderSheet(c, side) {
  limit('export' + c.user.id, 10, HOUR);
  const d = n => (n / 100).toFixed(2), rows = all(`SELECT o.*, u.username AS person, g.name AS game FROM orders o JOIN users u ON u.id=o.${side === 'buyer' ? 'seller' : 'buyer'}_id JOIN games g ON g.id=o.game_id WHERE o.${side}_id=? ORDER BY o.id DESC`, c.user.id);
  c.download(`${side === 'buyer' ? 'orders' : 'sales'}-${dayKey()}.csv`, [['Order', 'Date', 'Product', 'Game', side === 'buyer' ? 'Seller' : 'Buyer', 'Quantity', 'Price', 'Fee', side === 'buyer' ? 'Paid' : 'You got', 'Refunded', 'Status'],
    ...rows.map(o => [o.code, new Date(o.created_at).toISOString(), o.title, o.game, o.person, o.qty, d(o.subtotal), d(side === 'buyer' ? o.buyer_fee : o.seller_fee), d(side === 'buyer' ? o.total : o.seller_paid), d(o.refunded), o.status])], true);
}

export default app => {
  app.get('/orders.csv', 'user', c => orderSheet(c, 'buyer'));
  app.get('/order/:code/receipt', 'user', c => {
    const o = mine(c);
    if (!o) return c.missing('That order doesn\'t exist.');
    const buyer = o.side === 'buyer';
    c.page('Receipt #' + o.code, html`<p class="crumb"><a href="/order/${o.code}">Order #${o.code}</a></p><div class="row-between"><h1>Receipt</h1><button type="button" class="btn plain" data-print>Print</button></div>
<dl class="terms details"><div><dt>Order</dt><dd>#${o.code}</dd></div><div><dt>Date</dt><dd>${when(o.created_at)}, ${new Date(o.created_at).getFullYear()}</dd></div><div><dt>Buyer</dt><dd>${o.buyer}</dd></div><div><dt>Seller</dt><dd>${o.seller}</dd></div><div><dt>Product</dt><dd>${o.title}</dd></div><div><dt>Game</dt><dd>${o.game} · ${o.category}</dd></div><div><dt>Quantity</dt><dd>${num(o.qty)} × ${o.unit} at ${money(o.unit_price)}</dd></div>${o.discount ? html`<div><dt>Discount</dt><dd>−${money(o.discount)}</dd></div>` : ''}
<div><dt>${buyer ? 'Service fee' : 'Selling fee'}</dt><dd>${money(buyer ? o.buyer_fee : o.seller_fee)}</dd></div><div><dt>${buyer ? 'Total paid' : 'You get'}</dt><dd><b>${money(buyer ? o.total : o.closed ? o.seller_paid : o.subtotal - o.seller_fee)}</b></dd></div>${o.refunded ? html`<div><dt>Refunded</dt><dd>${money(o.refunded)}</dd></div>` : ''}<div><dt>Status</dt><dd>${status(o.status)}</dd></div></dl>`, { active: buyer ? 'orders' : 'sell' });
  });
  app.get('/orders', 'user', c => {
    const rows = ordersOf('buyer', c.user.id, c.q.status || '', c.q.q || '');
    c.page('My orders', html`<div class="row-between"><h1>My orders</h1>${rows.length ? html`<a href="/orders.csv" download>Download as a spreadsheet</a>` : ''}</div>${rows.length || c.q.status || c.q.q ? orderFilters(c) : ''}${rows.length ? orderTable(rows, 'seller') : c.q.status || c.q.q ? html`<p class="muted">No orders match. <a href="/orders">Show all orders</a></p>` : html`<p class="muted">You haven't bought anything yet. <a href="/games">Browse the marketplace</a></p>`}`, { active: 'orders' });
  });

  const mine = (c, side) => {
    const o = orderByCode(c.p.code), is = o && (o.buyer_id === c.user.id ? 'buyer' : o.seller_id === c.user.id ? 'seller' : '');
    if (!is) return null;
    if (side && side !== is) fail('Only the ' + side + ' can do that.');
    o.side = is;
    return o;
  };

  app.get('/order/:code', 'user', c => {
    const o = mine(c);
    if (!o) return c.user.role === 'admin' && orderByCode(c.p.code) ? c.redirect('/admin/disputes/' + c.p.code) : c.missing('That order doesn\'t exist.');
    const buyer = o.side === 'buyer', conv = get('SELECT * FROM conversations WHERE order_id=?', o.id), d = get('SELECT * FROM disputes WHERE order_id=? ORDER BY id DESC', o.id), from = disputeFrom(o, o.side), can = from !== null && from <= Date.now();
    const events = all('SELECT * FROM order_events WHERE order_id=? ORDER BY id', o.id), rev = get('SELECT * FROM reviews WHERE order_id=?', o.id), url = '/order/' + o.code;
    markRead(conv.id, c.user.id);
    const answers = buyer || d ? [] : all('SELECT title, text FROM replies WHERE user_id=? ORDER BY id', c.user.id), again = buyer && o.offer_id && get(`SELECT 1 FROM offers WHERE id=? AND status IN ('active','paused')`, o.offer_id);
    const now = {
      paid: buyer ? `The seller has ${left(o.due_at)} left to deliver. If they don't, you get your money back automatically.` : `Deliver and mark it as delivered within ${left(o.due_at)}, or the buyer is refunded automatically.`,
      delivered: buyer ? 'Check what you got. Click Received only if it\'s right, because that pays the seller. If something\'s wrong, open a dispute.' : from > Date.now() ? `Waiting for the buyer to click Received. You're paid when they do. If they haven't in ${left(from)}, you can open a dispute.` : `The buyer hasn't clicked Received for more than ${RECEIVE_HOURS} hours. You can open a dispute now.`,
      completed: buyer ? 'All done. The seller was paid.' : `The buyer got it. You were paid ${money(o.seller_paid)}.`,
      disputed: 'Support is handling this in private tickets. Nobody gets the money until it\'s settled.',
      refunded: buyer ? `${money(o.refunded)} went back to your balance.` : 'The buyer was refunded.', canceled: buyer ? `${money(o.refunded)} went back to your balance.` : 'The buyer got their money back.',
    }[o.status];
    c.page('Order #' + o.code, html`<p class="crumb"><a href="${buyer ? '/orders' : '/sell/orders'}">${buyer ? 'My orders' : 'Sales'}</a></p>
<div class="order"><div><h1>${gameIcon(o.slug)}${o.title}</h1><div class="now"><p class="now-status">${status(o.status)}</p><p>${now}</p>
  ${buyer && ['delivered', 'disputed'].includes(o.status) ? act(c, url + '/confirm', 'Received', { cls: o.status === 'delivered' ? 'btn' : 'btn plain', ask: `Did you get everything? This pays the seller, and you can't get the money back afterwards.` }) : ''}
  ${can ? html`<a href="#dispute" class="open-claim" data-open="dispute">Open a dispute</a>` : ''}
  ${d ? html`<a class="${o.status === 'disputed' ? 'btn' : ''}" href="${url}/ticket">${o.status === 'disputed' ? 'Open your ticket' : 'See your ticket'}</a>` : ''}</div>
  ${boostPanel(o, buyer)}
  ${!buyer && o.status === 'paid' && !o.supplier ? html`<form method="post" action="${url}/deliver" class="panel"><h2>Deliver</h2>${c.csrf}<label>What the buyer needs<textarea name="delivery" rows="5" required maxlength="5000" placeholder="Login details, a code, or how you handed it over"></textarea><small class="muted">Only the buyer sees this, and support if there's a dispute.</small></label><button class="btn">Mark as delivered</button></form>` : ''}
  ${o.delivery ? html`<h2>Delivery</h2><div class="secret"><button type="button" class="btn plain" data-reveal>Show delivery</button><pre hidden>${o.delivery}</pre><button type="button" class="link-btn" data-copy hidden>Copy</button></div>` : ''}
  ${can ? html`<details id="dispute" class="panel-fold"><summary>Open a dispute</summary><form method="post" action="${url}/dispute">${c.csrf}<label>What happened?<select name="reason">${options(REASONS[o.side].map(r => [r, r]))}</select></label><label>Tell support more<textarea name="details" rows="5" required minlength="20" maxlength="2000"></textarea><small class="muted">Only support reads this. The ${buyer ? 'seller' : 'buyer'} sees the reason, but not what you write.</small></label><button class="btn">Open dispute</button><p class="muted after-form">The order chat closes and you each get a private ticket with support.</p></form></details>` : ''}
  ${rev ? html`<h2>Review</h2><p class="${rev.good ? 'pos' : 'neg'}">${rev.good ? 'Positive' : 'Negative'}</p>${rev.text ? html`<p class="text">${rev.text}</p>` : ''}${rev.reply ? html`<p class="reply"><b>Seller's answer:</b> ${rev.reply}</p>` : !buyer ? html`<form method="post" action="${url}/reply">${c.csrf}<label>Answer this review<textarea name="reply" rows="2" required maxlength="500"></textarea></label><button class="btn plain">Post answer</button></form>` : ''}`
    : buyer && o.status === 'completed' ? html`<form method="post" action="${url}/review" class="panel"><h2>How was it?</h2>${c.csrf}<div class="choice"><label class="check"><input type="radio" name="good" value="1" required> Good</label><label class="check"><input type="radio" name="good" value="0"> Bad</label></div><label>Tell other buyers more (optional)<textarea name="text" rows="3" maxlength="500"></textarea></label><button class="btn plain">Post review</button></form>` : ''}
  ${o.supplier ? html`<section class="panel"><h2>Questions about this order?</h2><p>Boosts are delivered automatically, so there's no seller to chat with. <a href="/support">Write to support</a> with the order number #${o.code}.</p><ul id="thread" data-poll="/messages/${conv.id}/poll" data-state="${o.status}" hidden></ul></section>` : chat(c, conv, o.status, d ? `This chat was closed when the dispute was opened.${o.status === 'disputed' ? ' Write to support in your ticket.' : ''}` : '', { title: `Chat with ${buyer ? o.seller : o.buyer}`, top: answers.length ? html`<p class="buttons" id="answers">${answers.map(a => html`<button type="button" class="btn plain small" data-answer="${a.text}">${a.title}</button>`)}</p>` : '' })}
</div><aside><div class="calc"><h2>Order #${o.code}</h2>
  <div class="sum"><span>${num(o.qty)} × ${o.unit}</span><span>${money(o.unit_price * o.qty)}</span></div>${o.discount ? html`<div class="sum"><span>${o.coupon ? `Discount (${o.coupon})` : 'Discount'}</span><span>−${money(o.discount)}</span></div>` : ''}
  ${buyer ? html`<div class="sum muted"><span>Service fee</span><span>${money(o.buyer_fee)}</span></div><div class="total"><span>Total</span><strong>${money(o.total)}</strong></div>` : html`<div class="sum muted"><span>Selling fee</span><span>−${money(o.seller_fee)}</span></div><div class="total"><span>You get</span><strong>${money(o.closed ? o.seller_paid : o.subtotal - o.seller_fee)}</strong></div>`}
  ${o.refunded ? html`<div class="sum"><span>Refunded to ${buyer ? 'you' : 'the buyer'}</span><span>${money(o.refunded)}</span></div>` : ''}</div>
  <dl class="terms side"><div><dt>${buyer ? 'Seller' : 'Buyer'}</dt><dd>${buyer ? html`<a href="/u/${o.seller}">${o.seller}</a><small class="line">${online(o.seller_seen)}</small>` : o.buyer}</dd></div><div><dt>Type</dt><dd>${o.category}</dd></div>${o.delivered_at ? html`<div><dt>Delivered</dt><dd>${when(o.delivered_at)}</dd></div>` : html`<div><dt>Deadline</dt><dd>${when(o.due_at)}</dd></div>`}${o.note ? html`<div><dt>Note</dt><dd class="pre">${o.note}</dd></div>` : ''}</dl>
  ${!buyer && !o.closed ? act(c, url + '/refund', 'Refund the buyer', { cls: 'link-btn danger', ask: `Refund the whole ${money(o.total)} to the buyer? You can't undo this.` }) : ''}
  <p class="after-form">${again ? html`<a href="/offer/${o.offer_id}">Buy this again</a><br>` : ''}<a href="${url}/receipt">Receipt</a><br><a href="/support?topic=An+order&amp;order=${o.code}">Ask support about this order</a></p>
  <h2>What happened</h2><ol class="events">${events.map(e => html`<li><small class="muted">${when(e.at)}</small>${e.text}</li>`)}</ol></aside></div>`, { active: buyer ? 'orders' : 'sell' });
  });

  const action = (path, side, fn, then = '') => app.post('/order/:code/' + path, 'user', c => {
    const o = mine(c, side);
    if (!o) return c.missing();
    c.flash('success', fn(o, c));
    c.redirect('/order/' + o.code + then);
  });

  // ---- Disputes: each side has a private ticket with support ----
  const ticket = c => {
    const o = mine(c), d = o && get('SELECT * FROM disputes WHERE order_id=? ORDER BY id DESC', o.id);
    return d ? { o, d } : null;
  };
  app.get('/disputes', 'user', c => {
    const rows = all(`SELECT d.*, o.code, o.title, o.status AS order_status, o.buyer_id FROM disputes d JOIN orders o ON o.id=d.order_id WHERE o.buyer_id=?1 OR o.seller_id=?1 ORDER BY d.status='open' DESC, d.id DESC LIMIT 100`, c.user.id);
    c.page('Disputes', html`${tabs(c)}<h1>Disputes</h1>${rows.length ? html`<table class="stack"><thead><tr><th>Order</th><th>You are the</th><th>Reason</th><th>Opened</th><th>Outcome</th></tr></thead><tbody>${rows.map(d => html`<tr><td class="main"><a href="/order/${d.code}/ticket">${d.title}</a><small class="line muted">#${d.code}</small></td><td data-label="You are the">${d.buyer_id === c.user.id ? 'Buyer' : 'Seller'}</td><td data-label="Reason">${d.reason}</td><td data-label="Opened">${ago(d.created_at)}</td><td data-label="Outcome">${d.status === 'open' ? html`<span class="status pending">Open</span>` : d.outcome}</td></tr>`)}</tbody></table>` : html`<p class="muted">You have no disputes.</p>`}`, { active: 'account' });
  });
  app.get('/order/:code/ticket', 'user', c => {
    const t = ticket(c);
    if (!t) return c.missing('There is no dispute on that order.');
    const { o, d } = t, other = o.side === 'buyer' ? 'seller' : 'buyer', url = '/order/' + o.code;
    c.page('Ticket for #' + o.code, html`<p class="crumb"><a href="${url}">Order #${o.code}</a></p><h1>Your ticket with support</h1>
<p class="text muted">Only you and support can read this. The ${other} has a separate ticket, and you can't write to each other.</p>
<dl class="terms details"><div><dt>Product</dt><dd>${o.title}</dd></div><div><dt>Opened by</dt><dd>${d.opened_by === o.side ? 'You' : 'The ' + other}, ${ago(d.created_at)}</dd></div><div><dt>Reason</dt><dd>${d.reason}</dd></div><div><dt>${d.status === 'open' ? 'Status' : 'Outcome'}</dt><dd>${d.status === 'open' ? html`<span class="status pending">Open</span>` : d.outcome}</dd></div></dl>
<ul class="thread" id="thread" data-poll="${url}/ticket/poll" data-state="${d.status}" aria-live="polite">${ticketMessages(d.id, o.side).map(m => messageItem(m, c.user.id))}</ul>
${d.status === 'open' ? html`${sayForm(c, url + '/ticket', 'Write to support', '', true)}${o.side === 'seller' ? act(c, url + '/refund', 'Refund the buyer instead', { cls: 'link-btn danger', ask: `Refund the whole ${money(o.total)} to the buyer? You can't undo this.` }) : html`<p class="after-form">Solved after all? Click Received on <a href="${url}">the order</a>.</p>`}` : html`<p class="muted">This ticket is closed.</p>`}`, { active: o.side === 'buyer' ? 'orders' : 'sell' });
  });
  app.get('/order/:code/ticket/poll', 'user', c => {
    const t = ticket(c);
    if (!t) return c.missing();
    c.json({ html: String(html`${ticketMessages(t.d.id, t.o.side, parseInt(c.q.after) || 0).map(m => messageItem(m, c.user.id))}`), state: t.d.status });
  });
  app.post('/order/:code/ticket', 'user', c => {
    const t = ticket(c);
    if (!t) return c.missing();
    limit('say' + c.user.id, 30, 5 * 60e3);
    const body = text(c.b.text, 'The message', 1, 2000);
    messageWait(c.user.id);
    ticketSay(t.d, t.o.side, c.user, body, false, c.b.image ? saveImage(c.b.image) : '');
    c.redirect('/order/' + t.o.code + '/ticket');
  });

  action('deliver', 'seller', (o, c) => { deliver(o.id, text(c.b.delivery, 'The delivery', 3, 5000)); return `Marked as delivered. You're paid when the buyer clicks Received.`; });
  action('confirm', 'buyer', o => { confirm(o.id); return 'Thanks. The seller has been paid. How was it?'; });
  action('dispute', null, (o, c) => { openTicket(o.id, o.side, c.user, oneOf(c.b.reason, REASONS[o.side], 'reason'), text(c.b.details, 'What you tell support', 20, 2000)); return 'Dispute opened. This is your private ticket with support.'; }, '/ticket');
  action('refund', 'seller', o => { sellerRefund(o.id); return 'The buyer got everything back.'; });
  action('review', 'buyer', (o, c) => {
    if (o.status !== 'completed') fail('You can review an order once it\'s complete.');
    if (!['0', '1'].includes(c.b.good)) fail('Choose good or bad.');
    if (get('SELECT 1 FROM reviews WHERE order_id=?', o.id)) fail('You already reviewed this order.');
    insert('reviews', { order_id: o.id, seller_id: o.seller_id, buyer_id: o.buyer_id, good: +c.b.good, text: text(c.b.text, 'The review', 0, 500), created_at: Date.now() });
    notify(o.seller_id, `New review on order #${o.code}`, '/order/' + o.code);
    return 'Thanks for the review.';
  });
  action('reply', 'seller', (o, c) => {
    const r = get('SELECT * FROM reviews WHERE order_id=?', o.id);
    if (!r || r.reply) fail('You can\'t answer this review.');
    run('UPDATE reviews SET reply=? WHERE id=?', text(c.b.reply, 'The answer', 2, 500), r.id);
    return 'Your answer is public now.';
  });
};
