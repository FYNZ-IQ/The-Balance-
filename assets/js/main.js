/* The Balance Organization — small, dependency-free site script.
   Everything on the site works without JavaScript. This file only adds:
   - mobile navigation toggle
   - Amharic/English language toggle (placeholder notice until Amharic pages exist)
   - Donate page interactions (frequency, amount, fund, payment details), and
     filling the gift choices into the GoHighLevel donation form
   The site's forms are GoHighLevel forms embedded as iframes (see README).
*/
(function () {
  'use strict';

  /* ---------- Mobile navigation ---------- */
  var navToggle = document.querySelector('.nav-toggle');
  var nav = document.getElementById('site-nav');
  if (navToggle && nav) {
    navToggle.addEventListener('click', function () {
      var open = nav.getAttribute('data-open') === 'true';
      nav.setAttribute('data-open', open ? 'false' : 'true');
      navToggle.setAttribute('aria-expanded', open ? 'false' : 'true');
    });
  }

  /* ---------- Language toggle ----------
     Amharic pages are not published yet. Choosing "አማ" shows a short bilingual
     notice with the phone number. When Amharic pages exist, point each button at
     the matching page (see README). */
  var langButtons = document.querySelectorAll('.lang-toggle button');
  var langNotice = document.getElementById('lang-notice');
  var langKey = 'balance-lang';
  function setLang(code) {
    langButtons.forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-lang') === code ? 'true' : 'false');
    });
    if (langNotice) { langNotice.hidden = code !== 'am'; }
    try { window.localStorage.setItem(langKey, code); } catch (e) { /* storage unavailable */ }
  }
  langButtons.forEach(function (b) {
    b.addEventListener('click', function () { setLang(b.getAttribute('data-lang')); });
  });
  var closeNotice = document.querySelector('[data-close-lang-notice]');
  if (closeNotice) { closeNotice.addEventListener('click', function () { setLang('en'); }); }
  try {
    var saved = window.localStorage.getItem(langKey);
    if (saved === 'am') { setLang('am'); }
  } catch (e) { /* ignore */ }

  /* ---------- Donate page ---------- */
  var giveCards = document.querySelectorAll('.give-card');
  if (giveCards.length) {
    var freqInputs = document.querySelectorAll('input[name="frequency"]');
    var summary = document.getElementById('give-summary-text');
    var payment = document.getElementById('payment');
    var continueBtn = document.getElementById('give-continue');

    function selectedFrequency() {
      var checked = document.querySelector('input[name="frequency"]:checked');
      return checked ? checked.value : 'monthly';
    }
    function refreshCards() {
      var freq = selectedFrequency();
      giveCards.forEach(function (card) {
        card.setAttribute('data-selected', card.getAttribute('data-frequency') === freq ? 'true' : 'false');
      });
      updateSummary();
    }
    function amountFor(freq) {
      var card = document.querySelector('.give-card[data-frequency="' + freq + '"]');
      if (!card) { return ''; }
      var chosen = card.querySelector('input[type="radio"]:not([name="frequency"]):checked');
      var custom = card.querySelector('input[type="number"]');
      if (custom && custom.value) { return custom.value; }
      return chosen ? chosen.value : '';
    }
    function updateSummary() {
      if (!summary) { return; }
      var freq = selectedFrequency();
      var amount = amountFor(freq);
      var currencyEl = document.querySelector('.give-card[data-frequency="' + freq + '"] select');
      var currency = currencyEl ? currencyEl.value : 'ETB';
      var fund = document.querySelector('input[name="fund"]:checked');
      var fundLabel = fund ? fund.getAttribute('data-label') : 'where it is needed most';
      var freqLabel = freq === 'monthly' ? 'each month' : 'once';
      summary.textContent = amount
        ? 'Your gift: ' + currency + ' ' + Number(amount).toLocaleString() + ' ' + freqLabel + ', for ' + fundLabel + '.'
        : 'Choose an amount to see your gift summary.';
    }

    freqInputs.forEach(function (r) { r.addEventListener('change', refreshCards); });
    giveCards.forEach(function (card) {
      var freq = card.getAttribute('data-frequency');
      card.addEventListener('change', function () {
        var radio = document.querySelector('input[name="frequency"][value="' + freq + '"]');
        if (radio && !radio.checked) { radio.checked = true; }
        refreshCards();
      });
      card.addEventListener('input', function (e) {
        if (e.target && e.target.type === 'number') {
          card.querySelectorAll('input[type="radio"]').forEach(function (r) { if (r.name !== 'frequency') { r.checked = false; } });
          var radio = document.querySelector('input[name="frequency"][value="' + freq + '"]');
          if (radio) { radio.checked = true; }
          refreshCards();
        }
      });
    });
    document.querySelectorAll('input[name="fund"]').forEach(function (r) { r.addEventListener('change', updateSummary); });
    /* Pass the choices to the GHL donation form through its query keys,
       so the donor does not have to enter them twice. */
    var FUND_LABELS = {
      prison: 'Prison-based services',
      hotline: 'The hotline',
      home: 'Home-based therapy',
      children: 'Child protection',
      general: 'Where it is needed most'
    };
    function fillPledgeForm() {
      var frame = document.querySelector('iframe[data-base-src]');
      if (!frame) { return; }
      var freq = selectedFrequency();
      var currencyEl = document.querySelector('.give-card[data-frequency="' + freq + '"] select');
      var fund = document.querySelector('input[name="fund"]:checked');
      var params = new URLSearchParams({
        gift_frequency: freq === 'monthly' ? 'Monthly' : 'One time',
        gift_currency: currencyEl ? currencyEl.value : 'ETB',
        gift_fund: FUND_LABELS[fund ? fund.value : 'general']
      });
      var amount = amountFor(freq);
      if (amount) { params.set('gift_amount', amount); }
      var src = frame.getAttribute('data-base-src') + '?' + params.toString();
      if (frame.getAttribute('src') !== src) { frame.setAttribute('src', src); }
    }

    if (continueBtn && payment) {
      continueBtn.addEventListener('click', function () {
        fillPledgeForm();
        payment.hidden = false;
        payment.setAttribute('tabindex', '-1');
        payment.focus();
        payment.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    refreshCards();
  }

  /* ---------- Volunteer page ----------
     The role bar above the GHL survey shows, in plain text, which role the
     applicant is applying for. "Apply as ..." buttons and the dropdown
     pre-select that role in the survey through its role_applied_for
     query key. Links to #apply-lawyer and #apply-psychologist do the same. */
  var survey = document.querySelector('iframe[data-base-src*="/survey/"]');
  var roleBar = document.getElementById('role-bar');
  var roleSelect = document.getElementById('role-select');
  var roleStatus = document.getElementById('role-status');
  function selectRole(role) {
    if (!survey) { return; }
    if (roleSelect) { roleSelect.value = role || ''; }
    if (roleStatus) {
      roleStatus.textContent = role
        ? 'You are applying as: ' + role + '. This is already filled in on the form below.'
        : 'Choose your role here or in the form below.';
    }
    if (roleBar) { roleBar.setAttribute('data-chosen', role ? 'true' : 'false'); }
    var base = survey.getAttribute('data-base-src');
    var src = role ? base + '?role_applied_for=' + encodeURIComponent(role) : base;
    if (survey.getAttribute('src') !== src) { survey.setAttribute('src', src); }
  }
  if (survey) {
    if (roleBar) { roleBar.hidden = false; }
    if (roleSelect) {
      roleSelect.addEventListener('change', function () { selectRole(roleSelect.value); });
    }
    document.querySelectorAll('[data-apply-role]').forEach(function (link) {
      link.addEventListener('click', function () { selectRole(link.getAttribute('data-apply-role')); });
    });
    var hashRoles = { '#apply-lawyer': 'Lawyer', '#apply-psychologist': 'Psychologist or counsellor' };
    if (hashRoles[window.location.hash]) { selectRole(hashRoles[window.location.hash]); }
  }

  /* ---------- Footer year ---------- */
  var year = document.getElementById('year');
  if (year) { year.textContent = String(new Date().getFullYear()); }
})();
