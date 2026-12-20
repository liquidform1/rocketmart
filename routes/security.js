// Account security, what people want to hear about, rewards, and leaving the site.
import config from '../config.js';
import { all, get, run, val, tx, setting } from '../lib/db.js';
import { html, money, num, plural, ago, when, fail, limit, token, dayKey, HOUR } from '../lib/util.js';
import { hashPassword, endAllSessions } from '../lib/auth.js';
import { newSecret, matches, useCode, newRecoveryCodes } from '../lib/totp.js';
import { NOTICES } from '../lib/market.js';
import { LEVELS, spent, levelOf, feeFor } from '../lib/deals.js';
import { act, checked } from '../lib/layout.js';
import { tabs } from './account.js';
import { googleOn } from '../lib/google.js';

// Big changes need a sign-in from the last 15 minutes, so someone at a computer you left signed in can't make them.
const FRESH = 15 * 60e3;
const fresh = c => Date.now() - c.user.session_created < FRESH;
const confirmFresh = c => { if (!fresh(c)) fail('For your safety, sign in again first, then try once more.'); };

export default app => {
  const security = (c, codes = null) => {
    const u = c.user, devices = all('SELECT rowid AS id, agent, created_at, seen_at FROM sessions WHERE user_id=? AND expires_at>? ORDER BY seen_at DESC', u.id, Date.now()), logins = all('SELECT * FROM logins WHERE user_id=? ORDER BY id DESC LIMIT 15', u.id);
    const left = u.totp ? val('SELECT COUNT(*) FROM recovery_codes WHERE user_id=?', u.id) : 0, blocked = all('SELECT x.username FROM blocks b JOIN users x ON x.id=b.other_id WHERE b.user_id=? ORDER BY b.at DESC', u.id);
    c.page('Security', html`${tabs(c)}<h1>Security</h1>${fresh(c) ? '' : html`<p class="flash">Changes on this page need a fresh sign-in. <a href="/auth/google?next=/account/security">Sign in with Google again</a></p>`}
${codes ? html`<div class="panel"><h2>Your recovery codes</h2><p>Keep these somewhere safe. Each one signs you in once if you lose your phone. You won't see them again.</p><div class="secret"><pre>${codes.join('\n')}</pre><button type="button" class="link-btn" data-copy>Copy</button></div></div>` : ''}
<div class="two"><section><h2>Two-step sign-in</h2>${u.totp ? html`<p><span class="pos">On.</span> You need a code from your app to sign in and to withdraw money. You have ${plural(left, 'recovery code')} left.</p>
<form method="post" action="/account/security/codes">${c.csrf}<button class="btn plain">New recovery codes</button></form><form method="post" action="/account/security/off" class="after-form" data-ask="Turn off two-step sign-in? Anyone who gets into your Google account can then sign in here.">${c.csrf}<label>Code from your app<input name="code" required autocomplete="one-time-code" maxlength="20"></label><button class="link-btn danger">Turn it off</button></form>`
  : u.totp_next ? html`<ol class="steps"><li>Open your authenticator app and add an account. On your phone, you can <a href="otpauth://totp/${encodeURIComponent(config.siteName)}:${encodeURIComponent(u.username)}?secret=${u.totp_next}&issuer=${encodeURIComponent(config.siteName)}" target="_self">open it directly</a>.</li><li>Type this key when it asks for one.</li><li>Type the six numbers it shows below.</li></ol><div class="secret"><pre>${u.totp_next.match(/.{4}/g).join(' ')}</pre><button type="button" class="link-btn" data-copy>Copy</button></div>
<form method="post" action="/account/security/on" class="after-form">${c.csrf}<label>The six numbers<input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="7"></label><button class="btn">Turn it on</button></form>`
  : html`<p>Besides Google, you type a code from an app on your phone. Nobody can get in with just your Google account.</p><form method="post" action="/account/security/start">${c.csrf}<button class="btn">Set up two-step sign-in</button></form>`}</section>
<section><h2>Google</h2><p>You sign in with Google as <b>${u.email}</b>.</p><p class="muted">Your email here follows your Google account. To use another one, sign in with that Google account instead.</p></section></div>
<div class="row-between"><h2>Where you're signed in</h2>${devices.length > 1 ? act(c, '/account/security/devices', 'Sign out everywhere else', { cls: 'btn plain' }) : ''}</div>
<table class="stack"><thead><tr><th>Device</th><th>Signed in</th><th>Last used</th><th></th></tr></thead><tbody>${devices.map(d => html`<tr><td class="main">${d.agent || 'Unknown device'}${d.id === u.session ? html` <span class="pos">(this one)</span>` : ''}</td><td data-label="Signed in">${d.created_at ? when(d.created_at) : 'Before today\'s update'}</td><td data-label="Last used">${d.seen_at ? ago(d.seen_at) : '–'}</td><td class="actions">${d.id === u.session ? '' : act(c, '/account/security/devices', 'Sign out', { cls: 'link-btn danger', fields: { id: d.id } })}</td></tr>`)}</tbody></table>
${logins.length ? html`<h2>Latest sign-ins</h2><table class="stack"><thead><tr><th>Device</th><th>When</th><th>Result</th></tr></thead><tbody>${logins.map(l => html`<tr><td class="main">${l.agent}</td><td data-label="When">${when(l.at)}</td><td data-label="Result">${l.ok ? html`<span class="pos">Signed in</span>` : html`<span class="neg">Wrong password or code</span>`}</td></tr>`)}</tbody></table>` : ''}
${blocked.length ? html`<h2>Blocked people</h2><table><tbody>${blocked.map(b => html`<tr><td>${b.username}</td><td class="r">${act(c, `/u/${b.username}/block`, 'Unblock')}</td></tr>`)}</tbody></table>` : ''}
<div class="two after-form"><section><h2>Your data</h2><p>One file with your profile, orders, balance history, messages and reviews.</p><a class="btn plain" href="/account/data.json" download>Download my data</a></section>
<section><h2>Delete account</h2><p>Your balance has to be empty and your orders finished. Your name disappears from old orders and reviews.</p>${u.role === 'admin' ? html`<p class="muted">An admin account can't be deleted here.</p>` : html`<form method="post" action="/account/delete" data-ask="Delete your account for good? You can't undo this.">${c.csrf}<button class="link-btn danger">Delete my account</button></form>`}</section></div>`, { active: 'account' });
  };
  app.get('/account/security', 'user', c => security(c));
  app.post('/account/security/start', 'user', async c => {
    confirmFresh(c);
    if (c.user.totp) fail('Two-step sign-in is already on.');
    run('UPDATE users SET totp_next=? WHERE id=?', newSecret(), c.user.id); c.redirect('/account/security');
  });
  app.post('/account/security/on', 'user', c => {
    limit('code' + c.user.id, 10, 15 * 60e3);
    if (c.user.totp || !c.user.totp_next) fail('Start the setup again.');
    const step = matches(c.user.totp_next, c.b.code) || fail('That code isn\'t right. Check that the time on your phone is set automatically, and try the next code.');
    run(`UPDATE users SET totp=totp_next, totp_next='', totp_step=? WHERE id=?`, step, c.user.id);
    c.user.totp = c.user.totp_next; c.user.totp_next = '';
    c.flash('success', 'Two-step sign-in is on.'); security(c, newRecoveryCodes(c.user.id));
  });
  app.post('/account/security/codes', 'user', async c => {
    confirmFresh(c);
    if (!c.user.totp) fail('Two-step sign-in is off.');
    c.flash('success', 'Your old recovery codes don\'t work any more.'); security(c, newRecoveryCodes(c.user.id));
  });
  app.post('/account/security/off', 'user', async c => {
    confirmFresh(c);
    if (!c.user.totp) fail('Two-step sign-in is already off.');
    if (!useCode(c.user.id, c.b.code)) fail('That code isn\'t right. Try the next one.');
    tx(() => { run(`UPDATE users SET totp='', totp_next='', totp_step=0 WHERE id=?`, c.user.id); run('DELETE FROM recovery_codes WHERE user_id=?', c.user.id); });
    c.flash('success', 'Two-step sign-in is off.'); c.redirect('/account/security');
  });
  app.post('/account/security/devices', 'user', c => {
    const n = c.b.id ? run('DELETE FROM sessions WHERE rowid=? AND user_id=? AND rowid<>?', parseInt(c.b.id) || 0, c.user.id, c.user.session).changes : run('DELETE FROM sessions WHERE user_id=? AND rowid<>?', c.user.id, c.user.session).changes;
    c.flash('success', `Signed out ${plural(Number(n), 'device')}.`); c.redirect('/account/security');
  });

  app.get('/account/data.json', 'user', c => {
    limit('export' + c.user.id, 10, HOUR);
    const id = c.user.id, u = c.user;
    c.download(`rocketmart-${dayKey()}.json`, {
      account: { email: u.email, username: u.username, about: u.bio, country: u.country, joined: new Date(u.created_at), balance_cents: u.balance, seller: u.seller },
      purchases: all('SELECT code, title, unit, qty, total AS total_cents, refunded AS refunded_cents, status, note, created_at FROM orders WHERE buyer_id=?', id),
      sales: all('SELECT code, title, unit, qty, subtotal AS subtotal_cents, seller_paid AS paid_cents, status, created_at FROM orders WHERE seller_id=?', id),
      balance_history: all('SELECT amount AS amount_cents, type, note, balance_after AS balance_after_cents, at FROM ledger WHERE user_id=? ORDER BY id', id),
      products: all('SELECT title, description, price AS price_cents, unit, status, created_at FROM offers WHERE seller_id=?', id),
      messages_you_sent: all('SELECT text, at FROM messages WHERE sender_id=? UNION ALL SELECT text, at FROM ticket_messages WHERE sender_id=? UNION ALL SELECT text, at FROM support_messages WHERE sender_id=?', id, id, id),
      reviews_you_wrote: all('SELECT good, text, created_at FROM reviews WHERE buyer_id=?', id), requests: all('SELECT title, details, budget AS budget_cents, status, created_at FROM requests WHERE user_id=?', id),
      sign_ins: all('SELECT agent, ok, at FROM logins WHERE user_id=?', id),
    });
  });
  app.post('/account/delete', 'user', async c => {
    confirmFresh(c);
    const id = c.user.id;
    if (c.user.role === 'admin') fail('An admin account can\'t be deleted here.');
    const nobody = await hashPassword(token());
    tx(() => {
      const u = get('SELECT balance FROM users WHERE id=?', id);
      if (u.balance) fail(`Withdraw your balance of ${money(u.balance)} first.`);
      if (get('SELECT 1 FROM orders WHERE closed=0 AND (buyer_id=?1 OR seller_id=?1)', id)) fail('Finish your open orders first.');
      if (get(`SELECT 1 FROM deposits WHERE user_id=?1 AND status='pending' UNION ALL SELECT 1 FROM withdrawals WHERE user_id=?1 AND status='pending' UNION ALL SELECT 1 FROM crypto_payments WHERE user_id=?1 AND state='seen'`, id)) fail('Wait until your deposits and withdrawals are handled.');
      run(`UPDATE offers SET status='deleted' WHERE seller_id=?`, id);
      run(`UPDATE requests SET status='closed' WHERE user_id=? AND status='open'`, id);
      run(`UPDATE coupons SET active=0 WHERE seller_id=?`, id);
      run(`UPDATE support_tickets SET status='closed' WHERE user_id=?`, id);
      for (const t of ['cart', 'saved', 'recent', 'compares', 'searches', 'follows', 'blocks', 'replies', 'logins', 'recovery_codes', 'notifications', 'sessions']) run(`DELETE FROM ${t} WHERE user_id=?`, id);
      run('DELETE FROM follows WHERE seller_id=?', id); run('DELETE FROM blocks WHERE other_id=?', id);
      run(`UPDATE users SET email=?, username=?, pass=?, bio='', country='', headline='', welcome='', seller='none', seller_note='', verified=0, totp='', totp_next='', banned=1, google_sub=NULL WHERE id=?`, `deleted-${id}@deleted.invalid`, 'deleted_' + id, nobody, id);
    });
    endAllSessions(id);
    c.cookie('rm_session', '', 0); c.newCsrf();
    c.flash('success', 'Your account is gone. Thanks for being here.'); c.redirect('/');
  });

  // ---- What to hear about ----
  app.get('/notifications/settings', 'user', c => c.page('Notification settings', html`${tabs(c)}<p class="crumb"><a href="/notifications">Notifications</a></p><div class="panel narrow"><h2>What should we tell you about?</h2><form method="post" action="/notifications/settings">${c.csrf}${Object.entries(NOTICES).map(([k, label]) => html`<label class="check"><input type="checkbox" name="on_${k}" value="1"${checked(!c.user.muted.split(',').includes(k))}> ${label}</label>`)}<p class="muted">You always hear about your orders, money and tickets.</p><button class="btn">Save</button></form></div>`, { active: 'account' }));
  app.post('/notifications/settings', 'user', c => { run('UPDATE users SET muted=? WHERE id=?', Object.keys(NOTICES).filter(k => !c.b['on_' + k]).join(','), c.user.id); c.flash('success', 'Saved.'); c.redirect('/notifications/settings'); });
  app.post('/notifications/clear', 'user', c => { run('DELETE FROM notifications WHERE user_id=?', c.user.id); c.redirect('/notifications'); });

  // ---- Levels and invites ----
  app.get('/rewards', 'user', c => {
    const id = c.user.id, total = spent(id), level = levelOf(id), next = LEVELS[LEVELS.indexOf(level) + 1], pct = +setting('referral_pct');
    const earned = val(`SELECT COALESCE(SUM(amount),0) FROM ledger WHERE user_id=? AND type='reward'`, id), friends = val('SELECT COUNT(*) FROM users WHERE referred_by=?', id);
    c.page('Rewards', html`${tabs(c)}<h1>Rewards</h1><dl class="figures"><div><dt>${setting('levels') === '1' ? 'Your level' : 'Completed orders'}</dt><dd>${setting('levels') === '1' ? level.name : num(val(`SELECT COUNT(*) FROM orders WHERE buyer_id=? AND status='completed'`, id))}</dd></div><div><dt>Your service fee</dt><dd>${feeFor(id)}%</dd></div><div><dt>Earned from invites</dt><dd>${money(earned)}</dd></div></dl>
<div class="two">${setting('levels') === '1' ? html`<section><h2>Levels</h2><p>${next ? html`Spend ${money(next.from - total)} more on completed orders to reach ${next.name}.` : 'You\'re at the highest level.'}</p>${next ? html`<progress max="${next.from - level.from}" value="${total - level.from}" aria-label="Progress to ${next.name}"></progress>` : ''}<dl class="terms after-form">${LEVELS.map(l => html`<div><dt>${l === level ? html`<b>${l.name}</b>` : l.name}</dt><dd>${l.from ? `From ${money(l.from)}` : 'From the start'}${l.off ? `, ${l.off}% off the service fee` : ''}</dd></div>`)}</dl></section>` : ''}
<section><h2>Invite friends</h2>${pct ? html`<p>Share this link. You get ${pct}% of our fees whenever someone you invited completes an order. They don't pay anything extra.</p>` : html`<p>Invites don't pay a reward at the moment, but your link works.</p>`}<div class="secret"><pre>${config.siteUrl}/r/${c.user.username}</pre><button type="button" class="link-btn" data-copy>Copy</button></div><p class="after-form">${friends ? `${plural(friends, 'person', 'people')} signed up through your link.` : 'Nobody has used your link yet.'}</p></section></div>`, { active: 'account' });
  });
  app.get('/r/:name', c => {
    const u = get('SELECT username FROM users WHERE username=? AND banned=0', c.p.name);
    if (u && !c.user) c.cookie('rm_friend', u.username, 30 * 86400);
    c.redirect(c.user ? '/' : '/register');
  });
};
