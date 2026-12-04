/**
 * Shared in-memory SWR (Stale-While-Revalidate) Store & 2-Phase Preloader.
 *
 * Design & Privacy Guarantees:
 * - Lives strictly in JavaScript RAM (never persisted to localStorage or IndexedDB).
 * - Cleared completely on Lock / Log Out / Session-Expired via clear(), which also
 *   increments `epoch` and aborts any in-flight background requests so late replies
 *   can never leak back into memory.
 * - Falls back automatically to individual GAS endpoints if talking to an older
 *   backend deployment that does not yet implement getBootstrap / getSettingsBundle.
 */
const AppStore = (function () {

  const TTL_MS = 120000;        // 2 minutes (matches server DataCache TTL)
  const ENTRY_PAGE_LIMIT = 500; // default page size prefetched for Entries tab

  let epoch = 0;
  let supportsBootstrap = 'unknown'; // 'unknown' | true | false
  let abortCtrl = null;
  let prefetchTimer = null;
  let syncingCount = 0;
  let activeBoot = null;
  let inflight = {};
  let store = emptyState();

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

  function seedBootstrap(res, month, asOf, limit) {
    const ts = Date.now();
    const m = res.month || month;
    const d = res.asOf || asOf;
    const lim = limit || ENTRY_PAGE_LIMIT;
    store.lists = { data: res.lists, ts: ts };
    store.reports[m] = { data: res.report, ts: ts };
    if (res.balances) store.balances[d] = { data: res.balances, ts: ts };
    store.entries[entryKey({ month: m, limit: lim })] = { data: res.entries, ts: ts };
    if (res.budgets) store.budgets = { data: res.budgets, ts: ts };
    if (res.budgetDetails && typeof res.budgetDetails === 'object') {
      Object.keys(res.budgetDetails).forEach(function (id) {
        if (res.budgetDetails[id]) store.budgetDetails[id] = { data: res.budgetDetails[id], ts: ts };
      });
    }
    if (res.debts) store.debts = { data: res.debts, ts: ts };
    if (res.limits) store.limits[m] = { data: res.limits, ts: ts };
    if (res.reminders) store.reminders = { data: res.reminders, ts: ts };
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
    const sig = activeSignal();
    const p = (async function () {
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
        seedBootstrap(res, month, asOf, entryLimit);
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
        delete inflight[dedupeKey];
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
      const sig = activeSignal();
      const p = (async function () {
        if (isBackground) beginSync();
        try {
          const val = await fetcher(sig);
          if (myEpoch !== epoch) return null;
          writeEntry({ data: val, ts: Date.now() });
          if (isBackground && typeof opts.onUpdate === 'function') {
            try { opts.onUpdate(val); } catch (cbErr) { /* ignore UI callback errors */ }
          }
          return val;
        } finally {
          if (isBackground) endSync();
          delete inflight[slotKey];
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
        const res = await Api.call('getSettingsBundle', { month: m, force: !!opts.force }, { signal: signal });
        if (myEpoch !== epoch) return null;
        if (!res || !res.settingsData || !res.about) {
          supportsBootstrap = false;
          return null;
        }
        if (res.limits) store.limits[m] = { data: res.limits, ts: Date.now() };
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
    }, 650);
  }

  /** Invalidates specified slices (or everything when 'all' is passed). */
  function invalidate(scopes) {
    const list = Array.isArray(scopes) ? scopes : (scopes ? [scopes] : ['all']);
    const all = list.indexOf('all') !== -1;
    if (all || list.indexOf('lists') !== -1) store.lists = null;
    if (all || list.indexOf('settings') !== -1) store.settingsBundle = null;
    if (all || list.indexOf('reports') !== -1) store.reports = {};
    if (all || list.indexOf('balances') !== -1) store.balances = {};
    if (all || list.indexOf('entries') !== -1) store.entries = {};
    if (all || list.indexOf('budgets') !== -1) {
      store.budgets = null;
      store.budgetDetails = {};
    }
    if (all || list.indexOf('debts') !== -1) store.debts = null;
    if (all || list.indexOf('limits') !== -1) store.limits = {};
    if (all || list.indexOf('reminders') !== -1) store.reminders = null;
  }

  /** Force-clears memory and cancels any in-flight work (called on lock / logout). */
  function clear() {
    epoch++;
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
