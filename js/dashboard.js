/**
 * Dashboard (Overview) View Controller
 * Inspired by FinTrack, Velmo & Finora modern finance dashboard UI.
 */
const DashboardView = (function () {
  const $ = function (id) { return document.getElementById(id); };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const NO_CAT_TYPES = ['Add Money', 'Deposit', 'Withdrawal', 'Transfer Out', 'Transfer In'];
  const PRIVACY_TIMEOUT_SEC = 40;
  const MASKED_RATE = '\u2022\u2022%';
  const MASKED_AMOUNT = '\u09F3 \u2022\u2022\u2022\u2022\u2022\u2022';

  let month = currentMonth();
  let seq = 0;
  let wired = false;
  let revealedUntil = 0;
  let privacyTimer = null;
  let lastReport = null;
  let lastTotals = null;
  let lastTotalsMonth = null;
  let lastBalances = null;
  let activeDashLoad = null;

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

  function fmtShortDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || todayLocal();
    const d = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function renderMonthLabelText(label, loading) {
    if (!label) return;
    label.textContent = '';
    if (loading) {
      label.appendChild(make('span', 'spinner-sm'));
      label.appendChild(document.createTextNode(' ' + monthLabel(month)));
      return;
    }
    label.appendChild(document.createTextNode(monthLabel(month) + ' '));
    label.appendChild(make('span', 'ml-chevron', '\u25BE'));
  }

  function updateMonthBar() {
    renderMonthLabelText($('dash-month-label'), false);
    if ($('dash-flow-month')) $('dash-flow-month').textContent = monthLabel(month);
    if ($('dash-accounts-sub')) {
      $('dash-accounts-sub').textContent = 'Current balances (today) \u00B7 Spent for ' + monthLabel(month);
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

  function renderPrivacyViews() {
    renderWealth(lastBalances);
    renderFlow(lastReport);
    renderAccounts(lastBalances, lastReport);
    if (window.DebtsView && DebtsView.renderDashCard) {
      DebtsView.renderDashCard(lastBalances);
    }
  }

  function hideAmounts() {
    revealedUntil = 0;
    if (privacyTimer) {
      clearInterval(privacyTimer);
      privacyTimer = null;
    }
    updatePrivacyButton();
    renderPrivacyViews();
  }

  function revealAmounts() {
    revealedUntil = Date.now() + PRIVACY_TIMEOUT_SEC * 1000;
    if (privacyTimer) clearInterval(privacyTimer);
    privacyTimer = setInterval(function () {
      if (!isRevealed()) hideAmounts();
      else updatePrivacyButton();
    }, 1000);
    updatePrivacyButton();
    renderPrivacyViews();
  }

  function togglePrivacy() {
    if (isRevealed()) hideAmounts();
    else revealAmounts();
  }

  /** Renders Card 1 (Net Worth, Total money, You owe, Owed to you) verbatim from server balances. */
  function renderWealth(balances) {
    const visible = isRevealed();
    const hasBalances = !!(balances && typeof balances === 'object');
    const asOfEl = $('dash-wealth-asof');
    if (asOfEl) {
      asOfEl.textContent = hasBalances && balances.asOf
        ? ('Live as of ' + fmtShortDate(balances.asOf))
        : 'Live as of \u2014';
    }
    const setWealthVal = function (id, rawVal) {
      const el = $(id);
      if (!el) return;
      if (!hasBalances) {
        el.classList.remove('is-masked');
        el.textContent = '';
        return;
      }
      el.classList.toggle('is-masked', !visible);
      if (!visible) {
        el.textContent = MASKED_AMOUNT;
      } else if (typeof rawVal === 'number' && isFinite(rawVal)) {
        el.textContent = taka(rawVal);
      } else {
        el.textContent = '';
      }
    };
    setWealthVal('dash-net-worth', hasBalances ? balances.netWorth : null);
    setWealthVal('dash-total-balance', hasBalances ? balances.totalBalance : null);
    setWealthVal('dash-you-owe', hasBalances ? balances.youOwe : null);
    setWealthVal('dash-owed-to-you', hasBalances ? balances.owedToYou : null);
  }

  /** Renders Card 2 (Monthly Spent + transferFees, Income, Net saved strip) verbatim from report.totals. */
  function renderFlow(report) {
    const mEl = $('dash-flow-month');
    if (mEl) mEl.textContent = monthLabel(month);
    const totals = report && report.totals ? report.totals : null;
    const balEl = $('dash-hero-balance');
    const badgeEl = $('dash-hero-badge');
    const incEl = $('dash-income');
    const expEl = $('dash-expense');
    const feeEl = $('dash-transfer-fees');
    const rateEl = $('dash-savings-rate');
    const countEl = $('dash-entries-count');
    const visible = isRevealed();

    if (!totals) {
      [expEl, feeEl, countEl].forEach(function (el) { if (el) el.textContent = ''; });
      if (incEl) { incEl.textContent = ''; incEl.className = 'dash-metric-v'; }
      if (balEl) { balEl.textContent = ''; balEl.className = 'dash-strip-v'; }
      if (badgeEl) { badgeEl.textContent = ''; badgeEl.className = 'dash-hero-badge'; }
      if (rateEl) { rateEl.textContent = ''; rateEl.className = 'dash-strip-v'; }
      return;
    }

    if (expEl) expEl.textContent = '\u2212 \u09F3 ' + Ui.money(totals.expense);
    if (feeEl) feeEl.textContent = 'Incl. transfer fees: \u09F3 ' + Ui.money(Number(totals.transferFees) || 0);
    if (countEl) countEl.textContent = String(totals.entryCount || 0);

    if (incEl) {
      if (!visible) {
        incEl.textContent = MASKED_AMOUNT;
        incEl.className = 'dash-metric-v is-masked';
      } else {
        incEl.textContent = '+ \u09F3 ' + Ui.money(totals.income);
        incEl.className = 'dash-metric-v pos';
      }
    }

    if (balEl) {
      if (!visible) {
        balEl.textContent = MASKED_AMOUNT;
        balEl.className = 'dash-strip-v is-masked';
      } else {
        balEl.textContent = taka(totals.netSaved);
        balEl.className = 'dash-strip-v ' + (totals.netSaved >= 0 ? 'pos' : 'neg');
      }
    }

    if (badgeEl) {
      if (!visible) {
        badgeEl.textContent = MASKED_RATE + ' saved';
        badgeEl.className = 'dash-hero-badge';
      } else if (totals.income > 0) {
        const rate = Math.round((totals.netSaved / totals.income) * 100);
        badgeEl.textContent = (rate >= 0 ? '\u25B2 ' : '\u25BC ') + Math.abs(rate) + '% saved';
        badgeEl.className = 'dash-hero-badge ' + (rate >= 0 ? 'pos' : 'neg');
      } else {
        badgeEl.textContent = totals.netSaved >= 0 ? 'Balanced' : 'Deficit';
        badgeEl.className = 'dash-hero-badge';
      }
    }

    if (rateEl) {
      if (!visible) {
        rateEl.textContent = MASKED_RATE;
        rateEl.className = 'dash-strip-v is-masked';
      } else if (totals.income > 0) {
        const ratePct = Math.round((totals.netSaved / totals.income) * 100);
        rateEl.textContent = ratePct + '%';
        rateEl.className = 'dash-strip-v ' + (ratePct >= 0 ? 'pos' : 'neg');
      } else {
        rateEl.textContent = '0%';
        rateEl.className = 'dash-strip-v';
      }
    }
  }

  function renderDailyChart(days, hasReport) {
    const box = $('dash-daily-chart');
    const note = $('dash-chart-note');
    box.textContent = '';
    if (!hasReport) {
      note.textContent = '';
      return;
    }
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

  function renderCategories(cats, totalExp, hasReport) {
    const box = $('dash-category-list');
    box.textContent = '';
    if (!hasReport) return;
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

  function renderRecent(listRes) {
    const box = $('dash-recent-list');
    box.textContent = '';
    if (!listRes || !Array.isArray(listRes.entries)) return;
    const entries = listRes.entries;
    if (!entries.length) {
      box.appendChild(make('p', 'muted small', 'No recent transactions. Click "+ Add Entry" to start recording!'));
      return;
    }

    entries.forEach(function (e) {
      const isNoCat = NO_CAT_TYPES.indexOf(e.type) !== -1;
      const plus = e.type === 'Income' || e.type === 'Deposit' || e.type === 'Add Money' || e.type === 'Transfer In';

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

  /** Matches accountSpending by non-empty id first, then case-insensitive trimmed name. */
  function findAccountSpent(report, balRow) {
    const list = report && Array.isArray(report.accountSpending) ? report.accountSpending : [];
    const balId = balRow && balRow.id !== undefined && balRow.id !== null ? String(balRow.id).trim() : '';
    if (balId) {
      for (let i = 0; i < list.length; i++) {
        if (list[i] && String(list[i].id || '').trim() === balId) {
          return Number(list[i].spent) || 0;
        }
      }
    }
    const balName = balRow && balRow.institution ? String(balRow.institution).trim().toLowerCase() : '';
    if (balName) {
      for (let i = 0; i < list.length; i++) {
        if (list[i] && String(list[i].institution || '').trim().toLowerCase() === balName) {
          return Number(list[i].spent) || 0;
        }
      }
    }
    return 0;
  }

  /** Renders Card 3 (per-account cards with live balance and monthly spent) from server fields. */
  function renderAccounts(balances, report) {
    const subEl = $('dash-accounts-sub');
    if (subEl) subEl.textContent = 'Current balances (today) \u00B7 Spent for ' + monthLabel(month);
    const box = $('dash-savings-list');
    if (!box) return;
    box.textContent = '';
    if (!balances || !Array.isArray(balances.institutions)) {
      return;
    }

    const visibleRows = balances.institutions.filter(function (b) {
      return !(b.active === false && Math.abs(b.balance) <= 0.005);
    });
    if (!visibleRows.length) {
      box.appendChild(make('p', 'muted small', 'No accounts recorded.'));
      return;
    }

    const hasReport = !!(report && report.totals);
    const visible = isRevealed();
    visibleRows.forEach(function (b) {
      const card = make('div', 'dash-acc-card' + (b.active === false ? ' is-off' : ''));
      const top = make('div', 'dash-acc-top');
      const nameWrap = make('div', 'dash-acc-name-wrap');
      nameWrap.appendChild(make('span', 'dash-acc-name', b.institution || ''));
      if (b.active === false) nameWrap.appendChild(make('span', 'chip-off', 'Inactive'));
      top.appendChild(nameWrap);
      if (b.type) top.appendChild(make('span', 'dash-acc-type', b.type));
      card.appendChild(top);

      const bal = make('div', 'dash-acc-bal' + (visible ? (b.isNegative ? ' neg' : '') : ' is-masked'));
      bal.textContent = visible ? taka(b.balance) : MASKED_AMOUNT;
      card.appendChild(bal);

      const spent = hasReport ? findAccountSpent(report, b) : null;
      card.appendChild(make('div', 'dash-acc-spent',
        hasReport ? ('Spent: \u09F3 ' + Ui.money(spent)) : 'Spent: \u2014'));
      box.appendChild(card);
    });
  }

  function invalidateCache() {
    if (window.AppStore) AppStore.invalidate(['reports', 'balances', 'entries']);
  }

  const DASH_LOAD_KINDS = [
    'inline', 'inline', 'inline', 'inline',
    'inline', 'inline', 'inline', 'inline', 'inline', 'inline', 'inline',
    'dash-accounts', 'box', 'list', 'list'
  ];

  function dashTargets() {
    return [
      $('dash-net-worth'), $('dash-total-balance'), $('dash-you-owe'), $('dash-owed-to-you'),
      $('dash-income'), $('dash-expense'), $('dash-transfer-fees'),
      $('dash-hero-balance'), $('dash-hero-badge'), $('dash-savings-rate'), $('dash-entries-count'),
      $('dash-savings-list'), $('dash-daily-chart'), $('dash-category-list'), $('dash-recent-list')
    ];
  }

  function setMonthLoading(loading) {
    const bar = $('dash-month-bar') || ($('dash-month-label') ? $('dash-month-label').closest('.month-bar') : null);
    if (bar) bar.classList.toggle('is-loading', loading);
    renderMonthLabelText($('dash-month-label'), loading);
    const prev = $('dash-prev');
    const next = $('dash-next');
    if (prev) prev.disabled = loading || month <= '2000-01';
    if (next) next.disabled = loading || month >= currentMonth();
  }

  function beginDashLoad(cached, retry) {
    if (activeDashLoad) activeDashLoad.clear();
    activeDashLoad = Ui.loadState(dashTargets(), {
      cached: cached,
      skeleton: DASH_LOAD_KINDS,
      statusTarget: $('dash-status'),
      retry: retry
    });
    return activeDashLoad;
  }

  function applyData(report, listRes, balances, opts) {
    opts = opts || {};
    lastReport = report || null;
    lastTotals = report && report.totals ? report.totals : null;
    lastTotalsMonth = lastTotals ? month : null;
    lastBalances = balances || null;
    renderWealth(balances);
    renderFlow(report);
    if (lastTotals) {
      renderDailyChart(report.daily, true);
      renderCategories(report.expenseByCategory || [], lastTotals.expense, true);
    } else {
      renderDailyChart(null, false);
      renderCategories([], 0, false);
    }
    renderAccounts(balances, report);
    renderRecent(listRes);
    if (opts.skipWidgets) return;
    if (window.BudgetView) BudgetView.loadDashCard(month);
    if (window.DebtsView) DebtsView.loadDashCard(balances);
    if (typeof CategoryLimits !== 'undefined') CategoryLimits.loadDash(month);
    if (window.NotificationsManager && NotificationsManager.checkSnapshotStatus && report) {
      NotificationsManager.checkSnapshotStatus(month, report);
    }
  }

  async function load(force) {
    const my = ++seq;
    const statusEl = $('dash-status');
    if (statusEl) statusEl.textContent = '';
    updateGreeting();
    updateMonthBar();

    const asOf = todayLocal();
    const entryQuery = { month: month, limit: 5 };
    const hasStore = typeof AppStore !== 'undefined';
    const retry = function () { load(true); };
    const hasDisplayedMonth = !!lastReport && !!lastBalances && lastTotalsMonth === month;
    const hasStorePair = hasStore && AppStore.has('report', month) && AppStore.has('balances', asOf);
    const cachedBeforeBoot = force ? (hasStorePair || hasDisplayedMonth) : hasStorePair;

    let loading = beginDashLoad(cachedBeforeBoot, retry);
    if (!cachedBeforeBoot) setMonthLoading(true);

    let curReport = cachedBeforeBoot && hasDisplayedMonth ? lastReport : null;
    let curListRes = null;
    let curBalances = cachedBeforeBoot && hasDisplayedMonth ? lastBalances : null;

    const finishSuccess = function (rep, lRes, bal) {
      if (my !== seq) return;
      curReport = rep;
      curListRes = lRes;
      curBalances = bal;
      setMonthLoading(false);
      if (!navigator.onLine && loading.isCached()) {
        applyData(curReport, curListRes, curBalances);
        loading.offline();
      } else {
        loading.clear();
        applyData(curReport, curListRes, curBalances);
      }
      if (activeDashLoad === loading) activeDashLoad = null;
    };

    try {
      if (hasStore && !force && month === currentMonth() && (!AppStore.has('report', month) || !AppStore.has('balances', asOf))) {
        const bootRes = await AppStore.bootstrap({ month: month, asOf: asOf });
        if (my !== seq) {
          if (activeDashLoad === loading) { loading.clear(); activeDashLoad = null; }
          return;
        }
        if (bootRes && bootRes.offline && !AppStore.has('report', month)) {
          setMonthLoading(false);
          loading.offline();
          if (activeDashLoad === loading) activeDashLoad = null;
          return;
        }
      }

      const online = navigator.onLine;
      const canFetchReport = online || (hasStore && !force && AppStore.has('report', month));
      const canFetchEntries = online || (hasStore && !force && AppStore.has('entries', entryQuery));
      const canFetchBalances = online || (hasStore && !force && AppStore.has('balances', asOf));

      const settled = await Promise.allSettled([
        canFetchReport
          ? (hasStore
              ? AppStore.getReport(month, {
                  force: !!force,
                  onUpdate: function (r) {
                    if (my !== seq) return;
                    curReport = r;
                    applyData(curReport, curListRes, curBalances);
                  }
                })
              : Api.call('getReport', { month: month }))
          : Promise.reject(new Error('OFFLINE')),
        canFetchEntries
          ? (hasStore
              ? AppStore.getEntries(entryQuery, {
                  force: !!force,
                  onUpdate: function (l) {
                    if (my !== seq) return;
                    curListRes = l;
                    renderRecent(l);
                  }
                })
              : Api.call('listEntries', entryQuery))
          : Promise.reject(new Error('OFFLINE')),
        canFetchBalances
          ? (hasStore
              ? AppStore.getBalances(asOf, {
                  force: !!force,
                  onUpdate: function (b) {
                    if (my !== seq) return;
                    curBalances = b;
                    applyData(curReport, curListRes, curBalances);
                  }
                })
              : Api.call('getBalances', { asOf: asOf }))
          : Promise.reject(new Error('OFFLINE'))
      ]);

      if (my !== seq) {
        if (activeDashLoad === loading) { loading.clear(); activeDashLoad = null; }
        return;
      }

      const reportOk = settled[0].status === 'fulfilled' && !!settled[0].value;
      const entriesOk = settled[1].status === 'fulfilled' && !!settled[1].value;
      const balancesOk = settled[2].status === 'fulfilled' && !!settled[2].value;

      if (reportOk && balancesOk) {
        finishSuccess(settled[0].value, entriesOk ? settled[1].value : null, settled[2].value);
        if (hasStore) AppStore.schedulePrefetch(month);
        return;
      }

      setMonthLoading(false);

      if (!reportOk && !balancesOk) {
        if (loading.isCached() && curReport && curBalances) {
          applyData(curReport, entriesOk ? settled[1].value : curListRes, curBalances);
          if (!navigator.onLine) loading.offline();
          else loading.fail({ keepContent: true });
        } else {
          lastReport = null;
          lastTotals = null;
          lastTotalsMonth = null;
          lastBalances = null;
          if (!navigator.onLine) loading.offline();
          else loading.fail();
        }
        if (activeDashLoad === loading) activeDashLoad = null;
        return;
      }

      // Partial failure (only getReport OR only getBalances succeeded)
      const partReport = reportOk ? settled[0].value : (loading.isCached() ? curReport : null);
      const partBalances = balancesOk ? settled[2].value : (loading.isCached() ? curBalances : null);
      const partEntries = entriesOk ? settled[1].value : null;
      applyData(partReport, partEntries, partBalances);
      if (!navigator.onLine) loading.offline({ keepContent: true });
      else loading.fail({ keepContent: true });
      if (activeDashLoad === loading) activeDashLoad = null;

    } catch (e) {
      if (my !== seq) return;
      setMonthLoading(false);
      if (loading.isCached() && curReport && curBalances) {
        applyData(curReport, curListRes, curBalances);
        if (!navigator.onLine) loading.offline();
        else loading.fail({ keepContent: true });
      } else {
        lastReport = null;
        lastTotals = null;
        lastTotalsMonth = null;
        lastBalances = null;
        if (!navigator.onLine) loading.offline();
        else loading.fail();
      }
      if (activeDashLoad === loading) activeDashLoad = null;
    }
  }

  function clear() {
    invalidateCache();   // never keep the previous session's numbers after a log out
    seq++;
    if (activeDashLoad) { activeDashLoad.clear(); activeDashLoad = null; }
    lastReport = null;
    lastTotals = null;
    lastTotalsMonth = null;
    lastBalances = null;
    setMonthLoading(false);
    const statusEl = $('dash-status');
    if (statusEl) statusEl.textContent = '';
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

    // Handle data-goto quick buttons (routes Ledger sub-tabs before view change)
    document.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-goto]');
      if (btn && btn.dataset.goto) {
        e.preventDefault();
        if (btn.dataset.goto === 'ledger' && btn.dataset.lsub && window.AppShell && AppShell.setLedgerTab) {
          AppShell.setLedgerTab(btn.dataset.lsub, { persist: true });
        }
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
    isRevealed: isRevealed,
    getMonth: function () { return month; }
  };
  if (typeof window !== 'undefined') window.DashboardView = api;
  return api;
})();
