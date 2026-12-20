/**
 * Settings screen: manage categories, institutions and currencies,
 * run and list backups, sign out everywhere, and the connection card.
 * Nothing is ever deleted: items are switched off (inactive) so old
 * entries and reports keep working. After every change the Add form
 * lists are reloaded, so new items show up in its dropdowns at once.
 * All text is placed with textContent (no HTML injection).
 */
const Settings = (function () {

  const $ = function (id) { return document.getElementById(id); };
  const INSTITUTION_TYPES = ['Cash', 'Bank', 'DPS', 'FDR', 'Wallet', 'Other'];

  let wired = false;
  let seq = 0;        // ignores answers that arrive after the screen was cleared
  let data = null;    // last result of getSettingsData

  /** Makes an element with optional class and text. */
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  /** Today's date on this device as yyyy-mm-dd. */
  function todayLocal() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** Shows a short note under a card. ok=true makes it green. */
  function note(id, text, ok) {
    const p = $(id);
    p.textContent = text || '';
    p.className = 'msg' + (ok ? ' ok' : '');
  }

  /** Reloads the Add form lists so new, renamed, or switched-off items show there. */
  async function refreshFormLists() {
    if (window.AppStore) {
      AppStore.invalidate(['settings', 'lists', 'balances', 'entries', 'reports', 'budgets', 'debts', 'limits', 'reminders']);
    }
    try { await EntryForm.load(true); } catch (e) { /* the Add form shows its own error */ }
  }

  /** Disables a button while a request runs. Returns a function that re-enables it. */
  function lock(btn) {
    btn.disabled = true;
    return function () { btn.disabled = false; };
  }

  // ---------- Lists ----------

  /** Builds one row: name, small sub text and an On/Off button. */
  function itemRow(name, sub, active, onToggle) {
    const row = el('div', 'list-row' + (active ? '' : ' is-off'));
    const main = el('div', 'list-main');
    const title = el('div', 'list-title', name);
    if (!active) title.appendChild(el('span', 'chip-off', 'Inactive'));
    main.appendChild(title);
    if (sub) main.appendChild(el('div', 'list-sub', sub));
    row.appendChild(main);
    if (onToggle) {
      const btn = el('button', 'btn ghost small', active ? 'Turn off' : 'Turn on');
      btn.type = 'button';
      btn.addEventListener('click', function () { onToggle(btn, !active); });
      row.appendChild(btn);
    }
    return row;
  }

  /** Draws the category list, grouped by type. */
  function renderCategories() {
    const box = $('set-cat-list');
    box.textContent = '';
    ['Income', 'Expense'].forEach(function (type) {
      box.appendChild(el('h4', 'group-title', type + ' categories'));
      const items = data.categories.filter(function (c) { return c.type === type; });
      if (!items.length) box.appendChild(el('p', 'muted small', 'None yet.'));
      items.forEach(function (c) {
        box.appendChild(itemRow(c.name, '', c.active, function (btn, next) {
          toggle('setCategoryActive', c.id, next, btn, 'msg-cat');
        }));
      });
    });
  }

  /** Draws the Account list with name-only inline Rename (type cannot change after creation). */
  function renderInstitutions() {
    const box = $('set-ins-list');
    box.textContent = '';
    data.institutions.forEach(function (i) {
      const row = el('div', 'list-row' + (i.active ? '' : ' is-off'));

      const renderReadView = function () {
        row.textContent = '';
        const main = el('div', 'list-main');
        const title = el('div', 'list-title', i.name);
        if (!i.active) title.appendChild(el('span', 'chip-off', 'Inactive'));
        main.appendChild(title);
        main.appendChild(el('div', 'list-sub', i.type));
        row.appendChild(main);

        const acts = el('div', 'list-actions');
        const renBtn = el('button', 'btn ghost small', 'Rename');
        renBtn.type = 'button';
        renBtn.addEventListener('click', function () { renderEditView(); });
        const togBtn = el('button', 'btn ghost small', i.active ? 'Turn off' : 'Turn on');
        togBtn.type = 'button';
        togBtn.addEventListener('click', function () {
          toggle('setInstitutionActive', i.id, !i.active, togBtn, 'msg-ins');
        });
        acts.appendChild(renBtn);
        acts.appendChild(togBtn);
        row.appendChild(acts);
      };

      const renderEditView = function () {
        row.textContent = '';
        const main = el('div', 'list-main');
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.maxLength = 40;
        inp.className = 'rename-input';
        inp.value = i.name;
        inp.setAttribute('aria-label', 'Rename account ' + i.name);
        main.appendChild(inp);
        main.appendChild(el('div', 'list-sub', i.type + ' (type cannot change)'));
        row.appendChild(main);

        const acts = el('div', 'list-actions');
        const saveBtn = el('button', 'btn primary small', 'Save');
        saveBtn.type = 'button';
        const cancelBtn = el('button', 'btn ghost small', 'Cancel');
        cancelBtn.type = 'button';
        const saveRename = function () {
          const nextName = inp.value.trim();
          if (nextName === i.name) { renderReadView(); return; }
          renameAccount(i.id, nextName, saveBtn, cancelBtn);
        };
        saveBtn.addEventListener('click', saveRename);
        cancelBtn.addEventListener('click', renderReadView);
        inp.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') { ev.preventDefault(); saveRename(); }
          if (ev.key === 'Escape') { ev.preventDefault(); renderReadView(); }
        });
        acts.appendChild(saveBtn);
        acts.appendChild(cancelBtn);
        row.appendChild(acts);
        inp.focus();
        inp.select();
      };

      renderReadView();
      box.appendChild(row);
    });
  }

  /** Renames an account in place (name only) and invalidates cached AppStore slices. */
  async function renameAccount(id, name, saveBtn, cancelBtn) {
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    note('msg-ins', '');
    try {
      await Api.call('renameInstitution', { id: id, name: name });
      seq++;
      if (window.AppStore) {
        AppStore.invalidate(['settings', 'lists', 'balances', 'entries', 'reports', 'budgets', 'debts', 'limits', 'reminders']);
      }
      await loadData();
      await refreshFormLists();
      if (window.NotificationsManager && NotificationsManager.refreshPlans) NotificationsManager.refreshPlans(true);
      note('msg-ins', 'Renamed.', true);
    } catch (e) {
      note('msg-ins', e.message);
      saveBtn.disabled = false;
      cancelBtn.disabled = false;
    }
  }

  /** Draws the currency list (no switch: currencies cannot be removed). */
  function renderCurrencies() {
    const box = $('set-cur-list');
    box.textContent = '';
    data.currencies.forEach(function (c) {
      const sub = c.code === data.baseCurrency ? 'Base currency'
        : (c.lastRate ? 'Last rate used: ' + c.lastRate : 'No rate used yet');
      box.appendChild(itemRow(c.code + ' \u2013 ' + c.name, sub, true, null));
    });
  }

  /** Draws all three lists. */
  function renderAll() {
    renderCategories();
    renderInstitutions();
    renderCurrencies();
  }

  /** Loads the lists from the server and draws them. */
  async function loadData() {
    const mine = ++seq;
    try {
      const res = await Api.call('getSettingsData');
      if (mine !== seq) return;
      data = res;
      renderAll();
    } catch (e) {
      if (mine !== seq) return;
      note('msg-cat', 'Could not load the lists: ' + e.message);
    }
  }

  /** Looks up an account's current balance before allowing turn-off. */
  async function checkAccountBalance(id) {
    const inst = data && Array.isArray(data.institutions)
      ? data.institutions.filter(function (x) { return x.id === id; })[0]
      : null;
    const fallbackName = (inst && inst.name) || '';
    const asOf = todayLocal();
    let balRes;
    try {
      balRes = window.AppStore && typeof AppStore.getBalances === 'function'
        ? await AppStore.getBalances(asOf)
        : await Api.call('getBalances', { asOf: asOf });
    } catch (e) {
      return { ok: false, error: (e && e.message) ? e.message : 'Could not check account balance. Try again.' };
    }
    const rows = balRes && Array.isArray(balRes.institutions) ? balRes.institutions : null;
    if (!rows) return { ok: false, error: 'Could not check account balance. Try again.' };
    const idStr = String(id || '').trim();
    const lowerName = fallbackName.trim().toLowerCase();
    const hit = (idStr ? rows.filter(function (r) {
      const rId = r && (r.id !== undefined ? r.id : r.accountId);
      return rId !== undefined && rId !== null && String(rId).trim() === idStr;
    })[0] : null) || (lowerName ? rows.filter(function (r) {
      const rName = r && (r.institution !== undefined ? r.institution : r.name);
      return String(rName || '').trim().toLowerCase() === lowerName;
    })[0] : null);
    const balance = hit && hit.balance !== undefined && hit.balance !== null ? Number(hit.balance) : 0;
    if (!isFinite(balance)) return { ok: false, error: 'Could not check account balance. Try again.' };
    const name = (hit && (hit.institution || hit.name)) || fallbackName || 'this account';
    return { ok: true, name: name, balance: balance };
  }

  /** Switches a category or institution on or off, then refreshes. */
  async function toggle(action, id, active, btn, msgId) {
    const unlock = lock(btn);
    note(msgId, '');
    try {
      if (action === 'setInstitutionActive' && active === false) {
        const bal = await checkAccountBalance(id);
        if (!bal.ok) {
          note(msgId, bal.error);
          return;
        }
        if (Math.abs(bal.balance) > 0.005) {
          const ok = window.confirm('Turn off "' + bal.name + '"? It still has a balance of \u09F3 ' + Ui.money(bal.balance) + '. Existing entries and reports stay unchanged.');
          if (!ok) return;
        }
      }
      await Api.call(action, { id: id, active: active });
      seq++;
      if (window.AppStore) {
        AppStore.invalidate(['settings', 'lists', 'balances', 'entries', 'reports', 'budgets', 'debts', 'limits', 'reminders']);
      }
      await loadData();
      await refreshFormLists();
      if (window.NotificationsManager && NotificationsManager.refreshPlans) NotificationsManager.refreshPlans(true);
      Ui.toast(active ? 'Turned on.' : 'Turned off. Old entries are unchanged.');
    } catch (e) {
      note(msgId, e.message);
    } finally {
      unlock();
    }
  }

  // ---------- Add forms ----------

  /** Runs one add action, then clears the form and refreshes. */
  async function submitAdd(ev, action, payloadFn, msgId, resetFn) {
    ev.preventDefault();
    const btn = ev.target.querySelector('button[type="submit"]');
    const unlock = lock(btn);
    note(msgId, '');
    try {
      await Api.call(action, payloadFn());
      seq++;
      if (window.AppStore) {
        AppStore.invalidate(['settings', 'lists', 'balances', 'entries', 'reports', 'budgets', 'debts', 'limits', 'reminders']);
      }
      resetFn();
      await loadData();
      await refreshFormLists();
      note(msgId, 'Added.', true);
    } catch (e) {
      note(msgId, e.message);
    } finally {
      unlock();
    }
  }

  // ---------- Backups ----------

  /** Draws the backup list. */
  function renderBackups(list) {
    const box = $('set-backup-list');
    box.textContent = '';
    if (!list.length) { box.appendChild(el('p', 'muted small', 'No backups yet.')); return; }
    list.forEach(function (b) {
      const row = el('div', 'list-row');
      const main = el('div', 'list-main');
      main.appendChild(el('div', 'list-title', b.createdAt || b.name));
      main.appendChild(el('div', 'list-sub', b.kind === 'manual' ? 'Manual backup' : 'Automatic backup'));
      row.appendChild(main);
      if (typeof b.url === 'string' && b.url.indexOf('https://') === 0) {
        const a = el('a', 'btn ghost small', 'Open');
        a.href = b.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        row.appendChild(a);
      }
      box.appendChild(row);
    });
  }

  /** Loads the backup list. */
  async function loadBackups() {
    const mine = seq;
    try {
      const res = await Api.call('listBackups');
      if (mine !== seq) return;
      renderBackups(res.backups || []);
    } catch (e) {
      if (mine !== seq) return;
      note('msg-backup', 'Could not load backups: ' + e.message);
    }
  }

  /** Makes a backup copy now. */
  async function runBackup() {
    const unlock = lock($('btn-backup'));
    note('msg-backup', 'Making a backup copy... this can take a few seconds.', true);
    try {
      await Api.call('runBackup');
      if (window.AppStore) AppStore.invalidate(['settings']);
      note('msg-backup', 'Backup created.', true);
      await loadBackups();
    } catch (e) {
      note('msg-backup', e.message);
    } finally {
      unlock();
    }
  }

  // ---------- Security and connection ----------

  /** Ends every session on every device. */
  async function signOutAll() {
    if (!window.confirm('Sign out on every device? You will need your PIN again here too.')) return;
    const unlock = lock($('btn-signout-all'));
    note('msg-security', '');
    try {
      await Api.call('signOutAll');
      if (window.EntryForm && EntryForm.clearLocalCache) EntryForm.clearLocalCache();
      if (window.BudgetView && BudgetView.clearLocalCache) BudgetView.clearLocalCache();
      else { try { localStorage.removeItem('ft_last_budget'); } catch (ignoreErr) { /* storage blocked */ } }
      if (window.AppShell && AppShell.clearLedgerLocalCache) AppShell.clearLedgerLocalCache();
      else { try { localStorage.removeItem('ft_ledger_tab'); } catch (ignoreErr) { /* storage blocked */ } }
      Api.setToken('');
      window.dispatchEvent(new CustomEvent('session-expired'));
    } catch (e) {
      note('msg-security', e.message);
    } finally {
      unlock();
    }
  }

  /** Renders server connection info and version mismatch warning if server sends a different version. */
  function renderAbout(info) {
    const p = $('about-text');
    const w = $('about-version-warn');
    if (!info) {
      if (p) p.textContent = 'Checking server...';
      if (w) { w.textContent = ''; w.hidden = true; }
      return;
    }
    if (p) {
      const ver = info.version ? ', backend ' + info.version : '';
      p.textContent = 'Connected to ' + info.app + ' (' + info.environment + ')' + ver + ', base currency ' + info.baseCurrency + '.';
    }
    if (w) {
      const appVer = typeof APP !== 'undefined' && APP.VERSION ? APP.VERSION : '';
      const mismatch = !!(info.version && appVer && info.version !== appVer);
      w.hidden = !mismatch;
      w.textContent = mismatch ? 'App and server versions differ. Reload the app.' : '';
    }
  }

  /** Fills the connection text from the server. */
  async function loadAbout() {
    const p = $('about-text');
    const w = $('about-version-warn');
    try {
      const info = await Api.call('whoami');
      renderAbout(info);
    } catch (e) {
      p.textContent = e.message;
      if (w) { w.textContent = ''; w.hidden = true; }
    }
  }

  // ---------- Wiring ----------

  /** Connects the forms and buttons once. */
  function wire() {
    if (wired) return;
    wired = true;
    const cat = $('form-cat'), ins = $('form-ins'), cur = $('form-cur');
    cat.addEventListener('submit', function (ev) {
      submitAdd(ev, 'addCategory', function () {
        return { name: $('set-cat-name').value, type: $('set-cat-type').value };
      }, 'msg-cat', function () { $('set-cat-name').value = ''; });
    });
    ins.addEventListener('submit', function (ev) {
      if (!$('set-ins-type').value) {
        ev.preventDefault();
        note('msg-ins', 'Choose a type.');
        $('set-ins-type').focus();
        return;
      }
      submitAdd(ev, 'addInstitution', function () {
        return { name: $('set-ins-name').value, type: $('set-ins-type').value };
      }, 'msg-ins', function () {
        $('set-ins-name').value = '';
        $('set-ins-type').value = '';
      });
    });
    cur.addEventListener('submit', function (ev) {
      submitAdd(ev, 'addCurrency', function () {
        return { code: $('set-cur-code').value, name: $('set-cur-name').value };
      }, 'msg-cur', function () { $('set-cur-code').value = ''; $('set-cur-name').value = ''; });
    });
    const typeSel = $('set-ins-type');
    const phOpt = document.createElement('option');
    phOpt.value = '';
    phOpt.textContent = 'Choose a type';
    phOpt.selected = true;
    typeSel.appendChild(phOpt);
    INSTITUTION_TYPES.forEach(function (t) {
      const o = document.createElement('option');
      o.value = t;
      o.textContent = t;
      typeSel.appendChild(o);
    });
    $('btn-backup').addEventListener('click', runBackup);
    $('btn-signout-all').addEventListener('click', signOutAll);
    $('btn-rem-test').addEventListener('click', sendReminderTest);
  }

  /** Applies bundled Settings data from AppStore (Phase 2 prefetch). */
  function renderReminderStatus(s) {
    const list = $('set-rem-status');
    list.textContent = '';
    if (!s) {
      const li = document.createElement('li');
      li.textContent = 'Could not read the reminder status.';
      list.appendChild(li);
      return;
    }
    const rows = [
      [s.tokenSet, 'Bot token saved in Script Properties'],
      [s.chatSet, 'Chat id saved in Script Properties'],
      [s.appUrlSet, 'App address (APP_URL) saved, so reminder links work'],
      [s.triggerInstalled, 'Hourly reminder job installed']
    ];
    rows.forEach(function (r) {
      const li = document.createElement('li');
      li.className = r[0] ? 'rem-ok' : 'rem-no';
      li.textContent = (r[0] ? '\u2713 ' : '\u2717 ') + r[1];
      list.appendChild(li);
    });
    const last = document.createElement('li');
    last.className = 'muted small';
    last.textContent = s.lastRun ? 'Last run: ' + s.lastRun : 'The job has not run yet.';
    list.appendChild(last);
  }

  /** Shows what is set up for Telegram reminders. */
  async function loadReminders() {
    const list = $('set-rem-status');
    list.textContent = '';
    try {
      const s = await Api.call('getReminderStatus');
      renderReminderStatus(s);
    } catch (e) {
      renderReminderStatus(null);
    }
  }

  function applyBundle(bundle) {
    if (!bundle) return;
    if (bundle.about) renderAbout(bundle.about);
    if (bundle.settingsData) {
      data = bundle.settingsData;
      renderAll();
    }
    if (bundle.reminderStatus !== undefined) renderReminderStatus(bundle.reminderStatus);
    if (bundle.backups) {
      if (bundle.backups.error) note('msg-backup', 'Could not load backups: ' + bundle.backups.error);
      else renderBackups(bundle.backups.backups || []);
    }
    if (typeof CategoryLimits !== 'undefined') CategoryLimits.showSettings();
  }

  /** Sends one test message to Telegram. */
  async function sendReminderTest() {
    const unlock = lock($('btn-rem-test'));
    note('msg-rem', 'Sending...');
    try {
      await Api.call('sendTestReminder');
      note('msg-rem', 'Sent. Check Telegram.', true);
    } catch (e) {
      note('msg-rem', e.message);
    } finally {
      unlock();
    }
  }

  /** Called when the Settings tab opens. */
  async function show(force) {
    wire();
    const my = seq;
    const hasStore = typeof AppStore !== 'undefined';
    if (hasStore && (AppStore.supportsBootstrap() || AppStore.has('settings'))) {
      try {
        const bundle = await AppStore.getSettingsBundle(AppStore.currentMonth(), {
          force: force === true,
          onUpdate: function (fresh) { if (my === seq && fresh) applyBundle(fresh); }
        });
        if (my !== seq) return;
        if (bundle) {
          applyBundle(bundle);
          return;
        }
      } catch (e) { /* fall back to individual calls cleanly */ }
    }
    if (my !== seq) return;
    loadReminders();
    if (typeof CategoryLimits !== 'undefined') CategoryLimits.showSettings(false, force === true);
    loadAbout();
    loadData();
    loadBackups();
  }

  /** Forgets everything on the screen (used when locking). */
  function clear() {
    seq++;
    data = null;
    ['set-cat-list', 'set-ins-list', 'set-cur-list', 'set-backup-list', 'set-rem-status'].forEach(function (id) {
      $(id).textContent = '';
    });
    ['msg-cat', 'msg-ins', 'msg-cur', 'msg-backup', 'msg-security', 'msg-rem'].forEach(function (id) { note(id, ''); });
    ['set-cat-name', 'set-ins-name', 'set-cur-code', 'set-cur-name'].forEach(function (id) { $(id).value = ''; });
    if ($('set-ins-type')) $('set-ins-type').value = '';
    renderAbout(null);
  }

  return { show: show, clear: clear };
})();