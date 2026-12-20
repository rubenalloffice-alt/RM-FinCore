/**
 * The Add/Edit Entry form: loads the dropdown lists, adapts the fields to
 * the entry type (Income, Expense, Add Money, Transfer), supports 1..20
 * repeatable lines under one shared header, shows live Calc / BDT totals,
 * and saves single entries (addEntry / updateEntry), atomic batches
 * (addEntryBatch), or transfers (addTransfer).
 *
 * The same client-generated entryId / batchRequestId / transferRequestId is
 * reused across retries of the same submission so lost-connection retries
 * never create duplicates. Offline: a multi-line or transfer entry is saved
 * as ONE Queue item keyed by requestId and sent later by Sync.
 */
const EntryForm = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const NO_CAT_TYPES = ['Add Money', 'Deposit', 'Withdrawal'];
  const LEGACY_TYPES = ['Deposit', 'Withdrawal'];
  const HEADER_FIELDS = ['date', 'currency', 'rate', 'institution', 'fromAccount', 'toAccount', 'note', 'planId', 'fee', 'feeCategory', 'lines'];
  const SINGLE_LINE_FIELDS = ['category', 'amount', 'details'];
  const MAX_LINES = 20;
  const MAX_DETAILS = 5000;
  const LISTS_KEY = 'ft_lists';   // localStorage: minimal names/types/codes/lastRate only (never amounts/plans)

  let lists = null;            // { categories, institutions, currencies } from the server
  let planGroups = [];         // [{ budgetId, name, items }] for G1 dropdown
  let type = 'Expense';        // currently selected entry type
  let legacyType = '';         // 'Deposit' | 'Withdrawal' only while editing a legacy row
  let legacyOriginalInst = ''; // preserves legacy row's original account on edit
  let mode = 'add';            // 'add', 'edit', or 'edit-offline'
  let entryId = '';            // client id for 1-line submission
  let batchRequestId = '';     // alphanumeric 8-40 char requestId for 2..20 line submission
  let transferRequestId = '';  // alphanumeric 8-40 char requestId for addTransfer submission
  let transferFeeOpen = false; // whether optional Transfer fee controls are shown
  let offlineKey = '';         // IndexedDB key while editing an existing offline queue item
  let planId = '';             // plan item this entry is linked to ('' = none)
  let planTitle = '';          // its name, for the banner
  let saving = false;          // blocks double taps
  let inited = false;          // init() runs only once
  let loadPromise = null;      // shares one in-flight load between callers
  let loadSeq = 0;             // monotonic counter preventing stale list overwrites
  let planLoadSeq = 0;
  let activeEntryLoad = null;
  let tAmtCalc = null;         // Calc controller on #t-amount
  let tFeeCalc = null;         // Calc controller on #t-fee
  let nextLineUid = 1;         // unique per-row DOM suffix for non-zero lines
  const lines = [];            // [{ uid, rowEl, headEl, headTitleEl, removeBtn, catWrap, catLabelEl, catEl, catErrEl, amtWrap, amtLabelEl, amtEl, amtErrEl, detWrap, detLabelEl, detEl, detErrEl, calc }]

  /** Makes lowercase hex of N random bytes using Web Crypto. */
  function randomHex(byteCount) {
    const bytes = new Uint8Array(byteCount);
    crypto.getRandomValues(bytes);
    let hex = '';
    bytes.forEach(function (b) { hex += b.toString(16).padStart(2, '0'); });
    return hex;
  }

  /** Makes a new random single entry id (letters and digits, 33 chars). */
  function newId() {
    return 'e' + randomHex(16);
  }

  /** Makes a new batch requestId (letters and digits only, 25 chars, matches ^[A-Za-z0-9]{8,40}$). */
  function newBatchId() {
    return 'b' + randomHex(12);
  }

  /** Makes a new transfer requestId (letters and digits only, 25 chars, matches ^[A-Za-z0-9]{8,40}$). */
  function newTransferId() {
    return 'r' + randomHex(12);
  }

  /** Today's date on this device as yyyy-mm-dd. */
  function todayLocal() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** Turns Bangla digits into 0-9. */
  function toAsciiDigits(text) {
    return String(text).replace(/[\u09E6-\u09EF]/g, function (ch) {
      return String(ch.charCodeAt(0) - 0x09E6);
    });
  }

  /** Reads a positive-looking number or math expression from text; NaN when invalid. */
  function parseNumber(text) {
    if (window.Calc) {
      const res = Calc.evalExpr(text);
      return res.ok ? res.value : NaN;
    }
    const s = toAsciiDigits(text).replace(/[,\s]/g, '');
    if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return Number(s);
  }

  /** Asks the app shell to show another tab. */
  function gotoView(name) {
    window.dispatchEvent(new CustomEvent('goto-view', { detail: name }));
  }

  /** Creates an element with optional class and text. */
  function makeEl(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  /** Shows or clears the error text under one header/Transfer field. */
  function setFieldError(field, text) {
    let el = null;
    if (type === 'Transfer') {
      el = document.querySelector('#transfer-fields .ferr[data-for="' + field + '"]') ||
        document.querySelector('#form-entry .ferr[data-for="' + field + '"]');
    } else {
      el = document.querySelector('#form-entry .ferr[data-for="' + field + '"]');
    }
    if (el) el.textContent = text || '';
  }

  /** Shows or clears the error text under one line's field. */
  function setLineError(idx, field, text) {
    const line = lines[idx];
    if (!line) return;
    if (field === 'category') line.catErrEl.textContent = text || '';
    else if (field === 'amount') line.amtErrEl.textContent = text || '';
    else if (field === 'details') line.detErrEl.textContent = text || '';
  }

  /** Clears every header, Transfer, and line field error plus the general message. */
  function clearErrors() {
    HEADER_FIELDS.concat(SINGLE_LINE_FIELDS).forEach(function (f) { setFieldError(f, ''); });
    document.querySelectorAll('#transfer-fields .ferr, #form-entry > .grid2 .ferr, #field-currency-row .ferr, #field-plan .ferr').forEach(function (el) {
      el.textContent = '';
    });
    lines.forEach(function (l) {
      l.catErrEl.textContent = '';
      l.amtErrEl.textContent = '';
      l.detErrEl.textContent = '';
    });
    const entryMsg = $('entry-msg');
    if (entryMsg) {
      entryMsg.className = 'msg';
      entryMsg.textContent = '';
    }
  }

  /** Replaces the options of a select element. */
  function fillSelect(select, options, placeholder) {
    select.innerHTML = '';
    if (placeholder !== null) {
      const first = document.createElement('option');
      first.value = '';
      first.textContent = placeholder;
      select.appendChild(first);
    }
    options.forEach(function (o) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    });
  }

  /** Fills the Category select inside one line controller while preserving any matching value. */
  function fillLineCategoryOptions(line) {
    if (!line || !lists) return;
    const prev = line.catEl.value;
    const cats = lists.categories
      .filter(function (c) { return c.type === type; })
      .map(function (c) { return { value: c.name, label: c.name }; });
    fillSelect(line.catEl, cats, 'Choose a category');
    if (prev && cats.some(function (o) { return o.value === prev; })) {
      line.catEl.value = prev;
    }
  }

  /** Builds and attaches one line controller row (with its own Calc instance). */
  function createLineController() {
    const uid = nextLineUid++;
    const rowEl = makeEl('div', 'entry-line-row');

    const headEl = makeEl('div', 'entry-line-head');
    const headTitleEl = makeEl('span', 'entry-line-num', 'Line ' + (lines.length + 1));
    const removeBtn = makeEl('button', 'btn ghost small danger-text btn-remove-line', 'Remove');
    removeBtn.type = 'button';
    headEl.appendChild(headTitleEl);
    headEl.appendChild(removeBtn);
    rowEl.appendChild(headEl);

    const gridEl = makeEl('div', 'entry-line-grid');

    const catWrap = makeEl('div', 'field entry-line-cat-wrap');
    const catLabelEl = makeEl('label', '', 'Category');
    const catEl = document.createElement('select');
    catEl.className = 'line-category';
    const catErrEl = makeEl('p', 'ferr line-ferr');
    catWrap.appendChild(catLabelEl);
    catWrap.appendChild(catEl);
    catWrap.appendChild(catErrEl);

    const amtWrap = makeEl('div', 'field entry-line-amt-wrap');
    const amtLabelEl = makeEl('label', '', 'Amount');
    const amtEl = document.createElement('input');
    amtEl.type = 'text';
    amtEl.inputMode = 'decimal';
    amtEl.placeholder = '0.00';
    amtEl.className = 'line-amount';
    const amtErrEl = makeEl('p', 'ferr line-ferr');
    amtWrap.appendChild(amtLabelEl);
    amtWrap.appendChild(amtEl);
    amtWrap.appendChild(amtErrEl);

    gridEl.appendChild(catWrap);
    gridEl.appendChild(amtWrap);
    rowEl.appendChild(gridEl);

    const detWrap = makeEl('div', 'field entry-line-det-wrap');
    const detLabelEl = makeEl('label', '', 'Details');
    const detEl = document.createElement('textarea');
    detEl.rows = 2;
    detEl.maxLength = MAX_DETAILS;
    detEl.placeholder = 'Where, why, who...';
    detEl.className = 'line-details';
    const detErrEl = makeEl('p', 'ferr line-ferr');
    detWrap.appendChild(detLabelEl);
    detWrap.appendChild(detEl);
    detWrap.appendChild(detErrEl);
    rowEl.appendChild(detWrap);

    let calc = null;
    if (window.Calc) {
      calc = Calc.attach(amtEl, {
        errorEl: amtErrEl,
        positiveMsg: 'Enter an amount greater than zero.',
        onValueChange: updatePreview
      });
    } else {
      amtEl.addEventListener('input', updatePreview);
    }

    const ctrl = {
      uid: uid,
      rowEl: rowEl,
      headEl: headEl,
      headTitleEl: headTitleEl,
      removeBtn: removeBtn,
      catWrap: catWrap,
      catLabelEl: catLabelEl,
      catEl: catEl,
      catErrEl: catErrEl,
      amtWrap: amtWrap,
      amtLabelEl: amtLabelEl,
      amtEl: amtEl,
      amtErrEl: amtErrEl,
      detWrap: detWrap,
      detLabelEl: detLabelEl,
      detEl: detEl,
      detErrEl: detErrEl,
      calc: calc
    };

    removeBtn.addEventListener('click', function () {
      const idx = lines.indexOf(ctrl);
      if (idx !== -1) removeLine(idx);
    });

    return ctrl;
  }

  /** Synchronizes IDs, accessibility labels, visibility, and running totals across lines[]. */
  function syncLinesUI() {
    const isMulti = lines.length > 1;
    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;

    lines.forEach(function (line, i) {
      const isFirst = i === 0;
      line.rowEl.dataset.lineIndex = String(i);
      line.rowEl.className = 'entry-line-row' + (isMulti ? ' is-multi' : '') + (hideCat ? ' is-no-cat' : '');
      line.headEl.hidden = !isMulti;
      line.headTitleEl.textContent = 'Line ' + (i + 1);
      line.removeBtn.hidden = !isMulti || mode === 'edit';
      line.removeBtn.setAttribute('aria-label', 'Remove line ' + (i + 1));

      line.catWrap.hidden = hideCat;
      line.catWrap.id = isFirst ? 'field-category' : '';

      const catId = isFirst ? 'f-category' : ('f-line-cat-' + line.uid);
      const amtId = isFirst ? 'f-amount' : ('f-line-amt-' + line.uid);
      const detId = isFirst ? 'f-details' : ('f-line-det-' + line.uid);

      line.catLabelEl.htmlFor = catId;
      line.catEl.id = catId;
      line.catErrEl.dataset.for = isFirst ? 'category' : ('line-cat-' + i);

      line.amtLabelEl.htmlFor = amtId;
      line.amtEl.id = amtId;
      line.amtErrEl.dataset.for = isFirst ? 'amount' : ('line-amt-' + i);

      line.detLabelEl.htmlFor = detId;
      line.detEl.id = detId;
      line.detEl.rows = isMulti ? 2 : 3;
      line.detErrEl.dataset.for = isFirst ? 'details' : ('line-det-' + i);
    });

    const isTransfer = type === 'Transfer';
    const lineBar = $('entry-line-bar');
    if (lineBar) lineBar.hidden = isTransfer || mode === 'edit' || !!legacyType;
    const addBtn = $('btn-add-line');
    if (addBtn) addBtn.disabled = lines.length >= MAX_LINES;
    const limitHint = $('entry-line-limit-hint');
    if (limitHint) limitHint.hidden = lines.length < MAX_LINES;
    const multiLineHint = $('entry-multi-line-hint');
    if (multiLineHint) multiLineHint.hidden = isTransfer || !isMulti || mode === 'edit' || !!legacyType;

    applyMode();
    updatePreview();
  }

  /** Clears plan controls when expanding from 1 line to 2+ lines. */
  function clearSingleLineExtras() {
    clearPlan();
    setFieldError('planId', '');
  }

  /** Appends one line (up to MAX_LINES = 20) and optionally moves focus to its first input. */
  function addLine(initialData, opts) {
    if (lines.length >= MAX_LINES || (mode === 'edit' && lines.length >= 1)) return null;
    if (lines.length === 1 && !(opts && opts.keepExtras)) {
      clearSingleLineExtras();
    }
    const ctrl = createLineController();
    $('entry-lines').appendChild(ctrl.rowEl);
    lines.push(ctrl);
    fillLineCategoryOptions(ctrl);
    if (initialData) {
      if (initialData.category && NO_CAT_TYPES.indexOf(type) === -1) ctrl.catEl.value = initialData.category;
      if (initialData.amount !== undefined && initialData.amount !== null && initialData.amount !== '') {
        ctrl.amtEl.value = String(initialData.amount);
      }
      if (initialData.details !== undefined && initialData.details !== null) {
        ctrl.detEl.value = String(initialData.details);
      }
      if (ctrl.calc) ctrl.calc.updateLive();
    }
    syncLinesUI();
    if (opts && opts.focus) {
      const target = NO_CAT_TYPES.indexOf(type) === -1 ? ctrl.catEl : ctrl.amtEl;
      if (target) target.focus();
    }
    return ctrl;
  }

  /** Removes one line by index and cleanly detaches its Calc handlers/DOM. */
  function removeLine(index) {
    if (lines.length <= 1 || mode === 'edit') return;
    const ctrl = lines[index];
    if (!ctrl) return;
    const wasTwo = lines.length === 2;
    if (ctrl.calc && ctrl.calc.destroy) ctrl.calc.destroy();
    if (ctrl.rowEl.parentNode) ctrl.rowEl.parentNode.removeChild(ctrl.rowEl);
    lines.splice(index, 1);
    syncLinesUI();
    if (wasTwo && lines.length === 1) refreshPlanChoices();
  }

  /** Collapses extra rows down to line 0 cleanly without leaking listeners. */
  function trimToSingleLine() {
    while (lines.length > 1) {
      const idx = lines.length - 1;
      const ctrl = lines[idx];
      if (ctrl.calc && ctrl.calc.destroy) ctrl.calc.destroy();
      if (ctrl.rowEl.parentNode) ctrl.rowEl.parentNode.removeChild(ctrl.rowEl);
      lines.pop();
    }
    if (!lines.length) addLine(null, { keepExtras: true });
    syncLinesUI();
  }

  /** Text of the save button for the current mode. */
  function saveLabel() {
    if (mode === 'edit') return 'Update entry';
    if (mode === 'edit-offline') return 'Save changes';
    if (type === 'Transfer') return 'Save transfer';
    return 'Save entry';
  }

  function isOfflinePlanRestricted() {
    return !navigator.onLine || !Api.getToken();
  }

  function refreshPlanVisibility() {
    const offlineRestricted = isOfflinePlanRestricted();
    const hidePlan = type === 'Transfer' || lines.length > 1;
    const wrap = $('field-plan');
    const sel = $('f-plan');
    const offlineMsg = $('plan-offline-msg');
    if (hidePlan) {
      if (wrap) wrap.hidden = true;
      if (offlineMsg) offlineMsg.hidden = true;
      return;
    }
    if (offlineRestricted) {
      if (wrap) wrap.hidden = true;
      if (sel) sel.hidden = true;
      if (offlineMsg) offlineMsg.hidden = mode !== 'add';
    } else {
      if (sel) sel.hidden = false;
      if (offlineMsg) offlineMsg.hidden = true;
    }
  }

  /** Updates the title, the save button, plan visibility, and the cancel button for the mode. */
  function applyMode() {
    if (mode === 'edit') {
      $('form-title').textContent = 'Edit entry';
      $('btn-cancel-edit').textContent = 'Cancel edit';
      $('btn-cancel-edit').hidden = false;
      if ($('btn-discard-offline')) $('btn-discard-offline').hidden = true;
    } else if (mode === 'edit-offline') {
      $('form-title').textContent = 'Edit offline entry (Draft)';
      $('btn-cancel-edit').textContent = 'Cancel';
      $('btn-cancel-edit').hidden = false;
      if ($('btn-discard-offline')) $('btn-discard-offline').hidden = false;
    } else {
      $('form-title').textContent = 'Add entry';
      $('btn-cancel-edit').hidden = true;
      if ($('btn-discard-offline')) $('btn-discard-offline').hidden = true;
    }
    const transferBtn = document.querySelector('#seg-type .seg-btn[data-type="Transfer"]');
    if (transferBtn) transferBtn.disabled = mode === 'edit';
    $('btn-save').textContent = saveLabel();
    refreshPlanVisibility();
  }

  /** Mutually disables the chosen From/To account option in the counterpart select (Q2). */
  function syncTransferAccountLocks() {
    const fromSel = $('t-from');
    const toSel = $('t-to');
    if (!fromSel || !toSel) return;
    const fromVal = fromSel.value;
    const toVal = toSel.value;
    Array.prototype.forEach.call(toSel.options, function (opt) {
      opt.disabled = !!(opt.value && fromVal && opt.value === fromVal);
    });
    Array.prototype.forEach.call(fromSel.options, function (opt) {
      opt.disabled = !!(opt.value && toVal && opt.value === toVal);
    });
  }

  /** Shows or hides the optional Transfer fee inputs; closing clears fee values cleanly. */
  function setTransferFeeOpen(open) {
    transferFeeOpen = !!open;
    const grp = $('transfer-fee-group');
    const btn = $('btn-toggle-fee');
    if (grp) grp.hidden = !transferFeeOpen;
    if (btn) btn.textContent = transferFeeOpen ? 'Remove fee' : '+ Add fee';
    if (!transferFeeOpen) {
      if ($('t-fee')) $('t-fee').value = '';
      if (tFeeCalc) tFeeCalc.updateLive();
      if ($('t-fee-cat')) $('t-fee-cat').value = '';
      setFieldError('fee', '');
      setFieldError('feeCategory', '');
    }
    updateTransferPreview();
  }

  /** Populates Transfer account and fee category dropdowns (#t-fee-cat starts empty per Q1). */
  function populateTransferDropdowns(opts) {
    if (!lists) return;
    const reset = !!(opts && opts.reset);
    const fromSel = $('t-from');
    const toSel = $('t-to');
    const feeCatSel = $('t-fee-cat');
    const insts = lists.institutions.map(function (i) { return { value: i.name, label: i.name }; });
    const prevFrom = !reset && fromSel ? fromSel.value : '';
    const prevTo = !reset && toSel ? toSel.value : '';
    const prevFeeCat = !reset && feeCatSel ? feeCatSel.value : '';

    if (fromSel) {
      fillSelect(fromSel, insts, 'Choose an account');
      if (prevFrom && insts.some(function (o) { return o.value === prevFrom; })) {
        fromSel.value = prevFrom;
      } else if (mode === 'add') {
        fromSel.value = defaultAccountName();
      }
    }
    if (toSel) {
      fillSelect(toSel, insts, 'Choose an account');
      if (prevTo && insts.some(function (o) { return o.value === prevTo; })) {
        toSel.value = prevTo;
      } else {
        toSel.value = '';
      }
    }
    syncTransferAccountLocks();

    if (feeCatSel) {
      const expCats = lists.categories
        .filter(function (c) { return c.type === 'Expense'; })
        .map(function (c) { return { value: c.name, label: c.name }; });
      fillSelect(feeCatSel, expCats, 'Choose a category');
      if (prevFeeCat && expCats.some(function (o) { return o.value === prevFeeCat; })) {
        feeCatSel.value = prevFeeCat;
      } else {
        feeCatSel.value = '';
      }
    }
  }

  /** Updates the live Transfer balance-effect preview (#transfer-preview). */
  function updateTransferPreview() {
    const el = $('transfer-preview');
    if (!el) return;
    if (type !== 'Transfer') {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    const amt = $('t-amount') ? parseNumber($('t-amount').value) : NaN;
    const feeRaw = transferFeeOpen && $('t-fee') ? $('t-fee').value.trim() : '';
    const fee = feeRaw ? parseNumber(feeRaw) : 0;
    if (!(amt > 0) || (feeRaw && (!isFinite(fee) || fee < 0))) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    const fromName = ($('t-from') && $('t-from').value) || 'From';
    const toName = ($('t-to') && $('t-to').value) || 'To';
    const outTotal = Math.round((amt + (fee > 0 ? fee : 0)) * 100) / 100;
    el.textContent = fromName + ': -\u09F3 ' + Ui.money(outTotal) +
      (fee > 0 ? ' (incl. fee)' : '') +
      ' \u00B7 ' + toName + ': +\u09F3 ' + Ui.money(amt);
    el.hidden = false;
  }

  /** Returns first active Cash-type account name, falling back to first active account. */
  function defaultAccountName() {
    if (!lists || !Array.isArray(lists.institutions) || !lists.institutions.length) return '';
    const cash = lists.institutions.filter(function (i) { return i.type === 'Cash'; })[0];
    return (cash && cash.name) || lists.institutions[0].name || '';
  }

  /** Sets #f-institution to name if active in options, else optionally falls back to defaultAccountName(). */
  function setAccountValue(name, fallbackDefault) {
    const instSel = $('f-institution');
    if (!instSel) return;
    const hit = name && Array.prototype.some.call(instSel.options, function (o) {
      return o.value === name;
    });
    if (hit) instSel.value = name;
    else if (fallbackDefault) instSel.value = defaultAccountName();
  }

  /** Rebuilds category, account, and plan choices for the current type across all lines. */
  function refreshChoices() {
    if (!lists) return;
    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;
    lines.forEach(function (line) {
      line.catWrap.hidden = hideCat;
      fillLineCategoryOptions(line);
    });

    const instSel = $('f-institution');
    const prevInst = instSel ? instSel.value : '';
    const insts = lists.institutions.map(function (i) { return { value: i.name, label: i.name }; });
    fillSelect(instSel, insts, 'Choose an account');
    $('lbl-institution').textContent = 'Account';
    if (prevInst && insts.some(function (o) { return o.value === prevInst; })) {
      instSel.value = prevInst;
    } else if (mode === 'add') {
      instSel.value = defaultAccountName();
    }
    populateTransferDropdowns();
    refreshPlanChoices();
  }

  /** Populates the G1 grouped Budget Plan dropdown with items matching current type. */
  function refreshPlanChoices() {
    const wrap = $('field-plan');
    const sel = $('f-plan');
    if (!wrap || !sel) return;
    if (type === 'Transfer' || lines.length > 1) {
      sel.textContent = '';
      wrap.hidden = true;
      refreshPlanVisibility();
      return;
    }
    if (isOfflinePlanRestricted()) {
      if (mode !== 'edit' && mode !== 'edit-offline') {
        planId = '';
        planTitle = '';
        showPlanBanner();
      }
      sel.textContent = '';
      refreshPlanVisibility();
      return;
    }
    sel.textContent = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = 'None (not linked to a plan)';
    sel.appendChild(noneOpt);

    let count = 0;
    let hasCurrent = false;
    planGroups.forEach(function (g) {
      const items = (g.items || []).filter(function (it) {
        if (it.isDeleted || it.type !== type) return false;
        if (it.planId === planId) return true;
        return it.state !== 'done' && it.state !== 'skipped';
      });
      if (!items.length) return;
      const og = document.createElement('optgroup');
      og.label = g.name || 'Budget';
      items.forEach(function (it) {
        const opt = document.createElement('option');
        opt.value = it.planId;
        const left = it.remaining > 0 ? it.remaining : it.plannedAmount;
        opt.textContent = it.title + ' (৳ ' + Ui.money(left) + (it.state === 'done' ? ' · done' : ' left') + ')';
        og.appendChild(opt);
        count++;
        if (it.planId === planId) hasCurrent = true;
      });
      sel.appendChild(og);
    });

    if (planId && !hasCurrent) {
      const opt = document.createElement('option');
      opt.value = planId;
      opt.textContent = planTitle || 'Linked plan item';
      sel.appendChild(opt);
      count++;
    }
    sel.value = planId || '';
    refreshPlanVisibility();
    wrap.hidden = count === 0;
  }

  function findPlanInGroups(id) {
    for (let i = 0; i < planGroups.length; i++) {
      const hit = (planGroups[i].items || []).filter(function (it) { return it.planId === id; })[0];
      if (hit) return hit;
    }
    return null;
  }

  function onPlanSelect() {
    const sel = $('f-plan');
    if (!sel || lines.length > 1) return;
    const picked = sel.value;
    if (!picked) {
      clearPlan();
      return;
    }
    const item = findPlanInGroups(picked);
    planId = picked;
    planTitle = item ? item.title : (sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : 'plan item');
    showPlanBanner();
    if (item && lines[0]) {
      const l0 = lines[0];
      if (!l0.amtEl.value.trim()) {
        const amt = item.remaining > 0 ? item.remaining : item.plannedAmount;
        l0.amtEl.value = String(amt);
        if (l0.calc) l0.calc.updateLive();
        updatePreview();
      }
      if (NO_CAT_TYPES.indexOf(type) === -1 && !l0.catEl.value && item.category) {
        l0.catEl.value = item.category;
      }
      setAccountValue(item.institution, false);
      if (!l0.detEl.value.trim()) {
        l0.detEl.value = item.title || '';
      }
    }
  }

  /** Fills the currency dropdown once the lists are loaded. */
  function refreshCurrencies() {
    const opts = lists.currencies.map(function (c) { return { value: c.code, label: c.code + ' - ' + c.name }; });
    fillSelect($('f-currency'), opts, null);
    $('f-currency').value = 'BDT';
    onCurrencyChange();
  }

  /** Shows inline rate=1 confirmation only for non-Transfer foreign-currency rate === 1. */
  function syncRateConfirm() {
    const box = $('field-rate-confirm');
    const chk = $('f-rate-confirm');
    const code = $('f-currency') ? $('f-currency').value : 'BDT';
    const rateVal = code !== 'BDT' && $('f-rate') ? parseNumber($('f-rate').value) : NaN;
    const show = type !== 'Transfer' && code !== 'BDT' && rateVal === 1;
    if (box) box.hidden = !show;
    if (!show && chk) chk.checked = false;
  }

  /** Shows the rate field for foreign currencies and pre-fills the last rate. */
  function onCurrencyChange() {
    if (!lists) return;
    const code = $('f-currency').value;
    const foreign = code !== 'BDT';
    $('field-rate').hidden = !foreign;
    if ($('f-rate-confirm')) $('f-rate-confirm').checked = false;
    if (foreign) {
      const cur = lists.currencies.filter(function (c) { return c.code === code; })[0];
      $('f-rate').value = cur && cur.lastRate ? String(cur.lastRate) : '';
    } else {
      $('f-rate').value = '';
    }
    syncRateConfirm();
    updatePreview();
  }

  /** Computes the sum across all typed line amounts (using Calc helper). */
  function sumLinesAmount() {
    let total = 0;
    lines.forEach(function (l) {
      const v = parseNumber(l.amtEl.value);
      if (isFinite(v) && v > 0) total += v;
    });
    return Math.round(total * 100) / 100;
  }

  /** Updates the foreign-currency "= BDT" preview and multi-line running total bar. */
  function updatePreview() {
    syncRateConfirm();
    const bdtEl = $('bdt-preview');
    if (type === 'Transfer') {
      if (bdtEl) bdtEl.hidden = true;
      const totalEl = $('entry-batch-total');
      if (totalEl) {
        totalEl.hidden = true;
        totalEl.textContent = '';
      }
      updateTransferPreview();
      return;
    }
    const code = $('f-currency').value || 'BDT';
    const sumAmt = sumLinesAmount();
    const rate = code === 'BDT' ? 1 : parseNumber($('f-rate').value);
    const totalBdt = rate > 0 ? Math.round(sumAmt * rate * 100) / 100 : 0;

    if (bdtEl) {
      if (code === 'BDT' || !(sumAmt > 0) || !(rate > 0)) {
        bdtEl.hidden = true;
      } else {
        bdtEl.textContent = '\u2248 \u09F3 ' + Ui.money(totalBdt) + ' (BDT)';
        bdtEl.hidden = false;
      }
    }

    const totalEl = $('entry-batch-total');
    if (totalEl) {
      if (lines.length < 2) {
        totalEl.hidden = true;
        totalEl.textContent = '';
      } else {
        const prefix = lines.length + ' lines \u00B7 ';
        totalEl.textContent = code === 'BDT'
          ? prefix + 'BDT total: \u09F3 ' + Ui.money(totalBdt)
          : prefix + (rate > 0
            ? 'BDT total: \u09F3 ' + Ui.money(totalBdt) + ' (' + Ui.money(sumAmt) + ' ' + code + ')'
            : 'BDT total needs a rate (' + Ui.money(sumAmt) + ' ' + code + ')');
        totalEl.hidden = false;
      }
    }
  }

  /** Switches the entry type and adapts all lines cleanly (supports read-only legacy and Transfer). */
  function setType(next) {
    if (mode === 'edit' && next === 'Transfer') return;
    const isLegacy = LEGACY_TYPES.indexOf(next) !== -1;
    const isTransfer = next === 'Transfer';
    type = next;
    legacyType = isLegacy ? next : '';
    $('form-entry').dataset.type = type;

    const seg = $('seg-type');
    const legacyEl = $('seg-legacy');
    if (seg) seg.hidden = isLegacy;
    if (legacyEl) {
      legacyEl.hidden = !isLegacy;
      legacyEl.textContent = isLegacy ? ('Entry type: ' + type + ' (legacy, read-only)') : '';
    }
    const hint = $('add-money-hint');
    if (hint) hint.hidden = type !== 'Add Money';
    const tf = $('transfer-fields');
    if (tf) tf.hidden = !isTransfer;
    const instField = $('field-institution');
    if (instField) instField.hidden = isTransfer;
    const curRow = $('field-currency-row');
    if (curRow) curRow.hidden = isTransfer;
    const linesBox = $('entry-lines');
    if (linesBox) linesBox.hidden = isTransfer;
    if (isTransfer) {
      const bdtEl = $('bdt-preview');
      if (bdtEl) bdtEl.hidden = true;
    }

    if (!isLegacy) {
      document.querySelectorAll('#seg-type .seg-btn').forEach(function (b) {
        b.classList.toggle('active', b.dataset.type === type);
      });
    }
    clearErrors();
    if (isTransfer || NO_CAT_TYPES.indexOf(type) !== -1) {
      clearPlan();
    } else if (planId) {
      const existing = findPlanInGroups(planId);
      if (existing && existing.type !== type) clearPlan();
    }
    refreshChoices();
    syncRateConfirm();
    syncLinesUI();
    updateTransferPreview();
  }

  /** Shows or hides the "linked to plan" banner. */
  function showPlanBanner() {
    const box = $('plan-link-box');
    if (!box) return;
    box.hidden = !planId;
    if (planId) $('plan-link-text').textContent = 'Linked to plan: ' + (planTitle || 'plan item');
  }

  /** Forgets the plan link. */
  function clearPlan() {
    planId = '';
    planTitle = '';
    const sel = $('f-plan');
    if (sel) sel.value = '';
    showPlanBanner();
  }

  /**
   * Opens the form filled from a plan item (reminder or the Record button).
   * Nothing is saved until the owner taps Save; the new entry is then linked to the plan item.
   * @param {{planId:string,type:string,category:string,institution:string,amount:number,details:string,title?:string}} p
   */
  async function prefillFromPlan(p) {
    if (!lists) await load();
    if (!lists) { Ui.toast('Could not load your lists. Try again.', null, 'error'); return; }
    mode = 'add';
    offlineKey = '';
    legacyOriginalInst = '';
    entryId = newId();
    batchRequestId = newBatchId();
    if (p && (p.type === 'Deposit' || p.type === 'Withdrawal')) {
      transferRequestId = newTransferId();
      trimToSingleLine();
      setType('Transfer');
      $('f-date').value = todayLocal();
      populateTransferDropdowns({ reset: true });
      setTransferFeeOpen(false);
      if ($('t-from')) $('t-from').value = p.type === 'Withdrawal' ? (p.institution || '') : '';
      if ($('t-to')) $('t-to').value = p.type === 'Deposit' ? (p.institution || '') : '';
      syncTransferAccountLocks();
      if ($('t-amount')) $('t-amount').value = p.amount !== undefined && p.amount !== null ? String(p.amount) : '';
      if (tAmtCalc) tAmtCalc.updateLive();
      if ($('t-note')) $('t-note').value = p.title || p.details || '';
      updateTransferPreview();
      applyMode();
      gotoView('add');
      const entryMsg = $('entry-msg');
      if (entryMsg) {
        entryMsg.className = 'msg ok';
        entryMsg.textContent = 'Check the accounts and amount, then save.';
      }
      return;
    }
    trimToSingleLine();
    setType(p.type);
    $('f-date').value = todayLocal();
    $('f-currency').value = 'BDT';
    onCurrencyChange();
    const l0 = lines[0];
    if (l0) {
      l0.amtEl.value = String(p.amount);
      if (p.category) l0.catEl.value = p.category;
      l0.detEl.value = p.details || '';
      if (l0.calc) l0.calc.updateLive();
    }
    setAccountValue(p.institution, true);
    planId = p.planId;
    planTitle = p.title || p.details || '';
    updatePreview();
    applyMode();
    refreshPlanChoices();
    showPlanBanner();
    gotoView('add');
    $('entry-msg').textContent = 'Check the amount, then save. This entry will be linked to the plan.';
  }

  /** Fetches open budget plan items for the G1 dropdown (reuses AppStore when available). */
  async function loadPlans(force) {
    const my = ++planLoadSeq;
    if (isOfflinePlanRestricted()) {
      planGroups = [];
      refreshPlanChoices();
      return;
    }
    let loading = null;
    try {
      const hasStore = typeof AppStore !== 'undefined';
      if (hasStore && !AppStore.has('budgets')) await AppStore.waitBootstrap();
      if (my !== planLoadSeq) return;
      const res = hasStore
        ? await AppStore.getBudgets({ force: !!force })
        : await Api.call('listBudgets');
      if (my !== planLoadSeq) return;
      const all = Array.isArray(res && res.budgets) ? res.budgets.filter(function (b) { return !b.isDeleted; }) : [];
      if (!all.length) {
        planGroups = [];
        refreshPlanChoices();
        clearEntryLoad(activeEntryLoad);
        return;
      }
      const defId = res.defaultBudgetId || '';
      all.sort(function (a, b) {
        if (a.budgetId === defId) return -1;
        if (b.budgetId === defId) return 1;
        return 0;
      });
      const picked = all.slice(0, 3);
      const cachedDetails = hasStore && picked.every(function (b) { return AppStore.has('budget', b.budgetId); });
      loading = beginEntryLoad(cachedDetails || planGroups.length > 0, function () { loadPlans(true); });
      const details = await Promise.all(picked.map(function (b) {
        const p = hasStore ? AppStore.getBudget(b.budgetId, { force: !!force }) : Api.call('getBudget', { budgetId: b.budgetId });
        return p.catch(function () { return null; });
      }));
      if (my !== planLoadSeq) return;
      const failed = details.some(function (d) { return !d || !d.budget; });
      if (isOfflinePlanRestricted()) {
        planGroups = [];
      } else {
        planGroups = details.filter(function (d) { return d && d.budget; }).map(function (d) {
          return { budgetId: d.budget.budgetId, name: d.budget.name, items: d.items || [] };
        });
      }
      refreshPlanChoices();
      if (failed) {
        if (!navigator.onLine) loading.offline();
        else loading.fail(function () { loadPlans(true); });
      } else {
        clearEntryLoad(loading);
      }
    } catch (e) {
      if (my !== planLoadSeq) return;
      planGroups = [];
      refreshPlanChoices();
      if (!loading) loading = beginEntryLoad(false, function () { loadPlans(true); });
      if (!navigator.onLine) loading.offline();
      else loading.fail(function () { loadPlans(true); });
    }
  }

  /** Projects lists to minimal non-sensitive dropdown names/types/codes/lastRate only. */
  function projectLists(value) {
    if (!value || typeof value !== 'object') return null;
    return {
      categories: Array.isArray(value.categories)
        ? value.categories.map(function (c) { return { name: c.name, type: c.type }; })
        : [],
      institutions: Array.isArray(value.institutions)
        ? value.institutions.map(function (i) { return { name: i.name, type: i.type || 'Other' }; })
        : [],
      currencies: Array.isArray(value.currencies)
        ? value.currencies.map(function (u) {
          return { code: u.code, name: u.name, lastRate: u.lastRate };
        })
        : []
    };
  }

  /** Remembers minimal dropdown lists on the phone so offline Guest Mode keeps working. */
  function saveListsCache(value) {
    const minimal = projectLists(value);
    if (!minimal) return;
    try { localStorage.setItem(LISTS_KEY, JSON.stringify(minimal)); } catch (e) { /* storage blocked */ }
  }

  /** Reads the remembered lists (or null). */
  function readListsCache() {
    try {
      const v = JSON.parse(localStorage.getItem(LISTS_KEY) || 'null');
      return v && Array.isArray(v.categories) && Array.isArray(v.institutions) && Array.isArray(v.currencies) ? v : null;
    } catch (e) { return null; }
  }

  function beginEntryLoad(cached, retry) {
    if (activeEntryLoad) activeEntryLoad.clear();
    activeEntryLoad = Ui.loadState($('entry-msg'), {
      cached: cached,
      skeleton: 'inline',
      retry: retry
    });
    return activeEntryLoad;
  }

  function clearEntryLoad(load) {
    if (!load) return;
    load.clear();
    if (activeEntryLoad === load) activeEntryLoad = null;
  }

  /** Uses the remembered lists. Returns true when there were some. */
  function useCachedLists() {
    const cached = readListsCache();
    if (!cached) return false;
    lists = projectLists(cached);
    planGroups = [];
    refreshCurrencies();
    refreshChoices();
    $('entry-msg').textContent = '';
    return true;
  }

  /** Fetches the lists and fills the dropdowns. Falls back to the remembered lists offline. */
  async function fetchLists(force, seq) {
    const hasStore = typeof AppStore !== 'undefined';
    const cached = !!lists || (hasStore && AppStore.has('lists')) || !!readListsCache();
    const loading = beginEntryLoad(cached, function () { load(true); });
    if (!navigator.onLine && useCachedLists()) {
      clearEntryLoad(loading);
      return;
    }
    if (!lists && cached) useCachedLists();
    try {
      if (hasStore && !AppStore.has('lists')) await AppStore.waitBootstrap();
      if (seq !== loadSeq) return;
      const next = hasStore ? await AppStore.getLists({ force: !!force }) : await Api.call('getLists');
      if (seq !== loadSeq) return;
      lists = next;
      saveListsCache(lists);
      refreshCurrencies();
      refreshChoices();
      $('entry-msg').textContent = '';
      clearEntryLoad(loading);
      loadPlans(force);
    } catch (e) {
      if (seq !== loadSeq) return;
      if ((e.code === 'NETWORK' || !navigator.onLine) && useCachedLists()) {
        clearEntryLoad(loading);
        return;
      }
      if (!navigator.onLine) loading.offline();
      else loading.fail(function () { load(true); });
    }
  }

  /** Loads the dropdown lists; newer forced calls supersede stale in-flight requests. */
  function load(force) {
    if (!loadPromise || force) {
      const mySeq = ++loadSeq;
      const req = fetchLists(force, mySeq).finally(function () {
        if (loadPromise === req) loadPromise = null;
      });
      loadPromise = req;
    }
    return loadPromise;
  }

  /** Clears local cached lists on explicit Sign Out Everywhere on this device. */
  function clearLocalCache() {
    try { localStorage.removeItem(LISTS_KEY); } catch (e) { /* storage blocked */ }
    try { localStorage.removeItem('ft_plan_choices'); } catch (e) { /* storage blocked */ }
    lists = null;
    planGroups = [];
    refreshPlanChoices();
  }

  /** Returns the loaded lists (or null). Used by the Entries screen. */
  function getLists() {
    return lists;
  }

  /** Quick checks matching backend rules for header and every line. Returns true when fine. */
  function validateClient() {
    clearErrors();
    let ok = true;
    let firstBadEl = null;
    const fail = function (field, text, el) {
      setFieldError(field, text);
      if (!firstBadEl && el) firstBadEl = el;
      ok = false;
    };
    const failLine = function (idx, field, text, el) {
      setLineError(idx, field, text);
      if (!firstBadEl && el) firstBadEl = el;
      ok = false;
    };
    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;

    if (!$('f-date').value) fail('date', 'Pick a date.', $('f-date'));
    const needAcc = !(legacyType && legacyOriginalInst === '');
    if (needAcc && !$('f-institution').value) fail('institution', 'Choose an account.', $('f-institution'));
    const rateCode = $('f-currency').value;
    const rateVal = rateCode !== 'BDT' ? parseNumber($('f-rate').value) : 1;
    if (rateCode !== 'BDT' && !(rateVal > 0)) {
      fail('rate', 'Enter the conversion rate.', $('f-rate'));
    } else if (rateCode !== 'BDT' && rateVal === 1 && (!$('f-rate-confirm') || !$('f-rate-confirm').checked)) {
      fail('rate', 'Confirm that the exchange rate is 1.', $('f-rate-confirm'));
    }

    if (lines.length < 1 || lines.length > MAX_LINES) {
      fail('lines', 'Entries must have between 1 and ' + MAX_LINES + ' lines.', $('btn-add-line'));
    }

    lines.forEach(function (l, idx) {
      if (!hideCat) {
        const categoryMatchesType = Array.prototype.some.call(l.catEl.options, function (option) {
          return option.value === l.catEl.value && option.value !== '';
        });
        if (!categoryMatchesType) {
          failLine(idx, 'category', l.catEl.value
            ? 'Choose a category for this entry type.'
            : 'Choose a category.', l.catEl);
        }
      }
      if (l.calc) {
        const aRes = l.calc.resolve();
        if (!aRes.ok) {
          if (!firstBadEl) firstBadEl = l.amtEl;
          ok = false;
        }
      } else {
        const amount = parseNumber(l.amtEl.value);
        if (!(amount > 0)) failLine(idx, 'amount', 'Enter an amount greater than zero.', l.amtEl);
      }
      if (l.detEl.value.length > MAX_DETAILS) {
        failLine(idx, 'details', 'Details can have at most ' + MAX_DETAILS + ' characters.', l.detEl);
      }
    });

    if (!ok && firstBadEl && firstBadEl.focus) firstBadEl.focus();
    return ok;
  }

  /** Client-side checks for Transfer fields matching backend Validate.transfer. */
  function validateTransferClient() {
    clearErrors();
    let ok = true;
    let firstBadEl = null;
    const fail = function (field, text, el) {
      setFieldError(field, text);
      if (!firstBadEl && el) firstBadEl = el;
      ok = false;
    };

    if (!$('f-date').value) fail('date', 'Pick a date.', $('f-date'));
    const fromAcc = $('t-from') ? $('t-from').value : '';
    const toAcc = $('t-to') ? $('t-to').value : '';
    if (!fromAcc) fail('fromAccount', 'Choose an account.', $('t-from'));
    if (!toAcc) fail('toAccount', 'Choose an account.', $('t-to'));
    if (fromAcc && toAcc && fromAcc === toAcc) {
      fail('toAccount', 'From account and to account must be different.', $('t-to'));
    }

    if (tAmtCalc) {
      const aRes = tAmtCalc.resolve();
      if (!aRes.ok) {
        if (!firstBadEl) firstBadEl = $('t-amount');
        ok = false;
      }
    } else if (!(parseNumber($('t-amount').value) > 0)) {
      fail('amount', 'Enter an amount greater than zero.', $('t-amount'));
    }

    if ($('t-note') && $('t-note').value.length > MAX_DETAILS) {
      fail('note', 'Note can have at most ' + MAX_DETAILS + ' characters.', $('t-note'));
    }

    if (transferFeeOpen && $('t-fee')) {
      if (tFeeCalc) {
        const fRes = tFeeCalc.resolve();
        if (!fRes.ok) {
          if (!firstBadEl) firstBadEl = $('t-fee');
          ok = false;
        } else if (fRes.value > 0 && $('t-fee-cat') && !$('t-fee-cat').value) {
          fail('feeCategory', 'Choose a fee category.', $('t-fee-cat'));
        }
      } else {
        const rawFee = $('t-fee').value.trim();
        if (rawFee !== '') {
          const fv = parseNumber(rawFee);
          if (!isFinite(fv) || fv < 0) fail('fee', 'Invalid amount', $('t-fee'));
          else if (fv > 0 && $('t-fee-cat') && !$('t-fee-cat').value) {
            fail('feeCategory', 'Choose a fee category.', $('t-fee-cat'));
          }
        }
      }
    }

    if (!ok && firstBadEl && firstBadEl.focus) firstBadEl.focus();
    return ok;
  }

  /** Collects 1-line values into addEntry/updateEntry data. */
  function buildSinglePayload() {
    const code = $('f-currency').value;
    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;
    const l0 = lines[0];
    const data = {
      entryId: entryId || newId(),
      type: legacyType || type,
      date: $('f-date').value,
      amount: parseNumber(l0.amtEl.value),
      currency: code,
      institution: $('f-institution').value,
      details: l0.detEl.value,
      source: 'app'
    };
    if (code !== 'BDT') data.rate = parseNumber($('f-rate').value);
    if (!hideCat) data.category = l0.catEl.value;
    if (mode === 'edit') data.planId = planId;        // '' removes an old link
    else if (planId) data.planId = planId;
    return data;
  }

  /** Collects 2..20 line values into addEntryBatch request data. */
  function buildBatchPayload() {
    const code = $('f-currency').value;
    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;
    if (!batchRequestId || !/^[A-Za-z0-9]{8,40}$/.test(batchRequestId)) {
      batchRequestId = newBatchId();
    }
    const data = {
      requestId: batchRequestId,
      date: $('f-date').value,
      type: type,
      institution: $('f-institution').value,
      currency: code,
      source: 'app',
      lines: lines.map(function (l) {
        const lineObj = {
          amount: parseNumber(l.amtEl.value),
          details: l.detEl.value
        };
        if (!hideCat) lineObj.category = l.catEl.value;
        return lineObj;
      })
    };
    if (code !== 'BDT') data.rate = parseNumber($('f-rate').value);
    return data;
  }

  /** Collects Transfer form values into addTransfer request data. */
  function buildTransferPayload() {
    if (!transferRequestId || !/^[A-Za-z0-9]{8,40}$/.test(transferRequestId)) {
      transferRequestId = newTransferId();
    }
    const rawFee = transferFeeOpen && $('t-fee') ? $('t-fee').value.trim() : '';
    const feeVal = rawFee ? parseNumber(rawFee) : 0;
    const data = {
      requestId: transferRequestId,
      date: $('f-date').value,
      fromAccount: $('t-from').value,
      toAccount: $('t-to').value,
      amount: parseNumber($('t-amount').value),
      note: ($('t-note').value || '').trim(),
      source: 'app'
    };
    if (feeVal > 0) {
      data.fee = feeVal;
      data.feeCategory = $('t-fee-cat').value;
    }
    return data;
  }

  /** True when the stored single entry matches what we sent. */
  function sameEntry(sent, stored) {
    return sent.type === stored.type && sent.date === stored.date &&
      sent.amount === stored.amount && sent.currency === stored.currency &&
      (sent.category || '') === stored.category && (sent.institution || '') === stored.institution &&
      sent.details.trim() === stored.details;
  }

  /** True when stored Transfer rows match the submitted transfer payload. */
  function sameTransfer(sent, storedRows) {
    const hasFee = Number(sent.fee) > 0;
    const expectedLen = hasFee ? 3 : 2;
    if (!Array.isArray(storedRows) || storedRows.length !== expectedLen) return false;
    const outRow = storedRows[0];
    const inRow = storedRows[1];
    if (!outRow || !inRow) return false;
    const baseOk = outRow.date === sent.date && inRow.date === sent.date &&
      outRow.institution === sent.fromAccount && inRow.institution === sent.toAccount &&
      Number(outRow.amount) === Number(sent.amount) &&
      Number(inRow.amount) === Number(sent.amount);
    if (!baseOk) return false;
    if (!hasFee) return true;
    const feeRow = storedRows[2];
    return !!(feeRow && Number(feeRow.amount) === Number(sent.fee) &&
      (feeRow.category || '') === (sent.feeCategory || '') &&
      feeRow.institution === sent.fromAccount);
  }

  /** True when every stored batch row matches the submitted shared fields and line values. */
  function sameBatch(sent, storedRows) {
    if (!Array.isArray(storedRows) || storedRows.length !== sent.lines.length) return false;
    return storedRows.every(function (stored, index) {
      const line = sent.lines[index];
      const accountMatches = sent.accountId
        ? sent.accountId === stored.accountId
        : sent.institution === stored.institution;
      return stored.date === sent.date && stored.type === sent.type &&
        stored.currency === sent.currency && accountMatches &&
        (!sent.institution || sent.institution === stored.institution) &&
        Number(line.amount) === Number(stored.amount) &&
        (line.category || '') === (stored.category || '') &&
        String(line.details || '').trim() === String(stored.details || '').trim();
    });
  }

  /** Clears all line values back to one clean row and generates fresh client IDs. */
  function resetFields() {
    legacyOriginalInst = '';
    offlineKey = '';
    trimToSingleLine();
    const l0 = lines[0];
    if (l0) {
      l0.amtEl.value = '';
      l0.detEl.value = '';
      l0.catEl.value = '';
      if (l0.calc) l0.calc.updateLive();
    }
    if ($('t-amount')) $('t-amount').value = '';
    if (tAmtCalc) tAmtCalc.updateLive();
    if ($('t-note')) $('t-note').value = '';
    if ($('t-fee')) $('t-fee').value = '';
    if (tFeeCalc) tFeeCalc.updateLive();
    setTransferFeeOpen(false);
    populateTransferDropdowns({ reset: true });
    $('f-institution').value = defaultAccountName();
    $('f-currency').value = 'BDT';
    onCurrencyChange();
    clearErrors();
    clearPlan();
    const dateEl = $('f-date');
    if (dateEl) {
      const today = todayLocal();
      dateEl.max = today;
      dateEl.value = today;
    }
    entryId = newId();
    batchRequestId = newBatchId();
    transferRequestId = newTransferId();
    syncLinesUI();
    updateTransferPreview();
  }

  /** Keeps the date input's max date synced with today (handles midnight rollover). */
  function onShow() {
    const dateEl = $('f-date');
    if (dateEl) dateEl.max = todayLocal();
    refreshPlanVisibility();
    if (lists && !planGroups.length && !isOfflinePlanRestricted()) loadPlans();
  }

  /** Leaves edit mode and returns the form to a clean "add" state. */
  function leaveEdit() {
    mode = 'add';
    offlineKey = '';
    legacyOriginalInst = '';
    if (LEGACY_TYPES.indexOf(type) !== -1) type = 'Expense';
    setType(type || 'Expense');
    resetFields();
    clearErrors();
    applyMode();
  }

  /** Fills the form with an existing entry and switches to single-line edit mode. */
  function startEdit(entry) {
    if (!lists) return;
    mode = 'edit';
    offlineKey = '';
    entryId = entry.entryId;
    planId = entry.planId || '';
    const foundPlan = planId ? findPlanInGroups(planId) : null;
    planTitle = foundPlan ? foundPlan.title : (planId ? 'a plan item' : '');
    showPlanBanner();
    legacyOriginalInst = entry.institution || '';
    trimToSingleLine();
    setType(entry.type);
    $('f-date').value = entry.date;
    $('f-currency').value = entry.currency;
    onCurrencyChange();
    $('f-rate').value = entry.currency === 'BDT' ? '' : String(entry.rate);
    const l0 = lines[0];
    if (l0) {
      l0.amtEl.value = String(entry.amount);
      if (l0.calc) l0.calc.updateLive();
      if (entry.category) l0.catEl.value = entry.category;
      l0.detEl.value = entry.details;
    }
    const instSel = $('f-institution');
    if (entry.institution && !Array.prototype.some.call(instSel.options, function (o) { return o.value === entry.institution; })) {
      const legacyOpt = document.createElement('option');
      legacyOpt.value = entry.institution;
      legacyOpt.textContent = entry.institution + ' (inactive)';
      instSel.appendChild(legacyOpt);
    }
    instSel.value = entry.institution || '';
    updatePreview();
    syncLinesUI();
    gotoView('add');
  }

  /**
   * Copies an existing single entry, multi-line batch, or Transfer leg into
   * Add Entry with today's date, cleared planId, and fresh IDs (Q4, zero confirms).
   */
  async function startCopy(entryOrBatch) {
    if (!entryOrBatch) return;
    if (!lists) await load();
    if (!lists) { Ui.toast('Could not load your lists. Try again.', null, 'error'); return; }
    const srcType = entryOrBatch.type || 'Expense';
    if (LEGACY_TYPES.indexOf(srcType) !== -1) return;

    const isActiveInst = function (name) {
      return !!(name && lists && Array.isArray(lists.institutions) && lists.institutions.some(function (i) {
        return i.name === name;
      }));
    };

    clearErrors();
    mode = 'add';
    offlineKey = '';
    legacyOriginalInst = '';
    clearPlan();
    entryId = newId();
    batchRequestId = newBatchId();
    transferRequestId = newTransferId();

    const today = todayLocal();
    const dateEl = $('f-date');
    if (dateEl) {
      dateEl.max = today;
      dateEl.value = today;
    }

    if (srcType === 'Transfer Out' || srcType === 'Transfer In') {
      trimToSingleLine();
      setType('Transfer');
      if (dateEl) dateEl.value = today;
      populateTransferDropdowns({ reset: true });
      setTransferFeeOpen(false);
      const rawFrom = srcType === 'Transfer Out' ? (entryOrBatch.institution || '') : (entryOrBatch.counterpart || '');
      const rawTo = srcType === 'Transfer Out' ? (entryOrBatch.counterpart || '') : (entryOrBatch.institution || '');
      const fromOk = isActiveInst(rawFrom);
      const toOk = isActiveInst(rawTo);
      if ($('t-from')) $('t-from').value = fromOk ? rawFrom : '';
      if ($('t-to')) $('t-to').value = toOk ? rawTo : '';
      syncTransferAccountLocks();
      if ($('t-amount')) {
        $('t-amount').value = entryOrBatch.amount !== undefined && entryOrBatch.amount !== null ? String(entryOrBatch.amount) : '';
      }
      if (tAmtCalc) tAmtCalc.updateLive();
      if ($('t-note')) $('t-note').value = entryOrBatch.details || entryOrBatch.note || '';
      updateTransferPreview();
      applyMode();
      syncLinesUI();
      gotoView('add');
      if ((rawFrom && !fromOk) || (rawTo && !toOk)) {
        $('entry-msg').textContent = 'Previous account is inactive or unavailable. Choose an active account.';
      }
      return;
    }

    const srcLines = Array.isArray(entryOrBatch.lines) && entryOrBatch.lines.length
      ? entryOrBatch.lines
      : [entryOrBatch];
    trimToSingleLine();
    setType(srcType);
    if (dateEl) dateEl.value = today;

    const code = entryOrBatch.currency || 'BDT';
    const curSel = $('f-currency');
    if (curSel && Array.prototype.some.call(curSel.options, function (o) { return o.value === code; })) {
      curSel.value = code;
    } else if (curSel) {
      curSel.value = 'BDT';
    }
    onCurrencyChange();
    if (curSel && curSel.value !== 'BDT' && entryOrBatch.rate) {
      $('f-rate').value = String(entryOrBatch.rate);
    }

    const srcInst = entryOrBatch.institution || '';
    const instOk = isActiveInst(srcInst);
    if ($('f-institution')) $('f-institution').value = instOk ? srcInst : '';

    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;
    const l0 = lines[0];
    if (l0 && srcLines[0]) {
      l0.amtEl.value = srcLines[0].amount !== undefined && srcLines[0].amount !== null ? String(srcLines[0].amount) : '';
      if (l0.calc) l0.calc.updateLive();
      if (!hideCat && srcLines[0].category) l0.catEl.value = srcLines[0].category;
      l0.detEl.value = srcLines[0].details || '';
    }
    for (let i = 1; i < srcLines.length && i < MAX_LINES; i++) {
      addLine(srcLines[i], { keepExtras: true });
    }
    updatePreview();
    applyMode();
    syncLinesUI();
    gotoView('add');
    if (!instOk) {
      $('entry-msg').textContent = 'Original account is unavailable or inactive. Choose an active account.';
    }
  }

  /** Populates shared header and Transfer or 1..N lines from a queued/rejected offline payload. */
  function populateDraftFields(p) {
    trimToSingleLine();
    if (p && p.fromAccount && p.toAccount) {
      setType('Transfer');
      $('f-date').value = p.date || todayLocal();
      populateTransferDropdowns({ reset: true });
      if ($('t-from')) $('t-from').value = p.fromAccount || '';
      if ($('t-to')) $('t-to').value = p.toAccount || '';
      syncTransferAccountLocks();
      if ($('t-amount')) $('t-amount').value = p.amount !== undefined && p.amount !== null ? String(p.amount) : '';
      if (tAmtCalc) tAmtCalc.updateLive();
      if ($('t-note')) $('t-note').value = p.note || '';
      const hasFee = !!(p.fee > 0 || p.feeCategory);
      setTransferFeeOpen(hasFee);
      if (hasFee) {
        if ($('t-fee')) $('t-fee').value = p.fee !== undefined && p.fee !== null ? String(p.fee) : '';
        if (tFeeCalc) tFeeCalc.updateLive();
        if ($('t-fee-cat')) $('t-fee-cat').value = p.feeCategory || '';
      }
      updateTransferPreview();
      syncLinesUI();
      gotoView('add');
      return;
    }

    setType(p.type === 'Deposit' ? 'Add Money' : (p.type === 'Withdrawal' ? 'Expense' : p.type));
    $('f-date').value = p.date || todayLocal();
    $('f-currency').value = p.currency || 'BDT';
    onCurrencyChange();
    if (p.currency !== 'BDT' && p.rate) $('f-rate').value = String(p.rate);
    setAccountValue(p.institution, true);

    const srcLines = Array.isArray(p.lines) && p.lines.length
      ? p.lines
      : [{ category: p.category || '', amount: p.amount, details: p.details || '' }];

    const l0 = lines[0];
    if (l0 && srcLines[0]) {
      if (srcLines[0].amount !== undefined && srcLines[0].amount !== null) l0.amtEl.value = String(srcLines[0].amount);
      if (l0.calc) l0.calc.updateLive();
      if (srcLines[0].category && NO_CAT_TYPES.indexOf(type) === -1) l0.catEl.value = srcLines[0].category;
      l0.detEl.value = srcLines[0].details || '';
    }
    for (let i = 1; i < srcLines.length && i < MAX_LINES; i++) {
      addLine(srcLines[i], { keepExtras: true });
    }
    updatePreview();
    syncLinesUI();
    gotoView('add');
  }

  /** Applies line-level validation errors cleanly onto rendered line rows. */
  function applyLineErrors(lineErrors) {
    let firstErrorField = null;
    (lineErrors || []).forEach(function (le) {
      if (!le || typeof le.index !== 'number') return;
      setLineError(le.index, le.field, le.message || '');
      if (!firstErrorField && lines[le.index]) {
        const line = lines[le.index];
        if (le.field === 'category') firstErrorField = line.catEl;
        else if (le.field === 'amount') firstErrorField = line.amtEl;
        else if (le.field === 'details') firstErrorField = line.detEl;
      }
    });
    if (firstErrorField) {
      firstErrorField.scrollIntoView({ block: 'center' });
      firstErrorField.focus();
    }
  }

  /** Maps a Transfer/header validation field name to its input element for focusing. */
  function fieldInputEl(field) {
    const map = {
      date: 'f-date',
      fromAccount: 't-from',
      toAccount: 't-to',
      amount: 't-amount',
      note: 't-note',
      fee: 't-fee',
      feeCategory: 't-fee-cat',
      institution: 'f-institution',
      rate: 'f-rate',
      currency: 'f-currency'
    };
    return map[field] ? $(map[field]) : null;
  }

  /** Puts a not-accepted waiting entry (single, batch, or transfer) back into the form to be fixed. */
  function loadDraft(p, lineErrors, errMsg, errField) {
    if (!lists) {
      load().then(function () { loadDraft(p, lineErrors, errMsg, errField); });
      return;
    }
    mode = 'add';
    offlineKey = '';
    legacyOriginalInst = '';
    entryId = newId();
    const isTransfer = !!(p && p.fromAccount && p.toAccount);
    batchRequestId = (!isTransfer && p.requestId && /^[A-Za-z0-9]{8,40}$/.test(p.requestId)) ? p.requestId : newBatchId();
    transferRequestId = (isTransfer && p.requestId && /^[A-Za-z0-9]{8,40}$/.test(p.requestId)) ? p.requestId : newTransferId();
    planId = p.planId || '';
    planTitle = planId ? 'a plan item' : '';
    showPlanBanner();
    populateDraftFields(p);
    if (isTransfer && errField) {
      if ((errField === 'fee' || errField === 'feeCategory') && !transferFeeOpen) {
        setTransferFeeOpen(true);
      }
      setFieldError(errField, errMsg || 'Fix this field.');
      const focusEl = fieldInputEl(errField);
      if (focusEl) {
        focusEl.scrollIntoView({ block: 'center' });
        focusEl.focus();
      }
    } else if (Array.isArray(lineErrors) && lineErrors.length) {
      applyLineErrors(lineErrors);
    } else if (errField) {
      setFieldError(errField, errMsg || 'Fix this field.');
      const focusEl = fieldInputEl(errField);
      if (focusEl && focusEl.focus) focusEl.focus();
    }
    $('entry-msg').textContent = errMsg || 'Fix the highlighted problem, then save again.';
  }

  /** Loads an existing offline entry (single, batch, or transfer) into the form for editing. */
  function startEditOffline(item) {
    if (!lists) {
      load().then(function () { startEditOffline(item); });
      return;
    }
    mode = 'edit-offline';
    legacyOriginalInst = '';
    offlineKey = item.entryId;
    entryId = (item.payload && item.payload.entryId) || newId();
    const p = item.payload || {};
    const isTransfer = !!(p.fromAccount && p.toAccount);
    batchRequestId = (!isTransfer && p.requestId && /^[A-Za-z0-9]{8,40}$/.test(p.requestId)) ? p.requestId : newBatchId();
    transferRequestId = (isTransfer && p.requestId && /^[A-Za-z0-9]{8,40}$/.test(p.requestId)) ? p.requestId : newTransferId();
    planId = p.planId || '';
    planTitle = planId ? 'a plan item' : '';
    showPlanBanner();
    populateDraftFields(p);
    if (isTransfer && $('t-amount')) $('t-amount').focus();
    else if (lines[0]) lines[0].amtEl.focus();
    $('entry-msg').textContent = 'Editing offline draft. Click "Save changes" or "Discard Draft".';
  }

  /** Briefly flashes the save button green with a tactile success confirmation. */
  function flashSaveSuccess(msg) {
    const btn = $('btn-save');
    if (!btn) return;
    btn.classList.add('btn-success-flash');
    btn.textContent = msg || '✓ Saved!';
    setTimeout(function () {
      btn.classList.remove('btn-success-flash');
      btn.textContent = saveLabel();
    }, 1500);
  }

  /** Invalidates AppStore and view caches after saving entries. */
  function invalidateAfterSave() {
    if (window.AppStore) AppStore.invalidate(['entries', 'reports', 'balances', 'limits', 'budgets', 'reminders']);
    if (window.DashboardView && DashboardView.invalidateCache) DashboardView.invalidateCache();
    if (window.Entries && Entries.invalidateCache) Entries.invalidateCache();
    if (window.ReportsView && ReportsView.invalidateCache) ReportsView.invalidateCache();
    if (window.BudgetView) BudgetView.invalidate();
  }

  /**
   * Saves a single, multi-line batch, or transfer entry on the phone for later sending.
   * @param {Object} payload addEntry, addEntryBatch, or addTransfer data.
   * @param {boolean} hold true when added without a PIN login.
   * @returns {Promise<boolean>} true when stored cleanly.
   */
  async function saveOffline(payload, hold) {
    try {
      await Queue.add(payload, { hold: hold });
    } catch (e) {
      $('entry-msg').textContent = 'Could not save on this phone: ' + e.message;
      return false;
    }
    const isTransfer = !!(payload.fromAccount && payload.toAccount);
    const isBatch = Array.isArray(payload.lines);
    flashSaveSuccess('✓ Saved!');
    Ui.toast(hold
      ? 'Saved on this phone (Pending unlock)'
      : (isTransfer
        ? 'Saved transfer on phone: queued for sync'
        : (isBatch ? 'Saved ' + payload.lines.length + ' lines on phone: queued for sync' : 'Saved on phone: queued for sync')));
    resetFields();
    if (type === 'Transfer' && $('t-amount')) $('t-amount').focus();
    else if (lines[0]) lines[0].amtEl.focus();
    return true;
  }

  /** Cancel button in edit mode. */
  function cancelEdit() {
    const wasOffline = mode === 'edit-offline';
    leaveEdit();
    if (!wasOffline) {
      if (window.AppShell && AppShell.setLedgerTab) AppShell.setLedgerTab('entries');
      gotoView('ledger');
    }
  }

  /** Discards the offline entry being edited. */
  async function discardOffline() {
    if (!window.confirm('Discard this offline entry? It will not be saved anywhere.')) return;
    const keyToDrop = offlineKey || entryId;
    if (keyToDrop && Queue.remove) {
      await Queue.remove(keyToDrop);
      Ui.toast('Offline entry discarded');
    }
    leaveEdit();
  }

  /** Form submit: validate, save (single, batch, or transfer), and refresh caches. */
  async function onSubmit(ev) {
    ev.preventDefault();
    if (saving) return;
    if (!lists) { await load(); if (!lists) return; }
    const isTransfer = type === 'Transfer';
    if (isTransfer) {
      if (!validateTransferClient()) return;
    } else if (!validateClient()) {
      return;
    }

    const isBatch = !isTransfer && mode !== 'edit' && lines.length > 1;
    const payload = isTransfer ? buildTransferPayload() : (isBatch ? buildBatchPayload() : buildSinglePayload());

    const btn = $('btn-save');
    saving = true;
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      if (mode === 'edit-offline') {
        if (Queue.updatePayload) {
          await Queue.updatePayload(offlineKey || entryId, payload);
        }
        flashSaveSuccess('✓ Saved!');
        Ui.toast('Offline entry updated \u2713');
        leaveEdit();
        return;
      }
      if (mode === 'edit') {
        if (!navigator.onLine) {
          $('entry-msg').textContent = 'Editing needs internet. Try again when you are online.';
          return;
        }
        const upd = await Api.call('updateEntry', payload);
        invalidateAfterSave();
        if (typeof CategoryLimits !== 'undefined') CategoryLimits.checkAfterSave(payload);
        if (window.NotificationsManager && NotificationsManager.refreshPlans) NotificationsManager.refreshPlans(true);
        flashSaveSuccess('✓ Updated!');
        Ui.toast('Updated: \u09F3 ' + Ui.money(upd.entry.amountBdt));
        leaveEdit();
        if (window.AppShell && AppShell.setLedgerTab) AppShell.setLedgerTab('entries');
        gotoView('ledger');
        return;
      }
      if (!navigator.onLine || !Api.getToken()) {
        await saveOffline(payload, !Api.getToken());
        return;
      }

      if (isTransfer) {
        const res = await Api.call('addTransfer', payload);
        const savedRows = Array.isArray(res.entries) ? res.entries : [];
        if (res.duplicate && !sameTransfer(payload, savedRows)) {
          invalidateAfterSave();
          $('entry-msg').textContent = 'An earlier try was already saved with different values. Check the Entries tab, then retype.';
          transferRequestId = newTransferId();
          return;
        }
        invalidateAfterSave();
        if (typeof CategoryLimits !== 'undefined' && !res.duplicate) {
          CategoryLimits.checkAfterSave(payload);
        }
        if (!res.duplicate && window.NotificationsManager && NotificationsManager.refreshPlans) {
          NotificationsManager.refreshPlans(true);
        }
        flashSaveSuccess('✓ Saved!');
        let tMsg = res.duplicate
          ? 'Already saved transfer'
          : 'Saved transfer: \u09F3 ' + Ui.money(payload.amount);
        if (!res.duplicate && payload.fee > 0) {
          tMsg += ' + Fee \u09F3 ' + Ui.money(payload.fee);
        }
        Ui.toast(tMsg);
        resetFields();
        if ($('t-amount')) $('t-amount').focus();
        return;
      }

      if (isBatch) {
        const res = await Api.call('addEntryBatch', payload);
        const savedRows = Array.isArray(res.entries) ? res.entries : [];
        if (res.duplicate && !sameBatch(payload, savedRows)) {
          invalidateAfterSave();
          $('entry-msg').textContent = 'An earlier try was already saved with different values. Check the Entries tab, then retype.';
          batchRequestId = newBatchId();
          return;
        }
        invalidateAfterSave();
        if (typeof CategoryLimits !== 'undefined' && !res.duplicate) {
          CategoryLimits.checkAfterSave(payload);
        }
        if (!res.duplicate && window.NotificationsManager && NotificationsManager.refreshPlans) {
          NotificationsManager.refreshPlans(true);
        }
        const totalBdt = savedRows.reduce(function (s, r) { return s + (Number(r.amountBdt) || 0); }, 0);
        const count = savedRows.length || payload.lines.length;
        flashSaveSuccess('✓ Saved!');
        Ui.toast(res.duplicate
          ? 'Already saved (' + count + ' entries)'
          : 'Saved ' + count + ' entries: \u09F3 ' + Ui.money(totalBdt));
        resetFields();
        if (lines[0]) lines[0].amtEl.focus();
        return;
      }

      const res = await Api.call('addEntry', payload);
      if (res.duplicate && !sameEntry(payload, res.entry)) {
        $('entry-msg').textContent = 'An earlier try was already saved with different values. Check the Entries tab, then retype.';
        entryId = newId();
        return;
      }
      invalidateAfterSave();
      if (typeof CategoryLimits !== 'undefined' && !res.duplicate) {
        CategoryLimits.checkAfterSave(payload);
      }
      if (!res.duplicate && window.NotificationsManager && NotificationsManager.refreshPlans) {
        NotificationsManager.refreshPlans(true);
      }
      flashSaveSuccess('✓ Saved!');
      const linked = !!payload.planId;
      let msg = res.duplicate
        ? 'Already saved'
        : 'Saved: \u09F3 ' + Ui.money(res.entry.amountBdt);
      if (!res.duplicate && linked) msg += ' (linked to plan)';
      Ui.toast(msg);
      resetFields();
      if (linked) {
        gotoView('budget');
      } else if (lines[0]) {
        lines[0].amtEl.focus();
      }
    } catch (e) {
      const details = e.details || {};
      const field = details.field;
      if (mode !== 'edit' && (e.code === 'NETWORK' || e.code === 'UNAUTHORIZED')) {
        await saveOffline(payload, false);
        return;
      }
      if (e.code === 'VALIDATION') {
        if (type === 'Transfer' && field) {
          if ((field === 'fee' || field === 'feeCategory') && !transferFeeOpen) {
            setTransferFeeOpen(true);
          }
          const tErrEl = document.querySelector('#transfer-fields .ferr[data-for="' + field + '"]') ||
            document.querySelector('#form-entry .ferr[data-for="' + field + '"]');
          if (tErrEl) setFieldError(field, e.message);
          else $('entry-msg').textContent = e.message;
        } else if (Array.isArray(details.lineErrors) && details.lineErrors.length) {
          applyLineErrors(details.lineErrors);
          $('entry-msg').textContent = e.message || 'Fix highlighted lines.';
        } else if (field && (HEADER_FIELDS.indexOf(field) !== -1)) {
          setFieldError(field, e.message);
        } else if (field && SINGLE_LINE_FIELDS.indexOf(field) !== -1 && lines.length === 1) {
          setLineError(0, field, e.message);
        } else {
          $('entry-msg').textContent = e.message;
        }
      } else if (e.code === 'NETWORK') {
        $('entry-msg').textContent = 'No connection. Nothing was lost: fix the connection and tap Save again.';
      } else {
        $('entry-msg').textContent = e.message;
      }
    } finally {
      saving = false;
      btn.disabled = false;
      btn.textContent = saveLabel();
    }
  }

  /** Forgets loaded data and typed values (used when locking). */
  function clear() {
    loadSeq++;
    planLoadSeq++;
    loadPromise = null;
    if (activeEntryLoad) activeEntryLoad.clear();
    activeEntryLoad = null;
    lists = null;
    planGroups = [];
    mode = 'add';
    offlineKey = '';
    legacyOriginalInst = '';
    clearPlan();
    refreshPlanChoices();
    trimToSingleLine();
    $('form-entry').reset();
    setType('Expense');
    resetFields();
    applyMode();
  }

  /** Wires the form once; calling it again does nothing. */
  function init() {
    if (inited) return;
    inited = true;
    try { localStorage.removeItem('ft_plan_choices'); } catch (e) { /* storage blocked */ }
    entryId = newId();
    batchRequestId = newBatchId();
    transferRequestId = newTransferId();
    addLine(null, { keepExtras: true });

    $('f-date').value = todayLocal();
    $('f-date').max = todayLocal();
    document.querySelectorAll('#seg-type .seg-btn').forEach(function (b) {
      b.addEventListener('click', function () { setType(b.dataset.type); });
    });
    $('f-currency').addEventListener('change', onCurrencyChange);
    $('f-rate').addEventListener('input', function () {
      setFieldError('rate', '');
      updatePreview();
    });
    if ($('f-rate-confirm')) {
      $('f-rate-confirm').addEventListener('change', function () {
        setFieldError('rate', '');
      });
    }
    if ($('btn-add-line')) {
      $('btn-add-line').addEventListener('click', function () {
        addLine(null, { focus: true });
      });
    }
    if (window.Calc && $('t-amount')) {
      tAmtCalc = Calc.attach($('t-amount'), {
        errorEl: document.querySelector('#transfer-fields .ferr[data-for="amount"]'),
        positiveMsg: 'Enter an amount greater than zero.',
        onValueChange: updateTransferPreview
      });
    } else if ($('t-amount')) {
      $('t-amount').addEventListener('input', updateTransferPreview);
    }
    if (window.Calc && $('t-fee')) {
      tFeeCalc = Calc.attach($('t-fee'), {
        errorEl: document.querySelector('#transfer-fields .ferr[data-for="fee"]'),
        allowEmpty: true,
        allowZero: true,
        onValueChange: updateTransferPreview
      });
    } else if ($('t-fee')) {
      $('t-fee').addEventListener('input', updateTransferPreview);
    }
    if ($('t-from')) {
      $('t-from').addEventListener('change', function () {
        setFieldError('fromAccount', '');
        syncTransferAccountLocks();
        updateTransferPreview();
      });
    }
    if ($('t-to')) {
      $('t-to').addEventListener('change', function () {
        setFieldError('toAccount', '');
        syncTransferAccountLocks();
        updateTransferPreview();
      });
    }
    if ($('t-fee-cat')) {
      $('t-fee-cat').addEventListener('change', function () {
        setFieldError('feeCategory', '');
      });
    }
    if ($('btn-toggle-fee')) {
      $('btn-toggle-fee').addEventListener('click', function () {
        setTransferFeeOpen(!transferFeeOpen);
      });
    }
    if ($('f-plan')) $('f-plan').addEventListener('change', onPlanSelect);
    $('form-entry').addEventListener('submit', onSubmit);
    $('btn-cancel-edit').addEventListener('click', cancelEdit);
    const btnDiscard = $('btn-discard-offline');
    if (btnDiscard) btnDiscard.addEventListener('click', discardOffline);
    const rm = $('plan-link-remove');
    if (rm) rm.addEventListener('click', clearPlan);
    window.addEventListener('focus', onShow);
    window.addEventListener('plans-changed', loadPlans);
    window.addEventListener('online', function () {
      refreshPlanChoices();
      applyMode();
      if (!$('shell').hidden && lists) loadPlans();
    });
    window.addEventListener('offline', function () {
      refreshPlanChoices();
      applyMode();
    });
    syncLinesUI();
    watchShell();
  }

  /** Loads the lists whenever the main app screen becomes visible. */
  function watchShell() {
    const shell = $('shell');
    new MutationObserver(function () {
      if (!shell.hidden && !lists) load();
    }).observe(shell, { attributes: true, attributeFilter: ['hidden'] });
    if (!shell.hidden && !lists) load();
  }

  // Start right away: this script is loaded at the end of the page.
  init();

  const api = {
    init: init,
    load: load,
    onShow: onShow,
    clear: clear,
    clearLocalCache: clearLocalCache,
    getLists: getLists,
    startEdit: startEdit,
    startCopy: startCopy,
    prefillFromPlan: prefillFromPlan,
    loadDraft: loadDraft,
    startEditOffline: startEditOffline
  };
  if (typeof window !== 'undefined') window.EntryForm = api;
  return api;
})();
