/**
 * Monthly category limits: the settings editor, the dashboard card, a warning right after
 * saving an expense, and alerts in the bell. The server counts the spending and decides
 * the level: ok (under 80%), warn (80% to 99%), over (100% or more).
 */
const CategoryLimits = (function () {

  const $ = function (id) { return document.getElementById(id); };
  let dashSeq = 0;
  let setSeq = 0;
  let wired = false;

  /** Element with class and text. */
  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** Money text with the taka sign. */
  function taka(n) {
    return '৳ ' + Ui.money(n);
  }

  /** Current month on this device as yyyy-mm. */
  function thisMonth() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  /** Reads a number (Bangla digits allowed); NaN when it is not one. */
  function parseNum(text) {
    const s = String(text).replace(/[০-৯]/g, function (ch) { return String(ch.charCodeAt(0) - 0x09E6); })
      .replace(/[,\s]/g, '');
    if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return Number(s);
  }

  /** A progress bar for a limit row. */
  function bar(row) {
    const track = make('div', 'bar-track');
    const fill = make('div', 'bar-fill lim-' + row.level);
    fill.style.width = Math.min(100, row.pct) + '%';
    track.appendChild(fill);
    return track;
  }

  /** Text like "85% used" or "Limit reached". */
  function levelText(row) {
    if (row.level === 'over') return row.pct > 100 ? 'Over by ' + taka(row.spent - row.limit) : 'Limit reached';
    if (row.level === 'warn') return Math.round(row.pct) + '% used';
    return Math.round(row.pct) + '% used';
  }

  // ---------------------------------------------------------------- dashboard + bell

  /** Fills the dashboard card with the categories that have a limit. */
  async function loadDash(month) {
    const card = $('dash-limits-card');
    if (!card) return;
    const my = ++dashSeq;
    const apply = function (res) {
      if (my !== dashSeq || !res || !Array.isArray(res.categories)) return;
      const rows = res.categories.filter(function (r) { return r.limit > 0; });
      const body = $('dash-limits-body');
      body.textContent = '';
      card.hidden = rows.length === 0;
      rows.forEach(function (r) {
        const row = make('div', 'lim-row-dash');
        const top = make('div', 'lim-top');
        top.appendChild(make('span', 'lim-name', r.category));
        top.appendChild(make('span', 'lim-nums', taka(r.spent) + ' / ' + taka(r.limit)));
        row.appendChild(top);
        row.appendChild(bar(r));
        row.appendChild(make('div', 'lim-note lim-t-' + r.level, levelText(r)));
        body.appendChild(row);
      });
      if (month === thisMonth()) pushBell(rows);
    };
    try {
      const hasStore = typeof AppStore !== 'undefined';
      const res = hasStore
        ? await AppStore.getCategoryLimits(month, { onUpdate: apply })
        : await Api.call('getCategoryLimits', { month: month });
      apply(res);
    } catch (e) {
      /* the card stays as it was */
    }
  }

  /** Hands the warn/over rows to the bell. */
  function pushBell(rows) {
    if (!window.NotificationsManager || !NotificationsManager.setExternalAlerts) return;
    const list = rows.filter(function (r) { return r.level === 'warn' || r.level === 'over'; }).map(function (r) {
      return {
        id: 'limit-' + r.category,
        title: (r.level === 'over' ? '🚫 ' : '⚠️ ') + r.category + (r.level === 'over' ? ' limit reached' : ' is at ' + Math.round(r.pct) + '%'),
        desc: 'Spent ' + taka(r.spent) + ' of ' + taka(r.limit) + ' this month.',
        actionLabel: 'See limits →',
        onAction: function () { window.dispatchEvent(new CustomEvent('goto-view', { detail: 'dashboard' })); }
      };
    });
    NotificationsManager.setExternalAlerts('limits', list);
  }

  /** Reloads the bell alerts for the current month (after login, saving, or changing a limit). */
  async function refreshBell(force) {
    if (!Api.getToken() || !navigator.onLine) return;
    try {
      const hasStore = typeof AppStore !== 'undefined';
      if (hasStore) await AppStore.waitBootstrap();
      const res = hasStore
        ? await AppStore.getCategoryLimits(thisMonth(), { force: !!force })
        : await Api.call('getCategoryLimits', { month: thisMonth() });
      if (res && Array.isArray(res.categories)) {
        pushBell(res.categories.filter(function (r) { return r.limit > 0; }));
      }
    } catch (e) { /* keep the old alerts */ }
  }

  /**
   * After an expense or multi-line expense batch is saved: tells the owner once
   * per distinct category when its monthly total crossed 80% or 100%.
   * Shown a moment later so it does not cover the "Saved" message.
   * @param {{type:string, category?:string, date:string, lines?:Array}} payload The saved entry or batch.
   */
  async function checkAfterSave(payload) {
    if (!payload || !payload.date || !navigator.onLine) return;
    const isTransferFee = !!(payload.fromAccount && payload.toAccount && Number(payload.fee) > 0 && payload.feeCategory);
    if (!isTransferFee && payload.type !== 'Expense') return;
    const cats = [];
    if (isTransferFee) {
      cats.push(payload.feeCategory);
    } else if (Array.isArray(payload.lines)) {
      payload.lines.forEach(function (l) {
        if (l && l.category && cats.indexOf(l.category) === -1) cats.push(l.category);
      });
    } else if (payload.category) {
      cats.push(payload.category);
    }
    if (!cats.length) return;
    try {
      const hasStore = typeof AppStore !== 'undefined';
      const m = payload.date.slice(0, 7);
      const res = hasStore
        ? await AppStore.getCategoryLimits(m, { force: true })
        : await Api.call('getCategoryLimits', { month: m });
      const rows = (res.categories || []).filter(function (r) { return r.limit > 0; });
      if (m === thisMonth()) pushBell(rows);
      const alerts = [];
      cats.forEach(function (cat) {
        const mine = rows.filter(function (r) { return r.category === cat; })[0];
        if (!mine || (mine.level !== 'warn' && mine.level !== 'over')) return;
        alerts.push(mine.level === 'over'
          ? cat + ': limit reached (' + taka(mine.spent) + ' of ' + taka(mine.limit) + ')'
          : cat + ' is at ' + Math.round(mine.pct) + '% of its monthly limit');
      });
      if (!alerts.length) return;
      const text = alerts.join(' \u00B7 ');
      setTimeout(function () { Ui.toast(text, null, 'warn'); }, 1800);
    } catch (e) { /* the warning is a bonus; never block saving */ }
  }

  // ---------------------------------------------------------------- settings editor

  /** Saves one limit from its row. */
  async function saveRow(row, input, btn) {
    const raw = String(input.value).trim();
    let value = 0;
    if (raw !== '') {
      value = parseNum(raw);
      if (isNaN(value)) { note('Enter a number, or leave it empty.'); return; }
    }
    btn.disabled = true;
    note('Saving...');
    try {
      await Api.call('setCategoryLimit', { category: row.category, limit: value });
      if (window.AppStore) AppStore.invalidate(['limits', 'settings']);
      note(value > 0 ? row.category + ': limit set to ' + taka(value) : row.category + ': limit removed', true);
      await showSettings(true, true);
      refreshBell(true);
      loadDash(thisMonth());
    } catch (e) {
      note(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  /** Message line under the settings card. */
  function note(text, ok) {
    const p = $('msg-limits');
    if (!p) return;
    p.textContent = text || '';
    p.className = 'msg' + (ok ? ' ok' : '');
  }

  /** Draws the settings editor: every Expense category with its limit field. */
  async function showSettings(keepNote, force) {
    const box = $('set-limits-list');
    if (!box) return;
    const my = ++setSeq;
    if (!keepNote) note('');
    const renderRows = function (res) {
      if (my !== setSeq || !res || !Array.isArray(res.categories)) return;
      box.textContent = '';
      res.categories.forEach(function (r) {
        const row = make('div', 'lim-row');
        const left = make('div', 'lim-left');
        left.appendChild(make('div', 'lim-name', r.category + (r.active ? '' : ' (off)')));
        left.appendChild(make('div', 'muted small', 'Spent this month: ' + taka(r.spent) + (r.limit > 0 ? ' · ' + levelText(r) : '')));
        if (r.limit > 0) left.appendChild(bar(r));
        row.appendChild(left);

        const form = make('form', 'lim-form');
        const input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'decimal';
        input.placeholder = 'No limit';
        input.setAttribute('aria-label', 'Monthly limit for ' + r.category);
        input.value = r.limit > 0 ? String(r.limit) : '';
        const btn = make('button', 'btn small ghost', 'Set');
        btn.type = 'submit';
        form.appendChild(input);
        form.appendChild(btn);
        form.addEventListener('submit', function (ev) { ev.preventDefault(); saveRow(r, input, btn); });
        row.appendChild(form);
        box.appendChild(row);
      });
    };
    try {
      const hasStore = typeof AppStore !== 'undefined';
      const res = hasStore
        ? await AppStore.getCategoryLimits(thisMonth(), { force: !!force, onUpdate: renderRows })
        : await Api.call('getCategoryLimits', { month: thisMonth() });
      renderRows(res);
    } catch (e) {
      if (my === setSeq) { box.textContent = ''; note('Could not load the limits: ' + e.message); }
    }
  }

  /** Forgets everything on screen (log out). */
  function clear() {
    dashSeq++;
    setSeq++;
    ['dash-limits-body', 'set-limits-list'].forEach(function (id) { if ($(id)) $(id).textContent = ''; });
    if ($('dash-limits-card')) $('dash-limits-card').hidden = true;
    note('');
  }

  return { loadDash: loadDash, showSettings: showSettings, checkAfterSave: checkAfterSave, refreshBell: refreshBell, clear: clear };
})();
