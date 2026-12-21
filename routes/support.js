// Support tickets about anything except an open dispute, and news.
import { all, get, run, insert, tx } from '../lib/db.js';
import { html, raw, ago, day, text, oneOf, fail, limit, HOUR, messageWait } from '../lib/util.js';
import { humanBox, isHuman } from '../lib/turnstile.js';
import { notify } from '../lib/market.js';
import { saveImage } from '../lib/images.js';
import { ARTICLES } from '../lib/help.js';
import { act, options } from '../lib/layout.js';
import { tabs, messageItem, sayForm, pictureField } from './account.js';

export const TOPICS = ['Paying and withdrawing', 'An order', 'My account', 'Selling', 'Report a problem', 'Something else'];
export const supportMessages = (id, after = 0) => all('SELECT m.*, u.username FROM support_messages m JOIN users u ON u.id=m.sender_id WHERE m.ticket_id=? AND m.id>? ORDER BY m.id', id, after);
export const ticketState = t => t.status === 'closed' ? html`<span class="status">Closed</span>` : t.answered ? html`<span class="status answered">Answered</span>` : html`<span class="status open">Waiting for support</span>`;

/** Write in a ticket, as its owner or as staff. */
export const write = (t, user, body, staff = false, image = '') => tx(() => {
  if (get('SELECT status FROM support_tickets WHERE id=?', t.id).status !== 'open') fail('This ticket is closed.');
  insert('support_messages', { ticket_id: t.id, sender_id: user.id, staff: staff ? 1 : 0, text: body, image, at: Date.now() });
  run('UPDATE support_tickets SET answered=?, last_at=? WHERE id=?', staff ? 1 : 0, Date.now(), t.id);
  if (staff) notify(t.user_id, `Support answered: ${t.subject}`, '/support/' + t.id);
  else for (const a of all(`SELECT id FROM users WHERE role='admin'`)) notify(a.id, `${user.username} wrote to support: ${t.subject}`, '/admin/support/' + t.id);
});

