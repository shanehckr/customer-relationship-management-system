/**
 * cookie-consent.js - "Privacy Preference Center" banner (Accept All / Decline Non Essential / Confirm My Choices).
 *
 * Add it to a page with:
 *   <link rel="stylesheet" href="all-pages-css/cookie-consent.css">
 *   <script src="all-pages-js/cookie-consent.js" defer
 *           data-brand="Customer Management System"           (optional - text shown at the top-left)
 *           data-logo="icons/logo.svg"                        (optional - image shown instead of the text)
 *           data-privacy-url="terms.php#privacy"></script>   (optional - the "Privacy Policy" link; this is the default)
 *
 * The choice is saved in a cookie called "cookie_consent" for 180 days, so the banner does not come back.
 * Closing the banner with the X saves nothing, so it appears again on the next visit.
 *
 * Use it from your own scripts:
 *   window.cookieConsent.get()                 -> { necessary: true, functional: true|false } or null (not chosen yet)
 *   window.cookieConsent.allows('functional')  -> true if that category was accepted
 *   window.cookieConsent.open()                -> open the banner again (e.g. from a "Cookie settings" link)
 *   Any element with the attribute data-cookie-settings also opens it when clicked.
 *
 * The PHP session cookie is strictly necessary (it keeps the user logged in), so it is always set.
 * To add or rename categories, edit the CATEGORIES list below.
 */
