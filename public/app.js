(function () {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const money = c => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // The same rounding as quote() on the server, which always has the final say.
  function quote(d, qty) {
    const before = d.price * qty, off = +d.bulk && qty >= +d.bulk ? Math.round(before * d.pct / 100) : 0;
    const subtotal = before - off, fee = Math.round(subtotal * d.fee / 100);
    return { subtotal, off, fee, total: subtotal + fee };
  }

  // ---- Sliding things open and closed ----
  const still = matchMedia('(prefers-reduced-motion: reduce)'), EASE = 'cubic-bezier(.22,.8,.3,1)';
  function play(el, frames, after) {
    if (el.sliding) el.sliding(); // jump to the end of the last one first
    if (still.matches) return after();
    el.style.overflow = 'hidden';
    const a = el.animate(frames(), { duration: 280, easing: EASE, fill: 'forwards' });
    const end = el.sliding = () => { if (el.sliding !== end) return; el.sliding = null; after(); a.cancel(); el.style.overflow = ''; };
    a.onfinish = end;
    setTimeout(end, 340); // browsers hold back onfinish while nothing is being drawn
  }
  const FLAT = { height: '0px', minHeight: '0px', opacity: 0, paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px' };
  /** Slide an element open or closed. `apply` does the real showing or hiding. */
  function slide(el, open, apply) {
    if (el.sliding) el.sliding();
    if (open) { apply(); play(el, () => [FLAT, { height: el.offsetHeight + 'px' }], () => {}); }
    else play(el, () => [{ height: el.offsetHeight + 'px' }, FLAT], apply);
  }
  function showIf(el, on, instant) {
    if (el.sliding) el.sliding();
    if (el.hidden === !on) return;
    if (instant) el.hidden = !on; else slide(el, on, () => { el.hidden = !on; });
  }
  /** The same for a <details>, from the height of its title to its full height. */
  function fold(box, open) {
    if (box.sliding) box.sliding();
    if (box.open === open) return;
    const from = box.offsetHeight;
    box.open = open;
    const to = box.offsetHeight;
    box.open = true;
    const at = h => h ? { height: h + 'px' } : FLAT;
    play(box, () => [at(from), at(to)], () => { box.open = open; });
  }

  // ---- Things that work on every page, set up once ----
  document.addEventListener('click', e => {
    const menu = e.target.closest('.menu-btn');
    if (menu) {
      const open = menu.getAttribute('aria-expanded') !== 'true';
      menu.setAttribute('aria-expanded', open);
      slide($('.topbar nav'), open, () => document.body.classList.toggle('nav-open', open));
    }
    const title = e.target.closest('summary');
    if (title && !e.target.closest('a')) { e.preventDefault(); const box = title.parentNode, open = box.dataset.want ? box.dataset.want !== 'open' : !box.open; box.dataset.want = open ? 'open' : 'closed'; fold(box, open); }

    const opener = e.target.closest('[data-open]');
    if (opener) {
      const box = document.getElementById(opener.dataset.open);
      e.preventDefault();
      box.dataset.want = 'open';
      fold(box, true);
      box.scrollIntoView({ block: 'center' });
      $('.picker-button, textarea', box).focus({ preventScroll: true });
    }
    const reveal = e.target.closest('[data-reveal]');
    if (reveal) {
      const pre = reveal.parentNode.querySelector('pre'), copy = reveal.parentNode.querySelector('[data-copy]');
      const open = reveal.textContent === 'Show delivery';
      showIf(pre, open); copy.hidden = !open;
      reveal.textContent = open ? 'Hide delivery' : 'Show delivery';
    }
    // A saved answer goes into the chat box, where the seller can still change it.
    const answer = e.target.closest('[data-answer]');
    if (answer) { const box = $('.say textarea'); box.value = (box.value.trim() ? box.value.trimEnd() + '\n' : '') + answer.dataset.answer; box.focus(); }
    if (e.target.closest('[data-print]')) window.print();
    const copy = e.target.closest('[data-copy]');
    if (copy) navigator.clipboard.writeText(copy.parentNode.querySelector('pre').textContent).then(() => { copy.textContent = 'Copied'; }, () => { copy.textContent = 'Couldn\'t copy'; });
  });


  // Ask before anything that can't be undone.
  document.addEventListener('submit', e => {
    const form = e.target, button = e.submitter;
    if (!form.dataset.ask || form.sure) { form.sure = false; return; }
    e.preventDefault();
    e.stopPropagation();
    const box = document.createElement('dialog'), text = document.createElement('p'), row = document.createElement('div'), yes = document.createElement('button'), no = document.createElement('button');
    text.textContent = form.dataset.ask;
    yes.className = 'btn'; yes.textContent = button ? button.textContent : 'Yes';
    no.className = 'btn plain'; no.textContent = 'Go back';
    row.className = 'buttons';
    row.append(yes, no); box.append(text, row); document.body.append(box);
    let leaving = false;
    const leave = then => {
      if (leaving) return;
      leaving = true;
      const done = () => { box.close(); if (then) then(); };
      if (still.matches) return done();
      box.classList.add('leaving');
      setTimeout(done, 180);
    };
    yes.onclick = () => leave(() => { form.sure = true; form.requestSubmit(button); });
    no.onclick = () => leave();
    box.oncancel = e => { e.preventDefault(); leave(); };
    box.onclose = () => box.remove();
    box.showModal();
  }, true);

  // Signed-in people count as online while the site is open. nav.js never replaces the body, so look at the header.
  setInterval(() => { if (document.querySelector('.topbar a.me')) fetch('/ping', { cache: 'no-store' }).catch(() => {}); }, 2 * 60e3);

  // ---- Things each page sets up again after it is shown ----
  function filters(signal) {
    document.querySelectorAll('main form[data-auto]').forEach(form => form.addEventListener('change', () => {
      const q = new URLSearchParams();
      new FormData(form).forEach((v, k) => { if (v) q.set(k, v); });
      const kind = new URLSearchParams(location.search).get('kind');
      if (kind) q.set('kind', kind);
      window.openLight(form.getAttribute('action') + (q.size ? '?' + q : ''));
    }, { signal }));
  }

  /** The category list follows the chosen game. */
  function categories() {
    const box = $('[data-categories]');
    if (!box) return;
    const all = JSON.parse(box.dataset.categories), game = $('[name=game]', box), category = $('[name=category]', box);
    game.addEventListener('change', () => {
      const list = all[game.value] || [];
      category.replaceChildren(new Option(list.length ? 'Choose a category' : 'Choose a game first', ''), ...list.map(([v, label]) => new Option(label, v)));
    });

    // Some categories, like Minecraft accounts, also need an edition. It replaces the free platform field.
    const field = $('[data-editions]');
    if (!field) return;
    const editions = JSON.parse(field.dataset.editions), edition = $('select', field);
    const show = () => {
      const list = editions[game.value]?.[category.value];
      edition.disabled = !list;
      showIf(field, !!list);
      showIf($('#platformField'), !list);
      edition.replaceChildren(new Option('Choose an edition', ''), ...(list || []).map(e => new Option(e, e)));
    };
    game.addEventListener('change', show); category.addEventListener('change', show);
  }

  function buying() {
    const form = $('#buyForm');
    if (!form) return;
    const update = () => {
      const n = Math.floor(+form.elements.qty.value) || 0, q = quote(form.dataset, n);
      for (const k of ['subtotal', 'fee', 'total']) $('[data-sum=' + k + ']', form).textContent = n > 0 ? money(q[k]) : '–';
      form.elements.expected.value = n > 0 ? q.total : '';
    };
    form.addEventListener('input', update);
    update();
  }

  function offerForm(signal) {
    const form = $('#offerForm');
    if (!form) return;
    const ways = form.querySelectorAll('[name=way]'), gets = $('#youGet');
    const update = first => {
      const way = form.querySelector('[name=way]:checked'), price = Math.round(parseFloat(form.elements.price.value) * 100);
      if (ways.length) form.querySelectorAll('[data-way]').forEach(x => showIf(x, x.dataset.way === way.value, first === true));
      gets.textContent = price > 0 ? 'You get ' + money(price - Math.round(price * form.dataset.fee / 100)) + ' for each one sold.' : '';
    };
    form.addEventListener('input', update, { signal });
    update(true);
  }

  function picture(signal) {
    const file = $('[data-image]');
    if (!file) return;
    const form = file.form, preview = $('[data-preview]', form), size = +file.dataset.image || 900;
    file.addEventListener('change', async () => {
      const f = file.files[0];
      form.elements.image.value = '';
      if (!f) return;
      try {
        const img = await createImageBitmap(f), k = Math.min(1, size / Math.max(img.width, img.height)), canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * k)); canvas.height = Math.max(1, Math.round(img.height * k));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        form.elements.image.value = preview.src = canvas.toDataURL('image/webp', 0.82);
        if (!preview.complete) await preview.decode();
        showIf(preview, true);
        file.setCustomValidity('');
      } catch { file.setCustomValidity('That picture can\'t be opened. Choose another one.'); file.reportValidity(); }
    }, { signal });
  }

  function suggestions(signal) {
    const input = $('[data-suggest]');
    if (!input) return;
    const list = document.createElement('div');
    let timer, asked = 0;
    list.className = 'suggest'; list.hidden = true;
    input.parentNode.append(list);
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const mine = ++asked, q = input.value.trim();
      if (q.length < 2) { list.hidden = true; return; }
      timer = setTimeout(async () => {
        let found;
        try { found = await (await fetch('/suggest?q=' + encodeURIComponent(q), { signal })).json(); } catch { return; }
        if (mine !== asked) return;
        list.replaceChildren(...found.map(x => {
          const a = document.createElement('a'), img = new Image(18, 18), t = document.createElement('span'), n = document.createElement('span');
          a.href = x.href; img.src = x.icon; img.alt = ''; t.className = 'picker-text'; t.textContent = x.text; n.className = 'picker-note'; n.textContent = x.note;
          a.append(img, t, n);
          return a;
        }));
        list.hidden = !found.length;
      }, 180);
    });
    const box = input.closest('form');
    box.addEventListener('keydown', e => {
      const items = [input, ...list.children], at = items.indexOf(document.activeElement);
      if (e.key === 'Escape' && !list.hidden) { list.hidden = true; input.focus(); e.preventDefault(); }
      else if (!list.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); }
    });
    box.addEventListener('focusout', e => { if (!box.contains(e.relatedTarget)) list.hidden = true; });
  }

  // New chat messages appear by themselves.
  function live(signal) {
    const thread = $('#thread');
    if (!thread) return;
    let busy = false;
    const check = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const last = thread.lastElementChild, r = await fetch(thread.dataset.poll + '?after=' + (last ? last.dataset.id : 0), { signal });
        if (r.ok) {
          const d = await r.json();
          if (d.html) { const had = thread.children.length; thread.insertAdjacentHTML('beforeend', d.html); [...thread.children].slice(had).forEach(li => slide(li, true, () => {})); const none = $('#noMessages'); if (none) none.remove(); }
          const typing = [...document.querySelectorAll('main textarea')].some(t => t.value);
          if (d.state !== thread.dataset.state && !typing) window.refreshPage();
        }
      } catch { /* try again next time */ }
      busy = false;
    };
    const timer = setInterval(check, 5000);
    signal.addEventListener('abort', () => clearInterval(timer));
    chatWindow(thread, check, signal);
  }

  // The chat window keeps the newest message in view and sends without reloading the page.
  function chatWindow(thread, check, signal) {
    const box = thread.closest('.chatbox');
    if (!box) return;
    const bottom = () => { thread.scrollTop = thread.scrollHeight; };
    bottom();
    new MutationObserver(() => { if (thread.scrollHeight - thread.scrollTop - thread.clientHeight < 160) bottom(); }).observe(thread, { childList: true });
    const form = $('form[data-chat]', box);
    if (!form) return;
    const area = form.elements.text, button = $('button', form);
    area.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } }, { signal });
    form.addEventListener('submit', async e => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!area.value.trim() || button.disabled || form.dataset.waiting) return;
      button.disabled = true;
      try {
        const r = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)), headers: { 'X-Chat': '1' } });
        if ((r.headers.get('content-type') || '').includes('json')) { area.value = ''; button.disabled = false; countdown(form, signal); await check(); bottom(); } else window.refreshPage(); // shows why it wasn't sent
      } catch { /* the text stays, so it can be sent again */ }
      if (!form.dataset.waiting) button.disabled = false;
      area.focus();
    }, { signal, capture: true });
  }

  // Everyone waits a few seconds between messages (the server checks it too). The Send button counts down.
  function countdown(form, signal) {
    const button = $('button:not([type=button])', form), label = button.dataset.label || (button.dataset.label = button.textContent);
    let left = +form.dataset.wait;
    form.dataset.waiting = '1'; button.disabled = true; button.textContent = left + 's';
    const timer = setInterval(() => {
      if (--left <= 0 || signal.aborted) { clearInterval(timer); delete form.dataset.waiting; button.disabled = false; button.textContent = label; }
      else button.textContent = left + 's';
    }, 1000);
  }
  function messageWait(signal) {
    // The chat window starts it itself once a message is sent (see chatWindow).
    for (const form of document.querySelectorAll('form[data-wait]:not([data-chat])')) form.addEventListener('submit', () => setTimeout(() => countdown(form, signal)), { signal });
  }

  // Cloudflare Turnstile. Its script (added by layout.js when it's on) draws the box into each .human-check,
  // also after moving to another page without a reload, and removes it when the page changes again.
  let pageSignal = null;
  function humanCheck(signal) {
    if (!window.turnstile) return;
    for (const box of document.querySelectorAll('.human-check:not([data-drawn])')) {
      box.dataset.drawn = '1';
      const id = window.turnstile.render(box, { sitekey: box.dataset.sitekey, action: box.dataset.action, theme: 'light', size: 'flexible' });
      signal.addEventListener('abort', () => { try { window.turnstile.remove(id); } catch { /* already gone */ } });
    }
  }
  window.rmHumanCheck = () => { if (pageSignal) humanCheck(pageSignal); };

  // The homepage strip of products: the arrows scroll it by about a box width, and grey out at either end.
  function rails(signal) {
    for (const box of document.querySelectorAll('.rail')) {
      const strip = $('.cards', box), buttons = box.querySelectorAll('[data-rail]');
      if (!strip || !buttons.length) continue;
      const ends = () => { const max = strip.scrollWidth - strip.clientWidth - 2; buttons[0].disabled = strip.scrollLeft <= 2; buttons[1].disabled = strip.scrollLeft >= max; };
      buttons.forEach(b => b.addEventListener('click', () => strip.scrollBy({ left: b.dataset.rail * strip.clientWidth * 0.85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }), { signal }));
      strip.addEventListener('scroll', ends, { signal, passive: true });
      window.addEventListener('resize', ends, { signal });
      ends();
    }
  }

  // Instant delivery: the blanks follow the names typed above them, and rows can be added.
  function blanks(signal) {
    const box = $('[data-blanks]'), names = $('[data-blank-names]');
    if (!box || !names) return;
    const form = box.closest('form');
    const list = () => [...new Set(names.value.split(',').map(x => x.replace(/[:|]/g, '').trim()).filter(Boolean))].slice(0, 8);
    const build = () => {
      const n = list().length ? list() : ['Code'];
      box.querySelectorAll('.blank-row').forEach((row, i) => {
        const old = [...row.querySelectorAll('input')].map(x => x.value);
        row.style.setProperty('--n', n.length);
        row.replaceChildren(...n.map((name, j) => Object.assign(document.createElement('input'), { name: `b_${i}_${j}`, placeholder: name, maxLength: 500, autocomplete: 'off', value: old[j] || '', ariaLabel: `${name}, row ${i + 1}` })));
      });
      const paste = form.elements.codes;
      if (paste) paste.placeholder = n.join(' | ');
    };
    names.addEventListener('input', () => { names.dataset.touched = '1'; build(); }, { signal });
    const kind = form.elements.category;
    if (kind) kind.addEventListener('change', () => { if (!names.dataset.touched) { names.value = kind.value === 'accounts' ? 'Username, Password, Email' : 'Code'; build(); } }, { signal });
    $('[data-add-blank]', box).addEventListener('click', e => {
      const rows = box.querySelectorAll('.blank-row'), last = rows[rows.length - 1];
      if (rows.length >= 500) return;
      const row = last.cloneNode(false);
      last.after(row); build();
      $('input', row).focus();
      e.preventDefault();
    }, { signal });
  }

  window.startPage = signal => { filters(signal); categories(); buying(); offerForm(signal); picture(signal); suggestions(signal); live(signal); blanks(signal); messageWait(signal); rails(signal); pageSignal = signal; humanCheck(signal); };
})();
