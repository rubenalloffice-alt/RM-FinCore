/**
 * Dashboard (Overview) View Controller
 * Inspired by FinTrack, Velmo & Finora modern finance dashboard UI.
 */
const DashboardView = (function () {
  const $ = function (id) { return document.getElementById(id); };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const NO_CAT_TYPES = ['Add Money', 'Deposit', 'Withdrawal'];
  const PRIVACY_TIMEOUT_SEC = 40;
  const MASKED_RATE = '\u2022\u2022%';
  const MASKED_AMOUNT = '\u09F3 \u2022\u2022\u2022\u2022\u2022\u2022';

  let month = currentMonth();
  let seq = 0;
  let wired = false;
  let revealedUntil = 0;
  let privacyTimer = null;
  let lastTotals = null;
  let lastTotalsMonth = null;

  function currentMonth() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function todayLocal() {
    const d = new Date();
    return currentMonth() + '-' + String(d.getDate()).padStart(2, '0');
  }

  function shiftMonth(m, delta) {
    const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + delta, 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function monthLabel(m) {
    return new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1)
      .toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  function taka(n) {
    return (n < 0 ? '\u2212 \u09F3 ' : '\u09F3 ') + Ui.money(Math.abs(n));
  }

  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }

  function updateMonthBar() {
    const label = $('dash-month-label');
    if (label) {
      label.innerHTML = monthLabel(month) + ' <span class="ml-chevron">▾</span>';
    }
    $('dash-prev').disabled = month <= '2000-01';
    $('dash-next').disabled = month >= currentMonth();
  }

  function updateGreeting() {
    const h = new Date().getHours();
    let greet = 'Good night';
    if (h >= 5 && h < 12) greet = 'Good morning';
    else if (h >= 12 && h < 17) greet = 'Good afternoon';
    else if (h >= 17 && h < 21) greet = 'Good evening';
    const el = $('dash-greeting');
    if (el) el.textContent = greet + ', RM FinCore!';
  }

  function isRevealed() {
    return revealedUntil > Date.now();
  }

  function updatePrivacyButton() {
    const btn = $('btn-dash-privacy');
    const txt = $('dash-privacy-text');
    if (!btn) return;
    const openIcon = btn.querySelector('.eye-open');
    const closedIcon = btn.querySelector('.eye-closed');
    const visible = isRevealed();
    const left = visible ? Math.max(1, Math.ceil((revealedUntil - Date.now()) / 1000)) : 0;

    btn.classList.toggle('is-visible', visible);
    btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    btn.setAttribute('aria-label', visible ? ('Hide amounts (auto-hides in ' + left + ' seconds)') : 'Show amounts for 40 seconds');
    if (openIcon) openIcon.hidden = visible;
    if (closedIcon) closedIcon.hidden = !visible;
    if (txt) txt.textContent = visible ? ('Hide \u00B7 ' + left + 's') : 'Show';
  }

  function hideAmounts() {
    revealedUntil = 0;
    if (privacyTimer) {
      clearInterval(privacyTimer);
      privacyTimer = null;
    }
    updatePrivacyButton();
    renderHero(lastTotals);
    renderMetrics(lastTotals);
  }

  function revealAmounts() {
    revealedUntil = Date.now() + PRIVACY_TIMEOUT_SEC * 1000;
    if (privacyTimer) clearInterval(privacyTimer);
    privacyTimer = setInterval(function () {
      if (!isRevealed()) hideAmounts();
      else updatePrivacyButton();
    }, 1000);
    updatePrivacyButton();
    renderHero(lastTotals);
    renderMetrics(lastTotals);
  }

  function togglePrivacy() {
    if (isRevealed()) hideAmounts();
    else revealAmounts();
  }

  function renderHero(totals) {
    const balEl = $('dash-hero-balance');
    const badgeEl = $('dash-hero-badge');
    const visible = isRevealed();
    balEl.classList.toggle('is-masked', !visible);

    if (!totals) {
      balEl.textContent = visible ? '\u09F3 0.00' : MASKED_AMOUNT;
      badgeEl.textContent = visible ? '0% saved' : MASKED_RATE + ' saved';
      badgeEl.className = 'dash-hero-badge';
      return;
    }

    balEl.textContent = visible ? taka(totals.netSaved) : MASKED_AMOUNT;
    if (!visible) {
      // the percentage, the arrow, the colour and the words Balanced/Deficit would all give the amount away
      badgeEl.textContent = MASKED_RATE + ' saved';
      badgeEl.className = 'dash-hero-badge';
      return;
    }
    if (totals.income > 0) {
      const rate = Math.round((totals.netSaved / totals.income) * 100);
      badgeEl.textContent = (rate >= 0 ? '\u25B2 ' : '\u25BC ') + Math.abs(rate) + '% saved';
      badgeEl.className = 'dash-hero-badge ' + (rate >= 0 ? 'pos' : 'neg');
    } else {
      badgeEl.textContent = totals.netSaved >= 0 ? 'Balanced' : 'Deficit';
      badgeEl.className = 'dash-hero-badge';
    }
  }

  function renderMetrics(totals) {
    const incEl = $('dash-income');
    const expEl = $('dash-expense');
    const rateEl = $('dash-savings-rate');
    const countEl = $('dash-entries-count');
    const visible = isRevealed();

    if (!totals) {
      incEl.classList.remove('is-masked');
      incEl.textContent = expEl.textContent = rateEl.textContent = countEl.textContent = '-';
      return;
    }

    incEl.classList.toggle('is-masked', !visible);
    incEl.textContent = visible ? ('+ \u09F3 ' + Ui.money(totals.income)) : MASKED_AMOUNT;
    expEl.textContent = '\u2212 \u09F3 ' + Ui.money(totals.expense);
    
    if (!visible) {
      rateEl.textContent = MASKED_RATE;
      rateEl.className = 'dash-metric-v is-masked';
    } else if (totals.income > 0) {
      const rate = Math.round((totals.netSaved / totals.income) * 100);
      rateEl.textContent = rate + '%';
      rateEl.className = 'dash-metric-v ' + (rate >= 0 ? 'pos' : 'neg');
    } else {
      rateEl.textContent = '0%';
      rateEl.className = 'dash-metric-v';
    }

    countEl.textContent = String(totals.entryCount || 0);
  }

  function renderDailyChart(days) {
    const box = $('dash-daily-chart');
    const note = $('dash-chart-note');
    box.textContent = '';
    if (!days || !days.length) {
      box.appendChild(make('p', 'muted small', 'No expenses recorded for this month.'));
      note.textContent = '';
      return;
    }

    const max = Math.max.apply(null, days.map(function (d) { return d.expense; }));
    if (max <= 0) {
      box.appendChild(make('p', 'muted small', 'No expenses recorded yet this month.'));
      note.textContent = 'Zero expense this month';
      return;
    }

    const total = days.reduce(function (s, d) { return s + d.expense; }, 0);
    const elapsed = month === currentMonth() ? Number(todayLocal().slice(8, 10)) : days.length;
    note.textContent = 'Total ' + taka(total) + ' spent \u00B7 avg ' + taka(total / (elapsed || 1)) + '/day';

    const W = 560;
    const H = 140;
    const padB = 16;
    const padT = 12;
    const slot = W / days.length;
    const bw = Math.max(3, slot * 0.65);

    const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, 'class': 'chart', role: 'img', 'aria-label': 'Daily cashflow' });
    svg.appendChild(svgEl('line', { x1: 0, x2: W, y1: H - padB, y2: H - padB }));

    days.forEach(function (d, i) {
      const day = Number(d.date.slice(8, 10));
      if (day === 1 || day % 5 === 0 || day === days.length) {
        const lbl = svgEl('text', { x: i * slot + slot / 2, y: H - 2, 'text-anchor': 'middle' });
        lbl.textContent = String(day);
        svg.appendChild(lbl);
      }
      if (!(d.expense > 0)) return;
      const h = (H - padB - padT) * d.expense / max;
      const bar = svgEl('rect', {
        x: i * slot + (slot - bw) / 2, y: H - padB - h, width: bw, height: h, rx: 3, 'class': 'bar'
      });
      const tip = svgEl('title', {});
      tip.textContent = d.date + ': ' + taka(d.expense);
      bar.appendChild(tip);
      bar.addEventListener('click', function () {
        svg.querySelectorAll('.bar.sel').forEach(function (b) { b.classList.remove('sel'); });
        bar.classList.add('sel');
        note.textContent = d.date + ': ' + taka(d.expense);
      });
      svg.appendChild(bar);
    });

    box.appendChild(svg);
  }

  function renderCategories(cats, totalExp) {
    const box = $('dash-category-list');
    box.textContent = '';
    if (!cats || !cats.length || (totalExp !== undefined && totalExp <= 0)) {
      box.appendChild(make('p', 'muted small', 'No expense breakdown available.'));
      return;
    }

    const topCats = cats.slice(0, 5);
    topCats.forEach(function (c) {
      const pct = c.share !== undefined ? Math.round(c.share) : (totalExp > 0 ? Math.round((c.amount / totalExp) * 100) : 0);
      const row = make('div', 'dash-cat-row');
      const top = make('div', 'dash-cat-top');
      top.appendChild(make('span', 'dash-cat-name', c.category + (c.count ? ' (' + c.count + ')' : '')));
      top.appendChild(make('span', 'dash-cat-amt', taka(c.amount) + ' \u00B7 ' + pct + '%'));
      row.appendChild(top);

      const track = make('div', 'bar-track');
      const fill = make('div', 'bar-fill exp');
      fill.style.width = Math.min(100, Math.max(3, pct)) + '%';
      track.appendChild(fill);
      row.appendChild(track);

      box.appendChild(row);
    });
  }

  function renderRecent(entries) {
    const box = $('dash-recent-list');
    box.textContent = '';
    if (!entries || !entries.length) {
      box.appendChild(make('p', 'muted small', 'No recent transactions. Click "+ Add Entry" to start recording!'));
      return;
    }

    entries.forEach(function (e) {
      const isNoCat = NO_CAT_TYPES.indexOf(e.type) !== -1;
      const plus = e.type === 'Income' || e.type === 'Deposit' || e.type === 'Add Money';

      const row = make('div', 'dash-recent-row');
      row.dataset.type = e.type;

      const left = make('div', 'dash-recent-left');
      const badge = make('span', 'dash-recent-ico', plus ? '\u2193' : '\u2191');
      badge.title = e.type;
      left.appendChild(badge);

      const info = make('div', 'dash-recent-info');
      info.appendChild(make('div', 'dash-recent-title', (isNoCat ? e.institution : e.category) || 'Transaction'));
      info.appendChild(make('div', 'dash-recent-sub', e.type + ' \u00B7 ' + e.date + (e.details ? ' \u00B7 ' + e.details : '')));
      left.appendChild(info);
      row.appendChild(left);

      const amt = make('div', 'dash-recent-amt ' + (plus ? 'pos' : 'neg'));
      amt.textContent = (plus ? '+ ' : '\u2212 ') + '\u09F3 ' + Ui.money(e.amountBdt);
      row.appendChild(amt);

      box.appendChild(row);
    });
  }

  function renderSavings(balances, movement) {
    const box = $('dash-savings-list');
    box.textContent = '';
    if (!balances || !balances.institutions || !balances.institutions.length) {
      box.appendChild(make('p', 'muted small', 'No accounts recorded.'));
      return;
    }

    const moveMap = {};
    if (movement) {
      movement.forEach(function (m) { moveMap[m.institution] = m; });
    }

    balances.institutions.forEach(function (b) {
      if (b.active === false && Math.abs(b.balance) <= 0.005) return;
      const row = make('div', 'list-row' + (b.active === false ? ' is-off' : ''));
      const main = make('div', 'list-main');
      const title = make('div', 'list-title', b.institution);
      if (b.active === false) title.appendChild(make('span', 'chip-off', 'Inactive'));
      main.appendChild(title);

      let subText;
      if (typeof b.addMoney === 'number') {
        const prefix = b.type ? b.type + ' \u00B7 ' : '';
        const hasTx = b.addMoney > 0 || b.income > 0 || b.expense > 0;
        subText = prefix + (hasTx
          ? 'In +' + taka(b.addMoney + b.income) + ' / Out \u2212' + taka(b.expense)
          : 'No transactions yet');
      } else {
        const m = moveMap[b.institution];
        subText = m ? 'This month: +' + taka(m.deposits) + ' / -' + taka(m.withdrawals) : 'No movement this month';
      }
      main.appendChild(make('div', 'list-sub', subText));
      row.appendChild(main);

      const amt = make('div', 'list-amt' + (b.isNegative ? ' neg' : ''));
      amt.textContent = taka(b.balance);
      row.appendChild(amt);

      box.appendChild(row);
    });

    if (typeof balances.totalBalance === 'number') {
      const total = make('div', 'total-line');
      total.appendChild(make('span', '', 'Total balance'));
      total.appendChild(make('span', balances.totalBalance < 0 ? 'neg' : '', taka(balances.totalBalance)));
      box.appendChild(total);
    }
  }

  function invalidateCache() {
    if (window.AppStore) AppStore.invalidate(['reports', 'balances', 'entries']);
  }

  function setLoadingState(loading) {
    const bar = $('dash-month-bar') || ($('dash-month-label') ? $('dash-month-label').closest('.month-bar') : null);
    if (bar) bar.classList.toggle('is-loading', loading);

    const label = $('dash-month-label');
    if (label) {
      label.innerHTML = loading
        ? '<span class="spinner-sm"></span> ' + monthLabel(month)
        : monthLabel(month) + ' <span class="ml-chevron">▾</span>';
    }

    const prev = $('dash-prev');
    const next = $('dash-next');
    if (prev) prev.disabled = loading || month <= '2000-01';
    if (next) next.disabled = loading || month >= currentMonth();

    const heroVal = $('dash-hero-balance');
    const heroBadge = $('dash-hero-badge');
    const metricIds = ['dash-income', 'dash-expense', 'dash-savings-rate', 'dash-entries-count'];

    if (loading) {
      if (heroVal) heroVal.classList.add('skeleton');
      if (heroBadge) heroBadge.classList.add('skeleton');
      metricIds.forEach(function (id) {
        const el = $(id);
        if (el) el.classList.add('skeleton');
      });
      $('dash-daily-chart').innerHTML = '<div class="skeleton skeleton-box"></div>';
      $('dash-category-list').innerHTML = '<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>';
      $('dash-recent-list').innerHTML = '<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>';
      $('dash-savings-list').innerHTML = '<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>';
    } else {
      if (heroVal) { heroVal.classList.remove('skeleton'); heroVal.classList.add('fade-in'); }
      if (heroBadge) { heroBadge.classList.remove('skeleton'); heroBadge.classList.add('fade-in'); }
      metricIds.forEach(function (id) {
        const el = $(id);
        if (el) { el.classList.remove('skeleton'); el.classList.add('fade-in'); }
      });
    }
  }

  function applyData(report, listRes, balances) {
    lastTotals = report && report.totals ? report.totals : null;
    lastTotalsMonth = lastTotals ? month : null;
    if (lastTotals) {
      renderHero(lastTotals);
      renderMetrics(lastTotals);
      renderDailyChart(report.daily);
      renderCategories(report.expenseByCategory || [], lastTotals.expense);
      renderSavings(balances, report.savingsMovement);
    } else {
      renderHero(null);
      renderMetrics(null);
      renderDailyChart(null);
      renderCategories([], 0);
      renderSavings(balances, null);
    }
    renderRecent(listRes ? listRes.entries : []);
    if (window.BudgetView) BudgetView.loadDashCard(month);
    if (window.DebtsView) DebtsView.loadDashCard();
    if (typeof CategoryLimits !== 'undefined') CategoryLimits.loadDash(month);
    if (window.NotificationsManager && NotificationsManager.checkSnapshotStatus && report) {
      NotificationsManager.checkSnapshotStatus(month, report);
    }
  }

  async function load(force) {
    const my = ++seq;
    updateGreeting();
    updateMonthBar();

    const asOf = todayLocal();
    const entryQuery = { month: month, limit: 5 };
    const hasStore = typeof AppStore !== 'undefined';

    if (hasStore && !force && month === currentMonth() && !AppStore.has('report', month)) {
      setLoadingState(true);
      try {
        await AppStore.bootstrap({ month: month, asOf: asOf });
      } catch (e) {
        /* fallback below handles errors cleanly */
      }
      if (my !== seq) return;
    }

    const hasCurrentMonthTotals = !!lastTotals && lastTotalsMonth === month;
    const needSkeleton = !hasCurrentMonthTotals && (!hasStore || !AppStore.has('report', month));
    if (needSkeleton) setLoadingState(true);

    let curReport = null;
    let curListRes = { entries: [] };
    let curBalances = null;
    const applyLatest = function () {
      if (my !== seq) return;
      applyData(curReport, curListRes, curBalances);
    };

    try {
      const results = await Promise.all([
        hasStore
          ? AppStore.getReport(month, { force: !!force, onUpdate: function (r) { curReport = r; applyLatest(); } }).catch(function () { return null; })
          : Api.call('getReport', { month: month }).catch(function () { return null; }),
        hasStore
          ? AppStore.getEntries(entryQuery, { force: !!force, onUpdate: function (l) { curListRes = l; applyLatest(); } }).catch(function () { return { entries: [] }; })
          : Api.call('listEntries', entryQuery).catch(function () { return { entries: [] }; }),
        hasStore
          ? AppStore.getBalances(asOf, { force: !!force, onUpdate: function (b) { curBalances = b; applyLatest(); } }).catch(function () { return null; })
          : Api.call('getBalances', { asOf: asOf }).catch(function () { return null; })
      ]);

      if (my !== seq) return;

      curReport = results[0];
      curListRes = results[1];
      curBalances = results[2];

      setLoadingState(false);
      applyData(curReport, curListRes, curBalances);
      if (hasStore) AppStore.schedulePrefetch(month);

    } catch (e) {
      if (my === seq) {
        setLoadingState(false);
        lastTotals = null;
        lastTotalsMonth = null;
        renderHero(null);
        renderMetrics(null);
      }
    }
  }

  function clear() {
    invalidateCache();   // never keep the previous session's numbers after a log out
    lastTotals = null;
    lastTotalsMonth = null;
    hideAmounts();
    $('dash-daily-chart').textContent = '';
    $('dash-category-list').textContent = '';
    $('dash-recent-list').textContent = '';
    $('dash-savings-list').textContent = '';
  }

  function show() {
    month = currentMonth();
    load();
  }

  function init() {
    if (wired) return;
    wired = true;
    updateGreeting();
    updatePrivacyButton();
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (isRevealed()) hideAmounts();
      } else {
        updateGreeting();
        if (revealedUntil && !isRevealed()) hideAmounts();
      }
    });
    setInterval(updateGreeting, 60000);

    const privacyBtn = $('btn-dash-privacy');
    if (privacyBtn) privacyBtn.addEventListener('click', togglePrivacy);

    const prev = $('dash-prev');
    const next = $('dash-next');
    const label = $('dash-month-label');
    if (prev) prev.addEventListener('click', function () { month = shiftMonth(month, -1); load(); });
    if (next) next.addEventListener('click', function () { month = shiftMonth(month, 1); load(); });
    if (label) {
      label.addEventListener('click', function () {
        if (window.MonthPicker) {
          MonthPicker.open(month, function (selectedMonth) {
            if (selectedMonth && selectedMonth !== month) {
              month = selectedMonth;
              updateMonthBar();
              load();
            }
          });
        }
      });
    }

    // Handle data-goto quick buttons
    document.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-goto]');
      if (btn && btn.dataset.goto) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('goto-view', { detail: btn.dataset.goto }));
      }
    });
  }

  const api = {
    init: init,
    show: show,
    clear: clear,
    load: load,
    invalidateCache: invalidateCache,
    getMonth: function () { return month; }
  };
  if (typeof window !== 'undefined') window.DashboardView = api;
  return api;
})();
