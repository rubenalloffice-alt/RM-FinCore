/**
 * The "waiting to be sent" box: entries saved on this phone because there
 * was no internet (or no login) at the time. Stored in IndexedDB, which
 * survives closing the app and restarting the phone.
 *
 * An item looks like:
 *   { entryId, payload, createdAt, status: 'pending' | 'rejected', error, lineErrors?, hold }
 *  - entryId: primary key matching payload.entryId (single) or payload.requestId (batch)
 *  - payload: addEntry data OR addEntryBatch data ({ requestId, ..., lines })
 *  - rejected: the server refused it (for example the category was turned off)
 *  - hold: added without a PIN login; it is only sent after the owner
 *    reviews it and taps Send
 */
const Queue = (function () {

  const DB_NAME = 'ft_queue';
  const STORE = 'pending';
  let dbPromise = null;

  /** Opens (and on first use creates) the local database. */
  function open() {
    if (!dbPromise) {
      dbPromise = new Promise(function (resolve, reject) {
        if (!window.indexedDB) { reject(new Error('This browser cannot store entries on the phone.')); return; }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = function () { req.result.createObjectStore(STORE, { keyPath: 'entryId' }); };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('Cannot open local storage.')); };
      });
      dbPromise.catch(function () { dbPromise = null; });
    }
    return dbPromise;
  }

  /**
   * Runs one request inside a transaction and resolves with its result.
   * @param {'readonly'|'readwrite'} mode
   * @param {function(IDBObjectStore): IDBRequest} fn
   */
  function run(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        const t = db.transaction(STORE, mode);
        let req;
        try { req = fn(t.objectStore(STORE)); } catch (e) { reject(e); return; }
        t.oncomplete = function () { resolve(req ? req.result : undefined); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error || new Error('Local save was cancelled.')); };
      });
    });
  }

  /** Tells the screens that the list changed. */
  function changed() {
    window.dispatchEvent(new CustomEvent('queue-changed'));
  }

  /**
   * Saves a single or multi-line batch entry for later sending.
   * @param {Object} payload addEntry data (with entryId) or addEntryBatch data (with requestId + lines).
   * @param {{hold?: boolean}=} options hold = added without a PIN login.
   * @returns {Promise<Object>} The stored item.
   */
  async function add(payload, options) {
    const key = payload.entryId || payload.requestId;
    const item = {
      entryId: key,
      payload: payload,
      createdAt: new Date().toISOString(),
      status: 'pending',
      error: '',
      hold: !!(options && options.hold)
    };
    await run('readwrite', function (s) { return s.put(item); });
    changed();
    return item;
  }

  /** True when a queued payload represents an addTransfer submission. */
  function isTransferPayload(p) {
    return !!(p && typeof p === 'object' && p.fromAccount && p.toAccount);
  }

  /** Total typed currency amount across a single, batch, or transfer queue payload. */
  function payloadAmount(p) {
    if (!p || typeof p !== 'object') return 0;
    if (Array.isArray(p.lines)) {
      return p.lines.reduce(function (sum, l) { return sum + (Number(l && l.amount) || 0); }, 0);
    }
    return Number(p.amount) || 0;
  }

  /** BDT equivalent across a queued item (transfers count only their fee per Q3). */
  function payloadBdt(p) {
    if (!p || typeof p !== 'object') return 0;
    if (isTransferPayload(p)) return Number(p.fee) || 0;
    const amt = payloadAmount(p);
    const rate = Number(p.rate) || 1;
    return p.currency === 'BDT' ? amt : Math.round(amt * rate * 100) / 100;
  }

  /** One-line plain summary covering single, multi-line, and transfer queued items. */
  function payloadSummary(p, moneyFn) {
    const fmt = moneyFn || function (v) { return String(v); };
    if (isTransferPayload(p)) {
      const amt = Number(p.amount) || 0;
      const fee = Number(p.fee) || 0;
      return 'Transfer \u00B7 ' + p.fromAccount + ' \u2192 ' + p.toAccount + ' \u00B7 ' + fmt(amt) + ' BDT' +
        (fee > 0 ? ' (fee ' + fmt(fee) + ' BDT)' : '') + ' \u00B7 ' + p.date;
    }
    const amt = payloadAmount(p);
    const cur = p.currency || 'BDT';
    if (Array.isArray(p.lines)) {
      const countTxt = p.lines.length + (p.lines.length === 1 ? ' line' : ' lines');
      return p.type + ' \u00B7 ' + countTxt + ' \u00B7 ' + fmt(amt) + ' ' + cur + ' \u00B7 ' + p.date +
        (p.institution ? ' \u00B7 ' + p.institution : '');
    }
    const what = p.category || p.institution || '';
    return p.type + ' \u00B7 ' + fmt(amt) + ' ' + cur + ' \u00B7 ' + p.date + (what ? ' \u00B7 ' + what : '');
  }

  /** Replaces a stored item (used to mark it rejected or released). */
  async function put(item) {
    await run('readwrite', function (s) { return s.put(item); });
    changed();
  }

  /** Removes one item. */
  async function remove(entryId) {
    await run('readwrite', function (s) { return s.delete(entryId); });
    changed();
  }

  /** All items, oldest first. */
  async function all() {
    const items = await run('readonly', function (s) { return s.getAll(); });
    return (items || []).sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : 1; });
  }

  /** Gets one item by entryId. */
  async function get(entryId) {
    return await run('readonly', function (s) { return s.get(entryId); });
  }

  /** Updates the payload of an existing queued entry. */
  async function updatePayload(entryId, newPayload) {
    const item = await get(entryId);
    if (!item) return null;
    item.payload = newPayload;
    item.status = 'pending';
    item.error = '';
    delete item.lineErrors;
    delete item.errorField;
    await run('readwrite', function (s) { return s.put(item); });
    changed();
    return item;
  }

  /** Releases hold on all items so they can be synced. */
  async function releaseAll() {
    const items = await all();
    for (let i = 0; i < items.length; i++) {
      if (items[i].hold) {
        items[i].hold = false;
        await run('readwrite', function (s) { return s.put(items[i]); });
      }
    }
    changed();
  }

  /** Clears all items from the Queue. */
  async function removeAll() {
    await run('readwrite', function (s) { return s.clear(); });
    changed();
  }

  const api = {
    add: add,
    put: put,
    remove: remove,
    all: all,
    get: get,
    updatePayload: updatePayload,
    releaseAll: releaseAll,
    removeAll: removeAll,
    payloadAmount: payloadAmount,
    payloadBdt: payloadBdt,
    payloadSummary: payloadSummary,
    isTransferPayload: isTransferPayload
  };
  if (typeof window !== 'undefined') window.Queue = api;
  return api;
})();