export default app => {
  const form = (c, v = {}) => html`<form method="post" action="/support">${c.csrf}<label>What is it about?<select name="topic">${options(TOPICS.map(t => [t, t]), v.topic)}</select></label><label>Order number (optional)<input name="order" maxlength="12" value="${v.order || ''}" placeholder="K7M2QXPA"></label><label>In a few words<input name="subject" required minlength="4" maxlength="90" value="${v.subject || ''}"></label><label>What happened?<textarea name="text" rows="6" required minlength="10" maxlength="4000">${v.text || ''}</textarea></label>${pictureField()}${humanBox('support')}<button class="btn">Send to support</button></form>`;
  app.get('/support', c => {
    const rows = c.user ? all('SELECT * FROM support_tickets WHERE user_id=? ORDER BY status, last_at DESC LIMIT 100', c.user.id) : [];
    c.page('Support', html`${c.user ? tabs(c) : ''}<h1>Support</h1>${rows.length ? html`<table class="stack"><thead><tr><th>Ticket</th><th>About</th><th>Last message</th><th>Status</th></tr></thead><tbody>${rows.map(t => html`<tr><td class="main"><a href="/support/${t.id}">${t.subject}</a></td><td data-label="About">${t.topic}</td><td data-label="Last message">${ago(t.last_at)}</td><td data-label="Status">${ticketState(t)}</td></tr>`)}</tbody></table>` : ''}
<div class="two after-form"><section><h2>Write to us</h2>${c.user ? form(c, c.q) : html`<p>Sign in first, so we can answer you and see your orders.</p><a class="btn" href="/login?next=/support">Sign in</a>`}</section>
<section><h2>Quick answers</h2><ul>${ARTICLES.filter(a => ['not-delivered', 'disputes', 'account-taken-back', 'scams', 'withdraw', 'get-paid', 'two-step'].includes(a.slug)).map(a => html`<li><a href="/help/${a.slug}">${a.title}</a></li>`)}</ul><p class="more"><a href="/help">All help pages</a></p><p class="muted">Something wrong with an order you haven't confirmed? Open a dispute on the order page instead. That stops the payment.</p></section></div>`, { active: c.user ? 'account' : '' });
  });
  app.post('/support', 'user', async c => {
    if (!await isHuman(c)) fail('Please finish the "verify you are human" check, then send it again.');
    const topic = oneOf(c.b.topic, TOPICS, 'topic'), subject = text(c.b.subject, 'The title', 4, 90), body = text(c.b.text, 'The message', 10, 4000), code = String(c.b.order || '').trim().replace(/^#/, '').toUpperCase();
    const order = code ? get('SELECT id FROM orders WHERE code=?1 AND (buyer_id=?2 OR seller_id=?2)', code, c.user.id) || fail('You don\'t have an order with that number.') : null;
    limit('support' + c.user.id, 6, 24 * HOUR);
    messageWait(c.user.id);
    const image = c.b.image ? saveImage(c.b.image) : '';
    const id = tx(() => {
      const id = insert('support_tickets', { user_id: c.user.id, topic, subject, order_id: order ? order.id : null, created_at: Date.now(), last_at: Date.now() });
      write({ id, subject, user_id: c.user.id }, c.user, body, false, image);
      return id;
    });
    c.flash('success', 'Sent. We\'ll tell you when there\'s an answer.'); c.redirect('/support/' + id);
  });
  const own = c => get('SELECT t.*, o.code FROM support_tickets t LEFT JOIN orders o ON o.id=t.order_id WHERE t.id=? AND t.user_id=?', parseInt(c.p.id) || 0, c.user.id);
  app.get('/support/:id', 'user', c => {
    const t = own(c);
    if (!t) return c.missing('That ticket doesn\'t exist.');
    c.page(t.subject, html`${tabs(c)}<p class="crumb"><a href="/support">Support</a></p><h1>${t.subject}</h1><dl class="terms details"><div><dt>About</dt><dd>${t.topic}</dd></div>${t.code ? html`<div><dt>Order</dt><dd><a href="/order/${t.code}">#${t.code}</a></dd></div>` : ''}<div><dt>Status</dt><dd>${ticketState(t)}</dd></div></dl>
<ul class="thread" id="thread" data-poll="/support/${t.id}/poll" data-state="${t.status}${t.answered}" aria-live="polite">${supportMessages(t.id).map(m => messageItem(m, c.user.id))}</ul>
${t.status === 'open' ? html`${sayForm(c, '/support/' + t.id, 'Write to support', '', true)}<p class="after-form">${act(c, `/support/${t.id}/close`, 'This is solved')}</p>` : html`<p class="cover-note">This ticket is closed. <a href="/support">Write a new one</a> if you still need help.</p>`}`, { active: 'account' });
  });
  app.get('/support/:id/poll', 'user', c => { const t = own(c); if (!t) return c.missing(); c.json({ html: String(html`${supportMessages(t.id, parseInt(c.q.after) || 0).map(m => messageItem(m, c.user.id))}`), state: t.status + t.answered }); });
  app.post('/support/:id', 'user', c => {
    const t = own(c);
    if (!t) return c.missing();
    limit('say' + c.user.id, 30, 5 * 60e3);
    const body = text(c.b.text, 'The message', 1, 4000);
    messageWait(c.user.id);
    write(t, c.user, body, false, c.b.image ? saveImage(c.b.image) : ''); c.redirect('/support/' + t.id);
  });
  app.post('/support/:id/close', 'user', c => { const t = own(c); if (!t) return c.missing(); run(`UPDATE support_tickets SET status='closed' WHERE id=?`, t.id); c.flash('success', 'Closed. Glad it\'s solved.'); c.redirect('/support'); });

  app.get('/news', c => {
    const rows = all('SELECT * FROM news ORDER BY pinned DESC, id DESC LIMIT 100');
    c.page('News', html`<h1>News</h1>${rows.length ? html`<ul class="reviews">${rows.map(n => html`<li><p class="muted">${day(n.created_at)}${n.pinned ? ' · Pinned' : ''}</p><p><b><a href="/news/${n.id}">${n.title}</a></b></p><p>${n.text.length > 180 ? n.text.slice(0, 180).trimEnd() + '…' : n.text}</p></li>`)}</ul>` : html`<p class="muted">Nothing yet. News about the site shows up here.</p>`}`);
  });
  app.get('/news/:id', c => {
    const n = get('SELECT * FROM news WHERE id=?', parseInt(c.p.id) || 0);
    if (!n) return c.missing('That piece of news doesn\'t exist.');
    c.page(n.title, html`<p class="crumb"><a href="/news">News</a></p><div class="text"><h1>${n.title}</h1><p class="muted">${day(n.created_at)}</p><p class="pre">${n.text}</p></div>`);
  });
};
