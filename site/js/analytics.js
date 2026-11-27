// Vercel Web Analytics queue: lets the page call window.va() before the
// analytics script (/_vercel/insights/script.js) has loaded. Kept in a file of
// its own so the Content-Security-Policy needs no 'unsafe-inline'.
window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