(function () {
  'use strict';

  var COOKIE_NAME = 'cookie_consent';
  var MAX_AGE = 60 * 60 * 24 * 180; // 180 days

  var script = document.currentScript;
  var BRAND = (script && script.getAttribute('data-brand')) || 'Customer Management System';
  var LOGO = (script && script.getAttribute('data-logo')) || '';
  var PRIVACY_URL = (script && script.getAttribute('data-privacy-url')) || 'terms.php#privacy';

  // "necessary" is always on. Every other category becomes a switch the user can turn on or off.
  var CATEGORIES = [
    {
      id: 'necessary',
      title: 'Strictly Necessary Cookies',
      locked: true,
      text: 'These cookies are required for the system to work. They keep you logged in, protect your ' +
            'account and remember your session. They cannot be switched off.'
    },
    {
      id: 'functional',
      title: 'Functional Cookies',
      locked: false,
      text: 'These cookies remember your choices, such as your display preferences, so the system feels ' +
            'the way you left it the next time you visit.'
    }
  ];

  /* ------------------------------------------------------------------ storage */
  function readCookie() {
    var match = document.cookie.match(new RegExp('(?:^|; )' + COOKIE_NAME + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function getConsent() {
    var raw = readCookie();
    if (!raw) return null;
    try {
      var data = JSON.parse(raw);
      if (data && typeof data === 'object') {
        data.necessary = true;
        return data;
      }
    } catch (e) { /* not valid JSON: treat as no choice yet */ }
    return null;
  }

  function saveConsent(choices) {
    var data = { necessary: true };
    CATEGORIES.forEach(function (c) {
      if (!c.locked) data[c.id] = !!choices[c.id];
    });
    document.cookie =
      COOKIE_NAME + '=' + encodeURIComponent(JSON.stringify(data)) +
      '; max-age=' + MAX_AGE +
      '; path=/; SameSite=Lax' +
      (location.protocol === 'https:' ? '; Secure' : '');
    document.dispatchEvent(new CustomEvent('cookieconsent:change', { detail: data }));
  }

  /* ------------------------------------------------------------------ tiny DOM helper */
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* ------------------------------------------------------------------ banner */
  var banner = null;
  var preferences = null;
  var lastFocused = null;

  function removeConsentUi(restoreFocus) {
    if (preferences && preferences.parentNode) preferences.parentNode.removeChild(preferences);
    if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    preferences = null;
    banner = null;
    document.removeEventListener('keydown', onKeydown, true);
    if (restoreFocus && lastFocused && lastFocused !== document.body && document.contains(lastFocused) && lastFocused.focus) {
      lastFocused.focus();
    }
    lastFocused = null;
  }

  function closeBanner() {
    removeConsentUi(true);
  }

  function closePreferences() {
    if (preferences && preferences.parentNode) preferences.parentNode.removeChild(preferences);
    preferences = null;
    if (banner) banner.hidden = false;
    document.removeEventListener('keydown', onKeydown, true);
    var manage = banner && banner.querySelector('[data-action="manage"]');
    if (manage) manage.focus();
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      if (preferences) closePreferences();
      else if (banner) closeBanner();
      return;
    }
    if (e.key !== 'Tab' || !preferences) return;
    var focusable = preferences.querySelectorAll('button:not([disabled]), a[href], input:not([disabled])');
    if (!focusable.length) return;
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function buildCategory(category, current) {
    var item = el('div', 'cc-cat');
    var head = el('div', 'cc-cat__head');

    var toggleBtn = el('button', 'cc-cat__toggle');
    toggleBtn.type = 'button';
    toggleBtn.setAttribute('aria-expanded', 'false');
    var chevron = el('span', 'cc-cat__chevron');
    chevron.setAttribute('aria-hidden', 'true');
    toggleBtn.appendChild(chevron);
    toggleBtn.appendChild(el('span', 'cc-cat__title', category.title));

    var control;
    if (category.locked) {
      control = el('span', 'cc-cat__always', 'Always Active');
    } else {
      var label = el('label', 'cc-switch');
      var input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = current ? !!current[category.id] : false;
      input.setAttribute('data-category', category.id);
      input.setAttribute('aria-label', category.title);
      label.appendChild(input);
      label.appendChild(el('span', 'cc-switch__slider'));
      control = label;
    }

    head.appendChild(toggleBtn);
    head.appendChild(control);

    var body = el('div', 'cc-cat__body', category.text);
    body.hidden = true;

    toggleBtn.addEventListener('click', function () {
      var open = toggleBtn.getAttribute('aria-expanded') === 'true';
      toggleBtn.setAttribute('aria-expanded', open ? 'false' : 'true');
      item.classList.toggle('is-open', !open);
      body.hidden = open;
    });

    item.appendChild(head);
    item.appendChild(body);
    return item;
  }

  function readSwitches() {
    var choices = {};
    preferences.querySelectorAll('input[data-category]').forEach(function (input) {
      choices[input.getAttribute('data-category')] = input.checked;
    });
    return choices;
  }

  function openPreferences() {
    if (!banner || preferences) return;
    var current = getConsent();
    banner.hidden = true;
    preferences = el('div', 'cc-preferences-overlay');
    var dialog = el('section', 'cc-preferences-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'ccTitle');

    var header = el('div', 'cc-header');
    if (LOGO) {
      var logo = document.createElement('img');
      logo.className = 'cc-header__logo';
      logo.src = LOGO;
      logo.alt = BRAND;
      header.appendChild(logo);
    } else {
      header.appendChild(el('span', 'cc-header__brand', BRAND));
    }
    var closeBtn = el('button', 'cc-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close preferences');
    closeBtn.innerHTML = '&times;';
    closeBtn.addEventListener('click', closePreferences);
    header.appendChild(closeBtn);

    var content = el('div', 'cc-content');
    var title = el('h2', 'cc-title', 'Privacy Preference Center');
    title.id = 'ccTitle';
    content.appendChild(title);
    var intro = el('p', 'cc-intro',
      'When you visit this website, it may store or retrieve information in your browser, mostly in the ' +
      'form of cookies. This information is mostly used to make the site work the way you expect. You can ' +
      'choose not to allow some types of cookies. Select a category below to find out more and change the ' +
      'default settings. Blocking some types of cookies may affect your experience of the site.');
    if (PRIVACY_URL) {
      intro.appendChild(document.createTextNode(' '));
      var policy = el('a', 'cc-link', 'Privacy Policy');
      policy.href = PRIVACY_URL;
      policy.target = '_blank';
      policy.rel = 'noopener';
      intro.appendChild(policy);
    }
    content.appendChild(intro);
    content.appendChild(el('h3', 'cc-subtitle', 'Manage Consent Preferences'));
    var list = el('div', 'cc-cats');
    CATEGORIES.forEach(function (c) { list.appendChild(buildCategory(c, current)); });
    content.appendChild(list);

    var footer = el('div', 'cc-footer');
    var decline = el('button', 'cc-btn cc-btn--secondary', 'Decline Non-Essential Cookies');
    decline.type = 'button';
    decline.addEventListener('click', function () { saveConsent({}); closeBanner(); });
    var confirm = el('button', 'cc-btn', 'Confirm My Choices');
    confirm.type = 'button';
    confirm.addEventListener('click', function () { saveConsent(readSwitches()); closeBanner(); });
    footer.appendChild(decline);
    footer.appendChild(confirm);

    dialog.appendChild(header);
    dialog.appendChild(content);
    dialog.appendChild(footer);
    preferences.appendChild(dialog);
    document.body.appendChild(preferences);
    document.addEventListener('keydown', onKeydown, true);
    closeBtn.focus();
  }

  function openBanner() {
    if (banner) return;
    lastFocused = document.activeElement;
    banner = el('div', 'cc-overlay');
    var dialog = el('div', 'cc-dialog');
    dialog.setAttribute('role', 'region');
    dialog.setAttribute('aria-labelledby', 'ccBannerTitle');
    var copy = el('div', 'cc-banner__copy');
    var title = el('h2', 'cc-banner__title', 'We use cookies');
    title.id = 'ccBannerTitle';
    copy.appendChild(title);
    var intro = el('p', 'cc-banner__intro',
      'We use cookies to make the site work as expected and remember your preferences.');
    if (PRIVACY_URL) {
      intro.appendChild(document.createTextNode(' '));
      var policy = el('a', 'cc-link', 'Privacy Policy');
      policy.href = PRIVACY_URL;
      policy.target = '_blank';
      policy.rel = 'noopener';
      intro.appendChild(policy);
    }
    copy.appendChild(intro);
    var actions = el('div', 'cc-banner__actions');
    var manage = el('button', 'cc-btn cc-btn--secondary', 'Manage Preferences');
    manage.type = 'button';
    manage.setAttribute('data-action', 'manage');
    manage.addEventListener('click', openPreferences);
    var decline = el('button', 'cc-btn cc-btn--secondary', 'Decline Non-Essential Cookies');
    decline.type = 'button';
    decline.addEventListener('click', function () { saveConsent({}); closeBanner(); });
    var acceptAll = el('button', 'cc-btn', 'Accept All');
    acceptAll.type = 'button';
    acceptAll.addEventListener('click', function () {
      var all = {};
      CATEGORIES.forEach(function (c) { all[c.id] = true; });
      saveConsent(all);
      closeBanner();
    });
    actions.appendChild(manage);
    actions.appendChild(decline);
    actions.appendChild(acceptAll);
    dialog.appendChild(copy);
    dialog.appendChild(actions);
    banner.appendChild(dialog);
    document.body.appendChild(banner);
    document.addEventListener('keydown', onKeydown, true);
  }

  /* ------------------------------------------------------------------ public API */
  window.cookieConsent = {
    get: getConsent,
    allows: function (categoryId) {
      var data = getConsent();
      return !!(data && data[categoryId]);
    },
    open: openBanner
  };

  function init() {
    // Any "Cookie settings" link/button on the page can reopen the banner.
    document.addEventListener('click', function (e) {
      var trigger = e.target.closest ? e.target.closest('[data-cookie-settings]') : null;
      if (trigger) {
        e.preventDefault();
        openBanner();
      }
    });

    if (getConsent() === null) openBanner();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
