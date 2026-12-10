/**
 * Talks to the Apps Script backend.
 * - Sends text/plain JSON (no CORS preflight).
 * - Retries on network errors and on non-JSON replies (Google sometimes
 *   returns a transient HTML 500). This is safe because adding an entry
 *   uses a client-made entryId, so a repeated add never duplicates.
 */
const Api = (function () {

  /** Error thrown for every failed call. */
  class ApiError extends Error {
    constructor(code, message, details) {
      super(message);
      this.code = code;
      this.details = details || {};
    }
  }

  /** Reads the saved server URL (empty string if none). */
  function getUrl() {
    try { return localStorage.getItem(APP.URL_KEY) || ''; } catch (e) { return ''; }
  }

  /** Saves the server URL on this device. */
  function setUrl(url) {
    try { localStorage.setItem(APP.URL_KEY, url); } catch (e) { /* storage blocked */ }
  }

  /** Forgets the server URL and the session. */
  function clearUrl() {
    try { localStorage.removeItem(APP.URL_KEY); } catch (e) { /* ignore */ }
    setToken('');
  }

  /** Reads the session token (kept only until the tab or app is closed). */
  function getToken() {
    try { return sessionStorage.getItem(APP.TOKEN_KEY) || ''; } catch (e) { return ''; }
  }

  /** Saves or clears the session token. */
  function setToken(token) {
    try {
      if (token) sessionStorage.setItem(APP.TOKEN_KEY, token);
      else sessionStorage.removeItem(APP.TOKEN_KEY);
    } catch (e) { /* ignore */ }
  }

  /** Waits for the given milliseconds. */
  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /**
   * One HTTP attempt. Returns the parsed JSON, or {_nonjson:true} when the
   * reply is not JSON (for example a Google error page).
   */
  async function postOnce(url, body, externalSignal, timeoutMs) {
    if (externalSignal && externalSignal.aborted) {
      throw new ApiError('ABORTED', 'Request cancelled.');
    }
    const ctrl = new AbortController();
    const onAbort = function () { ctrl.abort(); };
    if (externalSignal) externalSignal.addEventListener('abort', onAbort, { once: true });
    const waitMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : APP.TIMEOUT_MS;
    const timer = setTimeout(function () { ctrl.abort(); }, waitMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
        redirect: 'follow'
      });
      const text = await res.text();
      try { return JSON.parse(text); } catch (e) { return { _nonjson: true }; }
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Calls one backend action and returns its data.
   * Throws ApiError (code NETWORK when the server cannot be reached, ABORTED if cancelled).
   */
  async function call(action, data, options) {
    const url = getUrl();
    if (!url) throw new ApiError('NO_URL', 'Server URL is not set.');
    const opts = options || {};
    const externalSignal = opts.signal ? opts.signal : null;
    if (externalSignal && externalSignal.aborted) {
      throw new ApiError('ABORTED', 'Request cancelled.');
    }
    const useToken = !opts.noToken;
    const timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : APP.TIMEOUT_MS;
    const extraRetries = typeof opts.retries === 'number'
      ? Math.max(0, Math.floor(opts.retries))
      : Math.max(0, APP.RETRIES - 1);
    const maxAttempts = 1 + extraRetries;
    const body = { action: action, token: useToken ? getToken() : '', data: data || {} };

    let resp = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        resp = await postOnce(url, body, externalSignal, timeoutMs);
        if (resp && !resp._nonjson) break;
      } catch (e) {
        if (externalSignal && externalSignal.aborted) {
          throw new ApiError('ABORTED', 'Request cancelled.');
        }
        resp = null;
      }
      if (attempt < maxAttempts) {
        if (externalSignal && externalSignal.aborted) {
          throw new ApiError('ABORTED', 'Request cancelled.');
        }
        await sleep(700 * attempt);
      }
    }
    if (externalSignal && externalSignal.aborted) {
      throw new ApiError('ABORTED', 'Request cancelled.');
    }
    if (!resp || resp._nonjson) {
      throw new ApiError('NETWORK', 'Cannot reach the server. Check your internet and try again.');
    }
    if (resp.ok === true) return resp.data;

    const err = resp.error || {};
    if (err.code === 'UNAUTHORIZED') {
      setToken('');
      window.dispatchEvent(new CustomEvent('session-expired'));
    }
    throw new ApiError(err.code || 'INTERNAL', err.message || 'Something went wrong.', err.details);
  }

  const api = {
    ApiError: ApiError,
    getUrl: getUrl, setUrl: setUrl, clearUrl: clearUrl,
    getToken: getToken, setToken: setToken,
    call: call
  };
  if (typeof window !== 'undefined') window.Api = api;
  return api;
})();
