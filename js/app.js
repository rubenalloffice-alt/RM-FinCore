/**
 * App shell: decides which screen to show (setup, PIN, or main app),
 * handles PIN login, tab switching and the online/offline pill.
 */
(function () {

  const $ = function (id) { return document.getElementById(id); };
  const TITLES = { dashboard: 'Dashboard', add: 'Add', ledger: 'Ledger', budget: 'Budget', wallet: 'Wallet', settings: 'Settings' };
  const LEDGER_TAB_KEY = 'ft_ledger_tab';
  let guest = false;   // true while the app is open without a PIN login (offline entry only)
  let currentView = 'dashboard';
  let ledgerTab = readLedgerTab();
  let ledgerMonth = currentMonthStr();
  let statusSeq = 0;
  let statusAbort = null;

  /** Current month on this device as yyyy-MM. */
  function currentMonthStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  /** Moves a yyyy-MM month by delta months. */
  function shiftMonthStr(m, delta) {
    const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + delta, 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  /** Formats yyyy-MM as e.g. "December 2026". */
  function ledgerMonthLabel(m) {
    return new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1)
      .toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  /** Reads last opened Ledger sub-tab safely (non-sensitive UI state only). */
  function readLedgerTab() {
    try {
      const saved = localStorage.getItem(LEDGER_TAB_KEY);
      return saved === 'reports' ? 'reports' : 'entries';
    } catch (e) {
      return 'entries';
    }
  }

  /** Persists last opened Ledger sub-tab safely. */
  function saveLedgerTab(tab) {
    try {
      localStorage.setItem(LEDGER_TAB_KEY, tab === 'reports' ? 'reports' : 'entries');
    } catch (e) { /* storage blocked */ }
  }

  /** Clears persisted Ledger sub-tab (called only on Sign Out Everywhere). */
  function clearLedgerLocalCache() {
    try {
      localStorage.removeItem(LEDGER_TAB_KEY);
    } catch (e) { /* storage blocked */ }
    ledgerTab = 'entries';
  }

  /** Pushes shared month into both Entries and ReportsView controllers. */
  function syncMonthIntoControllers(m) {
    if (typeof Entries !== 'undefined' && Entries.setMonth) Entries.setMonth(m);
    if (typeof ReportsView !== 'undefined' && ReportsView.setMonth) ReportsView.setMonth(m);
  }

  /** Renders shared Ledger month label and bounds/loading disabled state cleanly. */
  function updateLedgerMonthBar(loading) {
    const bar = $('lgr-month-bar');
    if (bar) bar.classList.toggle('is-loading', !!loading);
    const label = $('lgr-label');
    if (label) {
      label.textContent = '';
      if (loading) {
        const sp = document.createElement('span');
        sp.className = 'spinner-sm';
        label.appendChild(sp);
        label.appendChild(document.createTextNode(' ' + ledgerMonthLabel(ledgerMonth)));
      } else {
        label.appendChild(document.createTextNode(ledgerMonthLabel(ledgerMonth) + ' '));
        const chev = document.createElement('span');
        chev.className = 'ml-chevron';
        chev.textContent = '\u25BE';
        label.appendChild(chev);
      }
    }
    const prev = $('lgr-prev');
    const next = $('lgr-next');
    if (prev) prev.disabled = !!loading || ledgerMonth <= '2000-01';
    if (next) next.disabled = !!loading || ledgerMonth >= currentMonthStr();
  }

  /** Switches active Ledger sub-tab ('entries' | 'reports') and optionally loads it. */
  function setLedgerTab(tab, opts) {
    ledgerTab = tab === 'reports' ? 'reports' : 'entries';
    if (!opts || opts.persist !== false) saveLedgerTab(ledgerTab);
    const ePanel = $('lgr-panel-entries');
    const rPanel = $('lgr-panel-reports');
    const eBtn = $('tab-lgr-entries');
    const rBtn = $('tab-lgr-reports');
    if (ePanel) ePanel.hidden = ledgerTab !== 'entries';
    if (rPanel) rPanel.hidden = ledgerTab !== 'reports';
    if (eBtn) {
      eBtn.classList.toggle('active', ledgerTab === 'entries');
      eBtn.setAttribute('aria-selected', ledgerTab === 'entries' ? 'true' : 'false');
    }
    if (rBtn) {
      rBtn.classList.toggle('active', ledgerTab === 'reports');
      rBtn.setAttribute('aria-selected', ledgerTab === 'reports' ? 'true' : 'false');
    }
    syncMonthIntoControllers(ledgerMonth);
    if (opts && opts.load && currentView === 'ledger') {
      updateLedgerMonthBar(false);
      if (ledgerTab === 'reports') ReportsView.show();
      else Entries.show();
    }
  }

  /** Updates shared Ledger month across both sub-tabs and refreshes active tab if requested. */
  function setLedgerMonth(m, opts) {
    if (!m || !/^\d{4}-\d{2}$/.test(m)) return;
    const maxM = currentMonthStr();
    if (m < '2000-01') m = '2000-01';
    if (m > maxM) m = maxM;
    ledgerMonth = m;
    syncMonthIntoControllers(ledgerMonth);
    updateLedgerMonthBar(false);
    if (opts && opts.load && currentView === 'ledger') {
      if (ledgerTab === 'reports') ReportsView.show();
      else Entries.show();
    }
  }

  /** Updates the frontend release label shown under setup and login cards. */
  function setVersionLabels() {
    const label = typeof APP !== 'undefined' && APP.VERSION ? APP.VERSION : '';
    if ($('setup-version')) $('setup-version').textContent = label;
    if ($('login-version')) $('login-version').textContent = label;
  }

  /** Renders the non-blocking login screen reachability badge. */
  function setLoginStatus(cls, text) {
    const btn = $('login-status');
    const label = $('login-status-text');
    if (!btn || !label) return;
    btn.className = 'login-status ' + cls;
    label.textContent = text;
  }

  /** Aborts any active pre-login reachability check and discards stale replies. */
  function abortBackendStatus() {
    statusSeq++;
    if (statusAbort) {
      statusAbort.abort();
      statusAbort = null;
    }
  }

  /** Runs one tokenless ping (~6s, zero retries) while on the login screen. */
  async function checkBackendStatus() {
    const loginScreen = $('screen-login');
    if (!loginScreen || loginScreen.hidden || !Api.getUrl()) return;
    if (!navigator.onLine) {
      abortBackendStatus();
      setLoginStatus('is-offline', 'Offline');
      return;
    }
    abortBackendStatus();
    const my = ++statusSeq;
    const ctrl = new AbortController();
    statusAbort = ctrl;
    setLoginStatus('is-checking', 'Checking...');
    try {
      await Api.call('ping', {}, { noToken: true, retries: 0, timeoutMs: 6000, signal: ctrl.signal });
      if (my === statusSeq && !loginScreen.hidden) setLoginStatus('is-ok', 'Connected');
    } catch (e) {
      if (my !== statusSeq || loginScreen.hidden) return;
      if (navigator.onLine) setLoginStatus('is-err', "Can't reach server");
      else setLoginStatus('is-offline', 'Offline');
    } finally {
      if (statusAbort === ctrl) statusAbort = null;
    }
  }

  /** Shows exactly one of the three top-level screens. */
  function showScreen(name) {
    if (name !== 'login') abortBackendStatus();
    $('screen-setup').hidden = name !== 'setup';
    $('screen-login').hidden = name !== 'login';
    const recScreen = $('screen-recovery');
    if (recScreen) recScreen.hidden = name !== 'recovery';
    $('shell').hidden = name !== 'shell';
    if (name === 'login') checkBackendStatus();
  }

  /** Switches the visible tab in the main app (preserving legacy entries/reports aliases). */
  function showView(view) {
    if (guest && view !== 'add') {
      Ui.toast('This needs internet and your PIN.');
      return;
    }
    let target = view;
    if (view === 'entries') {
      target = 'ledger';
      setLedgerTab('entries');
    } else if (view === 'reports') {
      target = 'ledger';
      setLedgerTab('reports');
    } else if (view === 'ledger') {
      setLedgerTab(readLedgerTab(), { persist: false });
    }
    if (!Object.prototype.hasOwnProperty.call(TITLES, target)) return;
    currentView = target;
    Object.keys(TITLES).forEach(function (v) {
      if ($('view-' + v)) $('view-' + v).hidden = v !== target;
    });
    document.querySelectorAll('.nav-item').forEach(function (b) {
      b.classList.toggle('active', b.dataset.view === target);
    });
    $('view-title').textContent = TITLES[target];
    if (target === 'dashboard') DashboardView.show();
    if (target === 'add' && EntryForm.onShow) EntryForm.onShow();
    if (target === 'settings') Settings.show();
    if (target === 'ledger') {
      syncMonthIntoControllers(ledgerMonth);
      updateLedgerMonthBar(false);
      if (ledgerTab === 'reports') ReportsView.show();
      else Entries.show();
    }
    if (target === 'budget') BudgetView.show();
    if (target === 'wallet' && typeof DebtsView !== 'undefined') DebtsView.show();
  }

  /** Opens the main app and loads what the Add form needs. */
  function enterApp() {
    if ($('btn-refresh')) $('btn-refresh').hidden = false;
    showScreen('shell');
    showView('dashboard');   // this already loads the dashboard once
    EntryForm.load();
    PendingView.refresh();
    if (typeof NotificationsManager !== 'undefined') NotificationsManager.refreshQueue();
    Sync.run();
    BudgetView.openPlanLink();
    if (typeof DebtsView !== 'undefined' && DebtsView.openDebtLink) DebtsView.openDebtLink();
    NotificationsManager.startPlanPolling();
    CategoryLimits.refreshBell();
  }

  /** Opens the app without a PIN, only for noting entries while offline. */
  function enterGuest() {
    guest = true;
    if ($('btn-refresh')) $('btn-refresh').hidden = true;
    showScreen('shell');
    showView('add');
    EntryForm.load();
    PendingView.refresh();
    if (typeof NotificationsManager !== 'undefined') NotificationsManager.refreshQueue();
  }

  /** Leaves guest mode and asks for the PIN. */
  function leaveGuest(message) {
    guest = false;
    wipeScreens();
    $('login-msg').textContent = message || '';
    showScreen('login');
  }

  /** Clears everything that was loaded from the server. */
  function wipeScreens() {
    if (typeof AppStore !== 'undefined') AppStore.clear();
    DashboardView.clear();
    EntryForm.clear();
    ledgerMonth = currentMonthStr();
    Entries.clear();
    ReportsView.clear();
    syncMonthIntoControllers(ledgerMonth);
    updateLedgerMonthBar(false);
    Settings.clear();
    BudgetView.clear();
    if (typeof DebtsView !== 'undefined') DebtsView.clear();
    NotificationsManager.clearPlans();
    CategoryLimits.clear();
    BudgetReport.clear();
  }

  /** Forces a fresh sync from Google Sheets (bypassing client & server caches). */
  async function onRefreshClick() {
    if (guest || !navigator.onLine || !Api.getToken()) {
      Ui.toast('Sync needs internet and your PIN.');
      return;
    }
    const btn = $('btn-refresh');
    if (btn) { btn.disabled = true; btn.classList.add('is-syncing'); }
    try {
      const hasStore = typeof AppStore !== 'undefined';
      const res = hasStore ? await AppStore.forceRefreshAll() : { ok: false };
      const forceEach = !(res && res.ok);
      if (currentView === 'dashboard') await DashboardView.load(forceEach);
      else if (currentView === 'ledger') {
        if (ledgerTab === 'reports') await ReportsView.refresh(forceEach);
        else await Entries.refresh(forceEach);
      }
      else if (currentView === 'budget') await BudgetView.show();
      else if (currentView === 'wallet' && typeof DebtsView !== 'undefined') await DebtsView.show(forceEach);
      else if (currentView === 'settings') await Settings.show(true);
      await EntryForm.load(forceEach);
      if (typeof NotificationsManager !== 'undefined') await NotificationsManager.refreshPlans(forceEach);
      Ui.toast('Synced latest data from Google Sheet');
    } catch (e) {
      Ui.toast(e && e.message ? e.message : 'Sync failed.', null, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.classList.remove('is-syncing'); }
    }
  }

  /** Sets the Online/Offline icon state (Green Online / Red No-Internet). */
  function updateNetPill() {
    const pill = $('net-pill');
    const online = navigator.onLine;
    pill.className = 'net-status-btn ' + (online ? 'ok' : 'off');
    pill.title = online ? 'Online (Connected)' : 'No Internet (Offline Mode)';
    pill.setAttribute('aria-label', pill.title);
    $('guest-box').hidden = online || !Api.getUrl();
    if (!online && $('screen-login') && !$('screen-login').hidden) {
      abortBackendStatus();
      setLoginStatus('is-offline', 'Offline');
    }
  }

  /** The internet came back: a guest must unlock so waiting entries can be reviewed and sent. */
  function onOnline() {
    updateNetPill();
    if ($('screen-login') && !$('screen-login').hidden) checkBackendStatus();
    if (guest) leaveGuest('Back online. Unlock to review and send the entries you noted offline.');
  }

  /** Setup form: check the URL looks right, ping it, then save it. */
  async function onSetupSubmit(ev) {
    ev.preventDefault();
    const msg = $('setup-msg');
    const url = $('input-url').value.trim();
    msg.className = 'msg';
    if (url.indexOf(APP.URL_PREFIX) !== 0 || url.slice(-5) !== '/exec') {
      msg.textContent = 'That does not look like your server URL. It should start with ' +
        APP.URL_PREFIX + ' and end with /exec';
      return;
    }
    msg.textContent = 'Checking...';
    Api.setUrl(url);
    try {
      await Api.call('ping', {}, { noToken: true });
      $('input-url').value = '';
      msg.textContent = '';
      showScreen('login');
      $('input-pin').focus();
    } catch (e) {
      Api.clearUrl();
      msg.textContent = e.message;
    }
  }

  /** PIN form: log in and open the main app. */
  async function onLoginSubmit(ev) {
    ev.preventDefault();
    const msg = $('login-msg');
    const btn = $('btn-login');
    msg.className = 'msg';
    msg.textContent = '';
    btn.disabled = true;
    try {
      const res = await Api.call('login', { pin: $('input-pin').value }, { noToken: true });
      Api.setToken(res.token);
      $('input-pin').value = '';
      guest = false;
      enterApp();
    } catch (e) {
      if (e.code === 'BAD_PIN' && e.details.attemptsLeft !== undefined) {
        msg.textContent = 'Wrong PIN. Attempts left: ' + e.details.attemptsLeft;
      } else if (e.code === 'LOCKED') {
        const min = Math.ceil((e.details.retryAfterSec || 900) / 60);
        msg.textContent = 'Too many wrong attempts. Try again in about ' + min + ' minutes.';
      } else {
        msg.textContent = e.message;
      }
    } finally {
      btn.disabled = false;
    }
  }

  /** Ends the session on the server and shows the PIN screen. */
  async function lockNow() {
    try { await Api.call('logout'); } catch (e) { /* the token is dropped below anyway */ }
    Api.setToken('');
    guest = false;
    wipeScreens();
    showScreen('login');
  }

  /** Decides the first screen when the app opens. */
  async function start() {
    updateNetPill();
    if (!Api.getUrl()) { showScreen('setup'); return; }
    if (!Api.getToken()) { showScreen('login'); return; }
    if (!navigator.onLine) { enterApp(); return; }   // offline: stay in, entries wait on the phone
    try {
      await Api.call('whoami');
      enterApp();
    } catch (e) {
      if (e.code === 'NETWORK') enterApp();           // server not reachable: same as offline
      else showScreen('login');
    }
  }

  /* ---------- PIN Recovery Controller ---------- */
  let recTimerInt = null;
  let recResendInt = null;

  function clearRecoveryTimers() {
    if (recTimerInt) { clearInterval(recTimerInt); recTimerInt = null; }
    if (recResendInt) { clearInterval(recResendInt); recResendInt = null; }
  }

  function openRecovery() {
    clearRecoveryTimers();
    $('rec-msg').textContent = '';
    $('rec-otp-step1').hidden = false;
    $('form-rec-otp').hidden = true;
    $('form-rec-key').reset();
    $('form-rec-otp').reset();
    switchRecoveryTab('email');
    showScreen('recovery');
  }

  function closeRecovery() {
    clearRecoveryTimers();
    showScreen('login');
  }

  function switchRecoveryTab(mode) {
    const isEmail = mode === 'email';
    $('tab-rec-email').classList.toggle('active', isEmail);
    $('tab-rec-key').classList.toggle('active', !isEmail);
    $('tab-rec-email').setAttribute('aria-selected', isEmail ? 'true' : 'false');
    $('tab-rec-key').setAttribute('aria-selected', !isEmail ? 'true' : 'false');
    $('rec-pane-email').hidden = !isEmail;
    $('rec-pane-key').hidden = isEmail;
    $('rec-msg').textContent = '';
  }

  /** Turns a number of seconds into short text such as "4 min 30 s". */
  function waitText(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return (m ? m + ' min ' : '') + (s || !m ? s + ' s' : '').trim();
  }

  function startOtpCountdown(totalSec) {
    clearRecoveryTimers();
    let secLeft = totalSec;
    const disp = $('rec-timer-display');
    const badge = disp.closest('.rec-timer-badge');
    if (badge) badge.classList.remove('urgent');

    const updateDisp = function () {
      const m = Math.floor(secLeft / 60);
      const s = secLeft % 60;
      disp.textContent = (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
      if (secLeft <= 60 && badge) badge.classList.add('urgent');
    };
    updateDisp();

    recTimerInt = setInterval(function () {
      secLeft--;
      if (secLeft <= 0) {
        clearInterval(recTimerInt);
        recTimerInt = null;
        disp.textContent = 'Expired';
        $('rec-msg').textContent = 'Verification code has expired. Please request a new code.';
      } else {
        updateDisp();
      }
    }, 1000);
  }

  function startResendCooldown(cooldownSec) {
    const btn = $('btn-resend-otp');
    const count = $('rec-resend-count');
    btn.disabled = true;
    let sec = cooldownSec;
    count.textContent = '(' + sec + 's)';

    recResendInt = setInterval(function () {
      sec--;
      if (sec <= 0) {
        clearInterval(recResendInt);
        recResendInt = null;
        btn.disabled = false;
        count.textContent = '';
      } else {
        count.textContent = '(' + sec + 's)';
      }
    }, 1000);
  }

  async function onRequestOtp() {
    const msg = $('rec-msg');
    const btn = $('btn-send-otp');
    msg.className = 'msg';
    msg.textContent = '';
    btn.disabled = true;
    try {
      const res = await Api.call('requestPinReset', {}, { noToken: true });
      $('rec-otp-step1').hidden = true;
      $('form-rec-otp').hidden = false;
      startOtpCountdown(res.expiresInSec || 300);
      startResendCooldown(res.cooldownSec || 300);
      $('input-rec-otp').focus();
    } catch (e) {
      if (e.code === 'OTP_RATE_LIMITED' && e.details && e.details.retryAfterSec) {
        msg.textContent = 'Please wait ' + waitText(e.details.retryAfterSec) + ' before requesting again.';
      } else {
        msg.textContent = e.message;
      }
    } finally {
      btn.disabled = false;
    }
  }

  async function onResendOtp() {
    const msg = $('rec-msg');
    msg.className = 'msg';
    msg.textContent = '';
    try {
      const res = await Api.call('requestPinReset', {}, { noToken: true });
      startOtpCountdown(res.expiresInSec || 300);
      startResendCooldown(res.cooldownSec || 300);
      Ui.toast('New verification code sent to your email.');
    } catch (e) {
      if (e.code === 'OTP_RATE_LIMITED' && e.details && e.details.retryAfterSec) {
        msg.textContent = 'Please wait ' + waitText(e.details.retryAfterSec) + ' before requesting again.';
      } else {
        msg.textContent = e.message;
      }
    }
  }

  async function onSubmitOtpReset(ev) {
    ev.preventDefault();
    const msg = $('rec-msg');
    const btn = $('btn-rec-otp-submit');
    const otp = $('input-rec-otp').value.trim();
    const pin = $('input-rec-newpin').value;
    const pin2 = $('input-rec-confirm').value;

    msg.className = 'msg';
    msg.textContent = '';

    if (pin !== pin2) {
      msg.textContent = 'New PIN and confirm PIN do not match.';
      return;
    }
    if (pin.length < 8) {
      msg.textContent = 'PIN must be at least 8 characters long.';
      return;
    }

    btn.disabled = true;
    try {
      const res = await Api.call('verifyPinReset', { otp: otp, newPin: pin }, { noToken: true });
      Api.setToken(res.token);
      clearRecoveryTimers();
      guest = false;
      enterApp();
      Ui.toast('PIN successfully updated! Logged in.');
    } catch (e) {
      if (e.code === 'BAD_OTP' && e.details && e.details.attemptsLeft !== undefined) {
        msg.textContent = 'Wrong code. Attempts left: ' + e.details.attemptsLeft;
      } else {
        msg.textContent = e.message;
        if (e.code === 'OTP_EXPIRED' || e.code === 'BAD_OTP') {
          // The code is no longer valid: show the "send code" step again.
          clearRecoveryTimers();
          $('rec-otp-step1').hidden = false;
          $('form-rec-otp').hidden = true;
        }
      }
    } finally {
      btn.disabled = false;
    }
  }

  async function onSubmitKeyReset(ev) {
    ev.preventDefault();
    const msg = $('rec-msg');
    const btn = $('btn-rec-key-submit');
    const key = $('input-rec-key').value.trim();
    const pin = $('input-rec-key-newpin').value;
    const pin2 = $('input-rec-key-confirm').value;

    msg.className = 'msg';
    msg.textContent = '';

    if (pin !== pin2) {
      msg.textContent = 'New PIN and confirm PIN do not match.';
      return;
    }
    if (pin.length < 8) {
      msg.textContent = 'PIN must be at least 8 characters long.';
      return;
    }

    btn.disabled = true;
    try {
      const res = await Api.call('verifyMasterKeyReset', { masterKey: key, newPin: pin }, { noToken: true });
      Api.setToken(res.token);
      clearRecoveryTimers();
      guest = false;
      enterApp();
      Ui.toast('PIN reset with Master Key! Logged in.');
    } catch (e) {
      if (e.code === 'BAD_RECOVERY_KEY' && e.details && e.details.attemptsLeft !== undefined) {
        msg.textContent = 'Wrong Master Key. Attempts left: ' + e.details.attemptsLeft;
      } else if (e.code === 'LOCKED') {
        msg.textContent = 'Too many wrong keys. Try again in about ' +
          Math.ceil(((e.details && e.details.retryAfterSec) || 900) / 60) + ' minutes.';
      } else {
        msg.textContent = e.message;
      }
    } finally {
      btn.disabled = false;
    }
  }

  /** Wires all buttons and events once. */
  function init() {
    BudgetView.init();
    if (typeof DebtsView !== 'undefined') DebtsView.init();
    DashboardView.init();
    EntryForm.init();
    PendingView.init();
    if (typeof NotificationsManager !== 'undefined') NotificationsManager.init();
    Sync.start();
    $('btn-guest').addEventListener('click', enterGuest);
    $('form-setup').addEventListener('submit', onSetupSubmit);
    $('form-login').addEventListener('submit', onLoginSubmit);
    const loginStatusBtn = $('login-status');
    if (loginStatusBtn) loginStatusBtn.addEventListener('click', checkBackendStatus);
    setVersionLabels();
    $('btn-lock').addEventListener('click', lockNow);
    const sideLock = $('btn-sidebar-lock');
    if (sideLock) sideLock.addEventListener('click', lockNow);
    const mobileLock = $('btn-mobile-lock');
    if (mobileLock) mobileLock.addEventListener('click', lockNow);
    const topSettings = $('btn-top-settings');
    if (topSettings) topSettings.addEventListener('click', function () { showView('settings'); });
    const refreshBtn = $('btn-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', onRefreshClick);

    // Desktop Collapsible Sidebar Toggle (persisted)
    const SIDEBAR_KEY = 'ft_sidebar_collapsed';
    const shellEl = $('shell');
    const sidebarToggle = $('btn-sidebar-toggle');
    const applySidebarState = function (collapsed) {
      if (shellEl) shellEl.classList.toggle('sidebar-collapsed', collapsed);
      if (sidebarToggle) {
        sidebarToggle.title = collapsed ? 'Expand Sidebar' : 'Collapse Sidebar';
      }
    };
    try {
      applySidebarState(localStorage.getItem(SIDEBAR_KEY) === '1');
    } catch (e) { /* ignore */ }
    if (sidebarToggle) {
      sidebarToggle.addEventListener('click', function () {
        const next = !(shellEl && shellEl.classList.contains('sidebar-collapsed'));
        applySidebarState(next);
        try { localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0'); } catch (e) { /* ignore */ }
      });
    }

    // PIN Recovery Wiring
    const btnForgot = $('btn-to-recovery');
    if (btnForgot) btnForgot.addEventListener('click', openRecovery);
    const btnBackLogin = $('btn-rec-back-login');
    if (btnBackLogin) btnBackLogin.addEventListener('click', closeRecovery);
    $('tab-rec-email').addEventListener('click', function () { switchRecoveryTab('email'); });
    $('tab-rec-key').addEventListener('click', function () { switchRecoveryTab('key'); });
    $('btn-send-otp').addEventListener('click', onRequestOtp);
    $('btn-resend-otp').addEventListener('click', onResendOtp);
    $('form-rec-otp').addEventListener('submit', onSubmitOtpReset);
    $('form-rec-key').addEventListener('submit', onSubmitKeyReset);

    // Show/hide PIN toggles on recovery inputs
    const wireShowToggle = function (btnId, inputId) {
      const b = $(btnId);
      const inp = $(inputId);
      if (b && inp) {
        b.addEventListener('click', function () {
          const isPass = inp.type === 'password';
          inp.type = isPass ? 'text' : 'password';
          b.textContent = isPass ? 'Hide' : 'Show';
        });
      }
    };
    wireShowToggle('btn-show-rec-newpin', 'input-rec-newpin');
    wireShowToggle('btn-show-rec-keypin', 'input-rec-key-newpin');

    $('btn-change-url').addEventListener('click', function () {
      Api.clearUrl();
      wipeScreens();
      showScreen('setup');
    });
    $('btn-showpin').addEventListener('click', function () {
      const input = $('input-pin');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      this.textContent = show ? 'Hide' : 'Show';
    });
    const lgrPrev = $('lgr-prev');
    const lgrNext = $('lgr-next');
    const lgrLabel = $('lgr-label');
    const tLgrEnt = $('tab-lgr-entries');
    const tLgrRep = $('tab-lgr-reports');
    if (lgrPrev) lgrPrev.addEventListener('click', function () { setLedgerMonth(shiftMonthStr(ledgerMonth, -1), { load: true }); });
    if (lgrNext) lgrNext.addEventListener('click', function () { setLedgerMonth(shiftMonthStr(ledgerMonth, 1), { load: true }); });
    if (lgrLabel) {
      lgrLabel.addEventListener('click', function () {
        if (window.MonthPicker) {
          MonthPicker.open(ledgerMonth, function (selectedMonth) {
            if (selectedMonth && selectedMonth !== ledgerMonth) setLedgerMonth(selectedMonth, { load: true });
          });
        }
      });
    }
    if (tLgrEnt) tLgrEnt.addEventListener('click', function () { setLedgerTab('entries', { load: true }); });
    if (tLgrRep) tLgrRep.addEventListener('click', function () { setLedgerTab('reports', { load: true }); });
    updateLedgerMonthBar(false);
    setLedgerTab(ledgerTab, { persist: false });

    document.querySelectorAll('.nav-item').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.view === 'wallet' && typeof DebtsView !== 'undefined' && DebtsView.setWalletTab) {
          DebtsView.setWalletTab('accounts');
        }
        showView(b.dataset.view);
      });
    });
    window.addEventListener('goto-view', function (ev) { showView(ev.detail); });
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', updateNetPill);
    window.addEventListener('session-expired', function () {
      $('login-msg').textContent = 'Session ended. Please unlock again.';
      guest = false;
      wipeScreens();
      showScreen('login');
    });
    start();
  }

  const appShellApi = {
    setLedgerTab: setLedgerTab,
    getLedgerTab: function () { return ledgerTab; },
    setLedgerMonth: setLedgerMonth,
    getLedgerMonth: function () { return ledgerMonth; },
    setLedgerMonthLoading: updateLedgerMonthBar,
    clearLedgerLocalCache: clearLedgerLocalCache
  };
  if (typeof window !== 'undefined') window.AppShell = appShellApi;

  init();
})();