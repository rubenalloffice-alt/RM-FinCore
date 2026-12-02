/**
 * Pre-render theme initializer: applies saved light/dark preference before CSS paints
 * to avoid a flash of the wrong theme, kept in an external file to satisfy strict CSP.
 */
(function () {
  try {
    var t = localStorage.getItem('ft_theme') || 'system';
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  } catch (e) { /* storage blocked */ }
})();
