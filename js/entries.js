/**
 * The Entries screen: month navigation, month totals, filters and the
 * list of entry cards with Edit, Delete (with Undo) and Restore.
 * Text from the Sheet is always put in with textContent, never as HTML.
 */
const Entries = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const PAGE_LIMIT = 500;
  const NO_CAT_TYPES = ['Add Money', 'Deposit', 'Withdrawal', 'Transfer Out', 'Transfer In'];
  const LEGACY_TYPES = ['Deposit', 'Withdrawal'];
  const BATCH_ENTRY_RE = /^m([A-Za-z0-9]{8,40})-(\d{2})$/;

  function isTransferLeg(e) {
    return !!(e && (e.type === 'Transfer Out' || e.type === 'Transfer In'));
  }

  function isTransferFee(e) {
    return !!(e && e.type === 'Expense' && /^t[A-Za-z0-9]{8,40}-03$/.test(e.entryId || ''));
  }

  function clearMsg() {
    const msg = $('entries-msg');
    if (msg) msg.textContent = '';
  }

  let month = currentMonth();
  let seq = 0;            // ignores answers of older requests
  let activeEntriesLoad = null;
  let searchTimer = null;
  let filledFor = null;   // the lists object the filter dropdowns were built from
  let wired = false;

  /** Updates month state from shared Ledger bar. */
  function setMonth(m) {
    if (m && /^\d{4}-\d{2}$/.test(m)) month = m;
  }

  /** Toggles shared Ledger month bar busy state while this tab fetches uncached data. */
  function setMonthLoading(on) {
    if (window.AppShell && AppShell.setLedgerMonthLoading && AppShell.getLedgerTab && AppShell.getLedgerTab() === 'entries') {
      AppShell.setLedgerMonthLoading(on);
    }
  }

  /** Current month on this device as yyyy-MM. */
  function currentMonth() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  /** Human label such as "November 2026". */
  function monthLabel(m) {
    return new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1)
      .toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  /** Formats yyyy-MM-dd (Asia/Dhaka server date) as e.g. "Thu, 17 Dec 2026". */
  function formatDayLabel(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd || 'Unknown date';
    const d = new Date(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }

  /** Small accessible SVG icon builder (zero HTML string injection). */
  function actionIcon(kind) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'lgr-ico');
    svg.setAttribute('aria-hidden', 'true');
    const paths = {
      edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z'],
      copy: ['M9 9h10v11H9z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
      del: ['M3 6h18', 'M8 6V4h8v2', 'M6 6l1 14h10l1-14'],
      restore: ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5']
    }[kind] || [];
    paths.forEach(function (dAttr) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', dAttr);
      svg.appendChild(p);
    });
    return svg;
  }

  /** Builds a compact accessible row action button with inline icon and short label. */
  function makeActionBtn(kind, label, cls, onClick) {
    const btn = make('button', 'btn small lgr-act-btn' + (cls ? ' ' + cls : ''));
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.appendChild(actionIcon(kind));
    btn.appendChild(make('span', 'lgr-act-lbl', label));
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      onClick(btn);
    });
    return btn;
  }

  /** Appends Copy / Edit / Delete or Restore buttons according to Q2/Q4/Q8 rules. */
  function fillRowActions(container, e) {
    const transferLeg = isTransferLeg(e);
    const transferFee = isTransferFee(e);
    const isLegacy = LEGACY_TYPES.indexOf(e.type) !== -1;
    if (e.isDeleted) {
      container.appendChild(makeActionBtn('restore', 'Restore', '', function () { restoreEntry(e); }));
      return;
    }
    if (!transferLeg && !transferFee) {
      container.appendChild(makeActionBtn('edit', 'Edit', '', function () { EntryForm.startEdit(e); }));
    }
    if (!isLegacy && !transferFee) {
      container.appendChild(makeActionBtn('copy', 'Copy', '', function () { EntryForm.startCopy(e); }));
    }
    container.appendChild(makeActionBtn('del', 'Delete', 'danger-text', function (btn) { removeEntry(e, btn); }));
  }

  /** Builds one compact single entry row (responsive icons >= 760px, tap-expand < 760px). */
  function card(e) {
    const isNoCat = NO_CAT_TYPES.indexOf(e.type) !== -1;
    const transferLeg = isTransferLeg(e);
    const transferFee = isTransferFee(e);
    const plus = e.type === 'Income' || e.type === 'Deposit' || e.type === 'Add Money' || e.type === 'Transfer In';

    const el = make('article', 'entry lgr-row' + (e.isDeleted ? ' is-deleted' : ''));
    el.dataset.type = e.type;
    el.dataset.entryId = e.entryId || '';

    const main = make('div', 'entry-main');
    main.addEventListener('click', function () {
      el.classList.toggle('is-open');
      el.classList.toggle('open');
    });

    const top = make('div', 'entry-top');
    top.appendChild(make('span', 'chip', e.type));
    if (transferFee) top.appendChild(make('span', 'chip chip-fee', 'Transfer fee'));
    if (e.institution && !isNoCat) top.appendChild(make('span', 'lgr-acc-badge', e.institution));
    if (e.isDeleted) top.appendChild(make('span', 'lgr-del-tag', 'deleted'));
    main.appendChild(top);

    main.appendChild(make('div', 'entry-title', (isNoCat ? e.institution : e.category) || '-'));
    if (transferLeg) {
      const cp = e.counterpart ? String(e.counterpart).trim() : '';
      const subText = cp
        ? (e.type === 'Transfer Out' ? 'To ' + cp : 'From ' + cp)
        : (e.type === 'Transfer Out' ? 'Transfer out' : 'Transfer in');
      main.appendChild(make('div', 'entry-sub', subText));
    }
    if (e.details) main.appendChild(make('p', 'entry-details', e.details));

    const side = make('div', 'lgr-row-side');
    const amt = make('div', 'entry-amt');
    amt.appendChild(make('div', 'amt', (plus ? '+ ' : '\u2212 ') + '\u09F3 ' + Ui.money(e.amountBdt)));
    if (e.currency !== 'BDT') {
      amt.appendChild(make('div', 'amt-sub', e.currency + ' ' + Ui.money(e.amount) + ' \u00D7 ' + e.rate));
    }
    side.appendChild(amt);

    const actions = make('div', 'entry-actions lgr-row-actions');
    fillRowActions(actions, e);

    const headWrap = make('div', 'lgr-row-head');
    headWrap.appendChild(main);
    side.appendChild(actions);
    headWrap.appendChild(side);
    el.appendChild(headWrap);
    return el;
  }

  /** Builds one individual child row inside an expanded multi-line batch. */
  function batchChildRow(line) {
    const isNoCat = NO_CAT_TYPES.indexOf(line.type) !== -1;
    const plus = line.type === 'Income' || line.type === 'Add Money';
    const row = make('div', 'lgr-batch-line' + (line.isDeleted ? ' is-deleted' : ''));
    row.dataset.entryId = line.entryId || '';

    const info = make('div', 'lgr-batch-line-main');
    const lineTitle = make('div', 'lgr-batch-line-title', (isNoCat ? (line.details || line.institution || line.type) : line.category) || '-');
    if (line.isDeleted) lineTitle.appendChild(make('span', 'lgr-del-tag', ' deleted'));
    info.appendChild(lineTitle);
    if (!isNoCat && line.details) {
      info.appendChild(make('div', 'lgr-batch-line-det', line.details));
    }
    row.appendChild(info);

    const right = make('div', 'lgr-batch-line-side');
    const amt = make('div', 'lgr-batch-line-amt' + (plus ? ' pos' : ''), (plus ? '+ ' : '\u2212 ') + '\u09F3 ' + Ui.money(line.amountBdt));
    right.appendChild(amt);

    const actions = make('div', 'lgr-row-actions lgr-child-actions');
    fillRowActions(actions, line);
    right.appendChild(actions);
    row.appendChild(right);
    return row;
  }

  /** Builds a collapsed multi-line batch row that expands to reveal individual child lines. */
  function batchCard(group) {
    const first = group.lines[0];
    const allDeleted = group.lines.every(function (l) { return !!l.isDeleted; });
    const liveLines = allDeleted ? group.lines : group.lines.filter(function (l) { return !l.isDeleted; });
    const plus = first.type === 'Income' || first.type === 'Add Money';
    const isNoCat = NO_CAT_TYPES.indexOf(first.type) !== -1;

    const totalBdt = liveLines.reduce(function (sum, l) { return sum + (Number(l.amountBdt) || 0); }, 0);
    const totalOrig = liveLines.reduce(function (sum, l) { return sum + (Number(l.amount) || 0); }, 0);

    const el = make('article', 'entry lgr-row is-batch' + (allDeleted ? ' is-deleted' : ''));
    el.dataset.type = first.type;
    el.dataset.batchId = group.batchId;

    const main = make('div', 'entry-main');
    const expandBtn = make('button', 'btn small ghost lgr-expand-btn');
    expandBtn.type = 'button';
    expandBtn.setAttribute('aria-expanded', 'false');
    const updateExpandText = function (expanded) {
      expandBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      expandBtn.textContent = (expanded ? '\u25BE ' : '\u25B8 ') + (expanded ? 'Hide lines' : 'Expand');
    };
    updateExpandText(false);

    const childrenBox = make('div', 'lgr-batch-children');
    childrenBox.hidden = true;
    group.lines.forEach(function (l) { childrenBox.appendChild(batchChildRow(l)); });

    const toggleExpand = function () {
      const next = !el.classList.contains('is-expanded');
      el.classList.toggle('is-expanded', next);
      el.classList.toggle('is-open', next);
      el.classList.toggle('open', next);
      childrenBox.hidden = !next;
      updateExpandText(next);
    };
    main.addEventListener('click', toggleExpand);
    expandBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      toggleExpand();
    });

    const top = make('div', 'entry-top');
    top.appendChild(make('span', 'chip', first.type));
    top.appendChild(make('span', 'chip lgr-lines-chip', group.lines.length + ' lines'));
    top.appendChild(make('span', 'lgr-batch-chev', '\u25BE'));
    if (first.institution) top.appendChild(make('span', 'lgr-acc-badge', first.institution));
    if (allDeleted) top.appendChild(make('span', 'lgr-del-tag', 'deleted'));
    main.appendChild(top);

    if (isNoCat) {
      main.appendChild(make('div', 'entry-title', first.institution || first.type));
      const detSnippets = [];
      group.lines.forEach(function (l) {
        if (l.details && detSnippets.length < 2 && detSnippets.indexOf(l.details) === -1) detSnippets.push(l.details);
      });
      if (detSnippets.length) main.appendChild(make('div', 'entry-sub', detSnippets.join(', ')));
    } else {
      const cats = [];
      group.lines.forEach(function (l) {
        if (l.category && cats.indexOf(l.category) === -1) cats.push(l.category);
      });
      const preview = cats.slice(0, 3).join(', ') + (cats.length > 3 ? ' +' + (cats.length - 3) : '');
      main.appendChild(make('div', 'entry-title', preview || first.type));
    }

    const side = make('div', 'lgr-row-side');
    const amt = make('div', 'entry-amt');
    amt.appendChild(make('div', 'amt', (plus ? '+ ' : '\u2212 ') + '\u09F3 ' + Ui.money(totalBdt)));
    if (first.currency && first.currency !== 'BDT') {
      amt.appendChild(make('div', 'amt-sub', first.currency + ' ' + Ui.money(totalOrig) + ' \u00D7 ' + first.rate));
    }
    side.appendChild(amt);

    const actions = make('div', 'entry-actions lgr-row-actions');
    actions.appendChild(expandBtn);
    if (!allDeleted && LEGACY_TYPES.indexOf(first.type) === -1) {
      actions.appendChild(makeActionBtn('copy', 'Copy', '', function () {
        EntryForm.startCopy({
          type: first.type,
          institution: first.institution,
          currency: first.currency || 'BDT',
          rate: first.rate || 1,
          lines: liveLines.map(function (l) {
            return { category: l.category || '', amount: l.amount, details: l.details || '' };
          })
        });
      }));
    }

    const headWrap = make('div', 'lgr-row-head');
    headWrap.appendChild(main);
    side.appendChild(actions);
    headWrap.appendChild(side);
    el.appendChild(headWrap);
    el.appendChild(childrenBox);
    return el;
  }

  /**
   * Groups flat server entries by calendar day ('yyyy-MM-dd', Asia/Dhaka date)
   * and collapses multi-line batches (^m<requestId>-NN$) within each day cleanly.
   */
  function groupEntriesByDay(entries) {
    const days = [];
    const dayMap = Object.create(null);

    (entries || []).forEach(function (e) {
      const ymd = String((e && e.date) || '').slice(0, 10) || 'unknown';
      let day = dayMap[ymd];
      if (!day) {
        day = { date: ymd, nodes: [], batchMap: Object.create(null), income: 0, expense: 0, rowCount: 0 };
        dayMap[ymd] = day;
        days.push(day);
      }
      day.rowCount += 1;
      if (!e.isDeleted) {
        if (e.type === 'Income') day.income += Number(e.amountBdt) || 0;
        else if (e.type === 'Expense') day.expense += Number(e.amountBdt) || 0;
      }

      const m = BATCH_ENTRY_RE.exec((e && e.entryId) || '');
      if (m) {
        const batchId = m[1];
        const lineNum = Number(m[2]);
        let node = day.batchMap[batchId];
        if (!node) {
          node = { kind: 'batch', batchId: batchId, lines: [] };
          day.batchMap[batchId] = node;
          day.nodes.push(node);
        }
        node.lines.push({ lineNum: lineNum, entry: e });
      } else {
        day.nodes.push({ kind: 'single', entry: e });
      }
    });

    days.forEach(function (day) {
      day.nodes = day.nodes.map(function (node) {
        if (node.kind !== 'batch') return node;
        node.lines.sort(function (a, b) { return a.lineNum - b.lineNum; });
        const sortedEntries = node.lines.map(function (x) { return x.entry; });
        if (sortedEntries.length < 2) {
          return { kind: 'single', entry: sortedEntries[0] };
        }
        return { kind: 'batch', batchId: node.batchId, lines: sortedEntries };
      });
    });

    days.sort(function (a, b) {
      if (a.date === b.date) return 0;
      if (a.date === 'unknown') return 1;
      if (b.date === 'unknown') return -1;
      return a.date < b.date ? 1 : -1;
    });

    return days;
  }

  /** Creates a compact calendar-day section with date, count, daily totals, and rows. */
  function buildDaySection(day) {
    const sec = make('section', 'lgr-day-group');
    sec.dataset.date = day.date;

    const head = make('header', 'lgr-day-head');
    const left = make('div', 'lgr-day-left');
    left.appendChild(make('span', 'lgr-day-date', formatDayLabel(day.date)));
    const itemCount = day.nodes.length;
    left.appendChild(make('span', 'lgr-day-count', itemCount === 1 ? '1 entry' : itemCount + ' entries'));
    head.appendChild(left);

    const inc = Math.round(day.income * 100) / 100;
    const exp = Math.round(day.expense * 100) / 100;
    if (inc > 0 || exp > 0) {
      const totals = make('div', 'lgr-day-totals');
      if (inc > 0) totals.appendChild(make('span', 'lgr-day-inc', '+ \u09F3 ' + Ui.money(inc)));
      if (exp > 0) totals.appendChild(make('span', 'lgr-day-exp', '\u2212 \u09F3 ' + Ui.money(exp)));
      head.appendChild(totals);
    }
    sec.appendChild(head);

    const rows = make('div', 'lgr-day-rows');
    day.nodes.forEach(function (node) {
      rows.appendChild(node.kind === 'batch' ? batchCard(node) : card(node.entry));
    });
    sec.appendChild(rows);
    return sec;
  }

  /** Creates an element with a class and plain text. */
  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** Shifts a yyyy-MM month (used internally when needed). */

  /** Reads the filter controls. */
  function readFilters() {
    return {
      type: $('q-type').value,
      category: $('q-category').value,
      institution: $('q-institution').value,
      search: $('q-search').value.trim().slice(0, 100),
      includeDeleted: $('q-deleted').checked
    };
  }

  /** Replaces a filter dropdown's options, keeping the chosen value if possible. */
  function fillOptions(select, names) {
    const keep = select.value;
    select.innerHTML = '';
    const all = document.createElement('option');
    all.value = '';
    all.textContent = 'All';
    select.appendChild(all);
    names.forEach(function (n) {
      const opt = document.createElement('option');
      opt.value = n;
      opt.textContent = n;
      select.appendChild(opt);
    });
    select.value = keep;
  }

  /** Builds the category and institution filters from the loaded lists. */
  function fillFilterLists() {
    const lists = EntryForm.getLists();
    if (!lists || filledFor === lists) return;
    filledFor = lists;
    fillOptions($('q-category'), lists.categories.map(function (c) { return c.name; }));
    fillOptions($('q-institution'), lists.institutions.map(function (i) { return i.name; }));
  }

  /** Shows the month totals (or dashes when they are not available). */
  function renderTiles(report) {
    const inc = $('t-income');
    const exp = $('t-expense');
    const net = $('t-net');
    if (!report) {
      inc.textContent = exp.textContent = net.textContent = '-';
      net.className = 'tile-v';
      return;
    }
    const t = report.totals;
    inc.textContent = '\u09F3 ' + Ui.money(t.income);
    exp.textContent = '\u09F3 ' + Ui.money(t.expense);
    net.textContent = (t.netSaved < 0 ? '\u2212 ' : '') + '\u09F3 ' + Ui.money(Math.abs(t.netSaved));
    net.className = 'tile-v ' + (t.netSaved < 0 ? 'bad' : 'ok');
  }

  /** Draws the day-grouped entry list and the summary info line. */
  function renderList(res) {
    const list = $('entry-list');
    list.textContent = '';
    if (!res.entries.length) {
      list.appendChild(make('div', 'empty', 'No entries found for this month and filter.'));
      $('list-info').textContent = '';
      return;
    }
    const days = groupEntriesByDay(res.entries);
    days.forEach(function (day) { list.appendChild(buildDaySection(day)); });
    $('list-info').textContent = res.total + (res.total === 1 ? ' entry' : ' entries') +
      (res.total > res.entries.length ? ' (showing the first ' + res.entries.length + ', use filters to narrow down)' : '');
  }

  function invalidateCache() {
    if (window.AppStore) AppStore.invalidate(['entries', 'reports', 'balances', 'limits', 'budgets', 'reminders']);
  }

  function beginEntriesLoad(cached, retry) {
    if (activeEntriesLoad) activeEntriesLoad.clear();
    const listEl = $('entry-list');
    activeEntriesLoad = Ui.loadState([$('t-income'), $('t-expense'), $('t-net'), listEl], {
      cached: cached,
      skeleton: ['inline', 'inline', 'inline', 'list'],
      statusTarget: listEl,
      retry: retry
    });
    return activeEntriesLoad;
  }

  /** Loads the list and the month totals for the current month and filters. */
  async function load(force) {
    clearMsg();
    const my = ++seq;
    const f = readFilters();
    const query = { month: month, limit: PAGE_LIMIT };
    if (f.type) query.type = f.type;
    if (f.category) query.category = f.category;
    if (f.institution) query.institution = f.institution;
    if (f.search) query.search = f.search;
    if (f.includeDeleted) query.includeDeleted = true;

    const hasStore = typeof AppStore !== 'undefined';
    const retry = function () { load(true); };
    const cachedBeforeBoot = hasStore && !force && AppStore.has('entries', query) && AppStore.has('report', month);
    let loading = beginEntriesLoad(cachedBeforeBoot, retry);
    let curListRes = null;
    let curReport = null;

    const applyResults = function (lRes, rRes) {
      if (my !== seq) return;
      curListRes = lRes;
      if (rRes) curReport = rRes;
      setMonthLoading(false);
      if (!navigator.onLine && loading.isCached()) {
        if (curReport) renderTiles(curReport);
        renderList(lRes);
        loading.offline();
      } else {
        loading.clear();
        if (curReport) renderTiles(curReport);
        else if (!$('t-income').textContent) renderTiles(null);
        renderList(lRes);
      }
      if (activeEntriesLoad === loading) activeEntriesLoad = null;
    };

    if (!cachedBeforeBoot) {
      $('list-info').textContent = 'Fetching entries for ' + monthLabel(month) + '...';
      setMonthLoading(true);
    }

    try {
      if (hasStore) await AppStore.waitBootstrap();
      if (my !== seq) {
        if (activeEntriesLoad === loading) loading.clear();
        return;
      }

      const cachedNow = hasStore && !force && AppStore.has('entries', query) && AppStore.has('report', month);
      if (!cachedBeforeBoot && cachedNow) {
        loading.clear();
        loading = beginEntriesLoad(true, retry);
        setMonthLoading(false);
      }

      const results = await Promise.all([
        hasStore
          ? AppStore.getEntries(query, {
              force: !!force,
              onUpdate: function (freshList) {
                if (my !== seq) return;
                curListRes = freshList;
                if (!navigator.onLine && loading.isCached()) {
                  renderList(freshList);
                  loading.offline();
                } else {
                  renderList(freshList);
                }
              }
            })
          : Api.call('listEntries', query),
        hasStore
          ? AppStore.getReport(month, {
              force: !!force,
              onUpdate: function (freshRep) {
                if (my !== seq) return;
                curReport = freshRep;
                renderTiles(freshRep);
              }
            }).catch(function () { return null; })
          : Api.call('getReport', { month: month }).catch(function () { return null; })
      ]);
      if (my !== seq) return;
      applyResults(results[0], results[1]);
    } catch (e) {
      if (my !== seq) return;
      setMonthLoading(false);
      if (!loading.isCached()) $('list-info').textContent = '';
      if (!navigator.onLine) {
        loading.offline();
        if (!loading.isCached()) renderTiles(null);
      } else if (!loading.isCached()) {
        loading.fail();
        renderTiles(null);
      }
      if (activeEntriesLoad === loading) activeEntriesLoad = null;
    }
  }

  /** Soft-deletes an entry (or transfer group) and offers Undo. */
  async function removeEntry(e, btn) {
    clearMsg();
    btn.disabled = true;
    try {
      const res = await Api.call('deleteEntry', { entryId: e.entryId });
      invalidateCache();
      if (window.DashboardView && DashboardView.invalidateCache) DashboardView.invalidateCache();
      if (window.ReportsView && ReportsView.invalidateCache) ReportsView.invalidateCache();
      if (window.NotificationsManager && NotificationsManager.refreshPlans) NotificationsManager.refreshPlans(true);
      const isGroup = isTransferLeg(e) || isTransferFee(e) ||
        !!(res && Array.isArray(res.entryIds) && res.entryIds.length > 1);
      Ui.toast(isGroup ? 'Transfer deleted' : 'Entry deleted', {
        label: 'Undo',
        run: function () { restoreEntry(e); }
      });
      load(true);
    } catch (err) {
      btn.disabled = false;
      const msgEl = $('entries-msg');
      if (msgEl) msgEl.textContent = err.message;
      Ui.toast(err.message);
    }
  }

  /** Brings a deleted entry (or transfer group) back. */
  async function restoreEntry(e) {
    clearMsg();
    try {
      const res = await Api.call('deleteEntry', { entryId: e.entryId, restore: true });
      invalidateCache();
      if (window.DashboardView && DashboardView.invalidateCache) DashboardView.invalidateCache();
      if (window.ReportsView && ReportsView.invalidateCache) ReportsView.invalidateCache();
      if (window.NotificationsManager && NotificationsManager.refreshPlans) NotificationsManager.refreshPlans(true);
      const isGroup = isTransferLeg(e) || isTransferFee(e) ||
        !!(res && Array.isArray(res.entryIds) && res.entryIds.length > 1);
      Ui.toast(isGroup ? 'Transfer restored' : 'Restored');
    } catch (err) {
      const msgEl = $('entries-msg');
      if (msgEl) msgEl.textContent = err.message;
      Ui.toast(err.message);
    }
    load(true);
  }

  /** Wires the filter controls once (shared month bar is wired in app.js). */
  function wire() {
    if (wired) return;
    wired = true;
    ['q-type', 'q-category', 'q-institution', 'q-deleted'].forEach(function (id) {
      $(id).addEventListener('change', load);
    });
    $('q-search').addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(load, 350);
    });
  }

  /** Called when the Ledger > Entries tab is opened. */
  async function show() {
    wire();
    if (window.AppShell && AppShell.getLedgerMonth) setMonth(AppShell.getLedgerMonth());
    if (!EntryForm.getLists()) await EntryForm.load();
    fillFilterLists();
    load();
  }

  /** Forgets everything on the screen (used when locking). */
  function clear() {
    invalidateCache();
    seq++;
    if (activeEntriesLoad) { activeEntriesLoad.clear(); activeEntriesLoad = null; }
    month = currentMonth();
    filledFor = null;
    $('q-type').value = '';
    $('q-search').value = '';
    $('q-deleted').checked = false;
    fillOptions($('q-category'), []);
    fillOptions($('q-institution'), []);
    $('entry-list').textContent = '';
    $('list-info').textContent = '';
    clearMsg();
    renderTiles(null);
  }

  const api = {
    show: show,
    clear: clear,
    refresh: load,
    invalidateCache: invalidateCache,
    setMonth: setMonth,
    getMonth: function () { return month; }
  };
  if (typeof window !== 'undefined') window.Entries = api;
  return api;
})();