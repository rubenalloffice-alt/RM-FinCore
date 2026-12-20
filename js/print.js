/**
 * Report printing: the "Save as PDF" button on the Reports tab opens the
 * browser's print dialog (choose "Save as PDF" as the printer). The page
 * title is set to "RM FinCore - Report <month>" while printing, so the
 * saved PDF gets a clear file name. Print layout comes from css/print.css.
 * No data leaves the device.
 */
(function () {
  const $ = function (id) { return document.getElementById(id); };
  const btn = $('r-print');
  if (!btn) return;

  btn.addEventListener('click', function () {
    const labelEl = $('lgr-label') || $('r-label');
    const rawLabel = labelEl ? labelEl.textContent : '';
    const label = rawLabel.replace(/\s*[\u25BE\u25BC]\s*$/, '').trim() || 'Monthly';
    const oldTitle = document.title;
    const printed = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const subEl = $('r-print-sub');
    if (subEl) {
      subEl.textContent = 'Your Money. One Clear View.  |  Monthly report: ' + label + '  |  Printed ' + printed;
    }
    document.title = 'RM FinCore - Report ' + label;

    let restored = false;
    function restore() {
      if (restored) return;
      restored = true;
      document.title = oldTitle;
      window.removeEventListener('afterprint', restore);
    }

    window.addEventListener('afterprint', restore);
    // Fallback restore for mobile browsers/PWAs where afterprint may not fire
    setTimeout(restore, 4000);

    if (typeof window.print === 'function') {
      window.print();
    } else if (typeof Ui !== 'undefined' && Ui.toast) {
      restore();
      Ui.toast('Print/PDF is not supported in this browser view.');
    }
  });
})();
