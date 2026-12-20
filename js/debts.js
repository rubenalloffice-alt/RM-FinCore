/**
 * Wallet (Accounts | Loans) & Loans controller (Phase 6 06-02).
 * Renders read-only Wallet > Accounts (#wlt-panel-accounts), Wallet > Loans (#wlt-panel-loans),
 * and the Dashboard Loans summary card (#dash-debts-card), tied to active accounts without
 * creating Transactions rows or exposing manual status overrides.
 */
const DebtsView = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const STATE_LABEL = { open: 'Open', partial: 'Partly paid', overdue: 'Overdue', settled: 'Settled' };
  const OFFLINE_WRITE_MSG = 'Loans need internet. Try again when you are online.';
  const NOT_FOUND_MSG = 'This loan was not found. Refresh and try again.';

  let walletTab = 'accounts'; // 'accounts' | 'loans'
  let debts = [];
  let totals = null;
  let cachedLists = null;
  let filterMode = 'all';     // 'all' | 'Borrowed' | 'Lent' | 'open'
  let loadSeq = 0;
  let accountsSeq = 0;
  let activeDebtLoad = null;
  let activeAccountsLoad = null;
  let wired = false;
  let formDef = null;
  let formBusy = false;
  let amountCalc = null;
  let draftDebtId = '';
  let draftPaymentId = '';
  let draftPostponementId = '';
  let lastDashBalances = null;
  let highlightedDebtId = '';
  let openingDebt = false;
  const openHistories = {};
  const SHEET_MISSING_MSG = 'Loans update is not ready yet. Try later.';
  const MASKED_AMOUNT = '\u09F3 \u2022\u2022\u2022\u2022\u2022\u2022';
  const DEBT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  const DEBT_LINK_KEY = 'ft_debt_link';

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

  function fmtDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) +
      ', ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }

  function clearBanner() {
    const msg = $('db-msg');
    if (msg) {
      msg.textContent = '';
      msg.className = 'msg wlt-msg';
      msg.hidden = true;
    }
  }

  function showBanner(text, isOk) {
    const msg = $('db-msg');
    if (!msg) return;
    msg.textContent = text || '';
    msg.className = 'msg wlt-msg' + (isOk ? ' ok' : ' bad');
    msg.hidden = !text;
  }

  function getListsSync() {
    const formLists = window.EntryForm && EntryForm.getLists ? EntryForm.getLists() : null;
    if (formLists && Array.isArray(formLists.institutions)) {
      cachedLists = formLists;
      return formLists;
    }
    return cachedLists;
  }

  async function ensureLists() {
    const cur = getListsSync();
    if (cur && Array.isArray(cur.institutions)) return cur;
    if (window.AppStore && AppStore.getLists) {
      try {
        cachedLists = await AppStore.getLists();
        return cachedLists;
      } catch (e) { /* keep null if unavailable */ }
    }
    return null;
  }

  function activeAccounts() {
    const lists = getListsSync();
    if (!lists || !Array.isArray(lists.institutions)) return [];
    return lists.institutions.filter(function (i) { return i && i.active !== false && i.name; });
  }

  function defaultAccountName() {
    const active = activeAccounts();
    if (!active.length) return '';
    const cash = active.filter(function (i) { return i.type === 'Cash'; })[0];
    return (cash && cash.name) || active[0].name || '';
  }

  /** Returns true if active, false if known inactive, null if lists are not loaded yet. */
  function isAccountActive(name) {
    if (!name) return false;
    const lists = getListsSync();
    if (!lists || !Array.isArray(lists.institutions)) return null;
    return activeAccounts().some(function (i) { return i.name === name; });
  }

  function activeInstOptions() {
    const insts = activeAccounts().map(function (i) { return { value: i.name, label: i.name }; });
    return [{ value: '', label: 'Choose an account' }].concat(insts);
  }

  function refreshBell() {
    if (window.NotificationsManager && NotificationsManager.refreshPlans) {
      NotificationsManager.refreshPlans(true);
    }
  }

  function invalidateCaches() {
    if (window.AppStore) {
      AppStore.invalidate(['debts', 'balances', 'reminders']);
    }
    if (window.DashboardView && DashboardView.invalidateCache) DashboardView.invalidateCache();
    if (window.ReportsView && ReportsView.invalidateCache) ReportsView.invalidateCache();
  }

  function validationError(field, message) {
    const e = new Error(message);
    e.details = { field: field };
    return e;
  }

  function formatActionError(e, fallback) {
    if (e && e.code === 'NOT_FOUND') return NOT_FOUND_MSG;
    if (e && e.code === 'SHEET_MISSING') return SHEET_MISSING_MSG;
    return e && e.message ? e.message : fallback;
  }

  async function afterWriteRefresh() {
    invalidateCaches();
    await reload();
    if (walletTab === 'accounts') {
      await loadAccounts(true);
    } else if (window.AppStore && AppStore.getBalances) {
      try {
        const bal = await AppStore.getBalances(todayLocal(), { force: true });
        lastDashBalances = bal || lastDashBalances;
        renderAccounts(bal);
        renderDashCard(lastDashBalances);
      } catch (e) { /* keep loans view responsive if background balance refetch fails */ }
    } else if (typeof Api !== 'undefined') {
      try {
        const bal = await Api.call('getBalances', { asOf: todayLocal() });
        lastDashBalances = bal || lastDashBalances;
        renderAccounts(bal);
        renderDashCard(lastDashBalances);
      } catch (e) { /* ignore */ }
    }
    refreshBell();
  }

  // ---------------------------------------------------------------- Wallet sub-tabs & Accounts view

  function setWalletTab(tab) {
    walletTab = tab === 'loans' ? 'loans' : 'accounts';
    const aPanel = $('wlt-panel-accounts');
    const lPanel = $('wlt-panel-loans');
    const aBtn = $('tab-wlt-accounts');
    const lBtn = $('tab-wlt-loans');
    if (aPanel) aPanel.hidden = walletTab !== 'accounts';
    if (lPanel) lPanel.hidden = walletTab !== 'loans';
    if (aBtn) {
      aBtn.classList.toggle('active', walletTab === 'accounts');
      aBtn.setAttribute('aria-selected', walletTab === 'accounts' ? 'true' : 'false');
    }
    if (lBtn) {
      lBtn.classList.toggle('active', walletTab === 'loans');
      lBtn.setAttribute('aria-selected', walletTab === 'loans' ? 'true' : 'false');
    }
  }

  function renderAccounts(balances) {
    const box = $('wlt-accounts-list');
    if (!box) return;
    box.textContent = '';
    if (!balances || !Array.isArray(balances.institutions)) {
      box.appendChild(make('p', 'muted small', 'Could not load account balances.'));
      return;
    }
    const rows = balances.institutions.filter(function (b) {
      return b.active !== false || Math.abs(b.balance) > 0.005;
    });
    if (!rows.length) {
      box.appendChild(make('p', 'muted small', 'No accounts recorded yet.'));
      return;
    }
    rows.forEach(function (b) {
      const row = make('div', 'list-row' + (b.active === false ? ' is-off' : ''));
      const main = make('div', 'list-main');
      const title = make('div', 'list-title', b.institution);
      if (b.active === false) title.appendChild(make('span', 'chip-off', 'Inactive'));
      main.appendChild(title);

      const prefix = b.type ? b.type + ' \u00B7 ' : '';
      const subText = typeof b.addMoney === 'number'
        ? prefix + 'Added ' + taka(b.addMoney) + ' \u00B7 Income ' + taka(b.income) + ' \u00B7 Expense ' + taka(b.expense)
        : (b.type || 'Account');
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

    if (typeof balances.totalBalance === 'number') {
      const total = make('div', 'total-line');
      total.appendChild(make('span', '', 'Total as of ' + (balances.asOf || todayLocal())));
      total.appendChild(make('span', balances.totalBalance < 0 ? 'neg' : '', taka(balances.totalBalance)));
      box.appendChild(total);
    }
  }

  function beginAccountsLoad(cached, retry) {
    if (activeAccountsLoad) activeAccountsLoad.clear();
    const list = $('wlt-accounts-list');
    activeAccountsLoad = Ui.loadState([list], {
      cached: cached,
      skeleton: ['list'],
      statusTarget: list,
      retry: retry
    });
    return activeAccountsLoad;
  }

  async function loadAccounts(force) {
    const my = ++accountsSeq;
    const asOf = todayLocal();
    const hasStore = typeof AppStore !== 'undefined';
    let loading = null;
    const retry = function () { loadAccounts(true); };
    const applyRes = function (bal) {
      if (my !== accountsSeq) return;
      if (bal && typeof bal === 'object') {
        lastDashBalances = bal;
        renderDashCard(bal);
      }
      renderAccounts(bal);
      if (!navigator.onLine && loading.isCached()) loading.offline();
      else loading.clear();
      if (activeAccountsLoad === loading) activeAccountsLoad = null;
    };
    try {
      const cachedBeforeBoot = hasStore && AppStore.has('balances', asOf);
      loading = beginAccountsLoad(cachedBeforeBoot, retry);
      if (hasStore) await AppStore.waitBootstrap();
      if (my !== accountsSeq) return;
      const cachedNow = hasStore && AppStore.has('balances', asOf);
      if (!cachedBeforeBoot && cachedNow) {
        loading.clear();
        loading = beginAccountsLoad(true, retry);
      }
      const res = hasStore
        ? await AppStore.getBalances(asOf, {
            force: !!force,
            onUpdate: function (fresh) { if (my === accountsSeq) applyRes(fresh); }
          })
        : await Api.call('getBalances', { asOf: asOf });
      if (my !== accountsSeq) return;
      applyRes(res);
    } catch (e) {
      if (my !== accountsSeq) return;
      if (!loading) loading = beginAccountsLoad(false, retry);
      if (!navigator.onLine) loading.offline();
      else loading.fail(retry);
    }
  }

  // ---------------------------------------------------------------- modal form

  function openForm(def) {
    clearBanner();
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
    draftDebtId = '';
    draftPaymentId = '';
    draftPostponementId = '';
  }

  function readForm() {
    const out = {};
    $('db-form').querySelectorAll('[data-key]').forEach(function (el) {
      out[el.dataset.key] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return out;
  }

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
      const wrap = make('div', 'field');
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
        input.maxLength = f.maxLength || 500;
      } else {
        input = document.createElement('input');
        input.type = f.type === 'money' ? 'text' : f.type;
        if (f.type === 'money') input.setAttribute('inputmode', 'decimal');
        if (f.max) input.max = f.max;
        if (f.min) input.min = f.min;
        if (f.maxLength) input.maxLength = f.maxLength;
        if (f.placeholder) input.placeholder = f.placeholder;
      }
      input.id = id;
      input.dataset.key = f.key;
      if (f.disabled) input.disabled = true;
      const v = values[f.key];
      input.value = v === undefined || v === null ? '' : String(v);
      if (f.rerender) input.addEventListener('change', syncDynamicFields);

      const label = make('label', '', f.label);
      label.htmlFor = id;
      wrap.appendChild(label);
      wrap.appendChild(input);
      if (f.hint) wrap.appendChild(make('p', 'muted small db-account-hint', f.hint));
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
    if (!form) return;
    form.querySelectorAll('.ferr').forEach(function (p) { p.textContent = ''; });
    const msgEl = form.querySelector('.bd-msg');
    if (msgEl) msgEl.textContent = '';
    const msg = formatActionError(e, 'Something went wrong.');
    const rawField = e && e.details && e.details.field;
    const field = rawField === 'accountId' ? 'institution' : rawField;
    const target = field ? form.querySelector('.ferr[data-for="' + field + '"]') : null;
    if (target) target.textContent = msg;
    else if (msgEl) msgEl.textContent = msg;
  }

  async function onFormSubmit(ev) {
    ev.preventDefault();
    if (!formDef || formBusy) return;
    if (!navigator.onLine) {
      showFormError({ message: OFFLINE_WRITE_MSG });
      return;
    }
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

  async function debtForm(defaultType, existing) {
    await ensureLists();
    const isEdit = !!existing;
    const type = isEdit ? existing.type : (defaultType || 'Borrowed');
    const hasPayments = isEdit && Number(existing.paymentCount || 0) > 0;
    const existingActive = isEdit ? isAccountActive(existing.institution) : true;
    const startInst = isEdit
      ? (existing.institution || '')
      : defaultAccountName();
    draftDebtId = isEdit ? existing.debtId : newId('dbt');

    openForm({
      title: isEdit ? 'Edit loan' : (type === 'Borrowed' ? 'I borrowed' : 'I lent'),
      submit: isEdit ? 'Save changes' : 'Save loan',
      note: isEdit && hasPayments ? 'Repayments exist, so loan type and account cannot change.' : '',
      values: isEdit
        ? {
          type: existing.type,
          person: existing.person || '',
          institution: startInst,
          amount: existing.amount,
          date: existing.date || '',
          dueDate: existing.dueDate || '',
          notes: existing.notes || ''
        }
        : {
          type: type,
          person: '',
          institution: startInst,
          amount: '',
          date: todayLocal(),
          dueDate: '',
          notes: ''
        },
      fields: function () {
        let instOpts;
        let instHint = '';
        if (isEdit && hasPayments) {
          const inactiveTag = existingActive === false ? ' (Inactive)' : '';
          instOpts = [{ value: existing.institution || '', label: (existing.institution || 'Unknown') + inactiveTag }];
          instHint = 'Repayments exist, so account cannot change.';
        } else if (isEdit && existing.institution && existingActive === false) {
          const activeOpts = activeAccounts().map(function (i) { return { value: i.name, label: i.name }; });
          instOpts = [{ value: existing.institution, label: existing.institution + ' (Inactive)' }].concat(activeOpts);
          instHint = 'This account is turned off. You can keep it or choose another account.';
        } else {
          instOpts = activeInstOptions();
        }
        return [
          {
            key: 'type', label: 'Type', type: 'select', disabled: isEdit,
            options: [
              { value: 'Borrowed', label: 'I borrowed' },
              { value: 'Lent', label: 'I lent' }
            ],
            hint: isEdit ? 'Loan type cannot change.' : ''
          },
          { key: 'person', label: 'Person / Source name', type: 'text', maxLength: 80, placeholder: 'e.g. Rahim, Bank Loan...' },
          { key: 'institution', label: 'Account', type: 'select', disabled: isEdit && hasPayments, options: instOpts, hint: instHint },
          {
            key: 'amount', label: 'Amount (BDT)', type: 'money', placeholder: '0.00',
            hint: isEdit && Number(existing.paidAmount || 0) > 0 ? ('Already paid: ' + taka(existing.paidAmount)) : ''
          },
          { key: 'date', label: 'Date', type: 'date', max: todayLocal() },
          {
            key: 'dueDate', label: 'Due date (optional)', type: 'date', disabled: isEdit,
            hint: isEdit ? 'Due date can only be changed with Postpone or Set due date.' : ''
          },
          { key: 'notes', label: 'Remarks (optional)', type: 'textarea', maxLength: 500 }
        ];
      },
      run: async function (v) {
        const person = String(v.person || '').trim();
        if (!person) throw validationError('person', 'Enter a person or source name.');
        if (person.length > 80) throw validationError('person', 'Person name must be 80 characters or fewer.');

        const sameAccount = isEdit && !!String(existing.institution || '').trim() && String(v.institution || '').trim().toLowerCase() === String(existing.institution || '').trim().toLowerCase();
        if (!isEdit || (!hasPayments && !sameAccount)) {
          if (!v.institution || isAccountActive(v.institution) !== true) {
            throw validationError('institution', 'Choose an account.');
          }
        }

        const amtRes = window.Calc ? Calc.evalExpr(v.amount) : { ok: true, value: Number(v.amount) };
        if (!amtRes.ok || !(amtRes.value > 0)) {
          throw validationError('amount', 'Enter an amount greater than zero.');
        }
        if (isEdit && amtRes.value + 0.0001 < Number(existing.paidAmount || 0)) {
          throw validationError('amount', 'Amount cannot be less than already paid (' + taka(existing.paidAmount) + ').');
        }
        if (!v.date) throw validationError('date', 'Choose a date.');
        const notes = String(v.notes || '');
        if (notes.length > 500) throw validationError('notes', 'Remarks must be 500 characters or fewer.');

        if (isEdit) {
          const body = {
            debtId: existing.debtId,
            person: person,
            amount: amtRes.value,
            date: v.date,
            notes: notes,
            currency: 'BDT'
          };
          if (!hasPayments && !sameAccount) body.institution = v.institution;
          await Api.call('updateDebt', body);
          await afterWriteRefresh();
          Ui.toast('Loan updated');
        } else {
          const body = {
            debtId: draftDebtId || newId('dbt'),
            type: v.type,
            person: person,
            amount: amtRes.value,
            date: v.date,
            institution: v.institution,
            dueDate: v.dueDate || '',
            notes: notes,
            currency: 'BDT'
          };
          await Api.call('addDebt', body);
          await afterWriteRefresh();
          Ui.toast(v.type === 'Borrowed' ? 'Saved borrowed loan' : 'Saved lent loan');
        }
      }
    });
  }

  async function paymentForm(debt) {
    await ensureLists();
    const isBorrowed = debt.type === 'Borrowed';
    const actionName = isBorrowed ? 'I repaid' : 'I got back';
    draftPaymentId = newId('dpay');
    openForm({
      title: actionName + ' \u2014 ' + debt.person,
      submit: actionName,
      note: 'Remaining balance: ' + taka(debt.remainingAmount),
      values: {
        institution: defaultAccountName(),
        amount: debt.remainingAmount > 0 ? debt.remainingAmount : '',
        date: todayLocal(),
        notes: ''
      },
      fields: function () {
        return [
          { key: 'institution', label: 'Account', type: 'select', options: activeInstOptions() },
          { key: 'amount', label: 'Amount (BDT)', type: 'money', placeholder: '0.00' },
          { key: 'date', label: 'Date', type: 'date', min: debt.date || '', max: todayLocal() },
          { key: 'notes', label: 'Remarks (optional)', type: 'textarea', maxLength: 500 }
        ];
      },
      run: async function (v) {
        if (!v.institution || isAccountActive(v.institution) !== true) {
          throw validationError('institution', 'Choose an account.');
        }
        const amtRes = window.Calc ? Calc.evalExpr(v.amount) : { ok: true, value: Number(v.amount) };
        if (!amtRes.ok || !(amtRes.value > 0)) {
          throw validationError('amount', 'Enter an amount greater than zero.');
        }
        const remaining = Number(debt.remainingAmount || 0);
        if (amtRes.value > remaining + 0.0001) {
          throw validationError('amount', 'Payment exceeds remaining loan balance.');
        }
        if (!v.date) {
          throw validationError('date', 'Choose a date.');
        }
        if (debt.date && v.date < debt.date) {
          throw validationError('date', 'Payment date cannot be earlier than the loan date.');
        }
        if (v.date > todayLocal()) {
          throw validationError('date', 'Future date is not allowed.');
        }
        const notes = String(v.notes || '');
        if (notes.length > 500) {
          throw validationError('notes', 'Remarks must be 500 characters or fewer.');
        }
        await Api.call('addDebtPayment', {
          paymentId: draftPaymentId || newId('dpay'),
          debtId: debt.debtId,
          institution: v.institution,
          amount: amtRes.value,
          date: v.date,
          notes: notes,
          currency: 'BDT'
        });
        await afterWriteRefresh();
        Ui.toast(actionName + ' recorded');
      }
    });
  }

  function postponeForm(debt) {
    const isSet = !debt.dueDate;
    draftPostponementId = newId('pst');
    openForm({
      title: isSet ? 'Set due date' : 'Postpone due date',
      submit: isSet ? 'Set due date' : 'Save postponement',
      note: 'Current due date: ' + (debt.dueDate ? fmtDate(debt.dueDate) : 'None set'),
      values: {
        newDueDate: debt.dueDate || '',
        reason: ''
      },
      fields: function () {
        return [
          { key: 'newDueDate', label: 'New due date', type: 'date', min: '2000-01-01', max: '2100-12-31' },
          { key: 'reason', label: 'Reason (optional)', type: 'textarea', maxLength: 500, placeholder: 'Optional note...' }
        ];
      },
      run: async function (v) {
        if (!v.newDueDate) {
          throw validationError('newDueDate', 'New due date is required.');
        }
        if (v.newDueDate < '2000-01-01' || v.newDueDate > '2100-12-31') {
          throw validationError('newDueDate', 'Choose a valid due date.');
        }
        if (v.newDueDate === (debt.dueDate || '')) {
          throw validationError('newDueDate', 'New due date must be different from the current due date.');
        }
        const reason = String(v.reason || '');
        if (reason.length > 500) {
          throw validationError('reason', 'Reason must be 500 characters or fewer.');
        }
        await Api.call('postponeDebt', {
          debtId: debt.debtId,
          newDueDate: v.newDueDate,
          reason: reason,
          postponementId: draftPostponementId || newId('pst')
        });
        if (Array.isArray(openHistories[debt.debtId])) {
          try {
            const hRes = await Api.call('listDebtPostponements', { debtId: debt.debtId });
            openHistories[debt.debtId] = Array.isArray(hRes && hRes.postponements) ? hRes.postponements : [];
          } catch (e) { /* keep existing list if refresh fails */ }
        }
        await afterWriteRefresh();
        Ui.toast(isSet ? 'Due date set' : 'Due date updated');
      }
    });
  }

  async function toggleHistory(debt) {
    clearBanner();
    if (Array.isArray(openHistories[debt.debtId])) {
      delete openHistories[debt.debtId];
      render();
      return;
    }
    if (!navigator.onLine) { showBanner(OFFLINE_WRITE_MSG); return; }
    try {
      const res = await Api.call('listDebtPostponements', { debtId: debt.debtId });
      openHistories[debt.debtId] = Array.isArray(res && res.postponements) ? res.postponements : [];
      render();
    } catch (e) {
      showBanner(formatActionError(e, 'Could not load due-date history.'));
    }
  }

  // ---------------------------------------------------------------- actions (no window.confirm, no setDebtStatus)

  async function removeDebt(debt) {
    clearBanner();
    if (!navigator.onLine) { showBanner(OFFLINE_WRITE_MSG); return; }
    try {
      const res = await Api.call('deleteDebt', { debtId: debt.debtId });
      const payCount = res && Array.isArray(res.paymentIds) ? res.paymentIds.length : 0;
      await afterWriteRefresh();
      const toastMsg = payCount > 0
        ? ('Loan deleted (' + payCount + (payCount === 1 ? ' payment)' : ' payments)'))
        : 'Loan deleted';
      Ui.toast(toastMsg, {
        label: 'Undo',
        run: async function () {
          clearBanner();
          if (!navigator.onLine) { showBanner(OFFLINE_WRITE_MSG); return; }
          try {
            await Api.call('deleteDebt', { debtId: debt.debtId, restore: true });
            await afterWriteRefresh();
            Ui.toast('Restored');
          } catch (e) {
            showBanner(formatActionError(e, 'Could not restore loan.'));
          }
        }
      });
    } catch (e) {
      showBanner(formatActionError(e, 'Could not delete loan.'));
    }
  }

  async function removePayment(debt, p) {
    clearBanner();
    if (!navigator.onLine) { showBanner(OFFLINE_WRITE_MSG); return; }
    try {
      await Api.call('deleteDebtPayment', { paymentId: p.paymentId });
      await afterWriteRefresh();
      Ui.toast('Payment deleted', {
        label: 'Undo',
        run: async function () {
          clearBanner();
          if (!navigator.onLine) { showBanner(OFFLINE_WRITE_MSG); return; }
          try {
            await Api.call('deleteDebtPayment', { paymentId: p.paymentId, restore: true });
            await afterWriteRefresh();
            Ui.toast('Payment restored');
          } catch (e) {
            showBanner(formatActionError(e, 'Could not restore payment.'));
          }
        }
      });
    } catch (e) {
      showBanner(formatActionError(e, 'Could not delete payment.'));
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
    card.dataset.debtId = d.debtId || '';
    if (highlightedDebtId && d.debtId === highlightedDebtId) card.classList.add('pulse-highlight');
    const top = make('div', 'bd-item-top');
    const main = make('div', 'bd-item-main');
    main.appendChild(make('div', 'bd-item-title', d.person));

    const meta = make('div', 'bd-item-meta');
    const typeChip = make('span', 'bd-type ' + (d.type === 'Borrowed' ? 'db-type-borrowed' : 'db-type-lent'),
      d.type === 'Borrowed' ? 'I borrowed' : 'I lent');
    meta.appendChild(typeChip);
    if (d.institution) {
      const accSpan = make('span', 'db-acc-meta', d.institution);
      meta.appendChild(accSpan);
      if (isAccountActive(d.institution) === false) {
        meta.appendChild(make('span', 'chip-off', 'Inactive'));
      }
    }
    if (d.date) meta.appendChild(make('span', '', fmtDate(d.date)));
    if (d.dueDate) meta.appendChild(make('span', d.overdue ? 'neg' : '', 'Due: ' + fmtDate(d.dueDate)));
    main.appendChild(meta);
    top.appendChild(main);

    const chips = make('div', 'db-card-chips');
    const stClass = d.state === 'settled' ? 'bd-st-done' : (d.state === 'overdue' ? 'bd-st-overdue' : (d.state === 'partial' ? 'bd-st-partial' : 'bd-st-planned'));
    chips.appendChild(make('span', 'bd-chip ' + stClass, STATE_LABEL[d.state] || d.state));
    if (d.overdue === true && d.state !== 'settled' && d.state !== 'overdue') {
      chips.appendChild(make('span', 'bd-chip bd-st-overdue', 'Overdue'));
    }
    top.appendChild(chips);
    card.appendChild(top);

    const money = make('div', 'bd-item-money');
    money.appendChild(make('span', '', 'Total ' + taka(d.amount) + ' \u00B7 Paid ' + taka(d.paidAmount)));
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
        const mainP = make('span', 'db-pay-main muted small');
        mainP.appendChild(make('span', '', fmtDate(p.date) + ' \u00B7 ' + taka(p.amount)));
        if (p.institution) {
          mainP.appendChild(make('span', 'db-acc-meta', p.institution));
          if (isAccountActive(p.institution) === false) {
            mainP.appendChild(make('span', 'chip-off', 'Inactive'));
          }
        }
        if (p.notes) {
          mainP.appendChild(make('span', '', '\u2014 ' + p.notes));
        }
        const delP = make('button', 'btn ghost small', '\u00D7');
        delP.type = 'button';
        delP.title = 'Delete payment';
        delP.setAttribute('aria-label', 'Delete payment');
        delP.addEventListener('click', function () { removePayment(d, p); });
        pr.appendChild(mainP);
        pr.appendChild(delP);
        pBox.appendChild(pr);
      });
      card.appendChild(pBox);
    }

    const actions = make('div', 'bd-item-actions');
    if (d.state !== 'settled') {
      const payBtn = make('button', 'btn small primary', d.type === 'Borrowed' ? 'I repaid' : 'I got back');
      payBtn.type = 'button';
      payBtn.addEventListener('click', function () { paymentForm(d); });
      actions.appendChild(payBtn);

      const postBtn = make('button', 'btn small ghost', d.dueDate ? 'Postpone' : 'Set due date');
      postBtn.type = 'button';
      postBtn.addEventListener('click', function () { postponeForm(d); });
      actions.appendChild(postBtn);
    }

    const editBtn = make('button', 'btn small ghost', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', function () { debtForm(d.type, d); });
    actions.appendChild(editBtn);

    const histOpen = Array.isArray(openHistories[d.debtId]);
    const histLabel = d.postponementCount > 0 ? ('History (' + d.postponementCount + ')') : 'History';
    const histBtn = make('button', 'btn small ghost', histLabel);
    histBtn.type = 'button';
    histBtn.setAttribute('aria-expanded', histOpen ? 'true' : 'false');
    histBtn.addEventListener('click', function () { toggleHistory(d); });
    actions.appendChild(histBtn);

    const delBtn = make('button', 'btn small ghost danger-text', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', function () { removeDebt(d); });
    actions.appendChild(delBtn);

    card.appendChild(actions);

    if (histOpen) {
      const hBox = make('div', 'db-hist-box');
      const items = openHistories[d.debtId];
      if (!items.length) {
        hBox.appendChild(make('p', 'muted small db-hist-empty', 'No due-date changes yet.'));
      } else {
        items.forEach(function (h) {
          const hr = make('div', 'db-hist-row');
          const oldLabel = h.oldDueDate ? fmtDate(h.oldDueDate) : 'None set';
          const newLabel = h.newDueDate ? fmtDate(h.newDueDate) : 'None set';
          hr.appendChild(make('div', 'db-hist-dates', oldLabel + ' \u2192 ' + newLabel));
          if (h.reason) hr.appendChild(make('div', 'db-hist-reason', h.reason));
          if (h.postponedAt) hr.appendChild(make('div', 'db-hist-meta', fmtDateTime(h.postponedAt)));
          hBox.appendChild(hr);
        });
      }
      card.appendChild(hBox);
    }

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
        debts.length ? 'No matching loans for this filter.' : 'No loans recorded yet. Add one above!'));
      return;
    }
    shown.forEach(function (d) { list.appendChild(debtCard(d)); });
  }

  function isDashRevealed() {
    return (window.DashboardView && typeof DashboardView.isRevealed === 'function')
      ? DashboardView.isRevealed()
      : true;
  }

  function renderDashCard(bal) {
    if (bal && typeof bal === 'object') lastDashBalances = bal;
    const box = $('dash-debts-body');
    if (!box) return;
    box.textContent = '';
    const visible = isDashRevealed();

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
      const amt = make('div', 'bd-dash-amt ' + (visible ? (d.type === 'Borrowed' ? 'neg' : 'pos') : 'is-masked'),
        visible ? taka(d.remainingAmount) : MASKED_AMOUNT);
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
    clearBanner();
    const hasStore = typeof AppStore !== 'undefined';
    let loading = null;
    let hasCachedData = false;
    const retry = function () { reload(true); };
    const applyRes = async function (res) {
      if (my !== loadSeq) return;
      await ensureLists();
      if (my !== loadSeq) return;
      debts = Array.isArray(res && res.debts) ? res.debts : [];
      totals = (res && res.totals) || null;
      if ($('db-summary')) $('db-summary').hidden = false;
      render();
      if (highlightedDebtId) {
        const hi = Array.prototype.find.call(
          document.querySelectorAll('#db-list [data-debt-id]'),
          function (el) { return el.dataset.debtId === highlightedDebtId; }
        );
        if (hi && typeof hi.scrollIntoView === 'function') {
          hi.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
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
      await applyRes(res);
    } catch (e) {
      if (my !== loadSeq) return;
      if (!loading) loading = beginDebtLoad(false, retry);
      if (!navigator.onLine) loading.offline();
      else loading.fail(retry);
      if (!hasCachedData && $('db-summary')) $('db-summary').hidden = true;
    }
  }

  async function loadDashCard(bal) {
    if (bal && typeof bal === 'object') lastDashBalances = bal;
    renderDashCard(lastDashBalances);
    if (!Api.getToken()) return;
    if (!navigator.onLine && !(window.AppStore && AppStore.has('debts'))) return;
    if (openingDebt) return;
    const wlt = $('view-wallet');
    if (wlt && !wlt.hidden && walletTab === 'loans' && (debts.length || activeDebtLoad)) return;
    await reload(false);
  }

  /** Reads ?debt=ID once before login, saves valid IDs, and removes only ?debt= from the URL. */
  function captureLink() {
    try {
      const params = new URLSearchParams(window.location.search);
      const id = params.get('debt');
      if (id === null) return;
      if (DEBT_ID_RE.test(id)) sessionStorage.setItem(DEBT_LINK_KEY, id);
      params.delete('debt');
      const qs = params.toString();
      const clean = window.location.pathname + (qs ? '?' + qs : '') + window.location.hash;
      window.history.replaceState(null, '', clean);
    } catch (e) { /* storage or history blocked: link simply does nothing */ }
  }

  /** After login: opens Wallet > Loans focused on a waiting ?debt= reminder link. */
  function openDebtLink() {
    let id = '';
    try {
      id = sessionStorage.getItem(DEBT_LINK_KEY) || '';
      sessionStorage.removeItem(DEBT_LINK_KEY);
    } catch (e) {
      return Promise.resolve();
    }
    if (!id || !DEBT_ID_RE.test(id)) return Promise.resolve();
    return openDebt(id);
  }

  /** Switches to Wallet > Loans, loads loans, and scrolls/highlights one loan card. */
  async function openDebt(id) {
    if (!id || !DEBT_ID_RE.test(id)) return;
    openingDebt = true;
    try {
      highlightedDebtId = id;
      setWalletTab('loans');
      if (filterMode !== 'all') {
        filterMode = 'all';
        document.querySelectorAll('.db-filter-btn').forEach(function (b) {
          b.classList.toggle('active', b.dataset.filter === 'all');
        });
      }
      window.dispatchEvent(new CustomEvent('goto-view', { detail: 'wallet' }));
      if (window.AppStore && AppStore.waitBootstrap) await AppStore.waitBootstrap();
      await reload(false);
      const card = Array.prototype.find.call(
        document.querySelectorAll('#db-list [data-debt-id]'),
        function (el) { return el.dataset.debtId === id; }
      );
      if (!card) {
        highlightedDebtId = '';
        showBanner(NOT_FOUND_MSG);
        Ui.toast(NOT_FOUND_MSG, null, 'warn');
        return;
      }
      if (typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      card.classList.remove('pulse-highlight');
      void card.offsetWidth;
      card.classList.add('pulse-highlight');
      highlightedDebtId = '';
    } finally {
      openingDebt = false;
    }
  }

  function show(force) {
    if (!openingDebt) highlightedDebtId = '';
    const f = force === true;
    if (walletTab === 'loans') return reload(f);
    return loadAccounts(f);
  }

  function clear() {
    debts = [];
    totals = null;
    cachedLists = null;
    lastDashBalances = null;
    highlightedDebtId = '';
    loadSeq++;
    accountsSeq++;
    if (activeDebtLoad) activeDebtLoad.clear();
    activeDebtLoad = null;
    if (activeAccountsLoad) activeAccountsLoad.clear();
    activeAccountsLoad = null;
    clearBanner();
    Object.keys(openHistories).forEach(function (k) { delete openHistories[k]; });
    setWalletTab('accounts');
    if ($('wlt-accounts-list')) $('wlt-accounts-list').textContent = '';
    if ($('db-list')) $('db-list').textContent = '';
    if ($('db-summary')) $('db-summary').textContent = '';
    if ($('dash-debts-body')) $('dash-debts-body').textContent = '';
    try { closeForm(); } catch (e) { /* ignore */ }
  }

  function init() {
    if (wired) return;
    wired = true;
    captureLink();
    const tAcc = $('tab-wlt-accounts');
    const tLon = $('tab-wlt-loans');
    if (tAcc) tAcc.addEventListener('click', function () { highlightedDebtId = ''; setWalletTab('accounts'); loadAccounts(false); });
    if (tLon) tLon.addEventListener('click', function () { highlightedDebtId = ''; setWalletTab('loans'); reload(false); });
    const manageBtn = $('wlt-manage-accounts');
    if (manageBtn) {
      manageBtn.addEventListener('click', function () {
        window.dispatchEvent(new CustomEvent('goto-view', { detail: 'settings' }));
        setTimeout(function () {
          const inp = $('set-ins-name');
          if (inp && typeof inp.scrollIntoView === 'function') inp.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 60);
      });
    }
    const addB = $('db-add-borrowed');
    const addL = $('db-add-lent');
    if (addB) addB.addEventListener('click', function () { debtForm('Borrowed', null); });
    if (addL) addL.addEventListener('click', function () { debtForm('Lent', null); });
    const form = $('db-form');
    if (form) form.addEventListener('submit', onFormSubmit);
    const dlg = $('db-dialog');
    if (dlg) {
      dlg.addEventListener('click', function (e) { if (e.target === dlg) closeForm(); });
      dlg.addEventListener('close', function () {
        formDef = null;
        amountCalc = null;
        draftDebtId = '';
        draftPaymentId = '';
        draftPostponementId = '';
      });
    }
    document.querySelectorAll('.db-filter-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        clearBanner();
        highlightedDebtId = '';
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
        setWalletTab('loans');
        window.dispatchEvent(new CustomEvent('goto-view', { detail: 'wallet' }));
      });
    }
  }

  const api = {
    init: init,
    show: show,
    clear: clear,
    reload: reload,
    loadAccounts: loadAccounts,
    setWalletTab: setWalletTab,
    loadDashCard: loadDashCard,
    renderDashCard: renderDashCard,
    openDebt: openDebt,
    openDebtLink: openDebtLink
  };
  if (typeof window !== 'undefined') window.DebtsView = api;
  return api;
})();
