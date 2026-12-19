// Runs before the page is drawn. The HTML holds the English text; i18n.js swaps in
// the visitor's language once the modules load. When that language is not English,
// this hides the page until then, so a slow phone doesn't flash English text that
// then jumps. i18n.js (applyStatic) shows it again; CSS shows it after 1.2 s anyway.
(function () {
  try {
    var q = new URLSearchParams(location.search);
    var stored = null;
    try { stored = localStorage.getItem('almasu-lang'); } catch (e) { /* storage blocked */ }
    var country = String(q.get('country') || (function () { try { return localStorage.getItem('almasu-country'); } catch (e) { return null; } })() || 'KZ').toUpperCase();
    var lang = String(q.get('lang') || stored || '').slice(0, 2).toLowerCase();
    if (!lang) {
      var list = navigator.languages || [navigator.language];
      for (var i = 0; i < list.length; i++) {
        var n = String(list[i] || '').slice(0, 2).toLowerCase();
        if (n === 'kk' || n === 'ru' || n === 'th') { lang = n; break; }
      }
      if (!lang && country === 'TH') lang = 'th';
    }
    if (lang && lang !== 'en') document.documentElement.setAttribute('data-i18n-pending', '');
  } catch (e) { /* never block the page */ }
})();
