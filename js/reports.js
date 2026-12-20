/**
 * The Reports screen: month totals, comparison with the previous month,
 * category bars, a daily expense chart, the biggest expenses, savings
 * balances and the month snapshot. Everything is drawn with plain DOM and
 * SVG (no chart library), and text from the Sheet is set with textContent.
 */
const ReportsView = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const SVG_NS = 'http://www.w3.org/2000/svg';

  let month = currentMonth();
  let seq = 0;       // ignores answers of older requests
  let activeReportsLoad = null;
  let wired = false;

  /** Updates month state from shared Ledger bar. */
  function setMonth(m) {
    if (m && /^\d{4}-\d{2}$/.test(m)) month = m;
  }

  /** Toggles shared Ledger month bar busy state while this tab fetches uncached data. */
  function setMonthLoading(on) {
    if (window.AppShell && AppShell.setLedgerMonthLoading && AppShell.getLedgerTab && AppShell.getLedgerTab() === 'reports') {
      AppShell.setLedgerMonthLoading(on);
    }
  }

  /** Current month on this device as yyyy-MM. */
  function currentMonth() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  /** Today on this device as yyyy-MM-dd. */
  function todayLocal() {
    const d = new Date();
    return currentMonth() + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** Human label such as "November 2026". */
  function monthLabel(m) {
    return new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1)
      .toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  /** Last day of a yyyy-MM month as yyyy-MM-dd. */
  function lastDayOf(m) {
    const days = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0).getDate();
    return m + '-' + String(days).padStart(2, '0');
  }

  /** Date up to which savings balances are counted: today for this month, month end otherwise. */
  function asOfFor(m) {
    return m >= currentMonth() ? todayLocal() : lastDayOf(m);
  }

  /** Formats a BDT amount, with a minus sign for negatives. */
  function taka(n) {
    return (n < 0 ? '\u2212 ' : '') + '\u09F3 ' + Ui.money(Math.abs(n));
  }

  /** Creates an element with a class and plain text. */
  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** Creates an SVG element with attributes. */
  function svgEl(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }

  /** Helpers above build report DOM safely. */

  /** Shows the four numbers at the top. */
  function renderTiles(report) {
    const t = report ? report.totals : null;
    $('r-income').textContent = t ? taka(t.income) : '-';
    $('r-expense').textContent = t ? taka(t.expense) : '-';
    const net = $('r-net');
    net.textContent = t ? taka(t.netSaved) : '-';
    net.className = 'tile-v' + (t ? (t.netSaved < 0 ? ' bad' : ' ok') : '');
    $('r-count').textContent = t ? String(t.entryCount) : '-';
  }

  /** One line of the comparison card. */
  function compareLine(label, now, prev, upIsGood) {
    const row = make('div', 'cmp-line');
    row.appendChild(make('span', '', label));
    let text;
    let cls = '';
    if (prev === 0 && now === 0) {
      text = 'no data';
    } else if (prev === 0) {
      text = 'nothing last month';
    } else {
      const diff = now - prev;
      const pct = Math.round(Math.abs(diff) / Math.abs(prev) * 1000) / 10;
      const sign = diff >= 0 ? '+' : '\u2212';
      text = sign + pct + '% (' + sign + ' ' + taka(Math.abs(diff)) + ')';
      if (diff !== 0) cls = (diff > 0) === upIsGood ? ' pos' : ' neg';
    }
    row.appendChild(make('span', 'cmp-val' + cls, text));
    return row;
  }

  /** Comparison with the previous month. */
  function renderCompare(report) {
    const box = $('r-compare');
    box.textContent = '';
    if (!report) return;
    const t = report.totals;
    const p = report.previous;
    box.appendChild(make('h3', '', 'Compared with ' + monthLabel(p.month)));
    box.appendChild(compareLine('Income', t.income, p.income, true));
    box.appendChild(compareLine('Expense', t.expense, p.expense, false));
    box.appendChild(compareLine('Net saved', t.netSaved, p.netSaved, true));
  }

  /** Horizontal bars, one per category, biggest first. */
  function renderBars(boxId, rows, cls, emptyText) {
    const box = $(boxId);
    box.textContent = '';
    if (!rows || !rows.length) {
      box.appendChild(make('p', 'muted', emptyText));
      return;
    }
    const max = rows[0].amount;
    rows.forEach(function (r) {
      const row = make('div', 'bar-row');
      const top = make('div', 'bar-top');
      top.appendChild(make('span', '', r.category + ' (' + r.count + ')'));
      top.appendChild(make('span', 'list-amt', taka(r.amount) + ' \u00B7 ' + r.share + '%'));
      const track = make('div', 'bar-track');
      const fill = make('div', 'bar-fill ' + cls);
      fill.style.width = (max > 0 ? Math.max(2, r.amount / max * 100) : 0) + '%';
      track.appendChild(fill);
      row.appendChild(top);
      row.appendChild(track);
      box.appendChild(row);
    });
  }

  /** Daily expense bars as an SVG chart; tapping a bar shows its day below. */
  function renderDaily(report) {
    const box = $('r-daily');
    const note = $('r-daily-note');
    box.textContent = '';
    note.textContent = '';
    if (!report) return;

    const days = report.daily;
    const max = days.reduce(function (m, d) { return Math.max(m, d.expense); }, 0);
    if (!(max > 0)) {
      box.appendChild(make('p', 'muted', 'No expenses this month.'));
      return;
    }
    const total = days.reduce(function (s, d) { return s + d.expense; }, 0);
    const elapsed = month === currentMonth() ? Number(todayLocal().slice(8, 10)) : days.length;
    const defaultNote = 'Total ' + taka(total) + ' \u00B7 average ' + taka(total / elapsed) + ' per day';
    note.textContent = defaultNote;

    const W = 600;
    const H = 170;
    const padB = 18;
    const padT = 16;
    const slot = W / days.length;
    const bw = slot * 0.66;
    const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, 'class': 'chart', role: 'img', 'aria-label': 'Daily expenses' });
    svg.appendChild(svgEl('line', { x1: 0, x2: W, y1: H - padB, y2: H - padB }));
    const maxLabel = svgEl('text', { x: 2, y: 10 });
    maxLabel.textContent = 'max ' + Ui.money(max);
    svg.appendChild(maxLabel);

    days.forEach(function (d, i) {
      const day = Number(d.date.slice(8, 10));
      if (day === 1 || day % 5 === 0) {
        const lbl = svgEl('text', { x: i * slot + slot / 2, y: H - 4, 'text-anchor': 'middle' });
        lbl.textContent = String(day);
        svg.appendChild(lbl);
      }
      if (!(d.expense > 0)) return;
      const h = (H - padB - padT) * d.expense / max;
      const bar = svgEl('rect', {
        x: i * slot + (slot - bw) / 2, y: H - padB - h, width: bw, height: h, rx: 2, 'class': 'bar'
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

  /** The biggest expenses of the month. */
  function renderTop(report) {
    const box = $('r-top');
    box.textContent = '';
    if (!report) return;
    if (!report.topExpenses.length) {
      box.appendChild(make('p', 'muted', 'No expenses this month.'));
      return;
    }
    report.topExpenses.forEach(function (e) {
      const row = make('div', 'list-row');
      const main = make('div', 'list-main');
      main.appendChild(make('div', 'list-title', e.category));
      main.appendChild(make('div', 'list-sub', e.date + (e.details ? ' \u00B7 ' + e.details : '')));
      row.appendChild(main);
      row.appendChild(make('div', 'list-amt', taka(e.amountBdt)));
      box.appendChild(row);
    });
  }

  /** Balance per account plus inflows and expenses. */
  function renderSavings(report, balances) {
    const box = $('r-savings');
    box.textContent = '';
    if (!report) return;
    if (!balances) {
      box.appendChild(make('p', 'muted', 'Could not load account balances.'));
      return;
    }
    const move = {};
    (report.savingsMovement || []).forEach(function (m) { move[m.institution] = m; });
    const rows = (balances.institutions || []).filter(function (b) {
      return b.active !== false || Math.abs(b.balance) > 0.005;
    });
    if (!rows.length) {
      box.appendChild(make('p', 'muted', 'No accounts recorded yet.'));
      return;
    }
    rows.forEach(function (b) {
      const m = move[b.institution];
      const row = make('div', 'list-row' + (b.active === false ? ' is-off' : ''));
      const main = make('div', 'list-main');
      const title = make('div', 'list-title', b.institution);
      if (b.active === false) title.appendChild(make('span', 'chip-off', 'Inactive'));
      main.appendChild(title);
      const subText = typeof b.addMoney === 'number'
        ? (b.type ? b.type + ' \u00B7 ' : '') + 'Added ' + taka(b.addMoney) + ' \u00B7 Income ' + taka(b.income) + ' \u00B7 Expense ' + taka(b.expense)
        : (m ? 'This month: deposited ' + taka(m.deposits) + ', withdrawn ' + taka(m.withdrawals) : 'No movement this month');
      main.appendChild(make('div', 'list-sub', subText));
      const trIn = Number(b.transferIn) || 0;
      const trOut = Number(b.transferOut) || 0;
      if (trIn > 0 || trOut > 0) {
        main.appendChild(make('div', 'list-sub', 'Transfers: +' + taka(trIn) + ' / -' + taka(trOut)));
      }
      const lnIn = Number(b.loanIn) || 0;
      const lnOut = Number(b.loanOut) || 0;
      if (lnIn > 0 || lnOut > 0) {
        main.appendChild(make('div', 'list-sub', 'Loans: +' + taka(lnIn) + ' / -' + taka(lnOut)));
      }
      row.appendChild(main);
      row.appendChild(make('div', 'list-amt' + (b.isNegative ? ' neg' : ''), taka(b.balance)));
      box.appendChild(row);
    });
    const total = make('div', 'total-line');
    total.appendChild(make('span', '', 'Total as of ' + balances.asOf));
    total.appendChild(make('span', balances.totalBalance < 0 ? 'neg' : '', taka(balances.totalBalance)));
    box.appendChild(total);

    if (typeof balances.netWorth === 'number') {
      const nw = make('div', 'total-line r-networth-line');
      const left = make('div', '');
      left.appendChild(make('div', '', 'Net worth'));
      left.appendChild(make('div', 'muted small',
        'Money ' + taka(balances.totalBalance || 0) +
        ' + Owed to you ' + taka(balances.owedToYou || 0) +
        ' - You owe ' + taka(balances.youOwe || 0)));
      nw.appendChild(left);
      nw.appendChild(make('span', balances.netWorth < 0 ? 'neg' : 'pos', taka(balances.netWorth)));
      box.appendChild(nw);
    }
  }

  /** Snapshot text and button. */
  function renderSnapshot(report) {
    const text = $('r-snap-text');
    const btn = $('r-snap-btn');
    if (!report) {
      text.textContent = '';
      btn.disabled = true;
      return;
    }
    const s = report.snapshot;
    if (!s) {
      text.textContent = 'No snapshot saved for this month yet. A snapshot keeps this month\u2019s totals in your Sheet.';
      btn.textContent = 'Save snapshot';
    } else {
      text.textContent = 'Saved ' + s.savedAt + ': income ' + taka(s.totalIncome) + ', expense ' +
        taka(s.totalExpense) + ', net ' + taka(s.netSaved) + '. ' +
        (s.matchesLive ? '\u2713 Matches the live numbers.' : '\u26A0 Entries changed since then. Update it to match.');
      btn.textContent = 'Update snapshot';
    }
    btn.disabled = month > currentMonth();
  }

  /** Draws every part of the screen (null clears it). */
  function renderAll(report, balances) {
    renderTiles(report);
    renderCompare(report);
    renderBars('r-exp-cats', report && report.expenseByCategory, 'exp', 'No expenses this month.');
    renderBars('r-inc-cats', report && report.incomeByCategory, 'inc', 'No income this month.');
    renderDaily(report);
    renderTop(report);
    renderSavings(report, balances);
    renderSnapshot(report);
    if (typeof BudgetReport !== 'undefined' && report) BudgetReport.render(month);
    if (window.NotificationsManager && NotificationsManager.checkSnapshotStatus) {
      NotificationsManager.checkSnapshotStatus(month, report);
    }
  }

  function invalidateCache() {
    if (window.AppStore) AppStore.invalidate(['reports', 'balances']);
  }

  function beginReportsLoad(cached, retry) {
    if (activeReportsLoad) activeReportsLoad.clear();
    activeReportsLoad = Ui.loadState(
      [$('r-income'), $('r-expense'), $('r-net'), $('r-count'), $('r-exp-cats'), $('r-inc-cats')],
      {
        cached: cached,
        skeleton: ['inline', 'inline', 'inline', 'inline', 'list', 'list'],
        statusTarget: $('r-status'),
        retry: retry
      }
    );
    return activeReportsLoad;
  }

  /** Loads the report and balances for the current month. */
  async function load(force) {
    const my = ++seq;
    const statusEl = $('r-status');
    if (statusEl) statusEl.textContent = '';
    const hasStore = typeof AppStore !== 'undefined';
    const retry = function () { load(true); };
    const cachedBeforeBoot = hasStore && !force && AppStore.has('report', month);
    let loading = beginReportsLoad(cachedBeforeBoot, retry);
    let report = null;
    let balances = null;

    const applyResults = function (rep, bal) {
      if (my !== seq) return;
      report = rep;
      balances = bal;
      setMonthLoading(false);
      if (!navigator.onLine && loading.isCached()) {
        renderAll(rep, bal);
        loading.offline();
      } else {
        loading.clear();
        renderAll(rep, bal);
      }
      if (activeReportsLoad === loading) activeReportsLoad = null;
    };

    if (!cachedBeforeBoot) setMonthLoading(true);

    try {
      if (hasStore) await AppStore.waitBootstrap();
      if (my !== seq) {
        if (activeReportsLoad === loading) loading.clear();
        return;
      }

      const asOf = asOfFor(month);
      const cachedNow = hasStore && !force && AppStore.has('report', month);
      if (!cachedBeforeBoot && cachedNow) {
        loading.clear();
        loading = beginReportsLoad(true, retry);
        setMonthLoading(false);
      }

      const out = await Promise.all([
        hasStore
          ? AppStore.getReport(month, {
              force: !!force,
              onUpdate: function (freshRep) {
                if (my !== seq) return;
                report = freshRep;
                applyResults(report, balances);
              }
            })
          : Api.call('getReport', { month: month }),
        (hasStore
          ? AppStore.getBalances(asOf, {
              force: !!force,
              onUpdate: function (freshBal) {
                if (my !== seq) return;
                balances = freshBal;
                renderAll(report, balances);
              }
            })
          : Api.call('getBalances', { asOf: asOf })
        ).catch(function () { return null; })
      ]);
      if (my !== seq) return;
      applyResults(out[0], out[1]);
    } catch (e) {
      if (my !== seq) return;
      setMonthLoading(false);
      if (!navigator.onLine) {
        if (!loading.isCached()) renderAll(null, null);
        loading.offline();
        if (!loading.isCached()) renderTiles(null);
      } else if (!loading.isCached()) {
        renderAll(null, null);
        loading.fail();
        renderTiles(null);
      }
      if (activeReportsLoad === loading) activeReportsLoad = null;
    }
  }

  /** Saves (or updates) the snapshot of the shown month. */
  async function saveSnapshot() {
    const btn = $('r-snap-btn');
    btn.disabled = true;
    try {
      const res = await Api.call('saveReportSnapshot', { month: month });
      invalidateCache();
      Ui.toast(res.replaced ? 'Snapshot updated' : 'Snapshot saved');
    } catch (e) {
      Ui.toast(e.message);
    }
    load(true);
  }

  /** Wires the snapshot control once (shared month bar is wired in app.js). */
  function wire() {
    if (wired) return;
    wired = true;
    $('r-snap-btn').addEventListener('click', saveSnapshot);
  }

  /** Called when the Ledger > Reports tab is opened. */
  function show() {
    wire();
    if (window.AppShell && AppShell.getLedgerMonth) setMonth(AppShell.getLedgerMonth());
    load();
  }

  /** Forgets everything on the screen (used when locking). */
  function clear() {
    invalidateCache();
    seq++;
    if (activeReportsLoad) { activeReportsLoad.clear(); activeReportsLoad = null; }
    month = currentMonth();
    $('r-status').textContent = '';
    renderAll(null, null);
  }

  const api = {
    show: show,
    clear: clear,
    refresh: load,
    invalidateCache: invalidateCache,
    setMonth: setMonth,
    getMonth: function () { return month; }
  };
  if (typeof window !== 'undefined') window.ReportsView = api;
  return api;
})();