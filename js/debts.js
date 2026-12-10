/**
 * G3: Borrowed & Lent (Debts & Repayments) controller.
 * Renders the Dashboard summary card (#dash-debts-card) and the Debts panel
 * inside the Budget view (#bd-panel-debts), with calculator-enabled amounts
 * and optional linked Deposit/Withdrawal cash movement in Transactions.
 */
const DebtsView = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const STATE_LABEL = { open: 'Open', partial: 'Partly paid', overdue: 'Overdue', settled: 'Settled' };

  let debts = [];
  let totals = null;
  let filterMode = 'all';     // 'all' | 'Borrowed' | 'Lent' | 'open'
  let loadSeq = 0;
  let activeDebtLoad = null;
  let wired = false;
  let formDef = null;
  let formBusy = false;
  let amountCalc = null;

  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function taka(n) {
    return (n < 0 ? '\u2212 \u09F3 ' : '\u09F3 ') + Ui.money(Math.abs(n || 0));
  }

  function todayLocal() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function newId(prefix) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let hex = '';
    bytes.forEach(function (b) { hex += b.toString(16).padStart(2, '0'); });
    return prefix + hex;
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function invalidateCaches(syncTx) {
    if (window.AppStore) {
      AppStore.invalidate(syncTx ? ['debts', 'entries', 'reports', 'balances', 'limits', 'budgets', 'reminders'] : ['debts']);
    }
    if (syncTx) {
      if (window.DashboardView && DashboardView.invalidateCache) DashboardView.invalidateCache();
      if (window.Entries && Entries.invalidateCache) Entries.invalidateCache();
      if (window.ReportsView && ReportsView.invalidateCache) ReportsView.invalidateCache();
    }
  }

  // ---------------------------------------------------------------- modal form

  function openForm(def) {
    formDef = def;
    renderForm(def.values || {});
    const dlg = $('db-dialog');
    if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); }
    else dlg.setAttribute('open', '');
  }

  function closeForm() {
    const dlg = $('db-dialog');
    if (dlg) {
      if (typeof dlg.close === 'function') { if (dlg.open) dlg.close(); }
      else dlg.removeAttribute('open');
    }
    formDef = null;
    amountCalc = null;
  }

  function readForm() {
    const out = {};
    $('db-form').querySelectorAll('[data-key]').forEach(function (el) {
      out[el.dataset.key] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return out;
  }

  /** Updates visibility and labels of dynamic fields without replacing DOM controls. */
  function syncDynamicFields() {
    if (!formDef) return;
    const form = $('db-form');
    const values = readForm();
    formDef.fields(values).forEach(function (f) {
      const wrap = form.querySelector('.field[data-field="' + f.key + '"]');
      if (!wrap) return;
      wrap.hidden = !!f.hidden;
      const lbl = wrap.querySelector('label[for="dbf-' + f.key + '"]');
      if (lbl && lbl.textContent !== f.label) lbl.textContent = f.label;
    });
  }

  function renderForm(values) {
    const form = $('db-form');
    form.textContent = '';
    amountCalc = null;
    form.appendChild(make('h3', 'bd-form-title', formDef.title));
    if (formDef.note) form.appendChild(make('p', 'muted small', formDef.note));

    formDef.fields(values).forEach(function (f) {
      const wrap = make('div', 'field' + (f.type === 'checkbox' ? ' bd-check' : ''));
      wrap.dataset.field = f.key;
      wrap.hidden = !!f.hidden;
      const id = 'dbf-' + f.key;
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
        input.type = f.type === 'money' ? 'text' : f.type;
        if (f.type === 'money') input.setAttribute('inputmode', 'decimal');
        if (f.max) input.max = f.max;
        if (f.placeholder) input.placeholder = f.placeholder;
      }
      input.id = id;
      input.dataset.key = f.key;
      const v = values[f.key];
      if (f.type === 'checkbox') input.checked = v === true;
      else input.value = v === undefined || v === null ? '' : String(v);
      if (f.rerender) {
        input.addEventListener('change', syncDynamicFields);
      }

      const label = make('label', '', f.label);
      label.htmlFor = id;
      if (f.type === 'checkbox') { wrap.appendChild(input); wrap.appendChild(label); }
      else { wrap.appendChild(label); wrap.appendChild(input); }
      if (f.hint) wrap.appendChild(make('p', 'muted small', f.hint));
      const err = make('p', 'ferr');
      err.dataset.for = f.key;
      wrap.appendChild(err);
      form.appendChild(wrap);

      if (f.type === 'money' && window.Calc) {
        amountCalc = Calc.attach(input, {
          errorEl: err,
          positiveMsg: 'Enter an amount greater than zero.'
        });
      }
    });

    form.appendChild(make('p', 'msg bd-msg'));
    const row = make('div', 'bd-form-actions');
    const cancel = make('button', 'btn ghost', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', closeForm);
    const ok = make('button', 'btn primary', formDef.submit);
    ok.type = 'submit';
    ok.id = 'db-form-ok';
    row.appendChild(cancel);
    row.appendChild(ok);
    form.appendChild(row);
  }

  function showFormError(e) {
    const form = $('db-form');
    form.querySelectorAll('.ferr').forEach(function (p) { p.textContent = ''; });
    const field = e && e.details && e.details.field;
    const target = field ? form.querySelector('.ferr[data-for="' + field + '"]') : null;
    if (target) target.textContent = e.message;
    else form.querySelector('.bd-msg').textContent = e && e.message ? e.message : 'Something went wrong.';
  }

  async function onFormSubmit(ev) {
    ev.preventDefault();
    if (!formDef || formBusy) return;
    if (!navigator.onLine) { showFormError({ message: 'This needs internet.' }); return; }
    if (amountCalc) {
      const res = amountCalc.resolve();
      if (!res.ok) return;
    }
    const btn = $('db-form-ok');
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

  function instOptions() {
    const lists = window.EntryForm && EntryForm.getLists ? EntryForm.getLists() : null;
    const insts = lists ? lists.institutions.map(function (i) { return { value: i.name, label: i.name }; }) : [];
    return [{ value: '', label: 'Choose an account' }].concat(insts);
  }

  function debtForm(defaultType, existing) {
    const type = existing ? existing.type : (defaultType || 'Borrowed');
    const isEdit = !!existing;
    openForm({
      title: isEdit ? 'Edit debt record' : (type === 'Borrowed' ? 'New Borrowed (You owe)' : 'New Lent (Owed to you)'),
      submit: isEdit ? 'Save changes' : 'Save record',
      note: isEdit && existing.paymentCount > 0 ? 'Repayments exist, so Borrowed/Lent type cannot change.' : '',
      values: existing
        ? { type: existing.type, person: existing.person, amount: existing.amount, date: existing.date,
          dueDate: existing.dueDate, notes: existing.notes, recordTx: false, institution: '' }
        : { type: type, person: '', amount: '', date: todayLocal(), dueDate: '', notes: '', recordTx: false, institution: '' },
      fields: function (v) {
        const curType = v.type || 'Borrowed';
        const txWord = curType === 'Borrowed' ? 'Deposit (money received)' : 'Withdrawal (money given)';
        return [
          { key: 'type', label: 'Direction', type: 'select', rerender: true, options: [
            { value: 'Borrowed', label: 'Borrowed (I owe someone)' },
            { value: 'Lent', label: 'Lent (Someone owes me)' }
          ] },
          { key: 'person', label: 'Person / Source name', type: 'text', placeholder: 'e.g. Rahim, Bank Loan...' },
          { key: 'amount', label: 'Amount (BDT)', type: 'money', placeholder: '0.00' },
          { key: 'date', label: 'Date', type: 'date', max: todayLocal() },
          { key: 'dueDate', label: 'Due date (optional)', type: 'date' },
          { key: 'recordTx', label: 'Also record ' + txWord + ' in Transactions', type: 'checkbox', rerender: true, hidden: isEdit },
          { key: 'institution', label: 'Account', type: 'select', options: instOptions(), hidden: isEdit || v.recordTx !== true },
          { key: 'notes', label: 'Notes (optional)', type: 'textarea' }
        ];
      },
      run: async function (v) {
        const amtRes = window.Calc ? Calc.evalExpr(v.amount) : { ok: true, value: Number(v.amount) };
        if (!amtRes.ok || !(amtRes.value > 0)) {
          const e = new Error('Enter an amount greater than zero.'); e.details = { field: 'amount' }; throw e;
        }
        const body = {
          type: v.type, person: v.person, amount: amtRes.value,
          date: v.date, dueDate: v.dueDate || '', notes: v.notes || ''
        };
        if (isEdit) {
          await Api.call('updateDebt', Object.assign({ debtId: existing.debtId }, body));
          await reload();
          Ui.toast('Debt record updated');
        } else {
          body.debtId = newId('dbt');
          if (v.recordTx === true) {
            body.recordTx = true;
            body.institution = v.institution || '';
          }
          await Api.call('addDebt', body);
          invalidateCaches(v.recordTx === true);
          await reload();
          Ui.toast('Saved ' + v.type.toLowerCase() + ' record');
        }
      }
    });
  }

  function paymentForm(debt) {
    const isBorrowed = debt.type === 'Borrowed';
    const actionName = isBorrowed ? 'Repay' : 'Collect';
    const txWord = isBorrowed ? 'Withdrawal (cash paid)' : 'Deposit (cash received)';
    openForm({
      title: actionName + ' — ' + debt.person,
      submit: 'Record ' + actionName.toLowerCase(),
      note: 'Remaining balance: ' + taka(debt.remainingAmount),
      values: {
        amount: debt.remainingAmount > 0 ? debt.remainingAmount : '',
        date: todayLocal(),
        recordTx: false,
        institution: '',
        notes: ''
      },
      fields: function (v) {
        return [
          { key: 'amount', label: actionName + ' amount (BDT)', type: 'money', placeholder: '0.00' },
          { key: 'date', label: 'Date', type: 'date', max: todayLocal() },
          { key: 'recordTx', label: 'Also record ' + txWord + ' in Transactions', type: 'checkbox', rerender: true },
          { key: 'institution', label: 'Account', type: 'select', options: instOptions(), hidden: v.recordTx !== true },
          { key: 'notes', label: 'Notes (optional)', type: 'textarea' }
        ];
      },
      run: async function (v) {
        const amtRes = window.Calc ? Calc.evalExpr(v.amount) : { ok: true, value: Number(v.amount) };
        if (!amtRes.ok || !(amtRes.value > 0)) {
          const e = new Error('Enter an amount greater than zero.'); e.details = { field: 'amount' }; throw e;
        }
        const body = {
          paymentId: newId('dpay'),
          debtId: debt.debtId,
          amount: amtRes.value,
          date: v.date,
          notes: v.notes || ''
        };
        if (v.recordTx === true) {
          body.recordTx = true;
          body.institution = v.institution || '';
        }
        await Api.call('addDebtPayment', body);
        invalidateCaches(v.recordTx === true);
        await reload();
        Ui.toast(actionName + ' recorded');
      }
    });
  }

  // ---------------------------------------------------------------- actions

  async function toggleSettled(debt) {
    const next = debt.state === 'settled' ? 'Open' : 'Settled';
    try {
      await Api.call('setDebtStatus', { debtId: debt.debtId, status: next });
      await reload();
      Ui.toast(next === 'Settled' ? 'Marked settled' : 'Reopened');
    } catch (e) {
      Ui.toast(e.message || 'Could not update.', null, 'error');
    }
  }

  async function removeDebt(debt) {
    if (!window.confirm('Delete "' + debt.person + '" (' + taka(debt.amount) + ')?')) return;
    try {
      await Api.call('deleteDebt', { debtId: debt.debtId });
      invalidateCaches(!!debt.linkedEntryId);
      await reload();
      Ui.toast('Debt record deleted', {
        label: 'Undo',
        run: async function () {
          await Api.call('deleteDebt', { debtId: debt.debtId, restore: true });
          invalidateCaches(!!debt.linkedEntryId);
          await reload();
          Ui.toast('Restored');
        }
      });
    } catch (e) {
      Ui.toast(e.message || 'Could not delete.', null, 'error');
    }
  }

  async function removePayment(debt, p) {
    if (!window.confirm('Delete this payment of ' + taka(p.amount) + '?')) return;
    try {
      await Api.call('deleteDebtPayment', { paymentId: p.paymentId });
      invalidateCaches(!!p.linkedEntryId);
      await reload();
      Ui.toast('Payment deleted', {
        label: 'Undo',
        run: async function () {
          await Api.call('deleteDebtPayment', { paymentId: p.paymentId, restore: true });
          invalidateCaches(!!p.linkedEntryId);
          await reload();
          Ui.toast('Payment restored');
        }
      });
    } catch (e) {
      Ui.toast(e.message || 'Could not delete payment.', null, 'error');
    }
  }

  // ---------------------------------------------------------------- rendering

  function renderSummary() {
    const box = $('db-summary');
    if (!box) return;
    box.textContent = '';
    const t = totals || {
      borrowedRemaining: 0, lentRemaining: 0, netPosition: 0,
      openBorrowedCount: 0, openLentCount: 0
    };
    const grid = make('div', 'bd-sum-grid');
    const cell = function (k, v, cls) {
      const c = make('div', 'bd-sum-cell');
      c.appendChild(make('span', 'bd-sum-k', k));
      c.appendChild(make('span', 'bd-sum-v ' + (cls || ''), v));
      grid.appendChild(c);
    };
    cell('You owe (Borrowed)', taka(t.borrowedRemaining), t.borrowedRemaining > 0 ? 'neg' : '');
    cell('Owed to you (Lent)', taka(t.lentRemaining), t.lentRemaining > 0 ? 'pos' : '');
    cell('Net position', taka(t.netPosition), t.netPosition >= 0 ? 'pos' : 'neg');
    cell('Active records', String((t.openBorrowedCount || 0) + (t.openLentCount || 0)));
    box.appendChild(grid);
  }

  function debtCard(d) {
    const card = make('article', 'card bd-item' +
      (d.overdue ? ' bd-item-overdue' : (d.state === 'settled' ? ' bd-item-done' : '')));
    const top = make('div', 'bd-item-top');
    const main = make('div', 'bd-item-main');
    main.appendChild(make('div', 'bd-item-title', d.person));

    const meta = make('div', 'bd-item-meta');
    const typeChip = make('span', 'bd-type ' + (d.type === 'Borrowed' ? 'db-type-borrowed' : 'db-type-lent'), d.type);
    meta.appendChild(typeChip);
    if (d.date) meta.appendChild(make('span', '', fmtDate(d.date)));
    if (d.dueDate) meta.appendChild(make('span', d.overdue ? 'neg' : '', 'Due: ' + fmtDate(d.dueDate)));
    if (d.linkedEntryId) meta.appendChild(make('span', 'muted', '· Linked to ' + (d.institution || 'Transactions')));
    main.appendChild(meta);
    top.appendChild(main);

    const stClass = d.state === 'settled' ? 'bd-st-done' : (d.state === 'overdue' ? 'bd-st-overdue' : (d.state === 'partial' ? 'bd-st-partial' : 'bd-st-planned'));
    top.appendChild(make('span', 'bd-chip ' + stClass, STATE_LABEL[d.state] || d.state));
    card.appendChild(top);

    const money = make('div', 'bd-item-money');
    money.appendChild(make('span', '', 'Total ' + taka(d.amount) + ' · Paid ' + taka(d.paidAmount)));
    money.appendChild(make('span', d.remainingAmount > 0 ? (d.type === 'Borrowed' ? 'neg' : 'pos') : 'pos',
      d.state === 'settled' ? 'Settled' : (taka(d.remainingAmount) + ' left')));
    card.appendChild(money);

    const track = make('div', 'bar-track');
    const pct = d.amount > 0 ? Math.min(100, Math.round((d.paidAmount / d.amount) * 100)) : 0;
    const fill = make('div', 'bar-fill ' + (d.state === 'settled' ? 'bd-done' : (d.overdue ? 'bd-over' : '')));
    fill.style.width = pct + '%';
    track.appendChild(fill);
    card.appendChild(track);

    if (d.notes) card.appendChild(make('p', 'muted small bd-notes', d.notes));

    if (d.payments && d.payments.length) {
      const pBox = make('div', 'db-pay-list');
      d.payments.forEach(function (p) {
        const pr = make('div', 'db-pay-row');
        const txt = make('span', 'muted small',
          fmtDate(p.date) + ' · ' + taka(p.amount) +
          (p.institution ? ' (' + p.institution + ')' : '') +
          (p.notes ? ' — ' + p.notes : ''));
        const delP = make('button', 'btn ghost small', '×');
        delP.type = 'button';
        delP.title = 'Delete payment';
        delP.setAttribute('aria-label', 'Delete payment');
        delP.addEventListener('click', function () { removePayment(d, p); });
        pr.appendChild(txt);
        pr.appendChild(delP);
        pBox.appendChild(pr);
      });
      card.appendChild(pBox);
    }

    const actions = make('div', 'bd-item-actions');
    if (d.state !== 'settled') {
      const payBtn = make('button', 'btn small primary', d.type === 'Borrowed' ? 'Repay' : 'Collect');
      payBtn.type = 'button';
      payBtn.addEventListener('click', function () { paymentForm(d); });
      actions.appendChild(payBtn);
    }
    const toggleBtn = make('button', 'btn small ghost', d.state === 'settled' ? 'Reopen' : 'Mark settled');
    toggleBtn.type = 'button';
    toggleBtn.addEventListener('click', function () { toggleSettled(d); });
    actions.appendChild(toggleBtn);

    const editBtn = make('button', 'btn small ghost', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', function () { debtForm(d.type, d); });
    actions.appendChild(editBtn);

    const delBtn = make('button', 'btn small ghost danger-text', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', function () { removeDebt(d); });
    actions.appendChild(delBtn);

    card.appendChild(actions);
    return card;
  }

  function render() {
    renderSummary();
    const list = $('db-list');
    if (!list) return;
    list.textContent = '';

    const shown = debts.filter(function (d) {
      if (filterMode === 'Borrowed') return d.type === 'Borrowed';
      if (filterMode === 'Lent') return d.type === 'Lent';
      if (filterMode === 'open') return d.state !== 'settled';
      return true;
    });

    if (!shown.length) {
      list.appendChild(make('p', 'muted bd-none',
        debts.length ? 'No matching records for this filter.' : 'No borrowed or lent records yet. Add one above!'));
      return;
    }
    shown.forEach(function (d) { list.appendChild(debtCard(d)); });
  }

  function renderDashCard() {
    const box = $('dash-debts-body');
    if (!box) return;
    box.textContent = '';
    const t = totals || { borrowedRemaining: 0, lentRemaining: 0, openBorrowedCount: 0, openLentCount: 0 };

    const grid = make('div', 'db-dash-grid');
    const mkTile = function (label, val, sub, cls) {
      const el = make('div', 'db-dash-tile');
      el.appendChild(make('span', 'bd-sum-k', label));
      el.appendChild(make('div', 'bd-sum-v ' + (cls || ''), val));
      el.appendChild(make('span', 'muted small', sub));
      return el;
    };
    grid.appendChild(mkTile('You owe (Borrowed)', taka(t.borrowedRemaining),
      (t.openBorrowedCount || 0) + ' open', t.borrowedRemaining > 0 ? 'neg' : ''));
    grid.appendChild(mkTile('Owed to you (Lent)', taka(t.lentRemaining),
      (t.openLentCount || 0) + ' open', t.lentRemaining > 0 ? 'pos' : ''));
    box.appendChild(grid);

    const open = debts.filter(function (d) { return d.state !== 'settled'; }).slice(0, 3);
    if (!open.length) {
      box.appendChild(make('p', 'muted small', 'No open borrowed or lent balances.'));
      return;
    }
    open.forEach(function (d) {
      const row = make('div', 'bd-dash-row');
      const left = make('div', 'bd-dash-l');
      left.appendChild(make('div', 'bd-dash-t', d.person + ' (' + d.type + ')'));
      left.appendChild(make('div', 'bd-dash-s muted',
        d.dueDate ? ('Due ' + fmtDate(d.dueDate)) : ('Since ' + fmtDate(d.date))));
      const amt = make('div', 'bd-dash-amt ' + (d.type === 'Borrowed' ? 'neg' : 'pos'), taka(d.remainingAmount));
      row.appendChild(left);
      row.appendChild(amt);
      box.appendChild(row);
    });
  }

  function beginDebtLoad(cached, retry) {
    if (activeDebtLoad) activeDebtLoad.clear();
    const summary = $('db-summary');
    if (summary) summary.hidden = false;
    activeDebtLoad = Ui.loadState([summary, $('db-list')], {
      cached: cached,
      skeleton: ['budget-summary', 'list'],
      statusTarget: $('db-list'),
      retry: retry
    });
    return activeDebtLoad;
  }

  async function reload(force) {
    const my = ++loadSeq;
    const hasStore = typeof AppStore !== 'undefined';
    let loading = null;
    let hasCachedData = false;
    const retry = function () { reload(true); };
    const applyRes = function (res) {
      if (my !== loadSeq) return;
      debts = Array.isArray(res && res.debts) ? res.debts : [];
      totals = (res && res.totals) || null;
      if ($('db-summary')) $('db-summary').hidden = false;
      render();
      renderDashCard();
      if (!navigator.onLine && loading.isCached()) loading.offline();
      else loading.clear();
      if (activeDebtLoad === loading) activeDebtLoad = null;
    };
    try {
      const cachedBeforeBootstrap = hasStore && AppStore.has('debts');
      hasCachedData = cachedBeforeBootstrap;
      loading = beginDebtLoad(cachedBeforeBootstrap, retry);
      if (hasStore) await AppStore.waitBootstrap();
      if (my !== loadSeq) return;
      const cached = hasStore && AppStore.has('debts');
      hasCachedData = cached;
      if (!cachedBeforeBootstrap && cached) {
        loading.clear();
        loading = beginDebtLoad(true, retry);
      }
      const res = hasStore
        ? await AppStore.getDebts({
            force: !!force,
            onUpdate: function (fresh) { if (my === loadSeq) applyRes(fresh); }
          })
        : await Api.call('listDebts');
      if (my !== loadSeq) return;
      applyRes(res);
    } catch (e) {
      if (my !== loadSeq) return;
      if (!loading) loading = beginDebtLoad(false, retry);
      if (!navigator.onLine) loading.offline();
      else loading.fail(retry);
      if (!hasCachedData && $('db-summary')) $('db-summary').hidden = true;
    }
  }

  async function loadDashCard() {
    if (!navigator.onLine || !Api.getToken()) return;
    await reload(false);
  }

  function show(force) {
    reload(force === true);
  }

  function clear() {
    debts = [];
    totals = null;
    loadSeq++;
    if (activeDebtLoad) activeDebtLoad.clear();
    activeDebtLoad = null;
    if ($('db-list')) $('db-list').textContent = '';
    if ($('db-summary')) $('db-summary').textContent = '';
    if ($('dash-debts-body')) $('dash-debts-body').textContent = '';
    try { closeForm(); } catch (e) { /* ignore */ }
  }

  function init() {
    if (wired) return;
    wired = true;
    const addB = $('db-add-borrowed');
    const addL = $('db-add-lent');
    if (addB) addB.addEventListener('click', function () { debtForm('Borrowed', null); });
    if (addL) addL.addEventListener('click', function () { debtForm('Lent', null); });
    const form = $('db-form');
    if (form) form.addEventListener('submit', onFormSubmit);
    const dlg = $('db-dialog');
    if (dlg) {
      dlg.addEventListener('click', function (e) { if (e.target === dlg) closeForm(); });
      dlg.addEventListener('close', function () { formDef = null; amountCalc = null; });
    }
    document.querySelectorAll('.db-filter-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        filterMode = btn.dataset.filter || 'all';
        document.querySelectorAll('.db-filter-btn').forEach(function (b) {
          b.classList.toggle('active', b === btn);
        });
        render();
      });
    });
    const dashOpen = $('dash-debts-open');
    if (dashOpen) {
      dashOpen.addEventListener('click', function (e) {
        e.preventDefault();
        if (window.BudgetView && BudgetView.setSubTab) BudgetView.setSubTab('debts');
        window.dispatchEvent(new CustomEvent('goto-view', { detail: 'budget' }));
      });
    }
  }

  const api = {
    init: init,
    show: show,
    clear: clear,
    reload: reload,
    loadDashCard: loadDashCard
  };
  if (typeof window !== 'undefined') window.DebtsView = api;
  return api;
})();
