// Runs inside GoHighLevel's frame. Asks GHL for the signed-in user (encrypted with the
// Marketplace app's Shared Secret), sends it to the server, and shows a button that opens
// Case Files in a new tab with a single-use launch token.
(function () {
  'use strict';
  var status = document.getElementById('status');
  var open = document.getElementById('open');
  var done = false;

  function fail(msg) {
    done = true;
    status.textContent = msg;
  }

  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (done || !d || d.message !== 'REQUEST_USER_DATA_RESPONSE' || !d.payload) return;
    done = true;
    fetch('/ghl/launch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload: d.payload }),
      credentials: 'omit',
    })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
      .then(function (res) {
        if (!res.ok || !res.body.url) return fail(res.body.error || 'Could not open Case Files.');
        status.textContent = 'Confirmed. Open Case Files to sign in.';
        open.href = res.body.url;
        open.hidden = false;
      })
      .catch(function () { fail('Could not reach Case Files. Check your connection and reload.'); });
  });

  if (window.parent === window) {
    fail('Open this page from the Case Files menu in GoHighLevel.');
    return;
  }
  window.parent.postMessage({ message: 'REQUEST_USER_DATA' }, '*');
  setTimeout(function () {
    if (!done) fail('GoHighLevel did not answer. Reload the page, or ask the system administrator to check the app setup.');
  }, 8000);
})();
