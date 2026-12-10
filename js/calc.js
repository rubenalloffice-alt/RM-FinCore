/**
 * Safe math expression parser and calculator input enhancer (CSP-safe: zero eval/Function).
 * Supports +, -, *, x, ×, /, ÷, parentheses (), unary +/- at start or after '(',
 * Bangla digits (০-৯), commas, and spaces.
 */
const Calc = (function () {

  const MAX_VALUE = 1e12;

  /** Turns Bangla digits and Unicode math symbols into ASCII equivalents. */
  function normalize(raw) {
    return String(raw === undefined || raw === null ? '' : raw)
      .replace(/[\u09E6-\u09EF]/g, function (ch) { return String(ch.charCodeAt(0) - 0x09E6); })
      .replace(/[\u00D7xX]/g, '*')
      .replace(/\u00F7/g, '/')
      .replace(/[\u2212\u2013]/g, '-')
      .replace(/\uFF0B/g, '+')
      .replace(/[,\s]/g, '');
  }

  /** True when the text uses math operators or parentheses (not just a plain number). */
  function hasOperator(raw) {
    const s = normalize(raw);
    if (!s) return false;
    return /[+*/()]/.test(s) || s.indexOf('-', 1) !== -1;
  }

  /**
   * Tokenizes normalized expression and rejects invalid characters or consecutive operators.
   * Unary + / - is only permitted at the start of the expression or right after '('.
   */
  function tokenize(s) {
    const tokens = [];
    let i = 0;
    let expectOperand = true;
    while (i < s.length) {
      const ch = s.charAt(i);
      if (ch === '(') {
        if (!expectOperand) return null; // e.g. 2(3)
        tokens.push({ type: 'lparen' });
        i++;
        expectOperand = true;
      } else if (ch === ')') {
        if (expectOperand) return null; // e.g. () or (2+)
        tokens.push({ type: 'rparen' });
        i++;
        expectOperand = false;
      } else if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
        if (expectOperand) {
          if (ch === '+' || ch === '-') {
            // Allow unary sign only at start or immediately after '(' (never after another operator like 10++5)
            const prev = tokens[tokens.length - 1];
            if (tokens.length === 0 || (prev && prev.type === 'lparen')) {
              tokens.push({ type: 'unary', op: ch });
              i++;
              continue;
            }
          }
          return null; // Reject consecutive operators like 10++, 10+-5, *5
        }
        tokens.push({ type: 'op', op: ch });
        i++;
        expectOperand = true;
      } else if ((ch >= '0' && ch <= '9') || ch === '.') {
        if (!expectOperand) return null; // e.g. )5
        const start = i;
        let dots = 0;
        let digits = 0;
        while (i < s.length) {
          const c = s.charAt(i);
          if (c >= '0' && c <= '9') { digits++; i++; }
          else if (c === '.') { dots++; if (dots > 1) return null; i++; }
          else break;
        }
        if (digits === 0) return null; // lone '.'
        const num = Number(s.slice(start, i));
        if (!isFinite(num)) return null;
        tokens.push({ type: 'num', val: num });
        expectOperand = false;
      } else {
        return null;
      }
    }
    if (expectOperand) return null; // trailing operator like 10+
    return tokens;
  }

  /** Evaluates tokenized expression using recursive descent. */
  function evaluateTokens(tokens) {
    let pos = 0;

    function parseExpr() {
      let left = parseTerm();
      while (pos < tokens.length && tokens[pos].type === 'op' &&
             (tokens[pos].op === '+' || tokens[pos].op === '-')) {
        const op = tokens[pos++].op;
        const right = parseTerm();
        left = op === '+' ? (left + right) : (left - right);
      }
      return left;
    }

    function parseTerm() {
      let left = parseFactor();
      while (pos < tokens.length && tokens[pos].type === 'op' &&
             (tokens[pos].op === '*' || tokens[pos].op === '/')) {
        const op = tokens[pos++].op;
        const right = parseFactor();
        if (op === '/') {
          if (right === 0) throw new Error('DIV_ZERO');
          left = left / right;
        } else {
          left = left * right;
        }
      }
      return left;
    }

    function parseFactor() {
      const tok = tokens[pos];
      if (!tok) throw new Error('SYNTAX');
      if (tok.type === 'unary') {
        pos++;
        const v = parseFactor();
        return tok.op === '-' ? -v : v;
      }
      if (tok.type === 'lparen') {
        pos++;
        const v = parseExpr();
        if (!tokens[pos] || tokens[pos].type !== 'rparen') throw new Error('SYNTAX');
        pos++;
        return v;
      }
      if (tok.type === 'num') {
        pos++;
        return tok.val;
      }
      throw new Error('SYNTAX');
    }

    const result = parseExpr();
    if (pos !== tokens.length || !isFinite(result)) throw new Error('SYNTAX');
    return result;
  }

  /**
   * Parses and evaluates an amount or math expression.
   * @param {string|number} raw
   * @returns {{ok: boolean, empty: boolean, value: number, hasOp: boolean, incomplete: boolean, error: string}}
   */
  function evalExpr(raw) {
    const s = normalize(raw);
    if (!s) {
      return { ok: false, empty: true, value: NaN, hasOp: false, incomplete: false, error: '' };
    }
    const hasOp = hasOperator(s);
    const tokens = tokenize(s);
    if (!tokens) {
      // Distinguish "10+" / "(10+5" (incomplete while typing) from definite bad syntax like "10++", "abc", "()"
      const isIncomplete =
        !/[^0-9+\-*/().]/.test(s) &&
        !/[+\-*/]{2,}/.test(s) &&
        !/\(\)/.test(s) &&
        (/^[+\-*/().0-9]+$/.test(s)) &&
        (/[+\-*/(]$/.test(s) || s.split('(').length > s.split(')').length) &&
        !/^[*/)]/.test(s);
      return { ok: false, empty: false, value: NaN, hasOp: hasOp, incomplete: isIncomplete, error: 'Invalid amount' };
    }
    try {
      const rawVal = evaluateTokens(tokens);
      const rounded = Math.round(rawVal * 100) / 100;
      if (!isFinite(rounded) || Math.abs(rounded) > MAX_VALUE) {
        return { ok: false, empty: false, value: NaN, hasOp: hasOp, incomplete: false, error: 'Invalid amount' };
      }
      return { ok: true, empty: false, value: rounded, hasOp: hasOp, incomplete: false, error: '' };
    } catch (e) {
      return { ok: false, empty: false, value: NaN, hasOp: hasOp, incomplete: false, error: 'Invalid amount' };
    }
  }

  /** Formats a numeric result neatly for the inline "= 20" preview. */
  function formatPreview(val) {
    if (!isFinite(val)) return '';
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: Number.isInteger(val) ? 0 : 2,
      maximumFractionDigits: 2
    }).format(val);
  }

  /** Inserts an operator symbol at the cursor position inside inputEl without losing focus. */
  function insertSymbol(inputEl, symbol) {
    const val = inputEl.value || '';
    const start = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : val.length;
    const end = typeof inputEl.selectionEnd === 'number' ? inputEl.selectionEnd : val.length;
    inputEl.value = val.slice(0, start) + symbol + val.slice(end);
    const nextPos = start + symbol.length;
    try {
      inputEl.focus();
      inputEl.setSelectionRange(nextPos, nextPos);
    } catch (e) { /* selection unsupported */ }
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /**
   * Builds the compact operator button bar (+ - × ÷ ( )) and attaches calculator behavior
   * (live preview, Enter-to-evaluate without submitting, blur-to-evaluate, and resolve()).
   * @param {HTMLInputElement} inputEl
   * @param {{previewEl?: HTMLElement, errorEl?: HTMLElement, allowEmpty?: boolean,
   *          allowZero?: boolean, positiveMsg?: string, onValueChange?: Function}=} opts
   */
  function attach(inputEl, opts) {
    if (!inputEl) return null;
    opts = opts || {};

    // Ensure consistent decimal keypad + hint
    if (!inputEl.getAttribute('inputmode')) inputEl.setAttribute('inputmode', 'decimal');

    // Create or reuse preview & operator bar right after inputEl
    const parent = inputEl.parentNode;
    let previewEl = opts.previewEl || null;
    let createdPreview = false;
    if (!previewEl && parent) {
      previewEl = parent.querySelector('.calc-preview');
      if (!previewEl) {
        createdPreview = true;
        previewEl = document.createElement('p');
        previewEl.className = 'calc-preview muted small';
        previewEl.hidden = true;
        inputEl.insertAdjacentElement('afterend', previewEl);
      }
    }

    let barEl = parent ? parent.querySelector('.calc-bar') : null;
    let createdBar = false;
    if (!barEl && parent) {
      createdBar = true;
      barEl = document.createElement('div');
      barEl.className = 'calc-bar';
      barEl.setAttribute('role', 'group');
      barEl.setAttribute('aria-label', 'Calculator operators');
      const ops = [
        { label: '＋', val: '+', title: 'Plus' },
        { label: '−', val: '-', title: 'Minus' },
        { label: '×', val: '*', title: 'Multiply' },
        { label: '÷', val: '/', title: 'Divide' },
        { label: '(', val: '(', title: 'Open parenthesis' },
        { label: ')', val: ')', title: 'Close parenthesis' }
      ];
      ops.forEach(function (item) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'calc-btn';
        b.dataset.op = item.val;
        b.title = item.title;
        b.setAttribute('aria-label', item.title);
        b.textContent = item.label;
        b.addEventListener('pointerdown', function (ev) { ev.preventDefault(); });
        b.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
        b.addEventListener('click', function (ev) {
          ev.preventDefault();
          insertSymbol(inputEl, item.val);
        });
        barEl.appendChild(b);
      });
      const anchor = previewEl || inputEl;
      anchor.insertAdjacentElement('afterend', barEl);
    }

    function setError(msg) {
      if (opts.errorEl) opts.errorEl.textContent = msg || '';
    }

    function updateLive() {
      const res = evalExpr(inputEl.value);
      if (res.empty) {
        if (previewEl) { previewEl.textContent = ''; previewEl.hidden = true; }
        setError('');
      } else if (res.ok) {
        setError('');
        if (previewEl) {
          if (res.hasOp) {
            previewEl.textContent = '= ' + formatPreview(res.value);
            previewEl.hidden = false;
          } else {
            previewEl.textContent = '';
            previewEl.hidden = true;
          }
        }
      } else {
        if (previewEl) { previewEl.textContent = ''; previewEl.hidden = true; }
        if (!res.incomplete) setError(res.error);
        else setError('');
      }
      if (typeof opts.onValueChange === 'function') opts.onValueChange(res);
      return res;
    }

    function commit(showIncompleteError) {
      const res = evalExpr(inputEl.value);
      if (res.empty) {
        if (previewEl) { previewEl.textContent = ''; previewEl.hidden = true; }
        return res;
      }
      if (res.ok) {
        if (res.hasOp || /[\u09E6-\u09EF]/.test(inputEl.value)) {
          inputEl.value = String(res.value);
        }
        if (previewEl) { previewEl.textContent = ''; previewEl.hidden = true; }
        setError('');
        if (typeof opts.onValueChange === 'function') opts.onValueChange(res);
        return res;
      }
      if (showIncompleteError || !res.incomplete) {
        setError(res.error || 'Invalid amount');
      }
      if (typeof opts.onValueChange === 'function') opts.onValueChange(res);
      return res;
    }

    function resolve() {
      const res = commit(true);
      if (res.empty) {
        if (opts.allowEmpty) return { ok: true, empty: true, value: 0 };
        setError(opts.positiveMsg || 'Enter an amount greater than zero.');
        return { ok: false, empty: true, value: NaN, error: opts.positiveMsg || 'Enter an amount greater than zero.' };
      }
      if (!res.ok) {
        setError(res.error || 'Invalid amount');
        return res;
      }
      if (opts.allowZero ? res.value < 0 : res.value <= 0) {
        const msg = opts.allowZero ? 'Amount cannot be negative.' : (opts.positiveMsg || 'Enter an amount greater than zero.');
        setError(msg);
        return { ok: false, empty: false, value: res.value, error: msg };
      }
      setError('');
      return { ok: true, empty: false, value: res.value };
    }

    const onKeydown = function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        ev.stopPropagation();
        commit(true);
      }
    };
    const onBlur = function () {
      commit(true);
    };

    if (!inputEl.dataset.calcWired) {
      inputEl.dataset.calcWired = '1';
      inputEl.addEventListener('input', updateLive);
      inputEl.addEventListener('keydown', onKeydown);
      inputEl.addEventListener('blur', onBlur);
    }

    function destroy() {
      inputEl.removeEventListener('input', updateLive);
      inputEl.removeEventListener('keydown', onKeydown);
      inputEl.removeEventListener('blur', onBlur);
      delete inputEl.dataset.calcWired;
      if (createdBar && barEl && barEl.parentNode) barEl.parentNode.removeChild(barEl);
      if (createdPreview && previewEl && previewEl.parentNode && !opts.previewEl) {
        previewEl.parentNode.removeChild(previewEl);
      }
      previewEl = null;
      barEl = null;
    }

    updateLive();
    return { updateLive: updateLive, commit: commit, resolve: resolve, destroy: destroy };
  }

  const api = {
    evalExpr: evalExpr,
    hasOperator: hasOperator,
    normalize: normalize,
    formatPreview: formatPreview,
    attach: attach
  };
  if (typeof window !== 'undefined') window.Calc = api;
  return api;
})();
