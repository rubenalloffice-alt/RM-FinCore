/**
 * "Budget vs actual" section of the Reports page (and of the PDF).
 * Shows the budget of the report month: limit, planned, actual, remaining, safe to spend,
 * every plan item with what was really paid, and the category limits of that month.
 * Read only: it never changes any data.
 */
const BudgetReport = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const STATE_LABEL = { planned: 'Planned', partial: 'Partly paid', done: 'Done', overdue: 'Overdue', skipped: 'Skipped' };
  let seq = 0;
  let wired = false;
  let currentMonth = '';
  let pick = '';          // budget chosen in the dropdown (kept while the month stays)

  /** Element with class and text. */
  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** Money text. */
  function taka(n) {
    return '৳ ' + Ui.money(n);
  }

  /** Draws the item table. */
  function itemTable(items) {
    const table = make('table', 'bd-rep-table');
    const head = document.createElement('thead');
    const hr = document.createElement('tr');
    ['Item', 'Due', 'Planned', 'Actual', 'Status'].forEach(function (t, i) {
      const th = make('th', i >= 2 && i <= 3 ? 'num' : '', t);
      hr.appendChild(th);
    });
    head.appendChild(hr);
    table.appendChild(head);
    const body = document.createElement('tbody');
    items.forEach(function (it) {
      const tr = document.createElement('tr');
      const name = make('td', 'bd-rep-name', it.title);
      name.appendChild(make('span', 'bd-rep-type', it.type));
      tr.appendChild(name);
      tr.appendChild(make('td', it.overdue ? 'neg' : '', it.dueDate ? BudgetView.dueText(it) : '–'));
      tr.appendChild(make('td', 'num', taka(it.plannedAmount)));
      tr.appendChild(make('td', 'num' + (it.actual > it.plannedAmount ? ' neg' : ''), it.actual > 0 ? taka(it.actual) : '–'));
      const st = make('td', '');
      st.appendChild(make('span', 'bd-chip bd-st-' + it.state, STATE_LABEL[it.state] || it.state));
      tr.appendChild(st);
      body.appendChild(tr);
    });
    table.appendChild(body);
    return table;
  }

  /** The category limits of the month (only categories with a limit). */
  function limitsBlock(res) {
    const rows = res ? res.categories.filter(function (r) { return r.limit > 0; }) : [];
    if (!rows.length) return null;
    const wrap = make('div', 'bd-rep-limits');
    wrap.appendChild(make('h4', '', 'Category limits this month'));
    rows.forEach(function (r) {
      const line = make('div', 'lim-row-dash');
      const top = make('div', 'lim-top');
      top.appendChild(make('span', 'lim-name', r.category));
      top.appendChild(make('span', 'lim-nums', taka(r.spent) + ' / ' + taka(r.limit) + ' (' + Math.round(r.pct) + '%)'));
      line.appendChild(top);
      const track = make('div', 'bar-track');
      const fill = make('div', 'bar-fill lim-' + r.level);
      fill.style.width = Math.min(100, r.pct) + '%';
      track.appendChild(fill);
      line.appendChild(track);
      wrap.appendChild(line);
    });
    return wrap;
  }

  /** Draws the whole section for one month. */
  async function render(month) {
    const card = $('r-budget-card');
    if (!card) return;
    if (!wired) {
      wired = true;
      $('r-budget-select').addEventListener('change', function () {
        pick = $('r-budget-select').value;
        render(currentMonth);
      });
    }
    if (month !== currentMonth) pick = '';
    currentMonth = month;
    const my = ++seq;
    const body = $('r-budget-body');
    const sel = $('r-budget-select');
    try {
      const hasStore = typeof AppStore !== 'undefined';
      const out = await Promise.all([
        hasStore ? AppStore.getBudgets() : Api.call('listBudgets'),
        (hasStore ? AppStore.getCategoryLimits(month) : Api.call('getCategoryLimits', { month: month })).catch(function () { return null; })
      ]);
      if (my !== seq) return;
      const list = out[0].budgets.filter(function (b) { return b.month === month; });
      body.textContent = '';
      sel.textContent = '';
      card.classList.toggle('r-budget-empty', list.length === 0 && !limitsBlock(out[1]));
      let det = null;
      if (list.length) {
        if (!list.some(function (b) { return b.budgetId === pick; })) pick = list[0].budgetId;
        list.forEach(function (b) {
          const opt = document.createElement('option');
          opt.value = b.budgetId;
          opt.textContent = b.name;
          sel.appendChild(opt);
        });
        sel.value = pick;
        sel.hidden = list.length < 2;
        det = hasStore ? await AppStore.getBudget(pick) : await Api.call('getBudget', { budgetId: pick });
        if (my !== seq) return;
        $('r-budget-title').textContent = 'Budget vs actual – ' + det.budget.name;
        const sum = make('div', 'bd-dash-sum');
        BudgetView.summaryInto(sum, det.budget, det.summary, true);
        body.appendChild(sum);
        if (det.items.length) body.appendChild(itemTable(det.items));
        else body.appendChild(make('p', 'muted small', 'This budget has no plan items.'));
      } else {
        sel.hidden = true;
        $('r-budget-title').textContent = 'Budget vs actual';
        body.appendChild(make('p', 'muted small', 'No budget for this month. Make one in the Budget tab to compare plan and real spending here.'));
      }
      const lim = limitsBlock(out[1]);
      if (lim) body.appendChild(lim);
    } catch (e) {
      if (my !== seq) return;
      body.textContent = '';
      body.appendChild(make('p', 'muted small', 'Budget could not be loaded.'));
    }
  }

  /** Empties the section (log out). */
  function clear() {
    seq++;
    pick = '';
    currentMonth = '';
    if ($('r-budget-body')) $('r-budget-body').textContent = '';
    if ($('r-budget-select')) $('r-budget-select').textContent = '';
  }

  return { render: render, clear: clear };
})();
