(function () {
  'use strict';
  var SHOW_FOR = 450, PATIENCE = 15000, POST_PATIENCE = 45000;
  var still = window.matchMedia('(prefers-reduced-motion: reduce)');
  var page = new AbortController();
  var request = null, posting = false, shown = address(location);

  function address(u) { return u.pathname + u.search; }
  function styles(doc) { var l = doc.querySelector('link[rel=stylesheet]'); return l ? l.getAttribute('href') : ''; }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function begin() {
    page = new AbortController();
    window.startPickers(page.signal);
    window.startPage(page.signal);
  }

  var loader = document.createElement('div');
  loader.className = 'loader';
  loader.innerHTML = '<div class="floating"><img alt=""><p>Loading</p></div>';
  loader.querySelector('img').src = document.querySelector('.brand img').src;
  loader.setAttribute('aria-hidden', 'true');
  var said = document.createElement('p');
  said.className = 'sr-only';
  said.setAttribute('role', 'status');
  document.body.append(loader, said);
  var limit = 0;
  function ring(on, longest) {
    clearTimeout(limit);
    if (on) limit = setTimeout(ring, longest || PATIENCE, false);
    document.body.classList.toggle('loading', on);

    said.textContent = on ? 'Loading' : '';
  }

  function show(doc, main, url, how, hash) {
    page.abort();
    if (how.quiet && !main.querySelector('.flash')) main.prepend.apply(main, document.querySelectorAll('main > .flash'));
    document.title = doc.title;
    document.querySelector('header.topbar').replaceWith(document.adoptNode(doc.querySelector('header.topbar')));
    document.querySelector('footer.foot').replaceWith(document.adoptNode(doc.querySelector('footer.foot')));
    if (how.quiet || how.light) main.classList.add('calm'); // notices only slide in on new pages
    document.querySelector('main').replaceWith(document.adoptNode(main));
    document.body.classList.remove('nav-open');

    shown = address(url);
    if (how.push && shown !== address(location)) history.pushState({}, '', shown + hash);
    else if (how.push || shown !== address(location)) history.replaceState({}, '', shown + hash);

    main.querySelectorAll('script:not([type])').forEach(function (old) {
      var s = document.createElement('script');
      s.textContent = old.textContent;
      old.replaceWith(s);
    });
    begin();

    var target = hash && document.getElementById(decodeURIComponent(hash.slice(1)));
    if (target) target.scrollIntoView();
    else if (!how.quiet) window.scrollTo(0, how.y || 0);
  }

  function explain(text, retry) {
    var main = document.querySelector('main'), box = document.createElement('div');
    main.querySelectorAll('.flash').forEach(function (f) { f.remove(); });
    box.className = 'flash error';
    box.setAttribute('role', 'alert');
    box.textContent = text;
    if (retry) {
      var again = document.createElement('button');
      again.type = 'button';
      again.className = 'link-btn';
      again.textContent = 'Try again';
      again.onclick = retry;
      box.append(' ', again);
    }
    main.prepend(box);
    window.scrollTo(0, 0);
  }

  function leave(href) {
    ring(true);
    location.href = href;
  }

  async function open(href, how) {
    if (posting) return;
    var url = new URL(href, location.href), hash = url.hash;
    if (request) request.abort();
    var mine = request = new AbortController(), started = Date.now(), slow = 0;
    var part = how.part && document.getElementById(how.part), patience = how.body ? POST_PATIENCE : PATIENCE;
    var late = setTimeout(function () { mine.abort(); }, patience);
    posting = !!how.body;
    if (how.push) history.replaceState({ y: window.scrollY }, '');
    if (part) { ring(false); part.setAttribute('aria-busy', 'true'); }
    else if (how.light) slow = setTimeout(ring, 400, true);
    else if (!how.quiet) ring(true, patience + 2000);

    var r, text;
    try {
      r = await fetch(url.href.split('#')[0], { method: how.body ? 'POST' : 'GET', body: how.body, signal: mine.signal, cache: 'no-store' });
      text = await r.text();
      if (!how.quiet && !how.light && !part && !still.matches) await wait(Math.max(0, SHOW_FOR - (Date.now() - started)));
    } catch (err) { r = null; }
    clearTimeout(late);
    clearTimeout(slow);
    if (mine !== request) return;
    request = null;
    posting = false;
    if (part) part.removeAttribute('aria-busy');

    if (!r) {
      if (how.quiet) return;
      ring(false);
      if (how.body) explain('The connection was lost. Your request may still have gone through, so check your orders or balance before trying again.');
      else explain('That page didn\'t load. Check your connection.', function () { open(url.href, how); });
      return;
    }
    try {
      var end = new URL(r.url), doc = new DOMParser().parseFromString(text, 'text/html'), main = doc.querySelector('main');
      var usable = main && doc.querySelector('header.topbar') && doc.querySelector('footer.foot');
      if (!usable || styles(doc) !== styles(document)) {
        if (!how.body) leave(url.href);
        else if (usable || r.redirected) leave(end.href);
        else {
          ring(false);
          explain(text.length < 300 && !/</.test(text) ? text : 'Something went wrong. Please try again.');
        }
        return;
      }
      var fresh = part && doc.getElementById(how.part);
      if (fresh && part.isConnected) {
        part.replaceWith(document.adoptNode(fresh));
        shown = address(end);
        history.replaceState({}, '', shown);
        return;
      }
      var field = how.light && document.activeElement && document.activeElement.closest('.picker');
      field = field && field.querySelector('select').name;
      show(doc, main, end, how, r.redirected ? '' : hash);
      ring(false);
      if (field) field = main.querySelector('select[name="' + field + '"]');
      if (field) field.closest('.picker').querySelector('button').focus({ preventScroll: true });
      else if (!how.quiet) {
        main.tabIndex = -1;
        main.focus({ preventScroll: true });
      }
    } catch (err) {
      console.error(err);
      leave(r.redirected ? r.url : url.href);
    }
  }
  window.openPage = function (href) { open(href, { push: true }); };
  window.openLight = function (href) { open(href, { push: true, light: true, y: window.scrollY }); };
  window.openPart = function (href, id) { open(href, { part: id }); };
  window.refreshPage = function () { return request ? Promise.resolve() : open(location.href, { quiet: true }); };

  function ours(url) {
    // /auth/ sends the browser on to Google, which a background request can't follow. The browser goes there itself.
    return url.origin === location.origin && !/^\/(assets|uploads|icons|auth)\//.test(url.pathname);
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || a.target || a.hasAttribute('download')) return;
    var url = new URL(a.href);
    if (!ours(url)) return;
    if (url.hash && address(url) === shown) return;
    e.preventDefault();
    if (a.hasAttribute('data-turn')) {
      var top = document.getElementById('results').getBoundingClientRect().top + window.scrollY - 16;
      open(url.href, { push: true, light: true, y: Math.min(window.scrollY, top) });
    } else open(url.href, { push: true });
  });

  document.addEventListener('submit', function (e) {
    var form = e.target, button = e.submitter;
    if (e.defaultPrevented || form.target) return;
    var url = new URL(form.getAttribute('action') || location.href, location.href);
    if (!ours(url)) return;
    e.preventDefault();
    var data = new URLSearchParams(new FormData(form));
    if (button && button.name) data.append(button.name, button.value);
    url.hash = '';
    if (form.method === 'post') open(url.href, { push: true, body: data });
    else { url.search = data.toString(); open(url.href, { push: true }); }
  });

  history.scrollRestoration = 'manual';
  window.addEventListener('popstate', function (e) {
    var y = e.state && e.state.y;
    if (address(location) !== shown) { open(location.href, { y: y }); return; }
    var target = location.hash && document.getElementById(location.hash.slice(1));
    if (y === undefined && target) target.scrollIntoView(); else window.scrollTo(0, y || 0);
  });
  window.addEventListener('pageshow', function (e) { if (e.persisted) ring(false); });
  window.addEventListener('beforeunload', function () { history.replaceState({ y: window.scrollY }, ''); });

  begin();
  if (history.state && history.state.y) window.scrollTo(0, history.state.y);
})();
