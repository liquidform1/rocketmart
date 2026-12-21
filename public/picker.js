(function () {
  const proto = HTMLSelectElement.prototype, native = Object.getOwnPropertyDescriptor(proto, 'value');
  let count = 0;

  const fill = (el, option) => {
    el.replaceChildren();
    if (!option) return;
    const { logo, label, note } = option.dataset;
    if (logo) {
      const img = new Image(18, 18);
      img.loading = 'lazy'; img.alt = ''; img.src = logo;
      el.append(img);
    }
    const text = document.createElement('span');
    text.className = 'picker-text';
    text.textContent = label || option.text;
    el.append(text);
    if (note) {
      const right = document.createElement('span');
      right.className = 'picker-note';
      right.textContent = note;
      el.append(right);
    }
  };

  function enhance(select, signal) {
    const id = 'picker' + (++count);
    const box = document.createElement('div'), button = document.createElement('button'), list = document.createElement('div');
    box.className = 'picker';
    button.type = 'button'; button.className = 'picker-button';
    list.className = 'picker-list'; list.id = id; list.hidden = true;
    const label = select.closest('label');
    const name = select.getAttribute('aria-label') || (label && label.firstChild ? label.firstChild.textContent.trim() : '');
    button.setAttribute('role', 'combobox');
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', id);
    button.setAttribute('aria-label', name);
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', name);
    select.before(box);
    box.append(button, list, select);
    select.classList.add('picker-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    let active = -1, typed = '', timer;
    const sync = () => fill(button, select.options[select.selectedIndex]);
    const isOpen = () => !list.hidden;

    const move = i => {
      const items = list.children;
      if (!items.length) return;
      if (items[active]) items[active].classList.remove('active');
      active = Math.max(0, Math.min(items.length - 1, i));
      items[active].classList.add('active');
      items[active].scrollIntoView({ block: 'nearest' });
      button.setAttribute('aria-activedescendant', items[active].id);
    };
    const open = () => {
      if (isOpen()) return;
      list.replaceChildren(...[...select.options].map((option, i) => {
        const item = document.createElement('div');
        item.id = id + '-' + i;
        item.className = 'picker-option';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', i === select.selectedIndex);
        fill(item, option);
        return item;
      }));
      box.classList.toggle('long', list.children.length > 60);
      list.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      const r = button.getBoundingClientRect(), below = innerHeight - r.bottom - 12, above = r.top - 12;
      const up = below < Math.min(list.scrollHeight, 220) && above > below;
      box.classList.toggle('up', up);
      list.style.maxHeight = Math.max(120, Math.min(340, up ? above : below)) + 'px';
      box.classList.remove('end');
      box.classList.toggle('end', list.getBoundingClientRect().right > document.documentElement.clientWidth - 8);
      active = -1;
      move(Math.max(0, select.selectedIndex));
    };
    const close = () => {
      list.hidden = true; // the options stay until the next time, so the list can slide shut
      typed = '';
      button.setAttribute('aria-expanded', 'false');
      button.removeAttribute('aria-activedescendant');
    };
    const choose = i => {
      close();
      if (i < 0 || i === select.selectedIndex) return;
      select.selectedIndex = i;
      sync();
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const type = key => {
      clearTimeout(timer);
      timer = setTimeout(() => { typed = ''; }, 800);
      typed += key.toLowerCase();
      const texts = [...select.options].map(o => (o.dataset.label || o.text).toLowerCase());
      let i = texts.findIndex(t => t.startsWith(typed));
      if (i < 0) i = texts.findIndex(t => t.includes(typed));
      if (i >= 0) move(i);
    };

    button.addEventListener('click', () => (isOpen() ? close() : open()));
    button.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || (e.altKey && !e.key.startsWith('Arrow'))) return;
      const k = e.key, was = isOpen();
      if (k === 'Tab') { close(); return; }
      if (k === 'Escape') { if (was) { e.preventDefault(); close(); } return; }
      if (k === 'Enter' || (k === ' ' && !typed)) { e.preventDefault(); if (was) choose(active); else open(); return; }
      const step = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: select.options.length - 1, PageDown: active + 8, PageUp: active - 8 }[k];
      if (step !== undefined) { e.preventDefault(); if (was) move(step); else open(); return; }
      if (k.length === 1) { e.preventDefault(); open(); type(k); }
    });
    list.addEventListener('mousedown', e => e.preventDefault());
    list.addEventListener('mousemove', e => {
      const item = e.target.closest('.picker-option');
      if (item && !item.classList.contains('active')) move([...list.children].indexOf(item));
    });
    list.addEventListener('click', e => {
      e.preventDefault();
      const item = e.target.closest('.picker-option');
      if (item) choose([...list.children].indexOf(item));
    });
    box.addEventListener('focusout', e => { if (!box.contains(e.relatedTarget)) close(); });
    document.addEventListener('pointerdown', e => { if (isOpen() && !box.contains(e.target)) close(); }, { signal });

    Object.defineProperty(select, 'value', {
      configurable: true,
      get() { return native.get.call(this); },
      set(v) { native.set.call(this, v); sync(); },
    });
    new MutationObserver(() => { if (isOpen()) close(); sync(); }).observe(select, { childList: true });
    addEventListener('pageshow', sync, { signal });
    select.addEventListener('change', sync);
    sync();
  }

  window.startPickers = signal => document.querySelectorAll('main select').forEach(select => enhance(select, signal));
})();
