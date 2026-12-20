/**
 * Small shared helpers used by several screens:
 * money formatting and the toast message (with an optional action button).
 */
const Ui = (function () {

  const $ = function (id) { return document.getElementById(id); };
  let timer = null;
  const activeLoads = new WeakMap();
  let loadToken = 0;

  /** Formats a number with 2 decimals and thousand separators. */
  function money(n) {
    return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  }

  /** Hides the toast. */
  function hide() {
    $('toast').classList.remove('show');
  }

  /**
   * Shows a sleek top-floating message.
   * @param {string} text Message.
   * @param {{label: string, run: Function}=} action Optional button (for example Undo).
   * @param {'success'|'error'|'warn'|'info'=} type Toast variant.
   */
  function toast(text, action, type) {
    const toastEl = $('toast');
    const iconEl = $('toast-icon');
    const btn = $('toast-action');
    
    // Remove existing variant classes
    toastEl.classList.remove('toast-error', 'toast-warn');
    
    const isError = type === 'error' || /failed|error|wrong|mistake/i.test(text);
    const isWarn = type === 'warn' || /warning|lock|offline/i.test(text);
    
    if (iconEl) {
      if (isError) {
        toastEl.classList.add('toast-error');
        iconEl.textContent = '✕';
      } else if (isWarn) {
        toastEl.classList.add('toast-warn');
        iconEl.textContent = '!';
      } else {
        iconEl.textContent = '✓';
      }
    }

    // Clean up duplicate checkmark character if passed in text
    const cleanText = text.replace(/[\u2713\u2714]\s*/g, '').trim();
    $('toast-text').textContent = cleanText;

    if (action && action.label && typeof action.run === 'function') {
      btn.textContent = action.label;
      btn.hidden = false;
      btn.onclick = function () { hide(); action.run(); };
    } else {
      btn.hidden = true;
      btn.onclick = null;
    }

    toastEl.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(hide, action ? 8000 : 3200);
  }

  function makeLoadStatus(text, role, tagName) {
    const status = document.createElement(tagName || 'div');
    status.className = 'ux-load-status';
    status.setAttribute('role', role || 'status');
    const message = document.createElement('span');
    message.textContent = text;
    status.appendChild(message);
    return status;
  }

  function makeSkeleton(kind) {
    const fragment = document.createDocumentFragment();
    if (kind === 'inline') {
      const shape = document.createElement('span');
      shape.className = 'skeleton ux-skeleton-inline ux-load-placeholder';
      shape.setAttribute('aria-hidden', 'true');
      fragment.appendChild(shape);
      return fragment;
    }

    if (kind === 'box') {
      const box = document.createElement('div');
      box.className = 'skeleton skeleton-box ux-load-placeholder';
      box.setAttribute('aria-hidden', 'true');
      fragment.appendChild(box);
      return fragment;
    }

    if (kind === 'dash-accounts') {
      const grid = document.createElement('div');
      grid.className = 'ux-skeleton-grid ux-load-placeholder';
      grid.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 3; i++) {
        const card = document.createElement('div');
        card.className = 'skeleton ux-skeleton-card ux-load-placeholder';
        grid.appendChild(card);
      }
      fragment.appendChild(grid);
      return fragment;
    }

    if (kind === 'budget-summary') {
      const grid = document.createElement('div');
      grid.className = 'ux-skeleton-grid ux-load-placeholder';
      for (let i = 0; i < 4; i++) {
        const card = document.createElement('div');
        card.className = 'skeleton ux-skeleton-card';
        grid.appendChild(card);
      }
      fragment.appendChild(grid);
      return fragment;
    }

    const count = kind === 'budget-items' ? 2 : 3;
    for (let i = 0; i < count; i++) {
      const row = document.createElement('div');
      row.className = kind === 'budget-items'
        ? 'card skeleton ux-skeleton-budget-item ux-load-placeholder'
        : 'skeleton skeleton-row ux-load-placeholder';
      fragment.appendChild(row);
    }
    return fragment;
  }

  /**
   * Starts a shared loading state for one or more containers.
   * Cached content is left untouched; uncached containers receive placeholders and aria-busy.
   */
  function loadState(target, options) {
    options = options || {};
    const targets = (Array.isArray(target) ? target : [target]).filter(Boolean);
    const cached = options.cached === true;
    const statusTarget = options.statusTarget || targets[targets.length - 1];
    const token = ++loadToken;
    let status = null;
    let slowTimer = null;
    let active = true;

    const isCurrent = function () {
      return active && targets.every(function (el) {
        const current = activeLoads.get(el);
        return !current || current.token === token;
      });
    };
    const removeStatus = function () {
      if (status && status.parentNode) status.parentNode.removeChild(status);
      status = null;
    };
    const stopTimer = function () {
      if (slowTimer !== null) {
        clearTimeout(slowTimer);
        slowTimer = null;
      }
    };
    const clearBusy = function () {
      targets.forEach(function (el) { el.removeAttribute('aria-busy'); });
    };
    const forgetCurrent = function () {
      targets.forEach(function (el) {
        const current = activeLoads.get(el);
        if (current && current.token === token) activeLoads.delete(el);
      });
    };
    const addStatus = function (node) {
      removeStatus();
      if (statusTarget) {
        status = node;
        statusTarget.appendChild(status);
      }
    };
    const statusTag = statusTarget && statusTarget.tagName === 'P' ? 'span' : 'div';
    const clear = function () {
      if (!isCurrent()) return false;
      active = false;
      stopTimer();
      removeStatus();
      clearBusy();
      targets.forEach(function (el) {
        el.querySelectorAll('.ux-load-placeholder').forEach(function (placeholder) {
          if (placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
        });
      });
      if (!cached) {
        targets.forEach(function (el) {
          el.classList.remove('fade-in');
          void el.offsetWidth;
          el.classList.add('fade-in');
        });
      }
      forgetCurrent();
      return true;
    };
    const fail = function (failOpts) {
      const keepContent = !!(failOpts && failOpts.keepContent);
      if ((cached && !keepContent) || !isCurrent()) return false;
      stopTimer();
      if (!keepContent) targets.forEach(function (el) { el.textContent = ''; });
      clearBusy();
      targets.forEach(function (el) {
        el.querySelectorAll('.ux-load-placeholder').forEach(function (placeholder) {
          if (placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
        });
      });
      const node = makeLoadStatus('Could not load. Tap to retry', 'alert', statusTag);
      if (typeof options.retry === 'function') {
        const button = document.createElement('button');
        button.className = 'btn small ghost ux-load-retry';
        button.type = 'button';
        button.textContent = 'Retry';
        button.addEventListener('click', options.retry);
        node.appendChild(button);
      }
      addStatus(node);
      active = false;
      forgetCurrent();
      return true;
    };
    const offline = function (offOpts) {
      const keepContent = !!(offOpts && offOpts.keepContent);
      if (!isCurrent()) return false;
      stopTimer();
      clearBusy();
      targets.forEach(function (el) {
        el.querySelectorAll('.ux-load-placeholder').forEach(function (placeholder) {
          if (placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
        });
      });
      if (cached || keepContent) {
        const banner = makeLoadStatus('No internet', 'status', statusTag);
        banner.classList.add('ux-load-offline');
        if (keepContent && typeof options.retry === 'function') {
          const retryBtn = document.createElement('button');
          retryBtn.className = 'btn small ghost ux-load-retry';
          retryBtn.type = 'button';
          retryBtn.textContent = 'Retry';
          retryBtn.addEventListener('click', options.retry);
          banner.appendChild(retryBtn);
        }
        addStatus(banner);
        if (!cached) {
          active = false;
          forgetCurrent();
        }
      } else {
        const node = makeLoadStatus('No internet', 'alert', statusTag);
        if (typeof options.retry === 'function') {
          const button = document.createElement('button');
          button.className = 'btn small ghost ux-load-retry';
          button.type = 'button';
          button.textContent = 'Retry';
          button.addEventListener('click', options.retry);
          node.appendChild(button);
        }
        targets.forEach(function (el) { el.textContent = ''; });
        addStatus(node);
        active = false;
        forgetCurrent();
      }
      return true;
    };
    const controller = {
      clear: clear,
      fail: fail,
      offline: offline,
      isCached: function () { return cached; },
      isStale: function () { return !isCurrent(); }
    };

    if (cached || !targets.length) return controller;

    targets.forEach(function (el, index) {
      const previous = activeLoads.get(el);
      if (previous && previous.controller) previous.controller.clear();
      activeLoads.set(el, { token: token, controller: controller });
      el.setAttribute('aria-busy', 'true');
      el.textContent = '';
      const skeleton = Array.isArray(options.skeleton) ? options.skeleton[index] : options.skeleton;
      el.appendChild(makeSkeleton(skeleton || 'list'));
    });

    slowTimer = setTimeout(function () {
      if (isCurrent()) addStatus(makeLoadStatus('Still loading...', 'status', statusTag));
    }, options.slowAfterMs || 8000);

    return controller;
  }

  const api = { money: money, toast: toast, hide: hide, loadState: loadState };
  if (typeof window !== 'undefined') window.Ui = api;
  return api;
})();