/**
 * Budget screen, dashboard Budget card and "reminder link" handling.
 *
 * A budget is a named plan (for example "December 2026" or "Eid") with an optional
 * total limit. Plan items inside it are only PLANS: they never change real entries.
 * A real entry is made when the owner taps "Record" (or a reminder link) and saves the
 * prefilled Add Entry form; that entry is then linked to the plan item (planId).
 *
 * All numbers (actual, remaining, state) are calculated by the server.
 */
const BudgetView = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const TYPES = ['Expense', 'Deposit', 'Income', 'Withdrawal'];
  const STATE_LABEL = { planned: 'Planned', partial: 'Partly paid', done: 'Done', overdue: 'Overdue', skipped: 'Skipped' };
  const PLAN_KEY = 'ft_plan_link';          // sessionStorage: plan id waiting for the login
  const LAST_BUDGET_KEY = 'ft_last_budget'; // localStorage: last open budget id on Budgets tab
  const PLAN_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'];

  let budgets = [];          // list from the server (with summaries)
  let currentId = '';        // budget open on the Budget screen
  let detail = null;         // { budget, items, summary } of the open budget
  let loadSeq = 0;
  let activeBudgetLoad = null;
  let wired = false;
  let dashPick = '';         // budget chosen in the dashboard dropdown
  let dashSeq = 0;
  let formDef = null;        // form currently shown in the dialog
  let formBusy = false;
  let subTab = 'budgets';    // 'budgets' | 'debts'
  let moneyCalcs = [];       // attached Calc widgets in active modal form

  // ---------------------------------------------------------------- helpers

  /** Creates an element with a class and text. */
  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  /** Random id with a one-letter prefix (letters and digits only). */
  function newId(prefix) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let hex = '';
    bytes.forEach(function (b) { hex += b.toString(16).padStart(2, '0'); });
    return prefix + hex;
  }

  /** Money text with the taka sign. */
  function taka(n) {
    return '৳ ' + Ui.money(n);
  }

  /** Today's date on this device as yyyy-mm-dd. */
  function todayLocal() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** "2026-12" -> "December 2026". */
  function monthName(m) {
    if (!m || m.length < 7) return '';
    return (MONTHS[Number(m.slice(5, 7)) - 1] || '') + ' ' + m.slice(0, 4);
  }

  /** Adds months to a yyyy-mm-dd date; a short month gets its last day (Jan 31 + 1 = Feb 28). */
  function addMonths(date, n) {
    const y = Number(date.slice(0, 4));
    const m = Number(date.slice(5, 7)) - 1 + n;
    const d = Number(date.slice(8, 10));
    const ny = y + Math.floor(m / 12);
    const nm = ((m % 12) + 12) % 12;
    const last = new Date(ny, nm + 1, 0).getDate();
    return ny + '-' + String(nm + 1).padStart(2, '0') + '-' + String(Math.min(d, last)).padStart(2, '0');
  }

  /** Reads a number from text (expressions and Bangla digits allowed); NaN when invalid. */
  function parseNum(text) {
    if (window.Calc) {
      const res = Calc.evalExpr(text);
      return res.ok ? res.value : NaN;
    }
    const s = String(text).replace(/[০-৯]/g, function (ch) { return String(ch.charCodeAt(0) - 0x09E6); })
      .replace(/[,\s]/g, '');
    if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return Number(s);
  }

  /** "10 Dec 2026 · 10:00" or "No date". */
  function dueText(item) {
    if (!item.dueDate) return 'No date';
    const d = new Date(Number(item.dueDate.slice(0, 4)), Number(item.dueDate.slice(5, 7)) - 1, Number(item.dueDate.slice(8, 10)));
    const t = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    return item.dueTime ? t + ' · ' + item.dueTime : t;
  }

  /** Name shown for a budget in dropdowns. */
  function budgetLabel(b) {
    return b.name + (b.month && b.name !== monthName(b.month) ? ' (' + monthName(b.month) + ')' : '');
  }

  /** Reads/saves the last open budget id cleanly (no crash if storage is blocked). */
  function readSavedBudgetId() {
    try { return localStorage.getItem(LAST_BUDGET_KEY) || ''; } catch (e) { return ''; }
  }

  function saveBudgetId(id) {
    try {
      if (id) localStorage.setItem(LAST_BUDGET_KEY, id);
      else localStorage.removeItem(LAST_BUDGET_KEY);
    } catch (e) { /* storage blocked */ }
  }

  /** Clears remembered open budget id (called only on Sign Out Everywhere on this device). */
  function clearLocalCache() {
    try { localStorage.removeItem(LAST_BUDGET_KEY); } catch (e) { /* storage blocked */ }
  }

  /** Picks the active budget: current -> last selected in localStorage -> current month -> first. */
  function pickBudgetId(list) {
    const live = (list || []).filter(function (b) { return !b.isDeleted; });
    if (!live.length) return '';
    if (currentId && live.some(function (b) { return b.budgetId === currentId; })) return currentId;
    const saved = readSavedBudgetId();
    if (saved && live.some(function (b) { return b.budgetId === saved; })) return saved;
    const thisMonth = todayLocal().slice(0, 7);
    const byMonth = live.filter(function (b) { return b.month === thisMonth; })[0];
    return byMonth ? byMonth.budgetId : live[0].budgetId;
  }

  /** Non-deleted budgets formatted as "Name (Month)" options. */
  function budgetOptions() {
    return budgets
      .filter(function (b) { return !b.isDeleted; })
      .map(function (b) { return { value: b.budgetId, label: budgetLabel(b) }; });
  }

  /** Tells other screens that money data changed. */
  function dropCaches() {
    if (window.AppStore) AppStore.invalidate(['budgets', 'reminders']);
    if (window.NotificationsManager && NotificationsManager.refreshPlans) NotificationsManager.refreshPlans(true);
    if (window.DashboardView && DashboardView.invalidateCache) DashboardView.invalidateCache();
  }

  /** Shows a failed call as a toast. */
  function fail(e) {
    Ui.toast(e && e.message ? e.message : 'Something went wrong.', null, 'error');
  }

  /** A progress bar. cls is the colour class. */
  function bar(pct, cls) {
    const track = make('div', 'bar-track');
    const fill = make('div', 'bar-fill ' + (cls || ''));
    fill.style.width = Math.min(100, Math.max(0, pct)) + '%';
    track.appendChild(fill);
    return track;
  }

  /** The state chip of an item. */
  function stateChip(item) {
    return make('span', 'bd-chip bd-st-' + item.state, STATE_LABEL[item.state] || item.state);
  }

  // ---------------------------------------------------------------- dialog form

  /**
   * Opens the dialog with a form.
   * @param {{title:string, submit:string, fields:function(Object):Object[], values:Object,
   *   run:function(Object):Promise, note?:string}} def
   *   fields(values) returns [{key,label,type,options,hint,rerender,show}], type is
   *   text|textarea|money|number|date|time|month|select|checkbox.
   */
  function openForm(def) {
    formDef = def;
    renderForm(def.values || {});
    const dlg = $('bd-dialog');
    if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
  }

  /** Closes the dialog. */
  function closeForm() {
    const dlg = $('bd-dialog');
    if (typeof dlg.close === 'function') { if (dlg.open) dlg.close(); } else dlg.removeAttribute('open');
    formDef = null;
  }

  /** Reads the current values out of the dialog form. */
  function readForm() {
    const out = {};
    $('bd-form').querySelectorAll('[data-key]').forEach(function (el) {
      out[el.dataset.key] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return out;
  }

  /** Draws the form fields for the given values. */
  function renderForm(values) {
    const form = $('bd-form');
    form.textContent = '';
    moneyCalcs = [];
    form.appendChild(make('h3', 'bd-form-title', formDef.title));
    if (formDef.note) form.appendChild(make('p', 'muted small', formDef.note));

    formDef.fields(values).forEach(function (f) {
      const wrap = make('div', 'field' + (f.type === 'checkbox' ? ' bd-check' : ''));
      const id = 'bdf-' + f.key;
      let input;
      if (f.type === 'select') {
        input = document.createElement('select');
        f.options.forEach(function (o) {
          const opt = document.createElement('option');
          opt.value = o.value;
          opt.textContent = o.label;
          input.appendChild(opt);
        });
      } else if (f.type === 'textarea') {
        input = document.createElement('textarea');
        input.rows = 3;
        input.maxLength = 1000;
      } else if (f.type === 'checkbox') {
        input = document.createElement('input');
        input.type = 'checkbox';
      } else {
        input = document.createElement('input');
        input.type = f.type === 'money' || f.type === 'number' ? 'text' : f.type;
        if (f.type === 'money') input.setAttribute('inputmode', 'decimal');
        if (f.type === 'number') input.setAttribute('inputmode', 'numeric');
        if (f.placeholder) input.placeholder = f.placeholder;
      }
      input.id = id;
      input.dataset.key = f.key;
      const v = values[f.key];
      if (f.type === 'checkbox') input.checked = v === true;
      else input.value = v === undefined || v === null ? '' : String(v);
      if (f.rerender) {
        input.addEventListener('change', function () { renderForm(readForm()); });
      }

      const label = make('label', '', f.label);
      label.htmlFor = id;
      if (f.type === 'checkbox') { wrap.appendChild(input); wrap.appendChild(label); } else { wrap.appendChild(label); wrap.appendChild(input); }
      if (f.hint) wrap.appendChild(make('p', 'muted small', f.hint));
      const err = make('p', 'ferr');
      err.dataset.for = f.key;
      wrap.appendChild(err);
      form.appendChild(wrap);

      if (f.type === 'money' && window.Calc) {
        moneyCalcs.push(Calc.attach(input, {
          errorEl: err,
          allowEmpty: !!f.allowEmpty,
          allowZero: !!f.allowZero,
          positiveMsg: 'Enter an amount greater than zero.'
        }));
      }
    });

    form.appendChild(make('p', 'msg bd-msg'));
    const row = make('div', 'bd-form-actions');
    const cancel = make('button', 'btn ghost', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', closeForm);
    const ok = make('button', 'btn primary', formDef.submit);
    ok.type = 'submit';
    ok.id = 'bd-form-ok';
    row.appendChild(cancel);
    row.appendChild(ok);
    form.appendChild(row);
  }

  /** Shows a server/client error under the right field. */
  function showFormError(e) {
    const form = $('bd-form');
    form.querySelectorAll('.ferr').forEach(function (p) { p.textContent = ''; });
    const field = e && e.details && e.details.field;
    const target = field ? form.querySelector('.ferr[data-for="' + field + '"]') : null;
    if (target) target.textContent = e.message;
    else form.querySelector('.bd-msg').textContent = e && e.message ? e.message : 'Something went wrong.';
  }

  /** Dialog submit: run the form's action. */
  async function onFormSubmit(ev) {
    ev.preventDefault();
    if (!formDef || formBusy) return;
    if (!navigator.onLine) { showFormError({ message: 'This needs internet.' }); return; }
    for (let i = 0; i < moneyCalcs.length; i++) {
      if (!moneyCalcs[i].resolve().ok) return;
    }
    const btn = $('bd-form-ok');
    formBusy = true;
    btn.disabled = true;
    try {
      await formDef.run(readForm());
      closeForm();
    } catch (e) {
      showFormError(e);
    } finally {
      formBusy = false;
      if (btn) btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------- form definitions

  /** Category and institution choices for an item type. */
  function choicesFor(type) {
    const lists = window.EntryForm && EntryForm.getLists ? EntryForm.getLists() : null;
    const cats = lists ? lists.categories.filter(function (c) { return c.type === type; })
      .map(function (c) { return { value: c.name, label: c.name }; }) : [];
    const insts = lists ? lists.institutions.map(function (i) { return { value: i.name, label: i.name }; }) : [];
    return { cats: cats, insts: insts };
  }

  /** Fields shared by "plan item" and "repeating plan". */
  function itemFields(values, repeating) {
    const type = values.type || 'Expense';
    const isMoney = type === 'Income' || type === 'Expense';
    const c = choicesFor(type);
    const f = [];
    if (!repeating) {
      f.push({ key: 'budgetId', label: 'Budget', type: 'select', options: budgetOptions() });
    }
    f.push(
      { key: 'title', label: 'Name (for example "Rent", "Doctor visit")', type: 'text' },
      { key: 'type', label: 'Type', type: 'select', rerender: true, options: TYPES.map(function (t) {
        return { value: t, label: t === 'Deposit' ? 'Deposit / savings' : (t === 'Expense' ? 'Expense (purchase, loan, medical...)' : t) };
      }) }
    );
    if (isMoney) {
      f.push({ key: 'category', label: 'Category', type: 'select',
        options: [{ value: '', label: 'Choose a category' }].concat(c.cats) });
      f.push({ key: 'institution', label: 'Account (optional)', type: 'select',
        options: [{ value: '', label: 'None' }].concat(c.insts) });
    } else {
      f.push({ key: 'institution', label: 'Account', type: 'select',
        options: [{ value: '', label: 'Choose an account' }].concat(c.insts) });
    }
    f.push({ key: 'plannedAmount', label: 'Planned amount (BDT)', type: 'money', placeholder: '0.00' });
    if (repeating) {
      f.push({ key: 'startDate', label: 'First due date', type: 'date' });
      f.push({ key: 'months', label: 'Number of months', type: 'number', hint: 'One item is made for each month (1 to 60).' });
    } else {
      f.push({ key: 'dueDate', label: 'Due date (optional)', type: 'date' });
    }
    f.push({ key: 'dueTime', label: 'Time (optional)', type: 'time' });
    f.push({ key: 'notify', label: 'Remind me on Telegram and in the app', type: 'checkbox' });
    f.push({ key: 'notes', label: 'Notes (optional)', type: 'textarea' });
    return f;
  }

  /** Turns the form values into the request fields shared by item calls. */
  function itemPayload(v) {
    const amount = parseNum(v.plannedAmount);
    if (!(amount > 0)) { const e = new Error('Enter an amount greater than zero.'); e.details = { field: 'plannedAmount' }; throw e; }
    return {
      title: v.title, type: v.type, category: v.category || '', institution: v.institution || '',
      plannedAmount: amount, dueTime: v.dueTime || '', notify: v.notify === true, notes: v.notes || ''
    };
  }

  /** Dialog: create or edit a budget. */
  function budgetForm(existing) {
    openForm({
      title: existing ? 'Edit budget' : 'New budget',
      submit: existing ? 'Save changes' : 'Create budget',
      values: existing
        ? { name: existing.name, month: existing.month, totalLimit: existing.totalLimit > 0 ? existing.totalLimit : '' }
        : { name: '', month: todayLocal().slice(0, 7), totalLimit: '' },
      fields: function () {
        return [
          { key: 'name', label: 'Budget name (for example "December 2026" or "Eid")', type: 'text' },
          { key: 'month', label: 'Month (optional)', type: 'month' },
          { key: 'totalLimit', label: 'Total limit in BDT (optional)', type: 'money', placeholder: 'No limit',
            allowEmpty: true, allowZero: true,
            hint: 'Remaining = limit − what you really spent or saved.' }
        ];
      },
      run: async function (v) {
        let limit = 0;
        if (String(v.totalLimit).trim() !== '') {
          limit = parseNum(v.totalLimit);
          if (isNaN(limit)) { const e = new Error('Enter a number, or leave it empty.'); e.details = { field: 'totalLimit' }; throw e; }
        }
        const body = { name: v.name, month: v.month || '', totalLimit: limit };
        if (existing) {
          await Api.call('updateBudget', Object.assign({ budgetId: existing.budgetId }, body));
        } else {
          const id = newId('b');
          const res = await Api.call('addBudget', Object.assign({ budgetId: id }, body));
          currentId = res.budget.budgetId;
          saveBudgetId(currentId);
        }
        dropCaches();
        await reload();
        Ui.toast(existing ? 'Budget updated' : 'Budget created');
      }
    });
  }

  /** Dialog: copy the open budget's plan items into another month. */
  function copyForm() {
    if (!detail) return;
    const src = detail.budget;
    const baseMonth = src.month || todayLocal().slice(0, 7);
    const nextMonth = addMonths(baseMonth + '-01', 1).slice(0, 7);
    const existingForMonth = function (m) {
      if (!m) return [];
      return budgets.filter(function (b) { return !b.isDeleted && b.month === m; });
    };
    openForm({
      title: 'Copy "' + src.name + '" to another month',
      submit: 'Copy plan items',
      note: 'Plan items are copied with their dates moved to the new month and start fresh (nothing paid). Repeating loan plans are not copied: they already have their own item in every month. If the target month already has budgets, choose an existing budget or create a new one.',
      values: { month: nextMonth, targetBudgetId: '', name: '', copyLimit: src.totalLimit > 0 },
      fields: function (v) {
        const pickedMonth = v.month || nextMonth;
        const labelMonth = monthName(pickedMonth);
        const existing = existingForMonth(v.month);
        const f = [
          { key: 'month', label: 'Copy into month', type: 'month', rerender: true }
        ];
        if (existing.length > 0) {
          const opts = [{ value: '', label: 'Choose a budget or create new' }]
            .concat(existing.map(function (b) { return { value: b.budgetId, label: 'Add to existing: ' + b.name }; }))
            .concat([{ value: '__new__', label: 'Create a new budget' }]);
          f.push({ key: 'targetBudgetId', label: 'Target budget in ' + labelMonth, type: 'select', rerender: true, options: opts });
          if (v.targetBudgetId === '__new__') {
            f.push({ key: 'name', label: 'New budget name', type: 'text', hint: 'Enter a unique name for the new budget in ' + labelMonth + '.' });
          }
        } else {
          f.push({ key: 'name', label: 'New budget name (optional)', type: 'text', hint: 'Leave empty to use "' + labelMonth + '".' });
        }
        if (src.totalLimit > 0) f.push({ key: 'copyLimit', label: 'Also copy the total limit (' + taka(src.totalLimit) + ')', type: 'checkbox' });
        return f;
      },
      run: async function (v) {
        if (!v.month) { const e = new Error('Choose a month.'); e.details = { field: 'month' }; throw e; }
        if (src.month && v.month === src.month) {
          const e = new Error('Cannot copy a budget into its own month. Choose another month.');
          e.details = { field: 'month' };
          throw e;
        }
        const existing = existingForMonth(v.month);
        const body = { sourceBudgetId: src.budgetId, budgetId: newId('b'), month: v.month, copyLimit: v.copyLimit === true };
        const cleanName = String(v.name || '').trim();
        if (existing.length > 0) {
          if (!v.targetBudgetId) {
            const e = new Error('Choose an existing budget or "Create a new budget".');
            e.details = { field: 'targetBudgetId' };
            throw e;
          }
          if (v.targetBudgetId === '__new__') {
            if (!cleanName) {
              const e = new Error('Enter a name for the new budget.');
              e.details = { field: 'name' };
              throw e;
            }
            body.name = cleanName;
          } else {
            body.targetBudgetId = v.targetBudgetId;
          }
        } else if (cleanName !== '') {
          body.name = cleanName;
        }
        const res = await Api.call('copyBudget', body);
        dropCaches();
        currentId = res.budget.budgetId;
        saveBudgetId(currentId);
        await reload();
        Ui.toast(res.created + ' plan items copied' + (res.merged ? ' into the existing budget' : '') +
          (res.skippedSeries ? ' (' + res.skippedSeries + ' loan item' + (res.skippedSeries === 1 ? '' : 's') + ' not copied)' : ''));
      }
    });
  }

  /** Dialog: add or edit one plan item. */
  function itemForm(item) {
    const base = item
      ? { budgetId: item.budgetId || currentId, title: item.title, type: item.type, category: item.category,
        institution: item.institution, plannedAmount: item.plannedAmount, dueDate: item.dueDate,
        dueTime: item.dueTime, notify: item.notify, notes: item.notes }
      : { budgetId: currentId, title: '', type: 'Expense', category: '', institution: '',
        plannedAmount: '', dueDate: '', dueTime: '', notify: false, notes: '' };
    openForm({
      title: item ? 'Edit plan item' : 'New plan item',
      submit: item ? 'Save changes' : 'Add to budget',
      note: item && item.linkedCount > 0 ? 'Real entries are linked to this item, so its type cannot change.' : '',
      values: base,
      fields: function (v) { return itemFields(v, false); },
      run: async function (v) {
        const targetId = v.budgetId || (item ? item.budgetId : currentId);
        const body = Object.assign(itemPayload(v), { dueDate: v.dueDate || '' });
        if (item) {
          await Api.call('updatePlanItem', Object.assign({ planId: item.planId, budgetId: targetId }, body));
        } else {
          await Api.call('addPlanItem', Object.assign({ planId: newId('p'), budgetId: targetId }, body));
        }
        dropCaches();
        await reload();
        if (targetId && targetId !== currentId) {
          const dest = budgets.filter(function (b) { return b.budgetId === targetId; })[0];
          const destName = dest ? dest.name : 'budget';
          Ui.toast((item ? 'Moved to ' : 'Added to ') + destName);
        } else {
          Ui.toast(item ? 'Plan item updated' : 'Plan item added');
        }
      }
    });
  }

  /** Dialog: repeating plan (loan instalments, monthly deposit...). */
  function seriesForm() {
    openForm({
      title: 'Repeating plan',
      submit: 'Create items',
      note: 'Makes one item per month on the same day (for example a loan instalment). Each goes into the budget of its month; a budget is created if that month has none. You can delete the future ones later.',
      values: { title: '', type: 'Expense', category: '', institution: '', plannedAmount: '', startDate: todayLocal(), months: '12', dueTime: '', notify: false, notes: '' },
      fields: function (v) { return itemFields(v, true); },
      run: async function (v) {
        const months = Number(String(v.months).trim());
        if (!Number.isInteger(months) || months < 1 || months > 60) {
          const e = new Error('Enter a whole number from 1 to 60.'); e.details = { field: 'months' }; throw e;
        }
        const body = Object.assign(itemPayload(v), { seriesId: newId('l'), startDate: v.startDate || '', months: months });
        const res = await Api.call('addPlanSeries', body);
        dropCaches();
        await reload();
        Ui.toast(res.created + ' plan items created');
      }
    });
  }

  // ---------------------------------------------------------------- loading

  function beginBudgetLoad(cached, retry) {
    const summary = $('bd-summary');
    const items = $('bd-items');
    if (activeBudgetLoad) activeBudgetLoad.clear();
    summary.hidden = false;
    if (!cached) {
      $('bd-empty').hidden = true;
      $('bd-edit').hidden = true;
      $('bd-copy').hidden = true;
      $('bd-delete').hidden = true;
      $('bd-actions').hidden = true;
    }
    activeBudgetLoad = Ui.loadState([summary, items], {
      cached: cached,
      skeleton: ['budget-summary', 'budget-items'],
      statusTarget: items,
      retry: retry
    });
    return activeBudgetLoad;
  }

  /** Loads the budget list and the open budget (reuses AppStore when available). */
  async function reload(force) {
    const my = ++loadSeq;
    const hasStore = typeof AppStore !== 'undefined';
    let loading = null;
    if (!hasStore || !AppStore.has('budgets')) {
      loading = beginBudgetLoad(false, function () { reload(true); });
    }
    try {
      if (hasStore && !AppStore.has('budgets')) await AppStore.waitBootstrap();
      if (my !== loadSeq) return;
      const res = hasStore
        ? await AppStore.getBudgets({
            force: !!force,
            onUpdate: function (fresh) {
              if (my !== loadSeq) return;
              budgets = fresh.budgets;
              currentId = pickBudgetId(budgets);
              saveBudgetId(currentId);
              fillSelect();
            }
          })
        : await Api.call('listBudgets');
      if (my !== loadSeq) return;
      budgets = res.budgets;
      currentId = pickBudgetId(budgets);
      saveBudgetId(currentId);
      fillSelect();
      if (!currentId) {
        detail = null;
        render();
        if (loading) loading.clear();
        return;
      }
      if (!loading) {
        loading = beginBudgetLoad(
          hasStore && AppStore.has('budget', currentId),
          function () { reloadDetail(true); }
        );
      }
      await reloadDetail(force, loading);
    } catch (e) {
      if (my !== loadSeq) return;
      if (!loading) {
        const cached = hasStore && AppStore.has('budgets') &&
          (!currentId || AppStore.has('budget', currentId));
        loading = beginBudgetLoad(cached, function () { reload(true); });
      }
      const cachedLoad = loading.isCached();
      if (!navigator.onLine) loading.offline();
      else loading.fail(function () { reload(true); });
      if (!cachedLoad) $('bd-summary').hidden = true;
    }
  }

  /** Loads the open budget with its items (reuses AppStore when available). */
  async function reloadDetail(force, loading) {
    const my = ++loadSeq;
    if (!currentId) {
      detail = null;
      render();
      if (loading) loading.clear();
      return;
    }
    const hasStore = typeof AppStore !== 'undefined';
    if (!loading) {
      loading = beginBudgetLoad(
        hasStore && AppStore.has('budget', currentId),
        function () { reloadDetail(true); }
      );
    }
    const applyDetail = function (res) {
      if (my !== loadSeq || loading.isStale()) return;
      detail = res;
      budgets = budgets.map(function (b) { return b.budgetId === currentId ? Object.assign({}, b, res.budget, { summary: res.summary }) : b; });
      render();
      if (!navigator.onLine && loading.isCached()) loading.offline();
      else loading.clear();
      if (activeBudgetLoad === loading) activeBudgetLoad = null;
    };
    try {
      const res = hasStore
        ? await AppStore.getBudget(currentId, {
            force: !!force,
            onUpdate: function (fresh) { if (my === loadSeq) applyDetail(fresh); }
          })
        : await Api.call('getBudget', { budgetId: currentId });
      if (my !== loadSeq) return;
      applyDetail(res);
    } catch (e) {
      if (my !== loadSeq) return;
      const cachedDetail = hasStore && AppStore.has('budget', currentId);
      if (!navigator.onLine) loading.offline();
      else loading.fail(function () { reloadDetail(true); });
      if (!cachedDetail) $('bd-summary').hidden = true;
    }
  }

  /** Fills the budget dropdown. */
  function fillSelect() {
    const sel = $('bd-select');
    sel.textContent = '';
    budgets.forEach(function (b) {
      const opt = document.createElement('option');
      opt.value = b.budgetId;
      opt.textContent = budgetLabel(b);
      sel.appendChild(opt);
    });
    sel.value = currentId;
    sel.hidden = budgets.length === 0;
  }

  // ---------------------------------------------------------------- Budget screen

  /** Draws the whole Budget screen from `detail`. */
  function render() {
    const has = !!detail;
    $('bd-edit').hidden = !has;
    $('bd-copy').hidden = !has;
    $('bd-delete').hidden = !has;
    $('bd-actions').hidden = !has;
    $('bd-summary').hidden = !has;
    $('bd-empty').hidden = has;
    const list = $('bd-items');
    list.textContent = '';
    if (!has) return;

    renderSummary($('bd-summary'), detail.budget, detail.summary, false);

    if (!detail.items.length) {
      list.appendChild(make('p', 'muted bd-none', 'No plan items yet. Tap "+ Plan item" to add the first one.'));
      return;
    }
    detail.items.forEach(function (it) { list.appendChild(itemCard(it)); });
  }

  /** The numbers card of a budget (used on the Budget screen and the dashboard). */
  function renderSummary(box, budget, s, compact) {
    box.textContent = '';
    const head = make('div', 'bd-sum-head');
    head.appendChild(make('h3', '', budget.name));
    head.appendChild(make('span', 'muted small', budget.month ? monthName(budget.month) : 'No month'));
    if (!compact) box.appendChild(head);

    const grid = make('div', 'bd-sum-grid');
    const cell = function (k, v, cls) {
      const c = make('div', 'bd-sum-cell');
      c.appendChild(make('span', 'bd-sum-k', k));
      c.appendChild(make('span', 'bd-sum-v ' + (cls || ''), v));
      grid.appendChild(c);
    };
    const hasLimit = s.totalLimit > 0;
    cell('Total budget', hasLimit ? taka(s.totalLimit) : 'No limit');
    cell('Planned', taka(s.plannedOutflow));
    cell('Actual', taka(s.actualOutflow));
    cell('Remaining', hasLimit ? taka(s.remaining) : '–', hasLimit && s.remaining < 0 ? 'neg' : (hasLimit ? 'pos' : ''));
    box.appendChild(grid);

    if (hasLimit && s.safeToSpend !== null && s.safeToSpend !== undefined) {
      const safe = make('div', 'bd-safe' + (s.safeToSpend < 0 ? ' bd-safe-neg' : ''));
      safe.appendChild(make('span', 'bd-safe-k', 'Safe to spend'));
      safe.appendChild(make('span', 'bd-safe-v', taka(s.safeToSpend)));
      let note = s.safeToSpend < 0 ? 'Your plans are above the limit.' : 'Limit minus everything already planned or paid.';
      if (s.safePerDay !== null && s.safePerDay !== undefined && s.daysLeft) {
        note = '\u2248 ' + taka(s.safePerDay) + ' a day for the ' + s.daysLeft + (s.daysLeft === 1 ? ' day' : ' days') + ' left this month.';
      }
      safe.appendChild(make('span', 'muted small bd-safe-n', note));
      box.appendChild(safe);
    }

    const base = hasLimit ? s.totalLimit : s.plannedOutflow;
    if (base > 0) {
      const pct = (s.actualOutflow / base) * 100;
      box.appendChild(bar(pct, pct > 100 ? 'bd-over' : (pct >= 80 ? 'bd-warn' : 'exp')));
      box.appendChild(make('p', 'muted small bd-bar-note',
        Math.round(pct) + '% of ' + (hasLimit ? 'the limit' : 'the plan') + ' used' +
        (hasLimit && s.unplanned !== null ? ' · ' + (s.unplanned >= 0 ? taka(s.unplanned) + ' not planned yet' : taka(-s.unplanned) + ' planned above the limit') : '')));
    }

    const c = s.counts;
    const chips = make('div', 'bd-chips');
    [['done', c.done], ['partial', c.partial], ['planned', c.planned], ['overdue', c.overdue], ['skipped', c.skipped]].forEach(function (p) {
      if (p[1] > 0) chips.appendChild(make('span', 'bd-chip bd-st-' + p[0], p[1] + ' ' + STATE_LABEL[p[0]].toLowerCase()));
    });
    if (s.planned.Income > 0) chips.appendChild(make('span', 'bd-chip bd-st-info', 'Income planned ' + taka(s.planned.Income)));
    box.appendChild(chips);
  }

  /** One plan item card with its action buttons. */
  function itemCard(it) {
    const card = make('div', 'card bd-item bd-item-' + it.state);
    card.dataset.planId = it.planId;

    const top = make('div', 'bd-item-top');
    const left = make('div', 'bd-item-main');
    left.appendChild(make('div', 'bd-item-title', it.title));
    const meta = make('div', 'bd-item-meta');
    meta.appendChild(make('span', 'bd-type bd-type-' + it.type, it.type));
    const due = make('span', it.overdue ? 'bd-due neg' : 'bd-due', dueText(it));
    meta.appendChild(due);
    if (it.notify) meta.appendChild(make('span', 'bd-bell', '🔔'));
    if (it.seriesId) meta.appendChild(make('span', 'bd-series', '#' + it.seriesNo));
    left.appendChild(meta);
    top.appendChild(left);
    top.appendChild(stateChip(it));
    card.appendChild(top);

    const money = make('div', 'bd-item-money');
    money.appendChild(make('span', '', 'Planned ' + taka(it.plannedAmount)));
    money.appendChild(make('span', it.actual > 0 ? 'pos' : 'muted', 'Done ' + taka(it.actual) + (it.linkedCount > 1 ? ' (' + it.linkedCount + ' entries)' : '')));
    card.appendChild(money);
    if (it.plannedAmount > 0) card.appendChild(bar((it.actual / it.plannedAmount) * 100, it.state === 'done' ? 'bd-done' : 'exp'));
    if (it.notes) card.appendChild(make('p', 'muted small bd-notes', it.notes));

    const acts = make('div', 'bd-item-actions');
    const add = function (label, cls, fn) {
      const b = make('button', 'btn small ' + cls, label);
      b.type = 'button';
      b.addEventListener('click', fn);
      acts.appendChild(b);
    };
    if (it.state !== 'skipped' && it.state !== 'done') add('Record', 'primary', function () { record(it); });
    add('Edit', 'ghost', function () { itemForm(it); });
    if (it.state === 'skipped') add('Un-skip', 'ghost', function () { setStatus(it, 'Planned'); });
    else if (it.state !== 'done') add('Skip', 'ghost', function () { setStatus(it, 'Skipped'); });
    if (it.state !== 'done' && it.state !== 'skipped') add('Mark done', 'ghost', function () { setStatus(it, 'Done'); });
    if (it.state !== 'done') add('Next month', 'ghost', function () { moveNext(it); });
    add('Delete', 'ghost danger-text', function () { removeItem(it); });
    card.appendChild(acts);
    return card;
  }

  // ---------------------------------------------------------------- item actions

  /** Opens the Add Entry form filled from a plan item; Deposit/Withdrawal plans show transfer notice. */
  function record(it) {
    if (!it) return;
    if (it.type === 'Deposit' || it.type === 'Withdrawal') {
      Ui.toast('Savings transfers arrive with the Transfer feature.');
      return;
    }
    if (!window.EntryForm) return;
    EntryForm.prefillFromPlan({
      planId: it.planId, type: it.type, category: it.category, institution: it.institution,
      amount: it.remaining > 0 ? it.remaining : it.plannedAmount, currency: 'BDT', details: it.title,
      title: it.title, remaining: it.remaining
    });
  }

  /** Skip / un-skip / mark done. */
  async function setStatus(it, status) {
    try {
      await Api.call('setPlanStatus', { planId: it.planId, status: status });
      dropCaches();
      await reloadDetail();
      Ui.toast(status === 'Skipped' ? 'Skipped' : (status === 'Done' ? 'Marked done' : 'Back to planned'));
    } catch (e) { fail(e); }
  }

  /** Moves an item to the next month's budget (created when missing), keeping the same day. */
  async function moveNext(it) {
    try {
      const baseDate = it.dueDate || '';
      const baseMonth = baseDate ? baseDate.slice(0, 7) : (detail.budget.month || todayLocal().slice(0, 7));
      const target = addMonths(baseMonth + '-01', 1).slice(0, 7);
      let dest = budgets.filter(function (b) { return !b.isDeleted && b.month === target; })[0];
      if (!dest) {
        try {
          dest = (await Api.call('addBudget', { budgetId: newId('b'), name: monthName(target), month: target, totalLimit: 0 })).budget;
        } catch (e) {
          if (!(e.details && e.details.rule === 'duplicate')) throw e;
          dest = (await Api.call('addBudget', { budgetId: newId('b'), name: monthName(target) + ' plan', month: target, totalLimit: 0 })).budget;
        }
      }
      await Api.call('updatePlanItem', {
        planId: it.planId, budgetId: dest.budgetId, title: it.title, type: it.type, category: it.category,
        institution: it.institution, plannedAmount: it.plannedAmount, dueDate: baseDate ? addMonths(baseDate, 1) : '',
        dueTime: it.dueTime, notify: it.notify, notes: it.notes
      });
      dropCaches();
      await reload();
      Ui.toast('Moved to ' + dest.name);
    } catch (e) { fail(e); }
  }

  /** Deletes an item (and, for a repeating plan, optionally the following ones), with Undo. */
  async function removeItem(it) {
    let scope = 'one';
    if (it.seriesId) {
      if (window.confirm('Delete this and all FOLLOWING items of this repeating plan?\n\nOK = this and the following\nCancel = choose again')) scope = 'future';
      else if (!window.confirm('Delete only this one item?')) return;
    } else if (!window.confirm('Delete "' + it.title + '"? Real entries linked to it are NOT deleted.')) return;
    try {
      await Api.call('deletePlanItem', { planId: it.planId, scope: scope });
      dropCaches();
      await reloadDetail();
      Ui.toast('Deleted', {
        label: 'Undo', run: async function () {
          try {
            await Api.call('deletePlanItem', { planId: it.planId, scope: scope, restore: true });
            dropCaches();
            await reloadDetail();
          } catch (e) { fail(e); }
        }
      });
    } catch (e) { fail(e); }
  }

  /** Deletes the open budget (its items are hidden with it), with Undo. */
  async function removeBudget() {
    if (!detail) return;
    const b = detail.budget;
    if (!window.confirm('Delete budget "' + b.name + '" and hide its plan items? Real entries are NOT deleted.')) return;
    try {
      await Api.call('deleteBudget', { budgetId: b.budgetId });
      dropCaches();
      currentId = '';
      saveBudgetId('');
      await reload();
      Ui.toast('Budget deleted', {
        label: 'Undo', run: async function () {
          try {
            await Api.call('deleteBudget', { budgetId: b.budgetId, restore: true });
            currentId = b.budgetId;
            saveBudgetId(currentId);
            dropCaches();
            await reload();
          } catch (e) { fail(e); }
        }
      });
    } catch (e) { fail(e); }
  }

  // ---------------------------------------------------------------- dashboard card

  /** Loads (via AppStore) the budget list and one budget for the dashboard card. */
  async function dashData(month) {
    const hasStore = typeof AppStore !== 'undefined';
    const res = hasStore ? await AppStore.getBudgets() : await Api.call('listBudgets');
    const list = res.budgets;
    let id = dashPick && list.some(function (b) { return b.budgetId === dashPick; }) ? dashPick : '';
    if (!id) {
      const byMonth = list.filter(function (b) { return b.month === month; })[0];
      id = byMonth ? byMonth.budgetId : res.defaultBudgetId;
    }
    let det = null;
    if (id) {
      det = hasStore ? await AppStore.getBudget(id) : await Api.call('getBudget', { budgetId: id });
    }
    return { list: list, id: id, detail: det };
  }

  /** Fills the Budget card on the dashboard. */
  async function loadDashCard(month) {
    const box = $('dash-budget-body');
    if (!box) return;
    const my = ++dashSeq;
    try {
      const d = await dashData(month);
      if (my !== dashSeq) return;
      renderDashCard(d, month);
    } catch (e) {
      if (my !== dashSeq) return;
      box.textContent = '';
      box.appendChild(make('p', 'muted small', 'Budget could not be loaded.'));
    }
  }

  /** Draws the dashboard card. */
  function renderDashCard(d, month) {
    const box = $('dash-budget-body');
    const sel = $('dash-bd-select');
    box.textContent = '';
    sel.textContent = '';
    if (!d.list.length) {
      sel.hidden = true;
      box.appendChild(make('p', 'muted small', 'No budget yet. Plan a month, a trip or Eid, and see planned vs real spending here.'));
      const b = make('button', 'btn small primary', 'Create a budget');
      b.type = 'button';
      b.addEventListener('click', function () { goto(); setTimeout(function () { budgetForm(null); }, 50); });
      box.appendChild(b);
      return;
    }
    sel.hidden = false;
    d.list.forEach(function (b) {
      const opt = document.createElement('option');
      opt.value = b.budgetId;
      opt.textContent = budgetLabel(b);
      sel.appendChild(opt);
    });
    sel.value = d.id;
    if (!d.detail) return;

    const sum = make('div', 'bd-dash-sum');
    renderSummary(sum, d.detail.budget, d.detail.summary, true);
    box.appendChild(sum);

    const open = d.detail.items.filter(function (i) { return i.state !== 'done' && i.state !== 'skipped'; });
    const done = d.detail.items.filter(function (i) { return i.state === 'done'; });
    const group = function (title, items) {
      if (!items.length) return;
      box.appendChild(make('div', 'bd-dash-group', title + ' (' + items.length + ')'));
      items.slice(0, 5).forEach(function (it) {
        const row = make('div', 'bd-dash-row');
        const l = make('div', 'bd-dash-l');
        l.appendChild(make('div', 'bd-dash-t', it.title));
        l.appendChild(make('div', it.overdue ? 'bd-dash-s neg' : 'bd-dash-s muted', dueText(it)));
        row.appendChild(l);
        row.appendChild(make('div', 'bd-dash-amt', taka(it.state === 'done' ? it.actual : it.remaining)));
        box.appendChild(row);
      });
      if (items.length > 5) box.appendChild(make('p', 'muted small', '+ ' + (items.length - 5) + ' more in the Budget page'));
    };
    group('Planned', open);
    group('Done', done);
    if (!open.length && !done.length) box.appendChild(make('p', 'muted small', 'No plan items in this budget yet.'));
  }

  // ---------------------------------------------------------------- reminder link

  /** Reads ?plan=ID from the address once, keeps it until login, and cleans the address bar. */
  function captureLink() {
    try {
      const id = new URLSearchParams(window.location.search).get('plan');
      if (id && PLAN_ID_RE.test(id)) sessionStorage.setItem(PLAN_KEY, id);
      if (id !== null) {
        const clean = window.location.pathname + window.location.hash;
        window.history.replaceState(null, '', clean);
      }
    } catch (e) { /* storage or history blocked: the link simply does nothing */ }
  }

  /** After login: opens the Add Entry form for a waiting reminder link. */
  function openPlanLink() {
    let id = '';
    try { id = sessionStorage.getItem(PLAN_KEY) || ''; sessionStorage.removeItem(PLAN_KEY); } catch (e) { return Promise.resolve(); }
    return openPlan(id);
  }

  /** Opens the Add Entry form filled from one plan item (reminder link or the bell). */
  async function openPlan(id) {
    if (!id || !PLAN_ID_RE.test(id)) return;
    try {
      const res = await Api.call('getPlanItem', { planId: id });
      if (res && res.item && (res.item.type === 'Deposit' || res.item.type === 'Withdrawal')) {
        Ui.toast('Savings transfers arrive with the Transfer feature.');
        return;
      }
      if (window.EntryForm) {
        await EntryForm.load();
        EntryForm.prefillFromPlan(Object.assign({}, res.prefill, { title: res.item.title, remaining: res.item.remaining }));
      }
    } catch (e) {
      Ui.toast(e.code === 'NOT_FOUND' ? 'That plan item no longer exists.' : e.message, null, 'warn');
    }
  }

  // ---------------------------------------------------------------- wiring

  /** Switches between Budgets and Debts sub-tabs inside the Budget view. */
  function setSubTab(tab) {
    subTab = tab === 'debts' ? 'debts' : 'budgets';
    const bPanel = $('bd-panel-budgets');
    const dPanel = $('bd-panel-debts');
    const bBtn = $('tab-bd-budgets');
    const dBtn = $('tab-bd-debts');
    if (bPanel) bPanel.hidden = subTab !== 'budgets';
    if (dPanel) dPanel.hidden = subTab !== 'debts';
    if (bBtn) {
      bBtn.classList.toggle('active', subTab === 'budgets');
      bBtn.setAttribute('aria-selected', subTab === 'budgets' ? 'true' : 'false');
    }
    if (dBtn) {
      dBtn.classList.toggle('active', subTab === 'debts');
      dBtn.setAttribute('aria-selected', subTab === 'debts' ? 'true' : 'false');
    }
  }

  /** Asks the app shell to show the Budget screen. */
  function goto() {
    setSubTab('budgets');
    window.dispatchEvent(new CustomEvent('goto-view', { detail: 'budget' }));
  }

  /** Called when the Budget tab opens. */
  async function show() {
    if (subTab === 'debts') {
      if (window.DebtsView) DebtsView.show();
      return;
    }
    try {
      await reload();
    } catch (e) {
      fail(e);
    }
  }

  /** Forgets everything loaded (log out). */
  function clear() {
    budgets = [];
    currentId = '';
    detail = null;
    dashPick = '';
    loadSeq++;
    dashSeq++;
    if (activeBudgetLoad) activeBudgetLoad.clear();
    activeBudgetLoad = null;
    if (window.AppStore) AppStore.invalidate(['budgets', 'reminders']);
    setSubTab('budgets');
    if ($('bd-items')) $('bd-items').textContent = '';
    if ($('bd-summary')) $('bd-summary').textContent = '';
    if ($('dash-budget-body')) $('dash-budget-body').textContent = '';
    try { closeForm(); } catch (e) { /* not open */ }
  }

  /** Wires the buttons once. */
  function init() {
    if (wired) return;
    wired = true;
    captureLink();
    const tBud = $('tab-bd-budgets');
    const tDeb = $('tab-bd-debts');
    if (tBud) tBud.addEventListener('click', function () { setSubTab('budgets'); reload().catch(fail); });
    if (tDeb) tDeb.addEventListener('click', function () { setSubTab('debts'); if (window.DebtsView) DebtsView.show(); });
    $('bd-select').addEventListener('change', function () {
      currentId = $('bd-select').value;
      saveBudgetId(currentId);
      reloadDetail().catch(fail);
    });
    $('bd-new').addEventListener('click', function () { budgetForm(null); });
    $('bd-new-empty').addEventListener('click', function () { budgetForm(null); });
    $('bd-copy').addEventListener('click', copyForm);
    $('bd-edit').addEventListener('click', function () { if (detail) budgetForm(detail.budget); });
    $('bd-delete').addEventListener('click', removeBudget);
    $('bd-add-item').addEventListener('click', function () { itemForm(null); });
    $('bd-add-series').addEventListener('click', seriesForm);
    $('bd-form').addEventListener('submit', onFormSubmit);
    $('bd-dialog').addEventListener('click', function (e) { if (e.target === $('bd-dialog')) closeForm(); });
    $('bd-dialog').addEventListener('close', function () { formDef = null; });
    $('dash-bd-select').addEventListener('change', function () {
      dashPick = $('dash-bd-select').value;
      loadDashCard(DashboardView && DashboardView.getMonth ? DashboardView.getMonth() : todayLocal().slice(0, 7));
    });
    window.addEventListener('plans-changed', dropCaches);
  }

  const api = {
    init: init, show: show, clear: clear,
    clearLocalCache: clearLocalCache,
    loadDashCard: loadDashCard,
    openPlanLink: openPlanLink,
    summaryInto: renderSummary,
    dueText: dueText,
    taka: taka,
    openPlan: openPlan,
    setSubTab: setSubTab,
    invalidate: dropCaches
  };
  if (typeof window !== 'undefined') window.BudgetView = api;
  return api;
})();
