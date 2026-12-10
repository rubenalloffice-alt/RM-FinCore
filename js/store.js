/**
 * Shared in-memory SWR (Stale-While-Revalidate) Store & 2-Phase Preloader.
 *
 * Design & Privacy Guarantees:
 * - AppStore itself lives strictly in JavaScript RAM (never persisted to localStorage
 *   or IndexedDB) and clears completely on Lock / Log Out / Session-Expired via clear(),
 *   which increments `epoch` and aborts any in-flight background requests so late replies
 *   never leak back into memory.
 * - Client-side persistence outside AppStore is limited to minimal non-amount dropdown
 *   names in `localStorage` (`ft_lists`: category names/types, account names/types, and
 *   currency codes/names/lastRate only — retained across Lock, Log Out, and
 *   session-expired for offline Guest Mode, and cleared along with `ft_last_budget`
 *   ONLY by Settings.signOutAll on this device) plus pending offline entries in
 *   IndexedDB `Queue` (`ft_queue`).
 * - Falls back automatically to individual GAS endpoints if talking to an older
 *   backend deployment that does not yet implement getBootstrap / getSettingsBundle.
 */
const AppStore = (function () {

  const TTL_MS = 120000;        // 2 minutes (matches server DataCache TTL)
  const ENTRY_PAGE_LIMIT = 500; // default page size prefetched for Entries tab
  const SLICES = ['lists', 'settings', 'reports', 'balances', 'entries', 'budgets', 'debts', 'limits', 'reminders'];
  const BOOT_SLICES = ['lists', 'reports', 'balances', 'entries', 'budgets', 'debts', 'limits', 'reminders'];

  function emptyGen() {
    const g = {};
    SLICES.forEach(function (s) { g[s] = 0; });
    return g;
  }

  let epoch = 0;
  let bootGen = 0;
  let gen = emptyGen();
  let supportsBootstrap = 'unknown'; // 'unknown' | true | false
  let abortCtrl = null;
  let prefetchTimer = null;
  let syncingCount = 0;
  let activeBoot = null;
  let inflight = {};
  let store = emptyState();

  function sliceForSlot(slotKey) {
    if (!slotKey) return null;
    if (slotKey === 'lists') return 'lists';
    if (slotKey.indexOf('settingsBundle:') === 0) return 'settings';
    if (slotKey.indexOf('report:') === 0) return 'reports';
    if (slotKey.indexOf('balances:') === 0) return 'balances';
    if (slotKey.indexOf('entries:') === 0) return 'entries';
    if (slotKey === 'budgets' || slotKey.indexOf('budget:') === 0) return 'budgets';
    if (slotKey === 'debts') return 'debts';
    if (slotKey.indexOf('limits:') === 0) return 'limits';
    if (slotKey === 'reminders') return 'reminders';
    return null;
  }

  function snapshotGen() {
    const snap = {};
    SLICES.forEach(function (s) { snap[s] = gen[s] || 0; });
    return snap;
  }

  function emptyState() {
    return {
      lists: null,
      settingsBundle: null,
      reports: {},
      balances: {},
      entries: {},
      budgets: null,
      budgetDetails: {},
      debts: null,
      limits: {},
      reminders: null
    };
  }

  function currentMonth() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function todayLocal() {
    const d = new Date();
    return currentMonth() + '-' + String(d.getDate()).padStart(2, '0');
  }

  function shiftMonth(m, delta) {
    const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + delta, 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  function activeSignal() {
    if (!abortCtrl && typeof AbortController !== 'undefined') abortCtrl = new AbortController();
    return abortCtrl ? abortCtrl.signal : undefined;
  }

  function updateSyncUi() {
    if (typeof document === 'undefined') return;
    const btn = document.getElementById('btn-refresh');
    if (btn) btn.classList.toggle('is-syncing', syncingCount > 0);
  }

  function beginSync() {
    syncingCount++;
    updateSyncUi();
  }

  function endSync() {
    syncingCount = Math.max(0, syncingCount - 1);
    updateSyncUi();
  }

  function entryKey(query) {
    const q = query || {};
    const ordered = {};
    Object.keys(q).sort().forEach(function (k) {
      if (q[k] !== undefined && q[k] !== '') ordered[k] = q[k];
    });
    return JSON.stringify(ordered);
  }

  function isValidBootstrap(res) {
    return !!(res && typeof res === 'object' && res.lists && res.report && res.entries &&
      Array.isArray(res.lists.categories) && Array.isArray(res.entries.entries));
  }

  function seedBootstrap(res, month, asOf, limit, snap) {
    const ts = Date.now();
    const m = res.month || month;
    const d = res.asOf || asOf;
    const lim = limit || ENTRY_PAGE_LIMIT;
    const ok = function (s) { return !snap || gen[s] === snap[s]; };
    if (ok('lists')) store.lists = { data: res.lists, ts: ts };
    if (ok('reports')) store.reports[m] = { data: res.report, ts: ts };
    if (res.balances && ok('balances')) store.balances[d] = { data: res.balances, ts: ts };
    if (ok('entries')) store.entries[entryKey({ month: m, limit: lim })] = { data: res.entries, ts: ts };
    if (res.budgets && ok('budgets')) store.budgets = { data: res.budgets, ts: ts };
    if (res.budgetDetails && typeof res.budgetDetails === 'object' && ok('budgets')) {
      Object.keys(res.budgetDetails).forEach(function (id) {
        if (res.budgetDetails[id]) store.budgetDetails[id] = { data: res.budgetDetails[id], ts: ts };
      });
    }
    if (res.debts && ok('debts')) store.debts = { data: res.debts, ts: ts };
    if (res.limits && ok('limits')) store.limits[m] = { data: res.limits, ts: ts };
    if (res.reminders && ok('reminders')) store.reminders = { data: res.reminders, ts: ts };
  }

  /**
   * Phase 1 Login Bootstrap: loads Dashboard + Add + Entries + Budget + Debts +
   * Reports + Limits + Reminders in 1 GAS request, or detects legacy backends cleanly.
   */
  async function bootstrap(opts) {
    opts = opts || {};
    const month = opts.month || currentMonth();
    const asOf = opts.asOf || todayLocal();
    const entryLimit = opts.entryLimit || ENTRY_PAGE_LIMIT;
    const force = opts.force === true;

    if (!force && supportsBootstrap === false) return { ok: false, fallback: true };
    if (typeof Api === 'undefined' || !Api.getToken() || !navigator.onLine) {
      return { ok: false, offline: true };
    }

    const dedupeKey = 'boot:' + month + ':' + asOf + ':' + entryLimit + (force ? ':f' : '');
    if (inflight[dedupeKey]) return inflight[dedupeKey];

    const myEpoch = epoch;
    const myBootGen = bootGen;
    const snap = snapshotGen();
    const sig = activeSignal();
    let p;
    p = (async function () {
      beginSync();
      try {
        const res = await Api.call('getBootstrap', {
          month: month, asOf: asOf, entryLimit: entryLimit, force: force
        }, { signal: sig });
        if (myEpoch !== epoch) return { ok: false, aborted: true };
        if (!isValidBootstrap(res)) {
          supportsBootstrap = false;
          return { ok: false, fallback: true };
        }
        supportsBootstrap = true;
        if (myBootGen !== bootGen) return { ok: false, stale: true };
        seedBootstrap(res, month, asOf, entryLimit, snap);
        return { ok: true, data: res };
      } catch (e) {
        if (e && (e.code === 'ABORTED' || myEpoch !== epoch)) return { ok: false, aborted: true };
        if (e && e.code === 'BAD_REQUEST') {
          supportsBootstrap = false;
          return { ok: false, fallback: true };
        }
        throw e;
      } finally {
        endSync();
        if (activeBoot === p) activeBoot = null;
        if (inflight[dedupeKey] === p) delete inflight[dedupeKey];
      }
    })();
    activeBoot = p;
    inflight[dedupeKey] = p;
    return p;
  }

  /** Awaits any currently running bootstrap call before checking store slices. */
  async function waitBootstrap() {
    if (activeBoot) {
      try { await activeBoot; } catch (e) { /* callers handle fallback */ }
    }
  }

  /** Synchronously checks if a slice already exists in RAM (to skip loading skeletons). */
  function has(kind, arg) {
    if (kind === 'report') return !!store.reports[arg || currentMonth()];
    if (kind === 'balances') return !!store.balances[arg || todayLocal()];
    if (kind === 'entries') {
      const k = entryKey(arg || {});
      if (store.entries[k]) return true;
      const q = arg || {};
      if (q.month && q.limit && q.limit <= 20 && !q.type && !q.category && !q.institution && !q.search && !q.includeDeleted) {
        return !!store.entries[entryKey({ month: q.month, limit: ENTRY_PAGE_LIMIT })];
      }
      return false;
    }
    if (kind === 'lists') return !!store.lists;
    if (kind === 'budgets') return !!store.budgets;
    if (kind === 'budget') return !!store.budgetDetails[arg];
    if (kind === 'debts') return !!store.debts;
    if (kind === 'limits') return !!store.limits[arg || currentMonth()];
    if (kind === 'reminders') return !!store.reminders;
    if (kind === 'settings') return !!store.settingsBundle;
    return false;
  }

  /**
   * Generic SWR resolver:
   * - Fresh hit (< TTL_MS): returns cached data immediately (0 requests).
   * - Stale hit (>= TTL_MS): returns cached data immediately and refreshes in background,
   *   calling opts.onUpdate(fresh) if new data arrives before logout/lock.
   * - Cold miss or opts.force: fetches (deduped) and awaits the response.
   */
  async function resolve(slotKey, readEntry, writeEntry, fetcher, opts) {
    opts = opts || {};
    const force = opts.force === true;
    const ttl = opts.ttlMs || TTL_MS;
    const cur = readEntry();

    const runFetch = function (isBackground) {
      if (inflight[slotKey]) return inflight[slotKey];
      const myEpoch = epoch;
      const slice = sliceForSlot(slotKey);
      const myGen = slice ? (gen[slice] || 0) : 0;
      const sig = activeSignal();
      let p;
      p = (async function () {
        if (isBackground) beginSync();
        try {
          const val = await fetcher(sig);
          if (myEpoch !== epoch) return null;
          if (slice && myGen !== (gen[slice] || 0)) {
            if (isBackground) return null;
            const retries = opts._retry || 0;
            if (retries >= 2) throw new Error('Data changed while loading; try again.');
            if (inflight[slotKey] === p) delete inflight[slotKey];
            return resolve(
              slotKey,
              readEntry,
              writeEntry,
              fetcher,
              Object.assign({}, opts, { force: true, _retry: retries + 1 })
            );
          }
          writeEntry({ data: val, ts: Date.now() });
          if (isBackground && typeof opts.onUpdate === 'function') {
            try { opts.onUpdate(val); } catch (cbErr) { /* ignore UI callback errors */ }
          }
          return val;
        } finally {
          if (isBackground) endSync();
          if (inflight[slotKey] === p) delete inflight[slotKey];
        }
      })();
      inflight[slotKey] = p;
      return p;
    };

    if (!force && cur) {
      const age = Date.now() - cur.ts;
      if (age >= ttl && navigator.onLine && Api.getToken()) {
        runFetch(true).catch(function () { /* keep stale UI cleanly */ });
      }
      return cur.data;
    }

    return runFetch(false);
  }

  function getReport(month, opts) {
    const m = month || currentMonth();
    return resolve(
      'report:' + m,
      function () { return store.reports[m] || null; },
      function (v) { store.reports[m] = v; },
      function (signal) { return Api.call('getReport', { month: m }, { signal: signal }); },
      opts
    );
  }

  function getBalances(asOf, opts) {
    const d = asOf || todayLocal();
    return resolve(
      'balances:' + d,
      function () { return store.balances[d] || null; },
      function (v) { store.balances[d] = v; },
      function (signal) { return Api.call('getBalances', { asOf: d }, { signal: signal }); },
      opts
    );
  }

  async function getEntries(query, opts) {
    opts = opts || {};
    const q = Object.assign({}, query || {});
    // When Dashboard requests up to 5 rows for a month and the 500-row month slice
    // is already cached (e.g. from Bootstrap), reuse it without an extra GAS call.
    if (!opts.force && q.month && q.limit && q.limit <= 20 &&
        !q.type && !q.category && !q.institution && !q.search && !q.includeDeleted) {
      const fullKey = entryKey({ month: q.month, limit: ENTRY_PAGE_LIMIT });
      const full = store.entries[fullKey];
      if (full) {
        if (Date.now() - full.ts >= (opts.ttlMs || TTL_MS) && navigator.onLine && Api.getToken()) {
          resolve(
            'entries:' + fullKey,
            function () { return store.entries[fullKey] || null; },
            function (v) { store.entries[fullKey] = v; },
            function (signal) { return Api.call('listEntries', { month: q.month, limit: ENTRY_PAGE_LIMIT }, { signal: signal }); },
            {
              ttlMs: opts.ttlMs,
              onUpdate: opts.onUpdate
                ? function (fresh) { opts.onUpdate(sliceEntries(fresh, q.limit)); }
                : undefined
            }
          ).catch(function () { /* keep stale cleanly */ });
        }
        return sliceEntries(full.data, q.limit);
      }
    }
    const k = entryKey(q);
    return resolve(
      'entries:' + k,
      function () { return store.entries[k] || null; },
      function (v) { store.entries[k] = v; },
      function (signal) { return Api.call('listEntries', q, { signal: signal }); },
      opts
    );
  }

  function sliceEntries(res, limit) {
    const list = Array.isArray(res && res.entries) ? res.entries.slice(0, limit) : [];
    return {
      entries: list,
      total: typeof res.total === 'number' ? res.total : list.length,
      limit: limit,
      offset: 0
    };
  }

  function getLists(opts) {
    return resolve(
      'lists',
      function () { return store.lists; },
      function (v) { store.lists = v; },
      function (signal) { return Api.call('getLists', {}, { signal: signal }); },
      opts
    );
  }

  function getBudgets(opts) {
    return resolve(
      'budgets',
      function () { return store.budgets; },
      function (v) { store.budgets = v; },
      function (signal) { return Api.call('listBudgets', {}, { signal: signal }); },
      opts
    );
  }

  function getBudget(budgetId, opts) {
    return resolve(
      'budget:' + budgetId,
      function () { return store.budgetDetails[budgetId] || null; },
      function (v) { store.budgetDetails[budgetId] = v; },
      function (signal) { return Api.call('getBudget', { budgetId: budgetId }, { signal: signal }); },
      opts
    );
  }

  function getDebts(opts) {
    return resolve(
      'debts',
      function () { return store.debts; },
      function (v) { store.debts = v; },
      function (signal) { return Api.call('listDebts', {}, { signal: signal }); },
      opts
    );
  }

  function getCategoryLimits(month, opts) {
    const m = month || currentMonth();
    return resolve(
      'limits:' + m,
      function () { return store.limits[m] || null; },
      function (v) { store.limits[m] = v; },
      function (signal) { return Api.call('getCategoryLimits', { month: m }, { signal: signal }); },
      opts
    );
  }

  function getReminders(opts) {
    return resolve(
      'reminders',
      function () { return store.reminders; },
      function (v) { store.reminders = v; },
      function (signal) { return Api.call('getReminders', {}, { signal: signal }); },
      opts
    );
  }

  async function getSettingsBundle(month, opts) {
    opts = opts || {};
    const m = month || currentMonth();
    if (!opts.force && supportsBootstrap === false) return null;

    const myEpoch = epoch;
    const bundle = await resolve(
      'settingsBundle:' + m,
      function () { return store.settingsBundle; },
      function (v) { store.settingsBundle = v; },
      async function (signal) {
        const snapLimits = gen.limits;
        const snapSettings = gen.settings;
        const res = await Api.call('getSettingsBundle', { month: m, force: !!opts.force }, { signal: signal });
        if (myEpoch !== epoch || snapSettings !== gen.settings) return null;
        if (!res || !res.settingsData || !res.about) {
          supportsBootstrap = false;
          return null;
        }
        if (res.limits && gen.limits === snapLimits) store.limits[m] = { data: res.limits, ts: Date.now() };
        return res;
      },
      opts
    );
    return bundle;
  }

  function seedLists(val) {
    if (val) store.lists = { data: val, ts: Date.now() };
  }

  function seedReminders(res) {
    if (res) store.reminders = { data: res, ts: Date.now() };
  }

  /**
   * Phase 2 Background Prefetch (only when running against the bundled backend):
   * After Dashboard finishes rendering, quietly loads Settings (+ backups list)
   * and the previous month's report + entries so all tabs & prev month switch instantly.
   */
  function schedulePrefetch(month) {
    if (prefetchTimer) { clearTimeout(prefetchTimer); prefetchTimer = null; }
    if (supportsBootstrap !== true || !navigator.onLine || !Api.getToken()) return;
    const myEpoch = epoch;
    const m = month || currentMonth();
    const prev = shiftMonth(m, -1);

    prefetchTimer = setTimeout(async function () {
      prefetchTimer = null;
      if (myEpoch !== epoch || !navigator.onLine || !Api.getToken()) return;
      try { await getSettingsBundle(m); } catch (e) { /* best effort */ }
      if (myEpoch !== epoch || !navigator.onLine || !Api.getToken()) return;
      try {
        await Promise.all([
          getReport(prev).catch(function () { return null; }),
          getEntries({ month: prev, limit: ENTRY_PAGE_LIMIT }).catch(function () { return null; })
        ]);
      } catch (e) { /* best effort */ }
      if (myEpoch !== epoch || !navigator.onLine || !Api.getToken()) return;
      const recentBudgets = store.budgets && Array.isArray(store.budgets.data && store.budgets.data.budgets)
        ? store.budgets.data.budgets.filter(function (budget) {
            return budget && !budget.isDeleted && budget.budgetId;
          }).slice(0, 6)
        : [];
      for (let i = 0; i < recentBudgets.length; i++) {
        if (myEpoch !== epoch || !navigator.onLine || !Api.getToken()) return;
        const budgetId = recentBudgets[i].budgetId;
        if (store.budgetDetails[budgetId]) continue;
        try { await getBudget(budgetId); } catch (e) { /* best effort */ }
      }
    }, 650);
  }

  /**
   * Invalidates cached slices, bumps per-slice generations, and drops superseded
   * in-flight slot promises so late responses cannot overwrite newer state.
   */
  function invalidate(scopes) {
    const list = Array.isArray(scopes) ? scopes : (scopes ? [scopes] : ['all']);
    const all = list.indexOf('all') !== -1;
    const hit = {};
    const mark = function (name) {
      hit[name] = true;
      gen[name] = (gen[name] || 0) + 1;
    };
    if (all || list.indexOf('lists') !== -1) { mark('lists'); store.lists = null; }
    if (all || list.indexOf('settings') !== -1) { mark('settings'); store.settingsBundle = null; }
    if (all || list.indexOf('reports') !== -1) { mark('reports'); store.reports = {}; }
    if (all || list.indexOf('balances') !== -1) { mark('balances'); store.balances = {}; }
    if (all || list.indexOf('entries') !== -1) { mark('entries'); store.entries = {}; }
    if (all || list.indexOf('budgets') !== -1) {
      mark('budgets');
      store.budgets = null;
      store.budgetDetails = {};
    }
    if (all || list.indexOf('debts') !== -1) { mark('debts'); store.debts = null; }
    if (all || list.indexOf('limits') !== -1) { mark('limits'); store.limits = {}; }
    if (all || list.indexOf('reminders') !== -1) { mark('reminders'); store.reminders = null; }

    const touchesBoot = all || BOOT_SLICES.some(function (s) { return !!hit[s]; });
    if (touchesBoot) {
      bootGen++;
      activeBoot = null;
    }
    Object.keys(inflight).forEach(function (k) {
      if (touchesBoot && k.indexOf('boot:') === 0) {
        delete inflight[k];
        return;
      }
      const sl = sliceForSlot(k);
      if (sl && hit[sl]) delete inflight[k];
    });
  }

  /** Force-clears memory and cancels any in-flight work (called on lock / logout). */
  function clear() {
    epoch++;
    bootGen++;
    gen = emptyGen();
    if (prefetchTimer) { clearTimeout(prefetchTimer); prefetchTimer = null; }
    if (abortCtrl) {
      try { abortCtrl.abort(); } catch (e) { /* ignore */ }
      abortCtrl = null;
    }
    inflight = {};
    activeBoot = null;
    store = emptyState();
    supportsBootstrap = 'unknown';
    syncingCount = 0;
    updateSyncUi();
  }

  /** Manual Force Refresh from Topbar: bypasses client & server caches. */
  async function forceRefreshAll() {
    if (!navigator.onLine || !Api.getToken()) return { ok: false, offline: true };
    invalidate(['all']);
    const m = (typeof DashboardView !== 'undefined' && DashboardView.getMonth) ? DashboardView.getMonth() : currentMonth();
    const res = await bootstrap({ month: m, asOf: todayLocal(), entryLimit: ENTRY_PAGE_LIMIT, force: true });
    if (res && res.ok) schedulePrefetch(m);
    return res;
  }

  const api = {
    TTL_MS: TTL_MS,
    ENTRY_PAGE_LIMIT: ENTRY_PAGE_LIMIT,
    currentMonth: currentMonth,
    todayLocal: todayLocal,
    shiftMonth: shiftMonth,
    bootstrap: bootstrap,
    getReport: getReport,
    getBalances: getBalances,
    getEntries: getEntries,
    getLists: getLists,
    getBudgets: getBudgets,
    getBudget: getBudget,
    getDebts: getDebts,
    getCategoryLimits: getCategoryLimits,
    getReminders: getReminders,
    getSettingsBundle: getSettingsBundle,
    seedLists: seedLists,
    seedReminders: seedReminders,
    schedulePrefetch: schedulePrefetch,
    invalidate: invalidate,
    clear: clear,
    waitBootstrap: waitBootstrap,
    has: has,
    forceRefreshAll: forceRefreshAll,
    supportsBootstrap: function () { return supportsBootstrap === true; }
  };
  if (typeof window !== 'undefined') window.AppStore = api;
  return api;
})();
