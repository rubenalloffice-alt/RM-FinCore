/**
 * The Add/Edit Entry form: loads the dropdown lists, adapts the fields to
 * the entry type, shows a live BDT preview and saves through the backend.
 * The same entryId is reused until a save succeeds, so a retry after a
 * lost connection can never create a duplicate row.
 *
 * The form starts itself: it wires its events when this file loads and
 * loads the lists whenever the main app screen becomes visible.
 *
 * Offline: the lists are remembered on the phone (LISTS_KEY). When there is
 * no internet (or no login), a new entry is saved in the Queue and sent
 * later by Sync. Editing an existing entry always needs internet.
 */
const EntryForm = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const NO_CAT_TYPES = ['Add Money', 'Deposit', 'Withdrawal'];
  const LEGACY_TYPES = ['Deposit', 'Withdrawal'];
  const FIELDS = ['date', 'amount', 'currency', 'rate', 'category', 'institution', 'planId', 'fee', 'feeCategory', 'details'];
  const LISTS_KEY = 'ft_lists';   // localStorage: minimal names/types/codes/lastRate only (never amounts/plans)

  let lists = null;       // { categories, institutions, currencies } from the server
  let planGroups = [];    // [{ budgetId, name, items }] for G1 dropdown
  let type = 'Expense';   // currently selected entry type
  let legacyType = '';    // 'Deposit' | 'Withdrawal' only while editing a legacy row
  let legacyOriginalInst = ''; // preserves legacy row's original account on edit
  let mode = 'add';       // 'add' or 'edit'
  let entryId = '';       // id for the entry being typed or edited
  let planId = '';        // plan item this entry is linked to ('' = none)
  let planTitle = '';     // its name, for the banner
  let saving = false;     // blocks double taps
  let inited = false;     // init() runs only once
  let loadPromise = null; // shares one in-flight load between callers
  let loadSeq = 0;        // monotonic counter preventing stale list overwrites
  let amountCalc = null;  // Calc controller on #f-amount
  let feeCalc = null;     // Calc controller on #f-fee

  /** Makes a new random entry id (letters and digits, 33 chars). */
  function newId() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let hex = '';
    bytes.forEach(function (b) { hex += b.toString(16).padStart(2, '0'); });
    return 'e' + hex;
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

  /** Shows or clears the error text under one field. */
  function setFieldError(field, text) {
    const el = document.querySelector('.ferr[data-for="' + field + '"]');
    if (el) el.textContent = text || '';
  }

  /** Clears every field error and the general message. */
  function clearErrors() {
    FIELDS.forEach(function (f) { setFieldError(f, ''); });
    $('entry-msg').textContent = '';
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

  /** Text of the save button for the current mode. */
  function saveLabel() {
    if (mode === 'edit') return 'Update entry';
    if (mode === 'edit-offline') return 'Save changes';
    return 'Save entry';
  }

  function isOfflinePlanRestricted() {
    return !navigator.onLine || !Api.getToken();
  }

  function refreshPlanVisibility() {
    const offlineRestricted = isOfflinePlanRestricted();
    const wrap = $('field-plan');
    const sel = $('f-plan');
    const offlineMsg = $('plan-offline-msg');
    if (offlineRestricted) {
      if (wrap) wrap.hidden = true;
      if (sel) sel.hidden = true;
      if (offlineMsg) offlineMsg.hidden = mode !== 'add';
    } else {
      if (sel) sel.hidden = false;
      if (offlineMsg) offlineMsg.hidden = true;
    }
  }

  /** Updates the title, the save button and the cancel button for the mode. */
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
    const feeGroup = $('field-fee-group');
    if (feeGroup) feeGroup.hidden = mode !== 'add';
    $('btn-save').textContent = saveLabel();
    refreshPlanVisibility();
  }

  /** Picks default Expense category for G2 Charge / Fee. */
  function defaultFeeCategory(expCats) {
    const preferred = expCats.filter(function (c) { return /fee|charge|bank|service/i.test(c.label); })[0];
    if (preferred) return preferred.value;
    const other = expCats.filter(function (c) { return c.value === 'Other Expense'; })[0];
    return other ? other.value : (expCats[0] ? expCats[0].value : '');
  }

  /** Fills the G2 Fee category dropdown with active Expense categories. */
  function refreshFeeCategories() {
    const sel = $('f-fee-cat');
    if (!sel || !lists) return;
    const expCats = lists.categories
      .filter(function (c) { return c.type === 'Expense'; })
      .map(function (c) { return { value: c.name, label: c.name }; });
    fillSelect(sel, expCats, expCats.length ? null : 'None');
    if (expCats.length) sel.value = defaultFeeCategory(expCats);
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

  /** Rebuilds category, account, and plan choices for the current type. */
  function refreshChoices() {
    if (!lists) return;
    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;
    $('field-category').hidden = hideCat;

    const cats = lists.categories
      .filter(function (c) { return c.type === type; })
      .map(function (c) { return { value: c.name, label: c.name }; });
    fillSelect($('f-category'), cats, 'Choose a category');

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
    refreshPlanChoices();
  }

  /** Populates the G1 grouped Budget Plan dropdown with items matching current type. */
  function refreshPlanChoices() {
    const wrap = $('field-plan');
    const sel = $('f-plan');
    if (!wrap || !sel) return;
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
    if (!sel) return;
    const picked = sel.value;
    if (!picked) {
      clearPlan();
      return;
    }
    const item = findPlanInGroups(picked);
    planId = picked;
    planTitle = item ? item.title : (sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].text : 'plan item');
    showPlanBanner();
    if (item) {
      if (!$('f-amount').value.trim()) {
        const amt = item.remaining > 0 ? item.remaining : item.plannedAmount;
        $('f-amount').value = String(amt);
        if (amountCalc) amountCalc.updateLive();
        updatePreview();
      }
      if (NO_CAT_TYPES.indexOf(type) === -1 && !$('f-category').value && item.category) {
        $('f-category').value = item.category;
      }
      setAccountValue(item.institution, false);
      if (!$('f-details').value.trim()) {
        $('f-details').value = item.title || '';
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

  /** Shows the rate field for foreign currencies and pre-fills the last rate. */
  function onCurrencyChange() {
    if (!lists) return;
    const code = $('f-currency').value;
    const foreign = code !== 'BDT';
    $('field-rate').hidden = !foreign;
    if (foreign) {
      const cur = lists.currencies.filter(function (c) { return c.code === code; })[0];
      $('f-rate').value = cur && cur.lastRate ? String(cur.lastRate) : '';
    } else {
      $('f-rate').value = '';
    }
    updatePreview();
  }

  /** Updates the "= BDT" line under the amount. */
  function updatePreview() {
    const el = $('bdt-preview');
    const code = $('f-currency').value;
    const amount = parseNumber($('f-amount').value);
    const rate = parseNumber($('f-rate').value);
    if (code === 'BDT' || !(amount > 0) || !(rate > 0)) { el.hidden = true; return; }
    el.textContent = '\u2248 \u09F3 ' + Ui.money(Math.round(amount * rate * 100) / 100) + ' (BDT)';
    el.hidden = false;
  }

  /** Switches the entry type and adapts the form cleanly (supports read-only legacy types). */
  function setType(next) {
    const isLegacy = LEGACY_TYPES.indexOf(next) !== -1;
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

    if (!isLegacy) {
      document.querySelectorAll('.seg-btn').forEach(function (b) {
        b.classList.toggle('active', b.dataset.type === type);
      });
    }
    clearErrors();
    if (NO_CAT_TYPES.indexOf(type) !== -1) {
      clearPlan();
    } else if (planId) {
      const existing = findPlanInGroups(planId);
      if (existing && existing.type !== type) clearPlan();
    }
    refreshChoices();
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
    if (p && LEGACY_TYPES.indexOf(p.type) !== -1) {
      Ui.toast('Savings transfers arrive with the Transfer feature.');
      return;
    }
    if (!lists) await load();
    if (!lists) { Ui.toast('Could not load your lists. Try again.', null, 'error'); return; }
    mode = 'add';
    legacyOriginalInst = '';
    entryId = newId();
    setType(p.type);
    $('f-date').value = todayLocal();
    $('f-currency').value = 'BDT';
    onCurrencyChange();
    $('f-amount').value = String(p.amount);
    if (p.category) $('f-category').value = p.category;
    setAccountValue(p.institution, true);
    $('f-details').value = p.details || '';
    planId = p.planId;
    planTitle = p.title || p.details || '';
    if (amountCalc) amountCalc.updateLive();
    updatePreview();
    applyMode();
    refreshPlanChoices();
    showPlanBanner();
    gotoView('add');
    $('entry-msg').textContent = 'Check the amount, then save. This entry will be linked to the plan.';
  }

  /** Fetches open budget plan items for the G1 dropdown (reuses AppStore when available). */
  async function loadPlans(force) {
    if (isOfflinePlanRestricted()) {
      planGroups = [];
      refreshPlanChoices();
      return;
    }
    try {
      const hasStore = typeof AppStore !== 'undefined';
      if (hasStore) await AppStore.waitBootstrap();
      const res = hasStore
        ? await AppStore.getBudgets({ force: !!force })
        : await Api.call('listBudgets');
      const all = Array.isArray(res && res.budgets) ? res.budgets.filter(function (b) { return !b.isDeleted; }) : [];
      if (!all.length) {
        planGroups = [];
        refreshPlanChoices();
        return;
      }
      const defId = res.defaultBudgetId || '';
      all.sort(function (a, b) {
        if (a.budgetId === defId) return -1;
        if (b.budgetId === defId) return 1;
        return 0;
      });
      const picked = all.slice(0, 3);
      const details = await Promise.all(picked.map(function (b) {
        const p = hasStore ? AppStore.getBudget(b.budgetId, { force: !!force }) : Api.call('getBudget', { budgetId: b.budgetId });
        return p.catch(function () { return null; });
      }));
      if (isOfflinePlanRestricted()) {
        planGroups = [];
      } else {
        planGroups = details.filter(function (d) { return d && d.budget; }).map(function (d) {
          return { budgetId: d.budget.budgetId, name: d.budget.name, items: d.items || [] };
        });
      }
      refreshPlanChoices();
    } catch (e) {
      planGroups = [];
      refreshPlanChoices();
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

  /** Uses the remembered lists. Returns true when there were some. */
  function useCachedLists() {
    const cached = readListsCache();
    if (!cached) return false;
    lists = projectLists(cached);
    planGroups = [];
    refreshCurrencies();
    refreshFeeCategories();
    refreshChoices();
    $('entry-msg').textContent = '';
    return true;
  }

  /** Fetches the lists and fills the dropdowns. Falls back to the remembered lists offline. */
  async function fetchLists(force, seq) {
    if (!navigator.onLine && useCachedLists()) return;
    try {
      const hasStore = typeof AppStore !== 'undefined';
      if (hasStore) await AppStore.waitBootstrap();
      if (seq !== loadSeq) return;
      const next = hasStore ? await AppStore.getLists({ force: !!force }) : await Api.call('getLists');
      if (seq !== loadSeq) return;
      lists = next;
      saveListsCache(lists);
      refreshCurrencies();
      refreshFeeCategories();
      refreshChoices();
      loadPlans(force);
      $('entry-msg').textContent = '';
    } catch (e) {
      if (seq !== loadSeq) return;
      if (e.code === 'NETWORK' && useCachedLists()) return;
      lists = null;
      $('entry-msg').textContent = !navigator.onLine
        ? 'Open the app once with internet to load your categories.'
        : 'Could not load the lists: ' + e.message + ' Tap Save to try again.';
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

  /** Quick checks so obvious mistakes show up instantly. Returns true when fine. */
  function validateClient() {
    clearErrors();
    let ok = true;
    const fail = function (field, text) { setFieldError(field, text); ok = false; };
    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;

    if (!$('f-date').value) fail('date', 'Pick a date.');
    if (amountCalc) {
      const aRes = amountCalc.resolve();
      if (!aRes.ok) ok = false;
    } else {
      const amount = parseNumber($('f-amount').value);
      if (!(amount > 0)) fail('amount', 'Enter an amount greater than zero.');
    }
    if (mode === 'add' && $('f-fee')) {
      if (feeCalc) {
        const fRes = feeCalc.resolve();
        if (!fRes.ok) ok = false;
        else if (fRes.value > 0 && $('f-fee-cat') && !$('f-fee-cat').value) {
          fail('feeCategory', 'Choose a fee category.');
        }
      } else {
        const rawFee = $('f-fee').value.trim();
        if (rawFee !== '') {
          const feeVal = parseNumber(rawFee);
          if (!isFinite(feeVal) || feeVal < 0) fail('fee', 'Invalid amount');
        }
      }
    }
    if ($('f-currency').value !== 'BDT' && !(parseNumber($('f-rate').value) > 0)) {
      fail('rate', 'Enter the conversion rate.');
    }
    if (!hideCat && !$('f-category').value) fail('category', 'Choose a category.');
    const needAcc = !(legacyType && legacyOriginalInst === '');
    if (needAcc && !$('f-institution').value) fail('institution', 'Choose an account.');
    return ok;
  }

  /** Collects the form values into the request data. */
  function buildPayload() {
    const code = $('f-currency').value;
    const hideCat = NO_CAT_TYPES.indexOf(type) !== -1;
    const data = {
      entryId: entryId,
      type: legacyType || type,
      date: $('f-date').value,
      amount: parseNumber($('f-amount').value),
      currency: code,
      institution: $('f-institution').value,
      details: $('f-details').value,
      source: 'app'
    };
    if (code !== 'BDT') data.rate = parseNumber($('f-rate').value);
    if (!hideCat) data.category = $('f-category').value;
    if (mode === 'edit') data.planId = planId;        // '' removes an old link
    else if (planId) data.planId = planId;
    return data;
  }

  /** Builds a companion Expense entry payload when G2 Charge / Fee > 0 (add mode only). */
  function buildFeePayload(mainPayload) {
    if (mode !== 'add' || !$('f-fee')) return null;
    const raw = $('f-fee').value.trim();
    if (!raw) return null;
    const feeVal = parseNumber(raw);
    if (!(feeVal > 0)) return null;
    const feeCat = $('f-fee-cat') ? $('f-fee-cat').value : '';
    const ref = mainPayload.details.trim()
      ? mainPayload.details.trim().slice(0, 120)
      : (mainPayload.category || mainPayload.institution || mainPayload.type);
    const feeData = {
      entryId: (mainPayload.entryId + '-fee').slice(0, 64),
      type: 'Expense',
      date: mainPayload.date,
      amount: feeVal,
      currency: mainPayload.currency,
      category: feeCat,
      institution: mainPayload.institution || '',
      details: 'Fee (' + mainPayload.type + '): ' + ref,
      source: 'fee'
    };
    if (mainPayload.currency !== 'BDT') feeData.rate = mainPayload.rate;
    return feeData;
  }

  /** True when the stored entry matches what we sent. */
  function sameEntry(sent, stored) {
    return sent.type === stored.type && sent.date === stored.date &&
      sent.amount === stored.amount && sent.currency === stored.currency &&
      (sent.category || '') === stored.category && (sent.institution || '') === stored.institution &&
      sent.details.trim() === stored.details;
  }

  /** Clears the typed amount, fee, details, category, and resets Account to default Cash-type. */
  function resetFields() {
    legacyOriginalInst = '';
    $('f-amount').value = '';
    if ($('f-fee')) $('f-fee').value = '';
    $('f-details').value = '';
    $('f-category').value = '';
    $('f-institution').value = defaultAccountName();
    $('f-currency').value = 'BDT';
    if (amountCalc) amountCalc.updateLive();
    if (feeCalc) feeCalc.updateLive();
    refreshFeeCategories();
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
    legacyOriginalInst = '';
    if (LEGACY_TYPES.indexOf(type) !== -1) type = 'Expense';
    setType(type || 'Expense');
    resetFields();
    clearErrors();
    applyMode();
  }

  /** Fills the form with an existing entry and switches to edit mode (safe for legacy types). */
  function startEdit(entry) {
    if (!lists) return;
    mode = 'edit';
    entryId = entry.entryId;
    planId = entry.planId || '';
    const foundPlan = planId ? findPlanInGroups(planId) : null;
    planTitle = foundPlan ? foundPlan.title : (planId ? 'a plan item' : '');
    showPlanBanner();
    legacyOriginalInst = entry.institution || '';
    setType(entry.type);
    $('f-date').value = entry.date;
    $('f-currency').value = entry.currency;
    onCurrencyChange();
    $('f-rate').value = entry.currency === 'BDT' ? '' : String(entry.rate);
    $('f-amount').value = String(entry.amount);
    if (amountCalc) amountCalc.updateLive();
    if ($('f-fee')) $('f-fee').value = '';
    if (feeCalc) feeCalc.updateLive();
    if (entry.category) $('f-category').value = entry.category;
    const instSel = $('f-institution');
    if (entry.institution && !Array.prototype.some.call(instSel.options, function (o) { return o.value === entry.institution; })) {
      const legacyOpt = document.createElement('option');
      legacyOpt.value = entry.institution;
      legacyOpt.textContent = entry.institution + ' (inactive)';
      instSel.appendChild(legacyOpt);
    }
    instSel.value = entry.institution || '';
    $('f-details').value = entry.details;
    updatePreview();
    applyMode();
    gotoView('add');
  }

  /** Fills form inputs from a queued or rejected offline payload. */
  function populateDraftFields(p) {
    setType(p.type === 'Deposit' ? 'Add Money' : (p.type === 'Withdrawal' ? 'Expense' : p.type));
    $('f-date').value = p.date;
    $('f-currency').value = p.currency;
    onCurrencyChange();
    if (p.currency !== 'BDT' && p.rate) $('f-rate').value = String(p.rate);
    $('f-amount').value = String(p.amount);
    if (amountCalc) amountCalc.updateLive();
    if (p.category) $('f-category').value = p.category;
    setAccountValue(p.institution, true);
    $('f-details').value = p.details || '';
    updatePreview();
    applyMode();
    gotoView('add');
  }

  /** Puts a not-accepted waiting entry back into the form so it can be corrected. */
  function loadDraft(p) {
    if (!lists) return;
    mode = 'add';
    legacyOriginalInst = '';
    entryId = newId();
    planId = p.planId || '';
    planTitle = planId ? 'a plan item' : '';
    showPlanBanner();
    populateDraftFields(p);
    $('entry-msg').textContent = 'Fix the highlighted problem, then save again.';
  }

  /** Loads an existing offline entry into the form for editing. */
  function startEditOffline(item) {
    if (!lists) {
      load().then(function () { startEditOffline(item); });
      return;
    }
    mode = 'edit-offline';
    legacyOriginalInst = '';
    entryId = item.entryId;
    const p = item.payload;
    planId = p.planId || '';
    planTitle = planId ? 'a plan item' : '';
    showPlanBanner();
    populateDraftFields(p);
    $('f-amount').focus();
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

  /**
   * Saves a new entry on the phone for later sending.
   * @param {Object} payload addEntry data.
   * @param {boolean} hold true when added without a PIN login.
   * @returns {Promise<boolean>} true when it was stored.
   */
  async function saveOffline(payload, hold, feePayload) {
    try {
      await Queue.add(payload, { hold: hold });
      if (feePayload) await Queue.add(feePayload, { hold: hold });
    } catch (e) {
      $('entry-msg').textContent = 'Could not save on this phone: ' + e.message;
      return false;
    }
    flashSaveSuccess('✓ Saved!');
    Ui.toast(hold
      ? 'Saved on this phone (Pending unlock)'
      : 'Saved on phone: queued for sync');
    resetFields();
    $('f-amount').focus();
    return true;
  }

  /** Cancel button in edit mode. */
  function cancelEdit() {
    const wasOffline = mode === 'edit-offline';
    leaveEdit();
    if (!wasOffline) {
      gotoView('entries');
    }
  }

  /** Discards the offline entry being edited. */
  async function discardOffline() {
    if (!window.confirm('Discard this offline entry? It will not be saved anywhere.')) return;
    if (entryId && Queue.remove) {
      await Queue.remove(entryId);
      Ui.toast('Offline entry discarded');
    }
    leaveEdit();
  }

  /** Form submit: validate, save (add or update), report. */
  async function onSubmit(ev) {
    ev.preventDefault();
    if (saving) return;
    if (!lists) { await load(); if (!lists) return; }
    if (!validateClient()) return;

    const payload = buildPayload();
    const feePayload = buildFeePayload(payload);
    if (payload.currency !== 'BDT' && payload.rate === 1) {
      if (!window.confirm('The rate for ' + payload.currency + ' is 1. Is that correct?')) return;
    }

    const btn = $('btn-save');
    saving = true;
    btn.disabled = true;
    btn.textContent = 'Saving...';
    let mainSaved = false;
    try {
      if (mode === 'edit-offline') {
        if (Queue.updatePayload) {
          await Queue.updatePayload(entryId, payload);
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
        if (window.AppStore) AppStore.invalidate(['entries', 'reports', 'balances', 'limits', 'budgets', 'reminders']);
        if (window.DashboardView && DashboardView.invalidateCache) DashboardView.invalidateCache();
        if (window.Entries && Entries.invalidateCache) Entries.invalidateCache();
        if (window.ReportsView && ReportsView.invalidateCache) ReportsView.invalidateCache();
        if (window.BudgetView) BudgetView.invalidate();
        if (typeof CategoryLimits !== 'undefined') CategoryLimits.checkAfterSave(payload);
        if (window.NotificationsManager && NotificationsManager.refreshPlans) NotificationsManager.refreshPlans(true);
        flashSaveSuccess('✓ Updated!');
        Ui.toast('Updated: \u09F3 ' + Ui.money(upd.entry.amountBdt));
        leaveEdit();
        gotoView('entries');
        return;
      }
      if (!navigator.onLine || !Api.getToken()) {
        await saveOffline(payload, !Api.getToken(), feePayload);
        return;
      }
      const res = await Api.call('addEntry', payload);
      if (res.duplicate && !sameEntry(payload, res.entry)) {
        $('entry-msg').textContent = 'An earlier try was already saved with different values. Check the Entries tab, then retype.';
        entryId = newId();
        return;
      }
      mainSaved = true;
      let feeRes = null;
      if (feePayload) {
        feeRes = await Api.call('addEntry', feePayload);
      }
      if (window.AppStore) AppStore.invalidate(['entries', 'reports', 'balances', 'limits', 'budgets', 'reminders']);
      if (window.DashboardView && DashboardView.invalidateCache) DashboardView.invalidateCache();
      if (window.Entries && Entries.invalidateCache) Entries.invalidateCache();
      if (window.ReportsView && ReportsView.invalidateCache) ReportsView.invalidateCache();
      if (window.BudgetView) BudgetView.invalidate();
      if (typeof CategoryLimits !== 'undefined' && !res.duplicate) {
        CategoryLimits.checkAfterSave(payload);
      }
      if (!res.duplicate && window.NotificationsManager && NotificationsManager.refreshPlans) {
        NotificationsManager.refreshPlans(true);
      }
      if (feePayload) loadPlans();
      flashSaveSuccess('✓ Saved!');
      const linked = !!payload.planId;
      let msg = res.duplicate
        ? 'Already saved'
        : 'Saved: \u09F3 ' + Ui.money(res.entry.amountBdt);
      if (!res.duplicate && feeRes && feeRes.entry) {
        msg += ' + Fee \u09F3 ' + Ui.money(feeRes.entry.amountBdt);
      }
      if (!res.duplicate && linked) msg += ' (linked to plan)';
      Ui.toast(msg);
      resetFields();
      if (linked) {
        if (window.BudgetView && BudgetView.setSubTab) BudgetView.setSubTab('budgets');
        gotoView('budget');
      } else {
        $('f-amount').focus();
      }
    } catch (e) {
      const field = e.details && e.details.field;
      if (mode !== 'edit' && (e.code === 'NETWORK' || e.code === 'UNAUTHORIZED')) {
        if (mainSaved && feePayload) {
          await saveOffline(feePayload, false, null);
        } else {
          await saveOffline(payload, false, feePayload);
        }
        return;
      }
      if (e.code === 'VALIDATION' && FIELDS.indexOf(field) !== -1) {
        setFieldError(field, e.message);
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
    lists = null;
    planGroups = [];
    mode = 'add';
    legacyOriginalInst = '';
    clearPlan();
    refreshPlanChoices();
    $('form-entry').reset();
    setType('Expense');
    $('f-date').value = todayLocal();
    if (amountCalc) amountCalc.updateLive();
    if (feeCalc) feeCalc.updateLive();
    clearErrors();
    applyMode();
  }

  /** Wires the form once; calling it again does nothing. */
  function init() {
    if (inited) return;
    inited = true;
    try { localStorage.removeItem('ft_plan_choices'); } catch (e) { /* storage blocked */ }
    entryId = newId();
    $('f-date').value = todayLocal();
    $('f-date').max = todayLocal();
    document.querySelectorAll('.seg-btn').forEach(function (b) {
      b.addEventListener('click', function () { setType(b.dataset.type); });
    });
    $('f-currency').addEventListener('change', onCurrencyChange);
    if (window.Calc) {
      amountCalc = Calc.attach($('f-amount'), {
        errorEl: document.querySelector('.ferr[data-for="amount"]'),
        positiveMsg: 'Enter an amount greater than zero.',
        onValueChange: updatePreview
      });
      if ($('f-fee')) {
        feeCalc = Calc.attach($('f-fee'), {
          errorEl: document.querySelector('.ferr[data-for="fee"]'),
          allowEmpty: true,
          allowZero: true
        });
      }
    } else {
      $('f-amount').addEventListener('input', updatePreview);
    }
    $('f-rate').addEventListener('input', updatePreview);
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
    applyMode();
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
    prefillFromPlan: prefillFromPlan,
    loadDraft: loadDraft,
    startEditOffline: startEditOffline
  };
  if (typeof window !== 'undefined') window.EntryForm = api;
  return api;
})();