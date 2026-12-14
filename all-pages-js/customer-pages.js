/* The saved value for the on-site service may still be "Buffet with setup" (older records); customers always see "On-site Catering". */
function crmCustomerArrangementLabel(value) {
  var s = String(value == null ? "" : value).trim();
  var key = s.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  var labels = {
    "on site catering": "On Site Catering",
    "onsite catering": "On Site Catering",
    "food delivery": "Delivery",
    "delivery": "Delivery",
    "customer pickup": "Pickup",
    "pickup": "Pickup"
  };
  if (labels[key]) return labels[key];
  return /^buffet(\s+(with\s+)?set-?\s?up|\s+service)?$/i.test(s) ? "On-site Catering" : s;
}

function crmCustomerInquiryTitle(record) {
  record = record && typeof record === "object" ? record : {};
  var arrangement = String(record.arrangement || record.service_arrangement || "");
  if (/pick/i.test(arrangement)) return "Pickup Inquiry";
  if (/deliver/i.test(arrangement)) return "Delivery Inquiry";
  var eventName = String(record.event_name || record.event_title || record.eventName || "").trim();
  return eventName || "Catering Inquiry";
}

function crmDeduplicateServingText(value) {
  var text = String(value == null ? "" : value).trim();
  return text.replace(/\s*\(([^()]*)\)\s*$/, function (group, duplicate, offset, full) {
    var normalize = function (part) {
      return String(part).toLowerCase().replace(/pax/g, "").replace(/[–—−]/g, "-").replace(/[^a-z0-9-]/g, "");
    };
    var prefix = full.slice(0, offset).trim();
    var copy = normalize(duplicate);
    return copy && normalize(prefix).slice(-copy.length) === copy ? "" : group;
  }).trim();
}

/* ---------- Session guard: when any API answers "session expired" (401), go to the login page ---------- */
(function () {
  if (window.__crmSessionGuard || typeof window.fetch !== "function") return;
  window.__crmSessionGuard = true;
  var originalFetch = window.fetch;
  var redirecting = false;
  function goToLogin() {
    if (redirecting) return;
    redirecting = true;
    window.location.href = "login.php?timeout=1";
  }
  window.fetch = function () {
    return originalFetch.apply(this, arguments).then(function (response) {
      if (response && response.status === 401) {
        response.clone().json().then(function (data) {
          var msg = data && data.message ? String(data.message) : "";
          if (data && (data.code === "session_expired" || /log\s?in/i.test(msg))) goToLogin();
        }).catch(function () { /* not JSON: leave it to the page */ });
      }
      return response;
    });
  };
})();

/**
 * New Catering Inquiry 4-step wizard.
 * Loaded once by the app shell after pages.js; the form markup lives in
 * customer-inquiries.html and stays HTML-first.
 *
 * Opens from a [data-iw-open] trigger or the crm:add-inquiry event.
 * After validation, posts the form's FormData to
 * customer-inquiries-api.php?action=create.
 */
(function () {
  "use strict";
  if (window.__crmInquiryWizardLoaded) return;
  window.__crmInquiryWizardLoaded = true;

  var IW_API = "customer-inquiries-api.php"; // update this path when the backend endpoint is added
  var MENU_API = "menu-management.php";      // the menu Admin / Manager maintain (Menu Management)
  var MODAL_ID = "inquiryWizardModal";
  var TITLES = ["Service Arrangement", "Menu & Dishes", "Event Details", "Additional Info", "Review & Submit"];
  var TOTAL = TITLES.length;

  function inquiryStepTitle(step, arrangement) {
    return step === 3 && !/buffet/i.test(String(arrangement || "")) ? "Order Details" : TITLES[step - 1];
  }

  /* ---------- date and response helpers ---------- */
  function todayISO() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  /* Event date policy is loaded from booking-deadlines.php before the inquiry wizard opens. */
  var MIN_EVENT_LEAD_DAYS = null;
  /* The server supplies the submission cutoff used by the date hint and validation. */
  var SUBMIT_CUTOFF_HOUR = null;
  var bookingRulesPromise = null;
  function afterSubmitCutoff() { return SUBMIT_CUTOFF_HOUR !== null && new Date().getHours() >= SUBMIT_CUTOFF_HOUR; }
  function minEventLeadDays() { return (MIN_EVENT_LEAD_DAYS || 0) + (afterSubmitCutoff() ? 1 : 0); }
  function cutoffLabel() {
    if (SUBMIT_CUTOFF_HOUR === null) return "the submission cutoff";
    var hour = SUBMIT_CUTOFF_HOUR % 12 || 12;
    return hour + ":00 " + (SUBMIT_CUTOFF_HOUR >= 12 ? "PM" : "AM");
  }
  function loadBookingRules() {
    if (!bookingRulesPromise) {
      bookingRulesPromise = fetch(IW_API + "?action=booking_rules", {
        method: "GET", credentials: "same-origin", headers: { Accept: "application/json" }, cache: "no-store"
      }).then(readJson).then(function (res) {
        var rules = res.json && res.json.booking_rules;
        if (!res.ok || !res.json || !res.json.success || !rules
          || !Number.isFinite(Number(rules.minimum_lead_days)) || !Number.isFinite(Number(rules.submit_cutoff_hour))) {
          throw new Error((res.json && res.json.message) || "Unable to load booking date rules.");
        }
        MIN_EVENT_LEAD_DAYS = Number(rules.minimum_lead_days);
        SUBMIT_CUTOFF_HOUR = Number(rules.submit_cutoff_hour);
      }).catch(function (error) {
        bookingRulesPromise = null;
        throw error;
      });
    }
    return bookingRulesPromise;
  }
  function minEventISO() {
    var d = new Date();
    d.setDate(d.getDate() + minEventLeadDays());
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  /* Pickup / Delivery / Event time: 8:00 AM - 8:00 PM (keep equal to EVENT_TIME_MIN / EVENT_TIME_MAX in inquiry-common.php). */
  var EVENT_TIME_MIN = "08:00", EVENT_TIME_MAX = "20:00";
  function earliestDateMessage(arrangement) {
    var arrangementText = String(arrangement || "");
    var pickup = /pick/i.test(arrangementText);
    var delivery = /deliver/i.test(arrangementText);
    var dateLabel = pickup ? "pickup date" : delivery ? "delivery date" : "event date";
    var datePhrase = !pickup && !delivery ? "an event date" : "a " + dateLabel;
    return afterSubmitCutoff()
      ? "Inquiries sent at or after " + cutoffLabel() + " need " + datePhrase + " at least " + minEventLeadDays() + " days from today (earliest: " + longDate(minEventISO()) + ")."
      : "Please choose " + datePhrase + " at least " + MIN_EVENT_LEAD_DAYS + " days from today (earliest: " + longDate(minEventISO()) + ").";
  }
  function time12(hhmm) {
    var m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ""));
    if (!m) return "";
    var h = Number(m[1]);
    return (h % 12 || 12) + ":" + m[2] + " " + (h >= 12 ? "PM" : "AM");
  }
  function timeLabelFor(arrangement) {
    if (/pick/i.test(arrangement)) return "Pickup time";
    if (/deliver/i.test(arrangement)) return "Delivery time";
    return "Event time";
  }

  function longDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!m) return "\u2014";
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  }

  function readJson(response) {
    return response.text().then(function (text) {
      var json;
      try {
        json = text ? JSON.parse(text) : {};
      } catch (error) {
        var message = response.ok
          ? "The inquiry service returned an invalid response."
          : "Unable to reach the inquiry service (HTTP " + response.status + ").";
        throw new Error(message);
      }
      return { ok: response.ok, json: json };
    });
  }
  /* ---------- one wizard ---------- */
  function init(modal) {
    if (!modal || modal.getAttribute("data-iw-ready") === "1") return;

    // a stale copy from an earlier page visit: remove it so the ID stays unique
    Array.prototype.slice.call(document.querySelectorAll("#" + MODAL_ID)).forEach(function (old) {
      if (old === modal || old.parentNode !== document.body) return;
      var inst = window.bootstrap && window.bootstrap.Modal.getInstance(old);
      if (inst) inst.dispose();
      if (old.classList.contains("show")) {
        document.querySelectorAll(".modal-backdrop").forEach(function (b) { b.remove(); });
        document.body.classList.remove("modal-open");
        document.body.style.removeProperty("overflow");
        document.body.style.removeProperty("padding-right");
      }
      old.remove();
    });

    modal.setAttribute("data-iw-ready", "1");
    if (modal.parentNode !== document.body) document.body.appendChild(modal);

    var $ = function (id) { return modal.querySelector("#" + id); };
    var form = $("iwForm");
    var els = {
      title: $("iwTitle"),
      body: $("iwBody"),
      back: $("iwBack"),
      next: $("iwNext"),
      close: $("iwClose"),
      count: $("iwCount"),
      selectedItems: $("iwSelectedItems"),
      subtotal: $("iwSubtotal"),
      footerEstimate: $("iwFooterEstimate"),
      notes: $("iwNotes"),
      notesCount: $("iwNotesCount"),
      submitError: $("iwSubmitError"),
      discardModal: document.getElementById("discardInquiryChangesModal"),
      confirmKeep: document.getElementById("iwConfirmKeep"),
      confirmDiscard: document.getElementById("iwConfirmDiscard"),
      nodes: Array.prototype.slice.call(modal.querySelectorAll("[data-iw-node]")),
      panels: Array.prototype.slice.call(modal.querySelectorAll("[data-iw-step]"))
    };

    var state = { step: 1, dirty: false, busy: false, opening: false, bs: null };
    var revisionRequest = null;
    var revisionBaseline = "";
    var revisionUnavailableItems = [];
    var pickupLocation = "";
    var pickupLocationLoaded = false;
    var pickupLocationLoading = false;
    var pickupLocationPromise = null;
    var pickupLocationError = "";
    var currentArrangement = null;

    function bsModal() {
      if (!state.bs) {
        if (!window.bootstrap || !window.bootstrap.Modal) {
          console.error("Inquiry form: Bootstrap JS is not loaded.");
          return null;
        }
        state.bs = new window.bootstrap.Modal(modal, { backdrop: "static", keyboard: false });
      }
      return state.bs;
    }

    function loadPickupLocation() {
      if (pickupLocationLoaded) return Promise.resolve(true);
      if (pickupLocationLoading) return pickupLocationPromise || Promise.resolve(false);
      pickupLocationLoading = true;
      pickupLocationError = "";
      pickupLocationPromise = fetch(IW_API + "?action=pickup_location", {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        cache: "no-store"
      })
        .then(readJson)
        .then(function (res) {
          if (!res.ok || !res.json || !res.json.success) throw new Error((res.json && res.json.message) || "Unable to load the pickup location.");
          pickupLocation = String(res.json.pickup_location || "").trim();
          pickupLocationLoaded = true;
        })
        .catch(function (error) {
          pickupLocationError = "Unable to load the pickup location. Please try again before submitting a pickup inquiry.";
          console.error("Inquiry pickup location failed:", error);
        })
        .finally(function () {
          pickupLocationLoading = false;
          syncArrangementFields(false);
          pickupLocationPromise = null;
        });
      return pickupLocationPromise;
    }

    /* --- field + error helpers --- */
    function setError(inputId, errId, message) {
      // The arrangement selection is represented by its card group.
      var input = inputId
        ? (inputId === "iwArrangement" ? $("iwArrangementCards") : ($(inputId + "Toggle") || $(inputId)))
        : null;
      var err = $(errId);
      if (err) {
        err.textContent = message || "";
        err.hidden = !message;
      }
      if (input) {
        if (message) {
          input.setAttribute("aria-invalid", "true");
          if (err) input.setAttribute("aria-describedby", errId);
        } else {
          input.removeAttribute("aria-invalid");
          input.removeAttribute("aria-describedby");
        }
        if (input.classList.contains("custom-dropdown-toggle")) {
          input.classList.toggle("dd-invalid", Boolean(message));
          if (err) input.setAttribute("aria-describedby", errId);
        }
      }
    }

    // one order line -> "PORK ADOBO - 1/4 KG Portion (P230.00)" plus " x2" for more than one
    function lineLabel(line) {
      var q = line.quantity;
      if (line.tierName) return line.input.value + " - " + line.tierName + " (" + peso(line.unitPrice) + ")" + (q > 1 ? " x" + q : "");
      return line.input.value + " -  (" + peso(line.unitPrice) + ") x" + q;
    }

    // how many of a fixed-price dish the customer wants (its + / - stepper); 0 when unselected
    function dishQty(wrap) {
      var qv = wrap ? wrap.querySelector(".iw-quantity-control .iw-qty-val") : null;
      var n = qv ? parseInt(qv.value, 10) : 0;
      return n > 0 ? n : 0;
    }

    /* How many guests the chosen dishes can feed: each size says "20-25 PAX" -> its top number x quantity, and the
       sizes of one dish are added together. Every dish is served to all guests, so the SMALLEST dish is the limit.
       0 = unknown (no dish with a PAX size). */
    var MIN_CATERING_PAX = 8;   // minimum guests for catering
    var paxWarnedKey = "";
    function menuCapacity() {
      var totals = {};
      var lechonTotal = 0;
      selectedMenuLines().forEach(function (line) {
        var nums = String(line.pax || "").match(/\d+/g);
        if (!nums) return;
        var top = Math.max.apply(null, nums.map(Number)) * line.quantity;   // 2 x a 25 PAX tray feeds 50
        // Lechon is a centerpiece sold by the kilo, so it does not limit how many guests the other dishes serve
        if (line.item && line.item.category === "Lechon") { lechonTotal += top; return; }
        totals[line.input.id] = (totals[line.input.id] || 0) + top;
      });
      var values = Object.keys(totals).map(function (k) { return totals[k]; }).filter(function (n) { return n > 0; });
      if (values.length) return Math.min.apply(null, values);
      return lechonTotal;   // only lechon chosen: use its own capacity
    }

    function checkedDishes() {
      return selectedMenuLines().map(lineLabel);
    }

    function checkedPackage() { return ""; }

    /* --- menu (loaded from menu-management.php, grouped by category) --- */
    var MENU_ORDER = ["Lechon", "Bilao", "Party Trays"];
    var menuLoaded = false, menuLoading = false, loadedMenuArrangement = "", menuLoadSequence = 0;
    var activeMenuCategory = "All Menu";

    function el(tag, cls, text) {
      var n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined && text !== null) n.textContent = text;
      return n;
    }

    function peso(n) {
      return "\u20B1" + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function itemPrice(item) {
      var match = String(item && item.price || "").replace(/,/g, "").match(/\d+(?:\.\d+)?/);
      return match ? Number(match[0]) : 0;
    }

    function menuArrangementFilter() {
      return $("iwArrangement").value;
    }

    function renderMenuCategories(categories) {
      var nav = $("iwCategoryTabs");
      var menuCategories = Array.isArray(categories) ? categories.filter(Boolean) : [];
      var keys = ["All Menu"].concat(menuCategories);
      var existing = Array.prototype.map.call(nav.querySelectorAll("[data-iw-category]"), function (button) {
        return button.getAttribute("data-iw-category");
      });
      if (JSON.stringify(existing) !== JSON.stringify(keys)) {
        nav.textContent = "";
        keys.forEach(function (category) {
          var button = el("button", "iw-category-tab", category);
          button.type = "button";
          button.setAttribute("data-iw-category", category);
          button.setAttribute("aria-pressed", "false");
          nav.appendChild(button);
        });
      }
      if (menuCategories.indexOf(activeMenuCategory) === -1) activeMenuCategory = "All Menu";
      applyMenuCategory();
    }

    function menuSelectionSnapshot() {
      var selected = {};
      selectedMenuLines().forEach(function (line) {
        var id = String(line.item.id);
        if (!selected[id]) selected[id] = { tiers: {}, checked: false, quantity: 1, lines: [] };
        var tier = line.tierName && (line.item.tiers || []).filter(function (candidate) {
          return String(candidate.name) === String(line.tierName);
        })[0];
        selected[id].lines.push({
          id: id, name: line.item.name, tier: line.tierName || "", tier_id: tier ? (tier.id || tier.tier_id || null) : null,
          quantity: line.quantity, unit_price: line.unitPrice
        });
        if (line.tierName) selected[id].tiers[line.tierName] = line.quantity;
        else {
          selected[id].checked = true;
          selected[id].quantity = line.quantity;
        }
      });
      return selected;
    }

    function pesoDisplay(n) {
      return "\u20B1" + Number(n || 0).toLocaleString("en-PH", { maximumFractionDigits: 2 });
    }

    function menuMessage(text, retry) {
      var box = $("iwMenu");
      box.textContent = "";
      var p = el("p", "iw-menu-state", text);
      box.appendChild(p);
      if (retry) {
        var b = el("button", "iw-menu-retry", "Try again");
        b.type = "button";
        b.addEventListener("click", function () { loadMenu(true); });
        box.appendChild(b);
      }
    }

    // every size has its own quantity (0 = not ordered), so one dish can be ordered in several sizes
    function buildTierPicker(it) {
      var box = el("div", "iw-serving-config");
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", (it.category === "Lechon" ? "Kilogram sizes" : "Serving sizes") + " for " + it.name);
      var pickerLabel = it.category === "Lechon" ? "Choose kilogram size" : (it.category === "Chicken Wings" ? "Choose flavor" : "Choose serving capacity");
      box.appendChild(el("p", "iw-serving-label", pickerLabel));
      var options = el("div", "iw-tier-options");
      (it.tiers || []).forEach(function (t) {
        var opt = el("div", "iw-tier-opt");
        var main = el("span", "iw-tier-main");
        main.appendChild(el("b", "", t.name));
        if (t.pax && String(t.pax).toLowerCase() !== String(t.name).toLowerCase()) main.appendChild(el("span", "", t.pax));
        var stepper = buildStepper(it.name + ", " + t.name, 0);
        var qv = stepper.querySelector(".iw-qty-val");
        qv.setAttribute("data-tier-name", t.name);
        qv.setAttribute("data-tier-price", t.price);
        qv.setAttribute("data-tier-pax", t.pax || "");
        opt.appendChild(main);
        opt.appendChild(el("span", "iw-tier-price", pesoDisplay(t.price)));
        opt.appendChild(stepper);
        options.appendChild(opt);
      });
      box.appendChild(options);
      return box;
    }

    // the - [number] + control; quantities cannot fall below the supplied minimum
    function buildStepper(label, min) {
      var stepper = el("div", "iw-qty-stepper");
      var minus = el("button", "iw-qty-btn", "−");
      minus.type = "button"; minus.setAttribute("aria-label", "Decrease quantity for " + label);
      var qv = document.createElement("input");
      qv.type = "number"; qv.className = "iw-qty-val"; qv.min = String(min); qv.max = "20";
      qv.defaultValue = String(min); qv.value = String(min);
      qv.setAttribute("aria-label", "Quantity for " + label);
      minus.disabled = min === 0;
      var plus = el("button", "iw-qty-btn", "+");
      plus.type = "button"; plus.setAttribute("aria-label", "Increase quantity for " + label);
      function refreshQuantity() {
        var count = parseInt(qv.value, 10);
        if (!(count >= min)) count = min;
        if (count > 20) count = 20;
        qv.value = String(count);
        minus.disabled = count <= min;
        state.dirty = true;
        if (typeof updateCount === "function") updateCount();
      }
      function current() { var n = parseInt(qv.value, 10); return n >= min ? n : min; }
      minus.addEventListener("click", function () { qv.value = String(current() - 1); refreshQuantity(); });
      plus.addEventListener("click", function () { qv.value = String(current() + 1); refreshQuantity(); });
      qv.addEventListener("focus", function () { qv.select(); });   // typing replaces the number
      qv.addEventListener("input", refreshQuantity);
      qv.addEventListener("change", refreshQuantity);
      stepper.appendChild(minus); stepper.appendChild(qv); stepper.appendChild(plus);
      return stepper;
    }

    function buildQuantityControl(it) {
      var box = el("div", "iw-quantity-control");
      box.appendChild(el("span", "iw-quantity-label", "Quantity"));
      var stepper = buildStepper(it.name, 0);
      stepper.querySelector(".iw-qty-val").name = "qty_" + it.id;
      box.appendChild(stepper);
      return box;
    }

    function renderMenu(items, categories, selection) {
      var box = $("iwMenu");
      selection = selection || {};
      var isRevisionSelection = selection.__revision === true;
      var selectionById = isRevisionSelection ? selection.items : selection;
      if (isRevisionSelection) revisionUnavailableItems = [];
      renderMenuCategories(categories);
      box.textContent = "";
      function markUnavailable(id, savedLine) {
        var line = Object.assign({ id: String(id), name: "Saved menu item", tier: "", quantity: 1, unit_price: null }, savedLine || {});
        line.id = String(id);
        var duplicate = revisionUnavailableItems.some(function (existing) {
          return existing.id === line.id && existing.tier === line.tier && Number(existing.quantity) === Number(line.quantity);
        });
        if (!duplicate) revisionUnavailableItems.push(line);
      }
      if (!items.length) {
        if (isRevisionSelection || revisionRequest) {
          Object.keys(selectionById).forEach(function (id) {
            var saved = selectionById[id];
            (saved.lines || []).forEach(function (line) { markUnavailable(id, line); });
          });
        }
        menuMessage("The menu is empty right now. Please check back soon.");
        return;
      }
      var itemIds = {};
      items.forEach(function (item) { itemIds[String(item.id)] = true; });
      if (revisionRequest || isRevisionSelection) {
        Object.keys(selectionById).forEach(function (id) {
          if (!itemIds[id]) (selectionById[id].lines || []).forEach(function (line) { markUnavailable(id, line); });
        });
      }
      var categoryOrder = MENU_ORDER.slice();
      items.slice().sort(function (a, b) {
        var ai = categoryOrder.indexOf(a.category), bi = categoryOrder.indexOf(b.category);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      }).forEach(function (it) {
        var wrap = el("article", "iw-dish-wrap");
        wrap.setAttribute("data-category", it.category || "");
        wrap.__menuItem = it;

        var input = document.createElement("input");
        input.type = "checkbox"; input.className = "iw-dish-checkbox"; input.name = "dishes"; input.value = it.name;
        input.id = "iwDish" + it.id;
        input.setAttribute("data-id", it.id); input.setAttribute("data-category", it.category);

        input.hidden = true;   // picked through the card; the box only stores the choice

        // closed card (photo, name, price): click it to open or close the dish
        var head = el("button", "iw-dish-head");
        head.type = "button";
        head.setAttribute("data-iw-toggle", "");
        head.setAttribute("aria-expanded", "false");
        head.setAttribute("aria-controls", "iwDishBody" + it.id);

        var media = el("span", "iw-dish-media");
        var ph = el("i", "bi bi-image iw-dish-ph"); ph.setAttribute("aria-hidden", "true");
        media.appendChild(ph);
        if (it.photo) {
          media.style.setProperty("--iw-photo", 'url("' + String(it.photo).replace(/"/g, "%22") + '")');
          var img = el("img", "iw-dish-img");
          img.src = it.photo; img.alt = ""; img.loading = "lazy"; img.decoding = "async";
          media.appendChild(img);
        } else media.classList.add("is-missing");

        var details = el("span", "iw-dish-details");
        var titleLine = el("span", "iw-dish-title-line");
        titleLine.appendChild(el("span", "iw-dish-name", it.name));
        details.appendChild(titleLine);
        details.appendChild(el("span", "iw-dish-summary"));
        var chevron = el("i", "bi bi-chevron-down iw-dish-chevron"); chevron.setAttribute("aria-hidden", "true");
        head.appendChild(media); head.appendChild(details); head.appendChild(chevron);

        // opened part: sizes (or the fixed price) and quantity
        var body = el("div", "iw-dish-body");
        body.id = "iwDishBody" + it.id;
        body.hidden = true;
        // Any dish with portion tiers (Lechon, Viands, and Bilao too) shows its sizes.
        // Only a Bilao with NO tiers falls back to its single fixed price.
        if (it.tiers && it.tiers.length) {
          body.appendChild(buildTierPicker(it));
        } else {
          if (it.category === "Bilao") {
            body.appendChild(el("strong", "iw-dish-fixed-price", pesoDisplay(itemPrice(it))));
            if (it.specs) body.appendChild(el("p", "iw-dish-specs", it.specs));
          }
          var actions = el("div", "iw-dish-actions");
          actions.appendChild(buildQuantityControl(it));
          body.appendChild(actions);
        }
        wrap.appendChild(input);
        wrap.appendChild(head);
        wrap.appendChild(body);
        var saved = selectionById[String(it.id)];
        if (saved) {
          if (it.tiers && it.tiers.length) {
            var savedTiers = Object.assign({}, saved.tiers || {});
            if (saved.lines && saved.lines.length) {
              saved.lines.forEach(function (line) {
                var tier = null;
                if (line.tier_id !== null && line.tier_id !== undefined) {
                  tier = it.tiers.filter(function (candidate) { return String(candidate.id || candidate.tier_id) === String(line.tier_id); })[0] || null;
                }
                if (!tier && line.tier) {
                  tier = it.tiers.filter(function (candidate) { return String(candidate.name).toLowerCase() === String(line.tier).toLowerCase(); })[0] || null;
                }
                if (!tier && !line.tier && line.unit_price !== null) {
                  var priceMatches = it.tiers.filter(function (candidate) { return Number(candidate.price) === Number(line.unit_price); });
                  if (priceMatches.length === 1) tier = priceMatches[0];
                }
                if (tier) savedTiers[tier.name] = Number(line.quantity) || 1;
                else markUnavailable(it.id, line);
              });
            } else if (!Object.keys(savedTiers).length && saved.checked && saved.price !== null) {
              var priceMatches = it.tiers.filter(function (tier) { return Number(tier.price) === Number(saved.price); });
              if (priceMatches.length === 1) savedTiers[priceMatches[0].name] = saved.quantity || 1;
              else markUnavailable(it.id, { name: it.name, tier: "", quantity: saved.quantity || 1, unit_price: saved.price });
            }
            Array.prototype.slice.call(wrap.querySelectorAll(".iw-tier-opt .iw-qty-val")).forEach(function (qv) {
              qv.value = String(savedTiers[qv.getAttribute("data-tier-name")] || 0);
            });
            input.checked = Object.keys(savedTiers).some(function (name) { return savedTiers[name] > 0; });
          } else {
            if (saved.lines && saved.lines.length) {
              saved.lines.forEach(function (line) {
                if (line.tier) markUnavailable(it.id, line);
                else {
                  input.checked = true;
                  var quantity = wrap.querySelector(".iw-quantity-control .iw-qty-val");
                  if (quantity) quantity.value = String(line.quantity || 1);
                }
              });
            } else if (saved.checked) {
              input.checked = true;
              var quantity = wrap.querySelector(".iw-quantity-control .iw-qty-val");
              if (quantity) quantity.value = String(saved.quantity);
            }
          }
        }
        refreshDishCard(wrap);
        box.appendChild(wrap);
      });
      applyMenuCategory();
    }

    // only one dish is open at a time; openDish(null) closes all of them
    function openDish(wrap) {
      Array.prototype.slice.call(form.querySelectorAll(".iw-dish-wrap")).forEach(function (w) {
        var isOpen = w === wrap;
        w.classList.toggle("is-open", isOpen);
        w.querySelector(".iw-dish-head").setAttribute("aria-expanded", isOpen ? "true" : "false");
        w.querySelector(".iw-dish-body").hidden = !isOpen;
      });
    }

    // scroll so the opened card can be seen (its top first when it is taller than the list)
    function showDish(wrap) {
      var box = $("iwMenu");
      if (box.scrollHeight <= box.clientHeight) { wrap.scrollIntoView({ block: "nearest" }); return; }
      var list = box.getBoundingClientRect(), card = wrap.getBoundingClientRect();
      var above = card.top - list.top, below = card.bottom - list.bottom;
      if (above < 0) box.scrollTop += above;
      else if (below > 0) box.scrollTop += Math.min(above, below);
    }

    // closed-card text (starting price, or the chosen sizes and quantity)
    function refreshDishCard(wrap) {
      var item = wrap.__menuItem;
      var input = wrap.querySelector(".iw-dish-checkbox");
      var summary = wrap.querySelector(".iw-dish-summary");
      if (!item || !input || !summary) return;
      var hasTiers = Boolean(item.tiers && item.tiers.length);
      var chosen = [];
      Array.prototype.slice.call(wrap.querySelectorAll(".iw-tier-opt .iw-qty-val")).forEach(function (qv) {
        var n = parseInt(qv.value, 10) || 0;
        var minus = qv.parentNode.querySelector(".iw-qty-btn");
        if (minus) minus.disabled = n === 0;
        qv.closest(".iw-tier-opt").classList.toggle("is-picked", n > 0);
        if (n > 0) chosen.push(qv.getAttribute("data-tier-name") + " \u00D7 " + n);
      });
      if (hasTiers) input.checked = chosen.length > 0;   // the dish counts as selected while any size is above 0
      else {
        var quantity = dishQty(wrap);
        var quantityInput = wrap.querySelector(".iw-quantity-control .iw-qty-val");
        var quantityMinus = quantityInput && quantityInput.parentNode.querySelector(".iw-qty-btn");
        if (quantityMinus) quantityMinus.disabled = quantity === 0;
        input.checked = quantity > 0;
      }
      var picked = input.checked;
      var text = "";
      if (picked) {
        text = hasTiers ? chosen.join(", ") : "Selected \u00D7 " + dishQty(wrap);
      } else if (hasTiers) {
        var prices = item.tiers.map(function (t) { return Number(t.price) || 0; }).filter(function (p) { return p > 0; });
        if (prices.length) {
          var low = Math.min.apply(null, prices);
          text = (low < Math.max.apply(null, prices) ? "From " : "") + pesoDisplay(low);
        }
      } else if (itemPrice(item) > 0) {
        text = pesoDisplay(itemPrice(item));
      }
      summary.textContent = text;
    }

    function applyMenuCategory() {
      Array.prototype.slice.call(form.querySelectorAll(".iw-dish-wrap")).forEach(function (item) {
        item.hidden = activeMenuCategory !== "All Menu" && item.getAttribute("data-category") !== activeMenuCategory;
      });
      modal.querySelectorAll("[data-iw-category]").forEach(function (button) {
        var active = button.getAttribute("data-iw-category") === activeMenuCategory;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }

    function clearItemTier(input) {
      var wrap = input && input.closest(".iw-dish-wrap");
      if (wrap) wrap.querySelectorAll(".iw-tier-opt .iw-qty-val").forEach(function (qv) { qv.value = "0"; });
    }

    function loadMenu(force, requestedArrangement, requestedSelection) {
      var arrangement = requestedArrangement === undefined ? menuArrangementFilter() : requestedArrangement;
      if (!arrangement) return Promise.resolve(false);
      if (menuLoaded && !force && loadedMenuArrangement === arrangement) return Promise.resolve(true);
      var requestId = ++menuLoadSequence;
      var selection = requestedSelection || (menuLoaded ? menuSelectionSnapshot() : {});
      menuLoaded = false;
      menuLoading = true;
      menuMessage("Loading menu...");
      var params = new URLSearchParams({ action: "list", audience: "customer" });
      params.set("arrangement", arrangement);
      return fetch(MENU_API + "?" + params.toString(), { credentials: "same-origin", headers: { Accept: "application/json" }, cache: "no-store" })
        .then(readJson)
        .then(function (res) {
          if (!res.ok || !res.json || !res.json.success) throw new Error((res.json && res.json.message) || "Unable to load the menu.");
          if (requestId !== menuLoadSequence) return false;
          renderMenu(Array.isArray(res.json.items) ? res.json.items : [], res.json.categories, selection);
          menuLoaded = true;
          loadedMenuArrangement = arrangement;
          updateCount();
          return true;
        })
        .catch(function (error) {
          if (requestId !== menuLoadSequence) return false;
          menuLoaded = false;
          console.error("Menu load failed:", error);
          menuMessage("We could not load the menu right now.", true);
          return false;
        })
        .then(function (loaded) {
          if (requestId !== menuLoadSequence) return false;
          menuLoading = false;
          return Boolean(loaded && menuLoaded && loadedMenuArrangement === arrangement);
        });
    }

    // what the customer ordered: one line for each chosen size, or one line for a dish without sizes
    function selectedMenuLines() {
      var lines = [];
      Array.prototype.slice.call(form.querySelectorAll(".iw-dish-wrap")).forEach(function (wrap) {
        var input = wrap.querySelector(".iw-dish-checkbox");
        var item = wrap.__menuItem;
        if (!input || !item) return;
        function add(tierName, pax, unitPrice, quantity, sizeIndex) {
          var serving = tierName || String(item.specs || item.category || "").trim();
          if (pax && pax.toLowerCase() !== serving.toLowerCase()) serving += " (" + pax + ")";
          lines.push({
            input: input, item: item, tierName: tierName, pax: pax, sizeIndex: sizeIndex,
            quantity: quantity, unitPrice: unitPrice, subtotal: unitPrice * quantity, serving: serving
          });
        }
        var sizes = Array.prototype.slice.call(wrap.querySelectorAll(".iw-tier-opt .iw-qty-val"));
        if (sizes.length) {
          sizes.forEach(function (qv, index) {
            var n = parseInt(qv.value, 10) || 0;
            if (n < 1) return;
            add(String(qv.getAttribute("data-tier-name") || "").trim(), String(qv.getAttribute("data-tier-pax") || "").trim(),
              Number(qv.getAttribute("data-tier-price") || 0), n, index);
          });
        } else if (input.checked) {
          add("", "", itemPrice(item), dishQty(wrap), -1);
        }
      });
      return lines;
    }

    function updateCount() {
      Array.prototype.slice.call(form.querySelectorAll(".iw-dish-wrap")).forEach(refreshDishCard);
      var lines = selectedMenuLines();
      var subtotal = 0;
      if (els.count) {
        var selectedCount = lines.length + revisionUnavailableItems.length;
        els.count.textContent = String(selectedCount);
        els.count.setAttribute("aria-label", selectedCount + " selected items");
      }
      if (els.selectedItems) els.selectedItems.textContent = "";
      lines.forEach(function (line) {
        var input = line.input;
        var item = line.item;
        var quantity = line.quantity;
        var unitPrice = line.unitPrice;
        subtotal += line.subtotal;

        var row = el("li", "iw-selected-row");
        var media = el("span", "iw-selected-media");
        if (item.photo) {
          media.style.setProperty("--iw-photo", 'url("' + String(item.photo).replace(/"/g, "%22") + '")');
          var image = el("img", "iw-selected-image");
          image.src = item.photo; image.alt = ""; image.loading = "lazy"; image.decoding = "async";
          media.appendChild(image);
        } else media.appendChild(el("i", "bi bi-image", ""));
        var copy = el("span", "iw-selected-copy");
        copy.appendChild(el("strong", "iw-selected-name", item.name));
        var choice = line.tierName || item.category;
        copy.appendChild(el("span", "iw-selected-detail", choice + " • " + pesoDisplay(unitPrice)));
        var quantityBadge = el("span", "iw-selected-quantity", "× " + quantity);
        var remove = el("button", "iw-remove-selected", "");
        remove.type = "button"; remove.setAttribute("aria-label", "Remove " + item.name + (line.tierName ? " " + line.tierName : ""));
        remove.setAttribute("data-iw-remove", input.id);
        remove.setAttribute("data-iw-size", String(line.sizeIndex));
        remove.appendChild(el("i", "bi bi-trash", ""));
        row.appendChild(media); row.appendChild(copy); row.appendChild(quantityBadge); row.appendChild(remove);
        if (els.selectedItems) els.selectedItems.appendChild(row);
      });
      revisionUnavailableItems.forEach(function (line, index) {
        var row = el("li", "iw-selected-row is-unavailable");
        var media = el("span", "iw-selected-media");
        media.appendChild(el("i", "bi bi-image", ""));
        var copy = el("span", "iw-selected-copy");
        copy.appendChild(el("strong", "iw-selected-name", line.name || "Saved menu item"));
        var detail = [line.tier, "Unavailable", line.unit_price !== null && line.unit_price !== undefined ? "Original " + pesoDisplay(line.unit_price) : ""]
          .filter(Boolean).join(" · ");
        copy.appendChild(el("span", "iw-selected-detail", detail));
        var quantity = el("span", "iw-selected-quantity", "× " + (Number(line.quantity) || 1));
        var remove = el("button", "iw-remove-selected", "");
        remove.type = "button";
        remove.setAttribute("aria-label", "Remove unavailable item " + (line.name || "saved menu item"));
        remove.setAttribute("data-iw-unavailable-remove", String(index));
        remove.appendChild(el("i", "bi bi-trash", ""));
        row.appendChild(media); row.appendChild(copy); row.appendChild(quantity); row.appendChild(remove);
        if (els.selectedItems) els.selectedItems.appendChild(row);
      });
      if (els.subtotal) els.subtotal.textContent = pesoDisplay(subtotal);
      if (lines.length > 0) setError(null, "iwErrDishes", "");
    }

    function updateNotesCount() {
      els.notesCount.textContent = els.notes.value.length + "/300 characters";
    }

    /* --- validation (returns true when the step is OK) --- */
    function validate(step) {
      var firstBad = null;
      function bad(el) { if (!firstBad) firstBad = el; }
      function requiredText(id, errId, label, max) {
        var control = $(id);
        var value = control.value.trim();
        if (!value) {
          setError(id, errId, "Enter " + label + ".");
          bad(control);
        } else if (value.length > max) {
          setError(id, errId, label + " must be " + max + " characters or fewer.");
          bad(control);
        } else {
          setError(id, errId, "");
        }
      }

      if (step === 1) {
        if (!$("iwArrangement").value) {
          setError("iwArrangement", "iwErrArrangement", "Choose a service arrangement.");
          bad(arrangementCards[0]);
        } else {
          setError("iwArrangement", "iwErrArrangement", "");
        }
      }

      if (step === 2) {
        var menuReady = menuLoaded && !menuLoading && loadedMenuArrangement === menuArrangementFilter();
        if (!menuReady || revisionUnavailableItems.length > 0 || checkedDishes().length === 0) {
          var dishMessage = !menuReady ? "The menu is not available yet. Please try again."
            : revisionUnavailableItems.length > 0 ? "Remove unavailable saved items and choose replacements before continuing."
              : "Select at least one menu item to continue.";
          setError(null, "iwErrDishes", dishMessage);
          bad(form.querySelector(".iw-dish-wrap:not([hidden]) .iw-dish-head") || $("iwMenu"));
        } else {
          setError(null, "iwErrDishes", "");
        }

      }

      if (step === 3) {
        var name = $("iwEventName");
        var date = $("iwEventDate");
        var arr = $("iwArrangement");
        var pickup = isPickup();
        var delivery = isDelivery();
        var onsite = isOnsiteCatering();

        if (onsite && !name.value.trim()) { setError("iwEventName", "iwErrEventName", "Enter a name for your event."); bad(name); }
        else setError("iwEventName", "iwErrEventName", "");

        var dateLabel = pickup ? "pickup" : delivery ? "delivery" : "event";
        if (!date.value) { setError("iwEventDate", "iwErrEventDate", "Choose the " + dateLabel + " date."); bad(date); }
        else if (date.value < minEventISO()) { setError("iwEventDate", "iwErrEventDate", earliestDateMessage(arr.value)); bad(date); }
        else setError("iwEventDate", "iwErrEventDate", "");

        if (delivery) {
          [
            ["iwDeliveryAddress", "iwErrDeliveryAddress", "the delivery address", 255],
            ["iwDeliveryBarangay", "iwErrDeliveryBarangay", "the barangay", 100],
            ["iwDeliveryCity", "iwErrDeliveryCity", "the city / municipality", 100],
            ["iwDeliveryProvince", "iwErrDeliveryProvince", "the province", 100]
          ].forEach(function (field) {
            requiredText(field[0], field[1], field[2], field[3]);
          });
          var deliveryTime = $("iwDeliveryTime");
          if (!deliveryTime.value) { setError("iwDeliveryTime", "iwErrDeliveryTime", "Choose your preferred delivery time."); bad(deliveryTime); }
          else if (deliveryTime.value < EVENT_TIME_MIN || deliveryTime.value > EVENT_TIME_MAX) {
            setError("iwDeliveryTime", "iwErrDeliveryTime", "Delivery time must be between 8:00 AM and 8:00 PM."); bad(deliveryTime);
          } else setError("iwDeliveryTime", "iwErrDeliveryTime", "");
        } else if (arr.value) {
          var timeEl = pickup ? $("iwPickupTime") : $("iwEventTime");
          var timeId = pickup ? "iwPickupTime" : "iwEventTime";
          var timeErrorId = pickup ? "iwErrPickupTime" : "iwErrEventTime";
          var timeText = timeLabelFor(arr.value).toLowerCase();
          if (!timeEl.value) { setError(timeId, timeErrorId, "Choose the " + timeText + "."); bad(timeEl); }
          else if (timeEl.value < EVENT_TIME_MIN || timeEl.value > EVENT_TIME_MAX) { setError(timeId, timeErrorId, "The " + timeText + " must be between 8:00 AM and 8:00 PM."); bad(timeEl); }
          else setError(timeId, timeErrorId, "");

          if (pickup) {
            if (pickupLocationError) {
              setError("iwPickupLocation", "iwErrPickupLocation", pickupLocationError);
              bad($("iwPickupLocation"));
            } else if (!pickupLocationLoaded) {
              setError("iwPickupLocation", "iwErrPickupLocation", "Pickup location is still loading. Please try again.");
              bad($("iwPickupLocation"));
            } else if (!pickupLocation) {
              setError("iwPickupLocation", "iwErrPickupLocation", "Pickup location is not configured. Please contact the catering team before submitting.");
              bad($("iwPickupLocation"));
            } else setError("iwPickupLocation", "iwErrPickupLocation", "");
          } else {
            requiredText("iwVenue", "iwErrVenue", "the event venue / address", 255);
            [
              ["iwOnsiteBarangay", "iwErrOnsiteBarangay", "the barangay", 100],
              ["iwOnsiteCity", "iwErrOnsiteCity", "the city / municipality", 100],
              ["iwOnsiteProvince", "iwErrOnsiteProvince", "the province", 100]
            ].forEach(function (field) {
              requiredText(field[0], field[1], field[2], field[3]);
            });
          }
        } else {
          setError("iwEventTime", "iwErrEventTime", "");
          setError("iwPickupTime", "iwErrPickupTime", "");
          setError("iwDeliveryTime", "iwErrDeliveryTime", "");
          setError("iwVenue", "iwErrVenue", "");
          setError("iwPickupLocation", "iwErrPickupLocation", "");
          setError("iwPax", "iwErrPax", "");
          [
            ["iwDeliveryAddress", "iwErrDeliveryAddress"],
            ["iwDeliveryBarangay", "iwErrDeliveryBarangay"],
            ["iwDeliveryCity", "iwErrDeliveryCity"],
            ["iwDeliveryProvince", "iwErrDeliveryProvince"],
            ["iwOnsiteBarangay", "iwErrOnsiteBarangay"],
            ["iwOnsiteCity", "iwErrOnsiteCity"],
            ["iwOnsiteProvince", "iwErrOnsiteProvince"]
          ].forEach(function (field) {
            setError(field[0], field[1], "");
          });
        }

        if (onsite) {
          var paxEl = $("iwPax");
          var paxRaw = paxEl.value.trim();
          var paxNum = parseInt(paxRaw, 10);
          if (!/^\d+$/.test(paxRaw) || paxNum > 5000) {
            setError("iwPax", "iwErrPax", "Enter how many guests (pax) the buffet is for.");
            bad(paxEl);
          } else if (paxNum < MIN_CATERING_PAX) {
            setError("iwPax", "iwErrPax", "Our minimum for catering is " + MIN_CATERING_PAX + " pax. Please enter " + MIN_CATERING_PAX + " or more guests.");
            bad(paxEl);
          } else {
            setError("iwPax", "iwErrPax", "");
            var cap = menuCapacity();
            var key = paxNum + "/" + cap;
            if (cap && paxNum > cap && paxWarnedKey !== key) {
              paxWarnedKey = key;   // warn once; pressing Continue again sends it as is
              setError("iwPax", "iwErrPax", "Your selected food is good for up to " + cap + " PAX, but you entered " + paxNum + " guests. Go back to choose a bigger size or add more dishes, or press Continue again to send it as is. Our team will adjust it in your quotation.");
              bad(paxEl);
            }
          }
        }
      }

      if (firstBad) {
        firstBad.focus();
        return false;
      }
      return true;
    }

    /* --- Service-arrangement fields: all values stay inactive until an arrangement is selected. --- */
    function isPickup() {
      return /pick/i.test($("iwArrangement").value);
    }
    function isDelivery() {
      return /deliver/i.test($("iwArrangement").value);
    }
    function isOnsiteCatering() {
      return /buffet/i.test($("iwArrangement").value);
    }

    var paxField = null;
    (function buildOnsiteCateringFields() {
      var venue = $("iwVenue");
      var venueErr = $("iwErrVenue");
      var venueField = venue.closest(".iw-field") || venue.parentElement;
      var venueLabel = venueField.querySelector("label");
      var onsiteGrid = $("iwOnsiteGrid");

      function makeField(id, errId, labelText, control) {
        var wrap = document.createElement("div");
        wrap.className = venueField.className;
        wrap.hidden = true;
        var label = document.createElement("label");
        if (venueLabel) label.className = venueLabel.className;
        label.htmlFor = id;
        label.textContent = labelText;
        control.id = id;
        control.className = venue.className;
        var err = document.createElement(venueErr ? venueErr.tagName.toLowerCase() : "div");
        if (venueErr) err.className = venueErr.className;
        err.id = errId;
        err.hidden = true;
        wrap.appendChild(label);
        wrap.appendChild(control);
        wrap.appendChild(err);
        return wrap;
      }

      var pax = document.createElement("input");
      pax.type = "number";
      pax.name = "pax";
      pax.min = String(MIN_CATERING_PAX);
      pax.max = "5000";
      pax.step = "1";
      pax.inputMode = "numeric";
      pax.placeholder = "e.g. 50";

      paxField = makeField("iwPax", "iwErrPax", "Number of guests (pax)", pax);
      paxField.classList.remove("iw-service-full-field");
      var paxLabel = paxField.querySelector("label");
      paxLabel.textContent = "Number of guests (pax) ";
      var required = document.createElement("span");
      required.className = "iw-required";
      required.setAttribute("aria-hidden", "true");
      required.textContent = "*";
      paxLabel.appendChild(required);

      // helper text under the input, above the error message
      var paxHint = document.createElement("p");
      paxHint.id = "iwPaxHint";
      paxHint.className = "iw-callout-text";
      paxHint.textContent = "Minimum of " + MIN_CATERING_PAX + " pax for catering.";
      paxField.insertBefore(paxHint, paxField.querySelector("#iwErrPax"));
      pax.setAttribute("aria-describedby", "iwPaxHint");

      onsiteGrid.insertBefore(paxField, $("iwSetupNotesField"));
    })();

    /* A date the customer may submit is still checked against minEventISO in Step 2 validation. */
    /* The earliest selectable date (greys out earlier days in the calendar) and its hint. */
    function refreshEventDateLimits() {
      var d = $("iwEventDate");
      d.min = minEventISO();
      d.title = "Events can be booked at least " + minEventLeadDays() + " days ahead (earliest: " + longDate(minEventISO()) + ")"
        + (afterSubmitCutoff() ? ". Inquiries sent at or after " + cutoffLabel() + " start one day later." : ". After " + cutoffLabel() + " the earliest date moves one day later.");
      // visible guide under the date field: what the grey days mean and the earliest date you can pick
      var note = $("iwDateRule");
      if (!note) {
        note = document.createElement("p");
        note.id = "iwDateRule";
        note.className = "iw-callout-text";
        var errEl = $("iwErrEventDate");
        if (errEl && errEl.parentNode) errEl.parentNode.insertBefore(note, errEl);
        else d.insertAdjacentElement("afterend", note);
      }
      note.textContent = "Earliest available date: " + longDate(minEventISO()) + ". We need at least " + MIN_EVENT_LEAD_DAYS
        + " days to prepare your quotation, so earlier dates are greyed out in the calendar."
        + (afterSubmitCutoff() ? " It is after " + cutoffLabel() + ", so the earliest date moved one day later." : " After " + cutoffLabel() + " the earliest date moves one day later.");
    }
    function syncTimeLabel() {
      $("iwEventTime").title = "Event time (between 8:00 AM and 8:00 PM)";
      $("iwEventTime").setAttribute("data-time-label", "Event time");
      $("iwPickupTime").title = "Pickup time (between 8:00 AM and 8:00 PM)";
      $("iwPickupTime").setAttribute("data-time-label", "Pickup time");
      $("iwDeliveryTime").title = "Preferred delivery time (between 8:00 AM and 8:00 PM)";
      $("iwDeliveryTime").setAttribute("data-time-label", "Preferred delivery time");
    }

    function syncArrangementFields(clearPreviousValues) {
      var arrangement = $("iwArrangement").value;
      var selected = Boolean(arrangement);
      var pickup = isPickup();
      var delivery = isDelivery();
      var onsite = isOnsiteCatering();
      var venue = $("iwVenue");
      var venueField = $("iwVenueField");
      var eventTime = $("iwEventTime");
      var pickupTime = $("iwPickupTime");
      var notice = $("iwPickupLocationNotice");
      var changed = currentArrangement !== null && arrangement !== currentArrangement;

      if ((clearPreviousValues && changed) || (!selected && currentArrangement !== "")) {
        $("iwEventName").value = "";
        venue.value = "";
        eventTime.value = "";
        pickupTime.value = "";
        $("iwPax").value = "";
        setError("iwVenue", "iwErrVenue", "");
        setError("iwEventName", "iwErrEventName", "");
        setError("iwEventTime", "iwErrEventTime", "");
        setError("iwPickupTime", "iwErrPickupTime", "");
        setError("iwPickupLocation", "iwErrPickupLocation", "");
        [
          "iwPickupNotes", "iwDeliveryAddress", "iwDeliveryBarangay", "iwDeliveryCity", "iwDeliveryProvince",
          "iwDeliveryLandmark", "iwDeliveryInstructions", "iwDeliveryTime", "iwOnsiteBarangay",
          "iwOnsiteCity", "iwOnsiteProvince", "iwOnsiteLandmark", "iwSetupNotes"
        ].forEach(function (id) {
          $(id).value = "";
          setError(id, "iwErr" + id.slice(2), "");
        });
        setError("iwPax", "iwErrPax", "");
      }
      currentArrangement = arrangement;

      var eventName = $("iwEventName");
      $("iwEventNameField").hidden = !onsite;
      eventName.disabled = !onsite;
      eventName.required = onsite;
      $("iwEventDateLabel").textContent = pickup ? "Pickup date" : delivery ? "Delivery date" : "Event date";
      $("iwRvEventField").hidden = !onsite;
      $("iwRvDateLabel").textContent = pickup ? "Pickup Date" : delivery ? "Delivery Date" : "Event Date";
      var reviewHeading = modal.querySelector(".iw-review-event .iw-review-title");
      if (reviewHeading) reviewHeading.textContent = onsite ? "Event Information" : "Order Information";
      $("iwArrangementFields").hidden = !selected;
      $("iwPickupSection").hidden = !pickup;
      $("iwDeliverySection").hidden = !delivery;
      $("iwOnsiteSection").hidden = !onsite;
      venueField.hidden = !onsite;
      venue.disabled = !onsite;
      venue.required = onsite;
      pickupTime.disabled = !pickup;
      pickupTime.required = pickup;
      $("iwPickupNotes").disabled = !pickup;
      ["iwDeliveryAddress", "iwDeliveryBarangay", "iwDeliveryCity", "iwDeliveryProvince", "iwDeliveryLandmark", "iwDeliveryInstructions"].forEach(function (id) {
        var control = $(id);
        control.disabled = !delivery;
        control.required = delivery && ["iwDeliveryAddress", "iwDeliveryBarangay", "iwDeliveryCity", "iwDeliveryProvince"].indexOf(id) !== -1;
      });
      $("iwDeliveryTime").disabled = !delivery;
      $("iwDeliveryTime").required = delivery;
      ["iwOnsiteBarangay", "iwOnsiteCity", "iwOnsiteProvince", "iwOnsiteLandmark", "iwSetupNotes"].forEach(function (id) {
        var control = $(id);
        control.disabled = !onsite;
        control.required = onsite && ["iwOnsiteBarangay", "iwOnsiteCity", "iwOnsiteProvince"].indexOf(id) !== -1;
      });
      eventTime.disabled = !onsite;
      eventTime.required = onsite;
      $("iwEventTimeField").hidden = !onsite;
      $("iwPax").disabled = !onsite;
      $("iwPax").required = onsite;
      paxField.hidden = !onsite;

      $("iwPickupLocation").value = pickupLocationLoaded && pickupLocation ? pickupLocation : "";
      $("iwPickupLocation").placeholder = pickupLocationLoading ? "Loading the business pickup location..." : (pickupLocationError ? "Unable to load the pickup location" : "Pickup location is not configured");
      notice.hidden = pickupLocationLoaded && Boolean(pickupLocation);
      notice.textContent = pickupLocationError
        ? "Unable to load the pickup location. Please try again before submitting a pickup inquiry."
        : pickupLocationLoaded
          ? "Pickup location is not configured. Please contact the catering team before submitting."
          : "Loading the business pickup location...";
      if (pickupLocationLoaded && pickupLocation) {
        setError("iwPickupLocation", "iwErrPickupLocation", "");
        $("iwPickupLocation").setAttribute("aria-describedby", "iwPickupLocationHelp");
      }
      renderStepper();
      syncTimeLabel();
    }

    /* --- review step --- */
    function collect() {
      var arrangementDetails = isDelivery() ? {
        barangay: $("iwDeliveryBarangay").value.trim(),
        city: $("iwDeliveryCity").value.trim(),
        province: $("iwDeliveryProvince").value.trim(),
        landmark: $("iwDeliveryLandmark").value.trim(),
        instructions: $("iwDeliveryInstructions").value.trim()
      } : isPickup() ? {
        pickup_notes: $("iwPickupNotes").value.trim()
      } : isOnsiteCatering() ? {
        barangay: $("iwOnsiteBarangay").value.trim(),
        city: $("iwOnsiteCity").value.trim(),
        province: $("iwOnsiteProvince").value.trim(),
        landmark: $("iwOnsiteLandmark").value.trim(),
        setup_notes: $("iwSetupNotes").value.trim()
      } : null;
      return {
        package: revisionRequest ? String(revisionRequest.record.package || "") : checkedPackage(),
        dishes: checkedDishes(),
        event_name: isOnsiteCatering() ? $("iwEventName").value.trim() : "",
        event_date: $("iwEventDate").value,
        event_time: isDelivery() ? $("iwDeliveryTime").value : isPickup() ? $("iwPickupTime").value : ($("iwEventTime").disabled ? "" : $("iwEventTime").value),
        venue: isDelivery() ? $("iwDeliveryAddress").value.trim() : isPickup() ? pickupLocation : ($("iwVenue").disabled ? "" : $("iwVenue").value.trim()),
        arrangement: $("iwArrangement").value,
        arrangement_details: arrangementDetails,
        delivery_details: isDelivery() ? arrangementDetails : null,
        pax: isOnsiteCatering() ? $("iwPax").value.trim() : "",
        notes: els.notes.value.trim()
      };
    }

    function fillReview() {
      var d = collect();
      $("iwRvEvent").textContent = d.event_name || "\u2014";
      $("iwRvDate").textContent = longDate(d.event_date) || "\u2014";
      $("iwRvService").textContent = isDelivery() ? "Food Delivery" : isPickup() ? "Customer Pickup" : "On-site Catering";

      var arrangementTitle = $("iwRvArrangementTitle");
      var arrangementList = $("iwRvArrangementDetails");
      var details = d.arrangement_details || {};
      var readOnlyAddress = crmFormatReadOnlyAddress({ event_location: d.venue, arrangement_details: details }, d.arrangement);
      var arrangementRows = [];
      if (isPickup()) {
        arrangementTitle.textContent = "Pickup Information";
        arrangementRows = [
          ["Pickup Location", readOnlyAddress.full || "\u2014"],
          ["Pickup Time", d.event_time ? time12(d.event_time) : "\u2014"]
        ];
        readOnlyAddress.extras.forEach(function (row) { arrangementRows.push(row); });
      } else if (isDelivery()) {
        arrangementTitle.textContent = "Delivery Information";
        arrangementRows = [
          ["Delivery Address", readOnlyAddress.full || "\u2014"]
        ];
        arrangementRows.push(["Delivery Time", d.event_time ? time12(d.event_time) : "\u2014"]);
        readOnlyAddress.extras.forEach(function (row) { arrangementRows.push(row); });
      } else {
        arrangementTitle.textContent = "Venue Information";
        arrangementRows = [
          ["Event Venue / Address", readOnlyAddress.full || "\u2014"]
        ];
        var landmark = readOnlyAddress.extras.find(function (row) { return row[0] === "Nearest Landmark"; });
        var setupNotes = readOnlyAddress.extras.find(function (row) { return row[0] === "Setup Notes"; });
        if (landmark) arrangementRows.push(landmark);
        arrangementRows.push(["Event Time", d.event_time ? time12(d.event_time) : "\u2014"]);
        arrangementRows.push(["Number of Guests (pax)", d.pax || "\u2014"]);
        if (setupNotes) arrangementRows.push(setupNotes);
      }
      arrangementList.className = "iw-review-event-grid";
      arrangementList.textContent = "";
      arrangementRows.forEach(function (row) {
        var field = el("div", "iw-review-detail");
        if (isPickup() && row[0] === "Pickup Location") field.classList.add("iw-review-pickup-location");
        else if (/address|location|instructions|notes|landmark/i.test(row[0])) field.classList.add("iw-review-detail-wide");
        field.appendChild(el("dt", "", row[0]));
        field.appendChild(el("dd", "", row[1]));
        arrangementList.appendChild(field);
      });

      var lines = selectedMenuLines();
      var menuRows = $("iwRvMenuRows");
      var menuSubtotal = lines.reduce(function (sum, line) { return sum + line.subtotal; }, 0);
      menuRows.textContent = "";
      if (!lines.length) {
        var emptyRow = el("tr");
        var emptyCell = el("td", "iw-review-empty", "No menu items selected.");
        emptyCell.colSpan = 4;
        emptyRow.appendChild(emptyCell);
        menuRows.appendChild(emptyRow);
      } else {
        lines.forEach(function (line) {
          var row = el("tr");
          row.appendChild(el("th", "iw-review-item", line.item.name || line.input.value));
          row.lastChild.scope = "row";
          var servingCell = el("td", "iw-review-serving");
          var servingName = line.tierName || String(line.serving || "").trim();
          var servingPax = line.pax;
          if (servingPax && servingPax.toLowerCase() === servingName.toLowerCase()) servingPax = "";
          servingCell.appendChild(el("span", "iw-review-serving-main", line.quantity + " \u00D7 " + (servingName || line.item.category || "Serving")));
          if (servingPax) servingCell.appendChild(el("span", "iw-review-serving-pax", servingPax));
          row.appendChild(servingCell);
          row.appendChild(el("td", "iw-review-money", pesoDisplay(line.unitPrice)));
          row.appendChild(el("td", "iw-review-money", pesoDisplay(line.subtotal)));
          menuRows.appendChild(row);
        });
      }
      $("iwRvMenuSubtotal").textContent = pesoDisplay(menuSubtotal);
      $("iwRvEstimatedTotal").textContent = pesoDisplay(menuSubtotal);
      var serviceFee = isDelivery() ? 450 : 0;
      if (isOnsiteCatering()) {
        var guests = parseInt(d.pax, 10) || 0;
        [[25, 1000], [50, 1500], [75, 2000], [100, 2500], [150, 3500], [200, 4500]].some(function (bracket) {
          if (guests > 0 && guests <= bracket[0]) { serviceFee = bracket[1]; return true; }
          return false;
        });
      }
      $("iwRvServiceFee").textContent = pesoDisplay(serviceFee);
      $("iwRvServiceFeeRow").hidden = !revisionRequest;
      $("iwRvServiceFeeRow").classList.toggle("d-none", !revisionRequest);
      $("iwRvCurrentQuotationRow").hidden = !revisionRequest;
      $("iwRvCurrentQuotationRow").classList.toggle("d-none", !revisionRequest);
      $("iwRvRevisedEstimateRow").hidden = !revisionRequest;
      $("iwRvRevisedEstimateRow").classList.toggle("d-none", !revisionRequest);
      $("iwRvEstimatedTotal").parentElement.hidden = Boolean(revisionRequest);
      $("iwRvEstimatedTotal").parentElement.classList.toggle("d-none", Boolean(revisionRequest));
      if (revisionRequest) {
        $("iwRvCurrentQuotation").textContent = pesoDisplay(revisionRequest.quotation.total);
        $("iwRvRevisedEstimate").textContent = pesoDisplay(menuSubtotal + serviceFee);
      }
      var pricingNote = $("iwRvEstimatedTotal").closest(".iw-pricing-summary").querySelector("p");
      if (pricingNote) pricingNote.textContent = revisionRequest
        ? "The revised amount is an estimate using current menu prices and applicable default service charges. The official quotation remains unchanged until our team reviews your request."
        : "Final pricing, including any applicable service fees, will be confirmed in your quotation.";
      $("iwRvNotes").textContent = d.notes || "No dietary requests provided.";
    }

    /* --- service arrangement selection --- */
    var arrangementCards = Array.prototype.slice.call(modal.querySelectorAll("[data-iw-arrangement]"));

    function setArrangement(value, announce) {
      var input = $("iwArrangement");
      var selected = arrangementCards.filter(function (card) {
        return card.getAttribute("data-iw-arrangement") === value;
      })[0];
      var nextValue = selected ? value : "";
      var changed = input.value !== nextValue;
      input.value = nextValue;
      arrangementCards.forEach(function (card) {
        var active = card === selected;
        card.setAttribute("aria-pressed", active ? "true" : "false");
        card.classList.toggle("is-selected", active);
      });
      updateContinueState();
      if (announce && changed) input.dispatchEvent(new Event("change", { bubbles: true }));
    }

    arrangementCards.forEach(function (card) {
      card.addEventListener("click", function () {
        setArrangement(card.getAttribute("data-iw-arrangement"), true);
      });
    });

    /* --- shared CRM discard confirmation modal --- */
    var discardPromptChoice = "";

    function confirmIsOpen() {
      return Boolean(els.discardModal && els.discardModal.classList.contains("show"));
    }

    function openConfirm() {
      if (!els.discardModal || !window.bootstrap || !window.bootstrap.Modal) return;
      var prompt = window.bootstrap.Modal.getOrCreateInstance(els.discardModal, { backdrop: "static", keyboard: false });
      var main = bsModal();
      if (!main) return;
      var onMainHidden = function () {
        modal.removeEventListener("hidden.bs.modal", onMainHidden);
        if (state.dirty && !state.busy) prompt.show();
      };
      modal.addEventListener("hidden.bs.modal", onMainHidden);
      main.hide();
    }
    /* --- step display --- */
    function renderStepper() {
      els.nodes.forEach(function (li, i) {
        var n = i + 1;
        var done = n < state.step;
        var current = n === state.step;
        li.classList.remove("is-done", "is-current", "is-todo");
        li.classList.add(done ? "is-done" : current ? "is-current" : "is-todo");
        if (current) li.setAttribute("aria-current", "step");
        else li.removeAttribute("aria-current");

        var node = li.querySelector(".iw-node");
        node.innerHTML = done ? '<i class="bi bi-check-lg" aria-hidden="true"></i>' : String(n);

        var stepLabel = li.querySelector(".iw-step-label");
        if (stepLabel && stepLabel.firstChild && stepLabel.firstChild.nodeType === 3) {
          stepLabel.firstChild.nodeValue = inquiryStepTitle(n, $("iwArrangement").value);
        }

        var hidden = li.querySelector(".visually-hidden");
        if (hidden) hidden.textContent = done ? " (completed)" : current ? " (current step)" : " (upcoming)";
      });
    }

    function renderFooter() {
      els.back.textContent = state.step === 1 ? "Cancel" : "Back";
      els.next.innerHTML = state.step === TOTAL
        ? (revisionRequest ? "Submit Change Request" : "Submit Inquiry")
        : 'Continue <i class="bi bi-arrow-right" aria-hidden="true"></i>';
      if (els.footerEstimate) els.footerEstimate.hidden = state.step !== 2;
      updateContinueState();
    }

    function updateContinueState() {
      els.next.disabled = state.busy || (state.step === 1 && !$("iwArrangement").value);
    }

    function goTo(n, moveFocus) {
      state.step = Math.max(1, Math.min(TOTAL, n));
      modal.classList.toggle("iw-show-menu-step", state.step === 2);
      els.panels.forEach(function (p) {
        p.hidden = Number(p.getAttribute("data-iw-step")) !== state.step;
      });
      els.title.textContent = inquiryStepTitle(state.step, $("iwArrangement").value);
      if (state.step === TOTAL) fillReview();
      renderStepper();
      renderFooter();
      els.body.scrollTop = 0;
      if (moveFocus !== false) els.title.focus();
    }

    /* --- open / close / reset --- */
    function resetForm() {
      form.reset();
      revisionUnavailableItems = [];
      menuLoadSequence++;
      menuLoading = false;
      menuLoaded = false;
      loadedMenuArrangement = "";
      revisionRequest = null;
      revisionBaseline = "";
      $("iwEyebrow").textContent = "New Catering Inquiry";
      setArrangement("", false);
      syncArrangementFields(false);
      state.dirty = false;
      state.busy = false;
      els.next.disabled = false;
      els.back.disabled = false;
      refreshEventDateLimits();
      [
        "iwEventName", "iwEventDate", "iwEventTime", "iwPickupTime", "iwPickupLocation", "iwPickupNotes", "iwVenue", "iwArrangement",
        "iwDeliveryAddress", "iwDeliveryBarangay", "iwDeliveryCity", "iwDeliveryProvince", "iwDeliveryLandmark", "iwDeliveryInstructions",
        "iwDeliveryTime", "iwOnsiteBarangay", "iwOnsiteCity", "iwOnsiteProvince", "iwOnsiteLandmark", "iwSetupNotes"
      ].forEach(function (id) {
        setError(id, "iwErr" + id.slice(2), "");
      });
      setError(null, "iwErrDishes", "");
      els.submitError.hidden = true;
      els.submitError.textContent = "";
      activeMenuCategory = "All Menu";
      applyMenuCategory();
      openDish(null);
      $("iwMenu").scrollTop = 0;
      updateCount();
      updateNotesCount();
      goTo(1, false);
    }

    function revisionFingerprint() {
      var data = collect();
      var lines = selectedMenuLines().map(function (line) {
        return [String(line.input.getAttribute("data-id") || ""), line.tierName || "", line.quantity];
      }).sort(function (a, b) { return a.join("|").localeCompare(b.join("|")); });
      var unavailable = revisionUnavailableItems.map(function (line) {
        return [line.id, line.name, line.tier, line.quantity, line.unit_price];
      }).sort(function (a, b) { return a.join("|").localeCompare(b.join("|")); });
      return JSON.stringify({ data: data, lines: lines, unavailable: unavailable });
    }

    function revisionSelection(record) {
      var selection = {};
      function addLine(saved) {
        var id = String(saved.menu_item_id || saved.id || "");
        if (!id) throw new Error("The saved menu item IDs could not be read. Please refresh your inquiries and try again.");
        var line = {
          id: id,
          name: String(saved.name || "Saved menu item"),
          tier: String(saved.tier || ""),
          tier_id: saved.tier_id === undefined || saved.tier_id === null ? null : String(saved.tier_id),
          quantity: Math.max(1, Number(saved.quantity || saved.qty_n) || 1),
          unit_price: saved.unit_price === undefined || saved.unit_price === null || saved.unit_price === "" ? null : Number(saved.unit_price),
          original: String(saved.original || "")
        };
        if (!selection[id]) selection[id] = { tiers: {}, checked: false, quantity: 1, price: null, lines: [] };
        selection[id].lines.push(line);
        if (line.tier) selection[id].tiers[line.tier] = line.quantity;
        else {
          selection[id].checked = true;
          selection[id].quantity = line.quantity;
          if (line.unit_price !== null) selection[id].price = line.unit_price;
        }
      }

      var structured = Array.isArray(record.saved_menu_items) ? record.saved_menu_items : [];
      if (structured.length) {
        structured.forEach(addLine);
      } else {
        // Compatibility for older records created before inquiry_items stored structured snapshots.
        var ids = record.menu_item_ids || [];
        if (typeof ids === "string") { try { ids = JSON.parse(ids); } catch (_) { ids = []; } }
        var dishes = record.dishes || [];
        if (typeof dishes === "string") {
          try { dishes = JSON.parse(dishes); }
          catch (_) { dishes = dishes.split(/\s*,\s*(?!\d{3}\b)/).filter(Boolean); }
        }
        if (!Array.isArray(dishes)) dishes = [];
        var enriched = Array.isArray(record.menu_items) ? record.menu_items : [];
        dishes.forEach(function (dish, index) {
          var item = enriched[index] || {};
          var label = typeof dish === "string" ? dish : String(dish && (dish.name || dish.item_name) || "");
          var id = (Array.isArray(ids) && ids[index]) || item.menu_item_id || item.id || "";
          var name = String(item.name || item.item_name || "");
          var suffix = name && label.indexOf(name) === 0 ? label.slice(name.length).trim() : label;
          var savedLine = /^(?:-\s*)?(.*?)\s*\(([^()]*)\)(?:\s+x(\d+))?\s*$/.exec(suffix);
          var tier = savedLine ? String(savedLine[1] || "").trim() : String(item.tier || item.tier_name || "");
          var unitPrice = savedLine ? Number(String(savedLine[2]).replace(/[^\d.]/g, "")) : Number(String(item.price || "").replace(/[^\d.]/g, ""));
          var quantity = savedLine && savedLine[3] ? Number(savedLine[3]) : Number(item.qty_n || item.quantity) || 1;
          addLine({
            menu_item_id: id, name: name || label, tier: tier, quantity: quantity,
            unit_price: Number.isFinite(unitPrice) ? unitPrice : null, original: label
          });
        });
      }
      if (!Object.keys(selection).length) throw new Error("This inquiry has no saved menu selections to restore.");
      return { __revision: true, items: selection };
    }

    function populateRevision(record) {
      var arrangement = /pick/i.test(String(record.arrangement || "")) ? "Customer Pickup"
        : /deliver/i.test(String(record.arrangement || "")) ? "Delivery" : "Buffet with setup";
      setArrangement(arrangement, false);
      syncArrangementFields(false);

      var details = record.arrangement_details && typeof record.arrangement_details === "object" ? record.arrangement_details : {};
      $("iwEventName").value = record.event_name || "";
      $("iwEventDate").value = String(record.event_date || "").slice(0, 10);
      $("iwVenue").value = record.event_location || record.venue || "";
      $("iwEventTime").value = record.event_time || "";
      $("iwPickupTime").value = record.event_time || "";
      $("iwDeliveryTime").value = record.event_time || "";
      $("iwPickupNotes").value = details.pickup_notes || "";
      $("iwDeliveryBarangay").value = details.barangay || "";
      $("iwDeliveryCity").value = details.city || "";
      $("iwDeliveryProvince").value = details.province || "";
      $("iwDeliveryLandmark").value = details.landmark || "";
      $("iwDeliveryInstructions").value = details.instructions || "";
      $("iwOnsiteBarangay").value = details.barangay || "";
      $("iwOnsiteCity").value = details.city || "";
      $("iwOnsiteProvince").value = details.province || "";
      $("iwOnsiteLandmark").value = details.landmark || "";
      $("iwSetupNotes").value = details.setup_notes || "";
      $("iwPax").value = record.expected_guests || record.pax || "";
      els.notes.value = record.customer_notes || record.notes || "";
      updateNotesCount();

      var selection = revisionSelection(record);

      return loadMenu(true, arrangement, selection).then(function (loaded) {
        if (!loaded) throw new Error("The menu could not be loaded. Please try again before submitting your change request.");
        updateCount();
        updateNotesCount();
        state.dirty = false;
        revisionBaseline = revisionFingerprint();
        goTo(1, false);
      });
    }

    function open(revision) {
      if (state.opening) return;
      state.opening = true;
      loadBookingRules().then(function () {
        var bs = bsModal();
        if (!bs) return;
        resetForm();
        if (revision && revision.record && revision.quotation) {
          revisionRequest = revision;
          $("iwEyebrow").textContent = "REVISE INQUIRY";
          return loadPickupLocation().then(function () { return populateRevision(revision.record); }).then(function () { bs.show(); });
        }
        loadPickupLocation();
        bs.show();
      }).catch(function (error) {
        console.error("Inquiry form initialization failed:", error);
        if (window.crmToast) window.crmToast(error.message || "Unable to open the inquiry form. Please try again.", "error");
        else window.alert(error.message || "Unable to open the inquiry form. Please try again.");
      }).finally(function () { state.opening = false; });
    }

    window.crmOpenInquiryRevision = function (record, quotation) {
      open({ record: record, quotation: quotation });
    };

    function requestClose() {
      if (state.busy) return;
      if (state.dirty) {
        if (!confirmIsOpen()) openConfirm();
        return;
      }
      var bs = bsModal();
      if (bs) bs.hide();
    }

    function discard() {
      state.dirty = false;
      resetForm();
    }
    /* --- submit --- */
    function setBusy(on) {
      state.busy = on;
      updateContinueState();
      els.back.disabled = on;
      els.close.disabled = on;
      if (on) els.next.textContent = "Submitting...";
      else renderFooter();
    }

    function finish(data, message) {
      state.dirty = false;
      var bs = bsModal();
      var detail = Object.assign({}, data, { message: message });
      if (revisionRequest) {
        detail.revisionSubmitted = true;
        detail.inquiry_id = revisionRequest.record.lead_id || revisionRequest.record.id;
        detail.inquiry_ref = revisionRequest.record.inquiry_ref || revisionRequest.record.inquiry_reference || revisionRequest.record.reference || "";
        if (window.crmToast) window.crmToast("Your requested changes have been sent to our team for review.", "success", {
          title: "Change Request Submitted Successfully",
          duration: 6000
        });
        var notified = false;
        var afterClose = function () {
          if (notified) return;
          notified = true;
          modal.removeEventListener("hidden.bs.modal", afterClose);
          document.dispatchEvent(new CustomEvent("crm:inquiry-submitted", { detail: detail }));
        };
        modal.addEventListener("hidden.bs.modal", afterClose, { once: true });
        if (bs && modal.classList.contains("show")) {
          bs.hide();
          // Bootstrap normally completes this transition and removes its backdrop. Repair the
          // page state if another modal transition prevented the hidden event from firing.
          window.setTimeout(function () {
            if (notified) return;
            modal.classList.remove("show");
            modal.style.display = "none";
            modal.setAttribute("aria-hidden", "true");
            modal.removeAttribute("aria-modal");
            modal.inert = false;
            if (!document.querySelector(".modal.show")) {
              document.body.classList.remove("modal-open");
              document.body.style.removeProperty("overflow");
              document.body.style.removeProperty("padding-right");
              document.querySelectorAll(".modal-backdrop").forEach(function (backdrop) { backdrop.remove(); });
              var trigger = document.querySelector("[data-iw-open]");
              if (trigger) trigger.focus({ preventScroll: true });
            }
            if (bs) { bs.dispose(); state.bs = null; }
            afterClose();
          }, 800);
        } else {
          modal.classList.remove("show");
          modal.style.display = "none";
          modal.setAttribute("aria-hidden", "true");
          modal.removeAttribute("aria-modal");
          modal.inert = false;
          if (!document.querySelector(".modal.show")) {
            document.body.classList.remove("modal-open");
            document.body.style.removeProperty("overflow");
            document.body.style.removeProperty("padding-right");
            document.querySelectorAll(".modal-backdrop").forEach(function (backdrop) { backdrop.remove(); });
            var trigger = document.querySelector("[data-iw-open]");
            if (trigger) trigger.focus({ preventScroll: true });
          }
          afterClose();
        }
        return;
      }
      setBusy(false);
      if (bs) bs.hide();
      document.dispatchEvent(new CustomEvent("crm:inquiry-submitted", { detail: detail }));
    }

    function showSubmitError(message) {
      els.submitError.textContent = message;
      els.submitError.hidden = false;
      setBusy(false);
      if (revisionRequest && window.crmToast) window.crmToast(message || "Unable to submit your change request. Please try again.", "error");
    }

    function submit(confirmedRevision) {
      if (state.busy) return;
      if (!validate(1)) { goTo(1); return; }
      if (!validate(2)) { goTo(2, false); return; }
      if (!validate(3)) { goTo(3, false); return; }

      var data = collect();
      els.submitError.hidden = true;
      els.submitError.textContent = "";
      if (revisionRequest && revisionFingerprint() === revisionBaseline) {
        showSubmitError("No changes were made to this inquiry.");
        return;
      }
      if (revisionRequest && !confirmedRevision) {
        if (typeof window.crmConfirm !== "function") {
          showSubmitError("The confirmation dialog is unavailable. Please refresh and try again.");
          return;
        }
        var inquiryScrollTop = modal.scrollTop;
        var returnFocus = document.activeElement;
        var inquiryInstance = bsModal();
        if (inquiryInstance && inquiryInstance._focustrap) inquiryInstance._focustrap.deactivate();
        modal.inert = true;
        window.crmConfirm({
          title: "Submit Change Request?",
          message: "Your requested changes will be sent to our team for review. A revised quotation will be provided once your request has been reviewed.",
          cancelText: "Cancel",
          confirmText: "Submit Change Request",
          layeredBackdrop: true
        }).then(function (ok) {
          modal.inert = false;
          modal.scrollTop = inquiryScrollTop;
          if (document.body.contains(modal) && modal.classList.contains("show")) {
            document.body.classList.add("modal-open");
            if (inquiryInstance && inquiryInstance._focustrap) inquiryInstance._focustrap.activate();
          }
          if (ok) submit(true);
          else if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus({ preventScroll: true });
        });
        return;
      }
      setBusy(true);

      fetch(IW_API + "?action=list", {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        cache: "no-store"
      })
        .then(readJson)
        .then(function (res) {
          if (!res.ok || !res.json || !res.json.success) {
            throw new Error((res.json && res.json.message) || "Unable to prepare your inquiry.");
          }

          var csrf = res.json.csrf_token || "";
          var body = new FormData(form);
          var dishes = checkedDishes();   // includes the chosen tier, e.g. "PORK ADOBO - 1/4 KG Portion (\u20B1230.00)"
          body.delete("dishes");
          dishes.forEach(function (name) { body.append("dishes[]", name); });
          body.set("csrf_token", csrf);
          body.set("package", data.package);
          body.set("event_time", data.event_time);
          body.set("event_location", data.venue);
          // one id per line, in the same order (the same dish appears once for each size ordered)
          selectedMenuLines().forEach(function (line) {
            body.append("menu_item_ids[]", line.input.getAttribute("data-id") || "");
          });

          var action = revisionRequest ? "revision_submit" : "create";
          if (revisionRequest) {
            body.set("revision_quotation_id", String(revisionRequest.quotation.quotation_id));
            body.set("inquiry_id", String(revisionRequest.record.lead_id || revisionRequest.record.id));
          }
          return fetch(IW_API + "?action=" + action, {
            method: "POST",
            credentials: "same-origin",
            headers: { Accept: "application/json", "X-CSRF-Token": csrf },
            body: body
          });
        })
        .then(readJson)
        .then(function (res) {
          if (!res.ok || !res.json || !res.json.success) {
            throw new Error((res.json && res.json.message) || "Unable to submit your inquiry.");
          }
          if (revisionRequest && (res.json.revision_pending !== true || !res.json.inquiry_ref)) {
            throw new Error("We could not verify that your change request was saved. Please refresh your inquiries and try again.");
          }
          finish(data, res.json.message || (revisionRequest ? "Your change request was submitted." : "Inquiry submitted. We will be in touch soon."));
        })
        .catch(function (error) {
          console.error("Inquiry submit failed:", error);
          showSubmitError(error.message || "Unable to submit your inquiry. Please try again.");
        });
    }
    /* --- events --- */
    els.next.addEventListener("click", function () {
      if (state.step < TOTAL) {
        if (validate(state.step)) goTo(state.step + 1);
      } else {
        submit();
      }
    });

    els.back.addEventListener("click", function () {
      if (state.step === 1) requestClose();
      else goTo(state.step - 1);
    });

    els.close.addEventListener("click", requestClose);

    // Reuse the app's shared discard template. Keep preserves the form; discard resets it.
    // Dismissing the prompt in another way returns to the still-edited wizard.
    els.confirmKeep.addEventListener("click", function () { discardPromptChoice = "keep"; });
    els.confirmDiscard.addEventListener("click", function () {
      discardPromptChoice = "discard";
      discard();
    });
    els.discardModal.addEventListener("shown.bs.modal", function () { els.confirmKeep.focus(); });
    els.discardModal.addEventListener("hidden.bs.modal", function () {
      var choice = discardPromptChoice;
      discardPromptChoice = "";
      if (choice === "keep" || choice === "discard") return;
      if (state.dirty && !state.busy) bsModal().show();
    });
    // delegated menu and dish-card interactions
    modal.addEventListener("click", function (e) {
      var unavailableRemove = e.target.closest ? e.target.closest("[data-iw-unavailable-remove]") : null;
      if (unavailableRemove) {
        revisionUnavailableItems.splice(Number(unavailableRemove.getAttribute("data-iw-unavailable-remove")), 1);
        state.dirty = true;
        updateCount();
        return;
      }
      var category = e.target.closest ? e.target.closest("[data-iw-category]") : null;
      if (category) {
        activeMenuCategory = category.getAttribute("data-iw-category") || "All Menu";
        openDish(null);
        applyMenuCategory();
        $("iwMenu").scrollTop = 0;
        return;
      }
      var head = e.target.closest ? e.target.closest("[data-iw-toggle]") : null;
      if (head) {
        var card = head.closest(".iw-dish-wrap");
        var opening = !card.classList.contains("is-open");
        openDish(opening ? card : null);
        if (opening) showDish(card);
        return;
      }
      var remove = e.target.closest ? e.target.closest("[data-iw-remove]") : null;
      if (remove) {
        var input = $(remove.getAttribute("data-iw-remove"));
        if (input) {
          var size = Number(remove.getAttribute("data-iw-size"));
          var wrap = input.closest(".iw-dish-wrap");
          if (size >= 0) wrap.querySelectorAll(".iw-tier-opt .iw-qty-val")[size].value = "0";
          else {
            var quantity = wrap.querySelector(".iw-quantity-control .iw-qty-val");
            if (quantity) quantity.value = "0";
            else input.checked = false;
          }
        }
        state.dirty = true;
        updateCount();
        return;
      }
    });
    form.addEventListener("submit", function (e) { e.preventDefault(); });

    form.addEventListener("input", function (e) {
      state.dirty = true;
      if (e.target.classList && e.target.classList.contains("iw-qty-val")) updateCount();
    });
    form.addEventListener("change", function (e) {
      state.dirty = true;
      if (e.target.name === "dishes" && !e.target.checked) clearItemTier(e.target);
      if (e.target.name === "dishes") updateCount();
    });

    els.notes.addEventListener("input", updateNotesCount);

    $("iwArrangement").addEventListener("change", function () {
      syncArrangementFields(true);
      loadMenu(true, menuArrangementFilter());
      var sec = [$("iwPickupSection"), $("iwDeliverySection"), $("iwOnsiteSection")]
        .filter(function (s) { return s && !s.hidden; })[0];
      if (sec) {
        var top = sec.getBoundingClientRect().top - els.body.getBoundingClientRect().top;
        els.body.scrollTop += top - 12;
      }
    });
    syncArrangementFields(false);
    (function wireEventDate() {
      var evDate = $("iwEventDate");
      ["focus", "mousedown"].forEach(function (ev) { evDate.addEventListener(ev, refreshEventDateLimits); });   // 9:00 PM may pass while the form is open
      refreshEventDateLimits();
    })();
    $("iwPax").addEventListener("input", function () { setError("iwPax", "iwErrPax", ""); });

    // clear a field's message as soon as the person edits it
    [
      "iwEventName", "iwEventDate", "iwEventTime", "iwPickupTime", "iwPickupNotes", "iwVenue", "iwArrangement",
      "iwDeliveryAddress", "iwDeliveryBarangay", "iwDeliveryCity", "iwDeliveryProvince", "iwDeliveryLandmark", "iwDeliveryInstructions",
      "iwDeliveryTime", "iwOnsiteBarangay", "iwOnsiteCity", "iwOnsiteProvince", "iwOnsiteLandmark", "iwSetupNotes"
    ].forEach(function (id) {
      var input = $(id);
      input.addEventListener("input", function () { setError(id, "iwErr" + id.slice(2), ""); });
      input.addEventListener("change", function () { setError(id, "iwErr" + id.slice(2), ""); });
    });

    /* Barangay fields start with "Brgy. " automatically; typing "Brgy", "Brgy.", "Barangay" or "Bgy." is cleaned up
       into one consistent "Brgy. <name>". A field with only the prefix counts as empty. */
    var BRGY_PREFIX = "Brgy. ";
    function normalizeBarangay(input, final) {
      var v = String(input.value || "");
      var name = v.replace(/^\s*(?:barangay|brgy|bgy|brg)\b\.?\s*/i, "").replace(/^\s+/, "");
      if (final && name.trim() === "") { input.value = ""; return; }
      var next = BRGY_PREFIX + name;
      if (v !== next) {
        input.value = next;
        try { input.setSelectionRange(next.length, next.length); } catch (e) { /* ignore */ }
      }
    }
    ["iwDeliveryBarangay", "iwOnsiteBarangay"].forEach(function (id) {
      var input = $(id);
      if (!input) return;
      input.addEventListener("focus", function () { normalizeBarangay(input, false); });
      input.addEventListener("input", function () { normalizeBarangay(input, false); });
      input.addEventListener("blur", function () { normalizeBarangay(input, true); });
    });

    // Enter moves forward (except inside the notes box); Escape asks to close
    modal.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        if (confirmIsOpen()) { e.preventDefault(); return; }
        // an open dropdown list closes first (Bootstrap handles that key)
        if (modal.querySelector(".dropdown-menu.show")) return;
        e.preventDefault();
        requestClose();
        return;
      }
      if (e.key === "Enter" && e.target.tagName === "INPUT" && e.target.type !== "checkbox" && e.target.type !== "radio") {
        e.preventDefault();
        ["iwDeliveryBarangay", "iwOnsiteBarangay"].forEach(function (id) { var b = $(id); if (b) normalizeBarangay(b, true); });
        els.next.click();
      }
    });

    // a missing dish picture falls back to the grey icon (error events do not bubble, so capture)
    modal.addEventListener("error", function (e) {
      var t = e.target;
      if (t && t.classList && t.classList.contains("iw-dish-img")) {
        var media = t.closest(".iw-dish-media");
        if (media) media.classList.add("is-missing");
      }
    }, true);

    modal.addEventListener("shown.bs.modal", function () { els.title.focus(); });

    modal.addEventListener("hidden.bs.modal", function () {
      var trigger = document.querySelector("[data-iw-open]");
      if (trigger) trigger.focus();
    });

    // keep a handle so the open event can find the ready wizard
    modal.__iwOpen = open;
  }

  /* ---------- start / open ---------- */
  function initAll() {
    Array.prototype.slice.call(document.querySelectorAll("#" + MODAL_ID)).forEach(init);
  }

  document.addEventListener("click", function (event) {
    var trigger = event.target && event.target.closest
      ? event.target.closest("[data-iw-open]")
      : null;
    if (!trigger) return;
    event.preventDefault();
    initAll();
    var modals = document.querySelectorAll("#" + MODAL_ID);
    var modal = modals[modals.length - 1];
    if (modal && typeof modal.__iwOpen === "function") modal.__iwOpen();
  });
  // Pointer over (or touching) "+ Add Inquiry": make sure the menu is already loading.
  document.addEventListener("pointerover", function (event) {
    var t = event.target && event.target.closest ? event.target.closest("[data-iw-open]") : null;
    if (!t) return;
    var list = document.querySelectorAll("#" + MODAL_ID);
    var m = list[list.length - 1];
    if (m && typeof m.__iwWarm === "function") m.__iwWarm();
  }, { passive: true });
  document.addEventListener("crm:add-inquiry", function () {
    initAll();
    var list = document.querySelectorAll("#" + MODAL_ID);
    var modal = list[list.length - 1];
    if (modal && typeof modal.__iwOpen === "function") modal.__iwOpen();
  });

  var queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      initAll();
    });
  }

  function start() {
    initAll();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();

/* ---------- Customer Bookings page (API-backed; no sample booking records) ---------- */
(function () {
  "use strict";

  /* My Bookings order: cancelled ones last, the rest start with the earliest event date. */
  function listText(record, keys) {
    for (var i = 0; i < keys.length; i++) {
      var v = record && record[keys[i]];
      if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
    }
    return "";
  }
  /* Phase of a booking: 0 = upcoming event, 1 = date finished (completed, or the event date has passed), 2 = cancelled. */
  function bookingDay(r) { var m = /^(\d{4}-\d{2}-\d{2})/.exec(listText(r, ["event_date", "date", "event_schedule"])); return m ? m[1] : ""; }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function bookingPhase(r) {
    var st = listText(r, ["status", "booking_status"]), day = bookingDay(r);
    if (/cancel|declin/i.test(st)) return 2;
    if (/complete/i.test(st) || (day && day < todayISO())) return 1;
    return 0;
  }
  function phaseTag(phase, labels) {
    var tag = document.createElement("span");
    tag.className = "list-phase " + ["is-upcoming", "is-finished", "is-cancelled"][phase];
    tag.textContent = labels[phase];
    return tag;
  }
  /* Event time in minutes ("11:15 AM", "11:15", "14:30:00"); no time = end of the day, so timed bookings come first. */
  function bookingMinutes(r) {
    var m = /^\s*(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap]m)?\s*$/i.exec(listText(r, ["event_time", "time"]));
    if (!m) return 1440;
    var h = +m[1], min = +(m[2] || 0), ap = (m[3] || "").toLowerCase();
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    return h > 23 || min > 59 ? 1440 : h * 60 + min;
  }
  function sortBookings(rows) {
    return rows.map(function (r, i) { return { r: r, i: i, k: bookingPhase(r), d: bookingDay(r) || "9999-99-99", t: bookingMinutes(r) }; }).sort(function (a, b) {
      if (a.k !== b.k) return a.k - b.k;
      if (a.d !== b.d) return a.k === 1 ? (a.d < b.d ? 1 : -1) : (a.d < b.d ? -1 : 1);   // finished: most recent first; others: earliest first
      if (a.t !== b.t) return a.k === 1 ? b.t - a.t : a.t - b.t;                          // same day: upcoming earliest time first, finished latest first
      return a.i - b.i;
    }).map(function (x) { return x.r; });
  }
  if (window.__crmBookingPageLoaded) return;
  window.__crmBookingPageLoaded = true;

  var API = "customer-bookings-api.php";
  var STEPS = ["Booking Confirmed", "Deposit Paid", "Fully Paid", "Event Day", "Completed"];
  var RATING_LABELS = ["Select a rating", "Poor", "Fair", "Good", "Very good", "Excellent"];

  function asText(value) {
    if (value === null || value === undefined || value === "") return "";
    if (typeof value === "object") {
      if (value.name !== undefined) return String(value.name);
      if (value.label !== undefined) return String(value.label);
      return "";
    }
    return String(value);
  }

  function first(object, keys) {
    for (var i = 0; object && i < keys.length; i++) {
      var value = object[keys[i]];
      if (value !== null && value !== undefined && value !== "") return value;
    }
    return "";
  }

  /* small DOM helper used by renderDetails() (the food order rows); it was only defined in another module, so it threw "make is not defined" */
  function make(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function parseResponse(response) {
    return response.text().then(function (body) {
      var json;
      try { json = body ? JSON.parse(body) : {}; }
      catch (error) { throw new Error("The bookings service returned an invalid response."); }
      if (!response.ok || !json || typeof json !== "object" || json.success === false) {
        throw new Error((json && json.message) || "Bookings service unavailable (HTTP " + response.status + ").");
      }
      return json;
    });
  }

  function fetchBookings() {
    var controller = typeof window.AbortController === "function" ? new AbortController() : null;
    var options = {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      cache: "no-store"
    };
    if (controller) options.signal = controller.signal;
    var timer;
    var request = fetch(API + "?action=list", options).then(parseResponse);
    var timeout = new Promise(function (resolve, reject) {
      timer = window.setTimeout(function () {
        if (controller) controller.abort();
        reject(new Error("The bookings service took too long to respond. Please try again."));
      }, 15000);
    });
    return Promise.race([request, timeout]).finally(function () { window.clearTimeout(timer); });
  }

  function init(page) {
    if (!page || page.getAttribute("data-cb-ready") === "1") return;
    var list = page.querySelector("#cbBookingList");
    var listState = page.querySelector("#cbListState");
    var count = page.querySelector("#cbBookingCount");
    var emptyState = page.querySelector("#cbEmptyState");
    var layout = page.querySelector("#cbLayout");
    var title = page.querySelector("#cbBookingTitle");
    var reference = page.querySelector("#cbBookingReference");
    var status = page.querySelector("#cbBookingStatus");
    var stepper = page.querySelector("#cbStepper");
    var form = page.querySelector("#cbFeedbackForm");
    var feedbackReadOnly = page.querySelector("#cbFeedbackReadOnly");
    var comments = page.querySelector("#cbComments");
    var commentsCount = page.querySelector("#cbCommentsCount");
    var bookingIdInput = page.querySelector("#cbFeedbackBookingId");
    var ratingInput = page.querySelector("#cbRatingInput");
    var ratingLabel = page.querySelector("#cbRatingLabel");
    var stars = page.querySelector("#cbStars");
    var imageInput = page.querySelector("#cbFeedbackImages");
    var imagePreviews = page.querySelector("#cbFeedbackImagePreviews");
    var imageMessage = page.querySelector("#cbFeedbackImagesMessage");
    var imageCount = page.querySelector("#cbFeedbackImagesCount");
    var submitButton = page.querySelector("#cbFeedbackSubmit");
    var feedbackMessage = page.querySelector("#cbFeedbackMessage");
    var records = [];
    var selectedImages = [];
    var imagePreviewUrls = [];
    var feedbackSubmitting = false;
    var MAX_FEEDBACK_ATTACHMENTS = 4;
    var MAX_FEEDBACK_IMAGE_BYTES = 25 * 1024 * 1024;
    var MAX_FEEDBACK_VIDEO_BYTES = 50 * 1024 * 1024;
    if (!list || !listState) return;
    page.setAttribute("data-cb-ready", "1");

    function setText(id, value, fallback) {
      var node = page.querySelector("#" + id);
      if (node) node.textContent = asText(value) || (fallback === undefined ? "—" : fallback);
    }

    function showListMessage(text, retry) {
      while (listState.firstChild) listState.removeChild(listState.firstChild);
      listState.hidden = false;
      listState.appendChild(document.createTextNode(text));
      if (retry) {
        listState.appendChild(document.createElement("br"));
        var button = document.createElement("button");
        button.type = "button";
        button.className = "cb-retry-button";
        button.textContent = "Try again";
        button.addEventListener("click", load);
        listState.appendChild(button);
      }
    }

    function showFeedbackMessage(text, kind) {
      if (!feedbackMessage) return;
      feedbackMessage.textContent = text || "";
      feedbackMessage.classList.toggle("is-success", kind === "success");
      feedbackMessage.classList.toggle("is-error", kind === "error");
    }

    function showImageMessage(text, kind) {
      if (!imageMessage) return;
      imageMessage.textContent = text || "";
      imageMessage.classList.toggle("is-error", kind === "error");
      imageMessage.classList.toggle("is-success", kind === "success");
    }

    function renderImagePreviews() {
      if (!imagePreviews) return;
      imagePreviewUrls.forEach(function (url) { URL.revokeObjectURL(url); });
      imagePreviewUrls = [];
      while (imagePreviews.firstChild) imagePreviews.removeChild(imagePreviews.firstChild);

      selectedImages.forEach(function (file, index) {
        var url = URL.createObjectURL(file);
        imagePreviewUrls.push(url);
        var card = document.createElement("div");
        card.className = "cb-image-preview";
        var ext = (file.name.split(".").pop() || "").toLowerCase();
        var mime = file.type || ({ mp4: "video/mp4", webm: "video/webm" })[ext] || "";
        if (mime === "video/mp4" || mime === "video/webm") {
          // Same behaviour as a photo thumbnail: clicking opens the large viewer (pages.js), where the video plays with sound.
          var videoWrap = document.createElement("a");
          videoWrap.className = "cb-image-preview-media cb-image-preview-video";
          videoWrap.href = url;
          videoWrap.setAttribute("data-fb-video", "1");
          videoWrap.setAttribute("data-fb-name", file.name);
          videoWrap.setAttribute("aria-label", "Play " + file.name);
          var video = document.createElement("video");
          video.src = url;
          video.playsInline = true;
          video.preload = "metadata";
          video.tabIndex = -1;
          video.setAttribute("aria-hidden", "true");
          video.addEventListener("loadedmetadata", function () { try { video.currentTime = 0.1; } catch (e) { /* first frame is only a thumbnail */ } });
          var playIcon = document.createElement("i");
          playIcon.className = "bi bi-play-circle-fill cb-image-preview-play";
          playIcon.setAttribute("aria-hidden", "true");
          videoWrap.append(video, playIcon);
          card.appendChild(videoWrap);
        } else {
          var photoLink = document.createElement("a");
          photoLink.className = "cb-image-preview-media";
          photoLink.href = url;
          photoLink.setAttribute("aria-label", "Enlarge " + file.name);
          var image = document.createElement("img");
          image.src = url;
          image.alt = "Preview of " + file.name;
          photoLink.appendChild(image);
          card.appendChild(photoLink);
        }
        var name = document.createElement("p");
        name.className = "cb-image-preview-name";
        name.textContent = file.name;
        name.title = file.name;
        var size = document.createElement("span");
        size.className = "cb-image-preview-size";
        size.textContent = formatFeedbackFileSize(file.size);
        var details = document.createElement("div");
        details.className = "cb-image-preview-details";
        details.append(name, size);
        var remove = document.createElement("button");
        remove.type = "button";
        remove.className = "cb-image-remove";
        remove.disabled = !imageInput || imageInput.disabled;
        remove.textContent = "×";
        remove.setAttribute("aria-label", "Remove " + file.name);
        remove.addEventListener("click", function () {
          selectedImages.splice(index, 1);
          renderImagePreviews();
          showImageMessage("Attachment removed. " + selectedImages.length + " of 4 files selected.", "success");
        });
        card.appendChild(details);
        card.appendChild(remove);
        imagePreviews.appendChild(card);
      });
      if (selectedImages.length < MAX_FEEDBACK_ATTACHMENTS) {
        var remaining = MAX_FEEDBACK_ATTACHMENTS - selectedImages.length;
        var addTile = document.createElement("button");
        addTile.type = "button";
        addTile.className = "cb-image-add";
        addTile.disabled = !imageInput || imageInput.disabled;
        addTile.setAttribute("aria-label", "Add files. " + remaining + (remaining === 1 ? " attachment" : " attachments") + " remaining.");
        var plus = document.createElement("i");
        plus.className = "bi bi-plus-lg";
        plus.setAttribute("aria-hidden", "true");
        var addLabel = document.createElement("span");
        addLabel.textContent = "Add Files";
        var remainingLabel = document.createElement("small");
        remainingLabel.textContent = remaining + (remaining === 1 ? " attachment remaining" : " attachments remaining");
        addTile.append(plus, addLabel, remainingLabel);
        addTile.addEventListener("click", function () { if (imageInput && !imageInput.disabled) imageInput.click(); });
        imagePreviews.appendChild(addTile);
      }
      if (imageCount) imageCount.textContent = selectedImages.length + " of " + MAX_FEEDBACK_ATTACHMENTS + " files selected";
    }

    function formatFeedbackFileSize(bytes) {
      var size = Number(bytes) || 0;
      if (size < 1024 * 1024) return Math.max(1, Math.round(size / 1024)) + " KB";
      return (size / (1024 * 1024)).toFixed(size >= 10 * 1024 * 1024 ? 0 : 1) + " MB";
    }

    function clearFeedbackImages() {
      selectedImages = [];
      if (imageInput) imageInput.value = "";
      renderImagePreviews();
      showImageMessage("", "");
    }

    function setFeedbackEnabled(enabled) {
      if (comments) comments.disabled = !enabled;
      if (imageInput) imageInput.disabled = !enabled;
      if (stars) stars.querySelectorAll("[data-cb-rating]").forEach(function (button) {
        button.disabled = !enabled;
      });
      if (submitButton) submitButton.disabled = !enabled;
      renderImagePreviews();
    }

    function setFeedbackReadOnly(feedback) {
      if (!feedbackReadOnly || !form) return;
      var rating = Math.max(0, Math.min(5, Math.round(Number(feedback && feedback.rating) || 0)));
      if (!rating) {
        feedbackReadOnly.hidden = true;
        feedbackReadOnly.replaceChildren();
        form.hidden = false;
        return;
      }
      form.hidden = true;
      feedbackReadOnly.hidden = false;
      feedbackReadOnly.replaceChildren();
      var heading = document.createElement("div");
      heading.className = "cb-feedback-heading";
      var indicator = document.createElement("span");
      indicator.className = "cb-status cb-feedback-submitted-status";
      indicator.textContent = "Submitted";
      var title = document.createElement("h4");
      title.textContent = "Thank you for your feedback!";
      heading.append(indicator, title);
      feedbackReadOnly.appendChild(heading);

      var ratingLine = document.createElement("p");
      ratingLine.className = "cb-feedback-readonly-rating";
      var starText = document.createElement("span");
      starText.className = "fb-stars";
      starText.setAttribute("role", "img");
      starText.setAttribute("aria-label", rating + " out of 5 stars");
      starText.textContent = "★".repeat(rating) + "☆".repeat(5 - rating);
      ratingLine.append(starText, document.createTextNode(" " + rating + " of 5"));
      feedbackReadOnly.appendChild(ratingLine);

      var commentsText = asText(feedback && feedback.comments).trim();
      if (commentsText) {
        var commentsLabel = document.createElement("strong");
        commentsLabel.className = "cb-feedback-readonly-label";
        commentsLabel.textContent = "Comments";
        var commentsValue = document.createElement("p");
        commentsValue.className = "cb-feedback-readonly-comments";
        commentsValue.textContent = commentsText;
        feedbackReadOnly.append(commentsLabel, commentsValue);
      }

      var attachments = Array.isArray(feedback && feedback.attachments) ? feedback.attachments : (Array.isArray(feedback && feedback.images) ? feedback.images : []);
      attachments = attachments.filter(function (item) { return item && (item.url || item.file_path); });
      if (attachments.length) {
        var attachmentHeading = document.createElement("strong");
        attachmentHeading.className = "cb-feedback-readonly-label";
        attachmentHeading.textContent = "Attachments";
        var attachmentList = document.createElement("div");
        attachmentList.className = "cb-image-preview-list fb-photos cb-feedback-readonly-attachments";
        attachments.forEach(function (attachment) {
          var url = asText(attachment.url || attachment.file_path);
          var name = asText(attachment.name || attachment.original_name) || "Feedback attachment";
          var type = asText(attachment.media_type || attachment.mime_type).toLowerCase();
          var isVideo = type.indexOf("video") >= 0 || /\.(mp4|webm)(?:$|\?)/i.test(url);
          var card = document.createElement("div");
          card.className = "cb-image-preview cb-feedback-attachment";
          if (isVideo) {
            var videoLink = document.createElement("a");
            videoLink.className = "cb-image-preview-media cb-image-preview-video";
            videoLink.href = url;
            videoLink.setAttribute("data-fb-video", "1");
            videoLink.setAttribute("data-fb-name", name);
            videoLink.setAttribute("aria-label", "Play " + name);
            var video = document.createElement("video");
            video.src = url;
            video.playsInline = true;
            video.preload = "metadata";
            video.tabIndex = -1;
            video.setAttribute("aria-hidden", "true");
            video.addEventListener("loadedmetadata", function () { try { video.currentTime = 0.1; } catch (e) { /* thumbnail only */ } });
            var play = document.createElement("i");
            play.className = "bi bi-play-circle-fill cb-image-preview-play";
            play.setAttribute("aria-hidden", "true");
            videoLink.append(video, play);
            card.appendChild(videoLink);
          } else {
            var link = document.createElement("a");
            link.className = "cb-image-preview-media";
            link.href = url;
            link.target = "_blank";
            link.rel = "noopener";
            link.setAttribute("aria-label", "Enlarge " + name);
            var image = document.createElement("img");
            image.src = url;
            image.alt = name;
            image.loading = "lazy";
            link.appendChild(image);
            card.appendChild(link);
          }
          var fileName = document.createElement("p");
          fileName.className = "cb-image-preview-name";
          fileName.textContent = name;
          fileName.title = name;
          var fileDetails = document.createElement("div");
          fileDetails.className = "cb-image-preview-details";
          fileDetails.appendChild(fileName);
          var fileBytes = Number(attachment.size || attachment.file_size || 0);
          if (fileBytes > 0) {
            var fileSize = document.createElement("span");
            fileSize.className = "cb-image-preview-size";
            fileSize.textContent = formatFeedbackFileSize(fileBytes);
            fileDetails.appendChild(fileSize);
          }
          card.appendChild(fileDetails);
          attachmentList.appendChild(card);
        });
        feedbackReadOnly.append(attachmentHeading, attachmentList);
      }

      var submitted = document.createElement("p");
      submitted.className = "cb-feedback-readonly-submitted";
      var when = feedback && (feedback.created_at || feedback.uploaded_at);
      var date = when ? new Date(String(when).replace(" ", "T")) : null;
      submitted.textContent = "Submitted " + (date && !Number.isNaN(date.getTime())
        ? date.toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" })
        : "date unavailable");
      feedbackReadOnly.appendChild(submitted);
    }

    /* The Feedback tab stays hidden until the booking is Completed (the rating opens after the event). */
    var feedbackPanel = form ? form.closest(".cb-tab-panel") : null;
    var feedbackTab = feedbackPanel && feedbackPanel.id ? page.querySelector('[data-tab-target="#' + feedbackPanel.id + '"]') : null;
    if (!feedbackTab) {
      Array.prototype.forEach.call(page.querySelectorAll("[data-tab-target]"), function (tab) {
        if (!feedbackTab && /feedback/i.test(tab.textContent || "")) feedbackTab = tab;
      });
    }
    function isCompletedBooking(record) {
      return /complete/i.test(asText(first(record || {}, ["status", "booking_status"])));
    }
    function syncFeedbackTab(record) {
      if (!feedbackTab) return;
      var show = !!record && isCompletedBooking(record);
      feedbackTab.hidden = !show;
      feedbackTab.style.display = show ? "" : "none";
      if (!show && feedbackTab.classList.contains("is-active")) {
        var firstTab = page.querySelector("[data-tab-target]");
        if (firstTab && firstTab !== feedbackTab) firstTab.click();
      }
    }
    function openFeedbackTab() {
      if (feedbackTab && !feedbackTab.hidden) feedbackTab.click();
    }

    function feedbackImageError(file) {
      var ext = (file.name.split(".").pop() || "").toLowerCase();
      var mime = file.type || ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", webm: "video/webm" })[ext] || "";
      var isVideo = mime === "video/mp4" || mime === "video/webm";
      if (file.size <= 0) return file.name + " is empty.";
      if (!["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm"].includes(mime)) return "Choose JPG, PNG, WebP, MP4, or WebM files only.";
      var validExtension = mime === "image/jpeg" ? ["jpg", "jpeg"].includes(ext)
        : mime === "image/png" ? ext === "png"
          : mime === "image/webp" ? ext === "webp"
            : mime === "video/mp4" ? ext === "mp4" : ext === "webm";
      if (!validExtension) return file.name + " does not match its file type.";
      if (!isVideo && file.size > MAX_FEEDBACK_IMAGE_BYTES) return file.name + " is larger than 25 MB.";
      if (isVideo && file.size > MAX_FEEDBACK_VIDEO_BYTES) return file.name + " is larger than 50 MB.";
      return "";
    }

    function updateRating(value) {
      var rating = Math.max(0, Math.min(5, Number(value) || 0));
      if (ratingInput) ratingInput.value = String(rating);
      if (ratingLabel) {
        ratingLabel.textContent = rating
          ? rating + " of 5 · " + RATING_LABELS[rating]
          : "0 of 5 · Select a rating";
      }
      if (stars) stars.querySelectorAll("[data-cb-rating]").forEach(function (button) {
        var number = Number(button.getAttribute("data-cb-rating"));
        var chosen = number <= rating;
        button.classList.toggle("is-selected", chosen);
        button.setAttribute("aria-pressed", String(number === rating));
        button.textContent = chosen ? "★" : "☆";
      });
    }

    function renderSteps(record) {
      if (!stepper) return;
      var current = 0;
      if (record && Object.keys(record).length) {
        var pay = record.payment || {};
        var paid = Number(pay.amount_paid || record.amount_paid || 0);
        var total = Number(pay.total_amount || pay.quotation_amount || 0);
        var balance = Number(pay.remaining_balance !== undefined && pay.remaining_balance !== null ? pay.remaining_balance : (total - paid));
        var payState = asText(pay.payment_status || record.payment_status).toLowerCase();
        var status = asText(first(record, ["status", "booking_status"])).toLowerCase();

        var hasDeposit = paid > 0;
        var fullyPaid = paid > 0 && (balance <= 0 || /^paid$/.test(payState));

        var d = new Date();
        var today = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
        var eventDate = asText(record.event_date).slice(0, 10);
        var eventPassed = !!eventDate && eventDate < today;

        current = 2;                                   // confirmed is always done
        if (hasDeposit) current = 3;                   // waiting for full payment
        if (fullyPaid) current = 4;                    // waiting for / on event day
        if (fullyPaid && eventPassed) current = 5;     // event done, waiting to be completed
        if (/complete/.test(status)) current = (balance > 0 && !fullyPaid) ? 3 : STEPS.length + 1; // everything checked, unless a balance is still unpaid (stays on "Fully Paid")
      }
      // The server sends the steps for this service arrangement (pickup / delivery / buffet) and which one is current.
      var stepLabels = STEPS;
      if (record && record.progress && record.progress.steps && record.progress.steps.length) {
        stepLabels = record.progress.steps;
        current = Number(record.progress.current) + 1;   // server: 0-based index (steps.length = all done, -1 = cancelled)
      }
      while (stepper.firstChild) stepper.removeChild(stepper.firstChild);
      stepLabels.forEach(function (label, index) {
        var number = index + 1;
        var item = document.createElement("li");
        item.className = "cb-step " + (number < current ? "is-done" : number === current ? "is-current" : "is-todo");
        var node = document.createElement("span");
        node.className = "cb-step-node";
        node.textContent = number < current ? "\u2713" : String(number);
        var caption = document.createElement("span");
        caption.textContent = label;
        item.appendChild(node);
        item.appendChild(caption);
        if (number === current) item.setAttribute("aria-current", "step");
        stepper.appendChild(item);
      });
    }

    /* Guests (pax) only applies to On-site Catering, and only when a pax number exists. */
    function showsGuests(record) {
      var arr = asText(first(record, ["arrangement", "service_arrangement", "service_type"]));
      var n = parseInt(asText(first(record, ["expected_guests", "guest_count", "guests", "number_of_guests", "pax"])), 10);
      return /buffet|set-?up|on-?site/i.test(arr) && n > 0;
    }

    /* Hide (or show) the whole label + value row that holds `id`, so the card re-flows with no gap. */
    function setRowHidden(id, anchorId, hide) {
      var node = page.querySelector("#" + id);
      if (!node) return;
      var anchor = page.querySelector("#" + anchorId);
      var row = node;
      while (row.parentElement && row.parentElement !== page && !(anchor && row.parentElement.contains(anchor))) row = row.parentElement;
      var targets = [row];
      if (row.tagName === "DD" && row.previousElementSibling && row.previousElementSibling.tagName === "DT") targets.push(row.previousElementSibling);
      targets.forEach(function (t) { t.hidden = hide; t.style.display = hide ? "none" : ""; });
    }

    function formatContactPhone(raw) {
      var original = asText(raw);
      var digits = original.replace(/\D/g, "");
      if (digits.length === 12 && digits.slice(0, 2) === "63") digits = digits.slice(2);
      if (digits.length === 11 && digits.charAt(0) === "0") digits = digits.slice(1);
      if (digits.length === 10) return "+63 " + digits.slice(0, 3) + " " + digits.slice(3, 6) + " " + digits.slice(6);
      return original;
    }

    function renderDetails(record) {
      var contact = record.contact_person || record.contact || record.customer || {};
      var schedule = asText(first(record, ["event_schedule", "schedule"]));
      if (!schedule) {
        schedule = [
          asText(first(record, ["event_date", "date"])),
          asText(first(record, ["event_time", "time"]))
        ].filter(Boolean).join(" · ");
      }
      /* Only catering bookings have an event type; hide the row for Pickup / Delivery. */
      var typeValue = asText(first(record, ["event_type", "event_type_name", "type"]));
      var typeNode = page.querySelector("#cbEventType");
      var typeRow = typeNode && typeNode.closest(".cb-key-value");
      if (typeRow) typeRow.style.display = typeValue ? "" : "none";
      setText("cbEventType", typeValue);
      var guestsOn = showsGuests(record);
      setText("cbGuests", guestsOn ? first(record, ["expected_guests", "guest_count", "guests", "number_of_guests", "pax"]) + " guests" : "");
      setRowHidden("cbGuests", "cbVenue", !guestsOn);
      var arrangement = crmCustomerArrangementLabel(asText(first(record, ["arrangement", "service_arrangement"])));
      setText("cbArrangement", arrangement);
      var venueLabel = page.querySelector("#cbVenueLabel");
      if (venueLabel) venueLabel.textContent = /pick-?up/i.test(arrangement) ? "Pickup Location" : (/deliver/i.test(arrangement) ? "Delivery Address" : "Event Venue/Address");
      /* Full address: the booking only sends the street in "venue"; barangay / city / province come in arrangement_details
         (same data My Inquiries shows in its own rows), so join them like the staff booking view does. */
      setText("cbVenue", crmFormatReadOnlyAddress(record, arrangement).full);
      setText("cbSchedule", schedule);
      setText("cbRequests", first(record, ["special_requests", "notes", "dietary_requirements"]));
      /* Contact Person = the customer's own details. */
      setText("cbContactName", first(contact, ["name", "full_name"]) || first(record, ["contact_name", "customer_name"]));
      setText("cbContactEmail", first(contact, ["email"]) || first(record, ["contact_email", "email"]));
      setText("cbContactPhone", formatContactPhone(first(contact, ["phone", "phone_number"]) || first(record, ["contact_phone", "phone", "phone_number"])));

      var menuCard = page.querySelector("#cbMenuCard");
      var menuList = page.querySelector("#cbMenuItems");
      var menuCount = page.querySelector("#cbMenuCount");
      var items = Array.isArray(record.items) ? record.items : (Array.isArray(record.menu_items) ? record.menu_items : []);
      if (menuList) menuList.replaceChildren();
      if (menuCount) menuCount.textContent = items.length ? items.length + " Item" + (items.length === 1 ? "" : "s") + " Ordered" : "";
      if (menuCard) menuCard.hidden = !items.length;
      items.forEach(function (item) {
        var row = document.createElement("tr");
        var categoryCell = document.createElement("td");
        var category = asText(first(item, ["category", "food_category"]));
        if (category) categoryCell.appendChild(make("span", "av-d-cat", category));
        else categoryCell.textContent = "—";
        row.appendChild(categoryCell);

        var nameCell = make("td", "av-d-item", asText(first(item, ["name", "item_name", "item_name_snapshot"])) || "Menu item");
        row.appendChild(nameCell);

        var servingCell = make("td", "av-d-qty");
        var quantity = amount(first(item, ["quantity", "qty"]));
        var serving = crmDeduplicateServingText(first(item, ["serving_option", "serving_size", "serving_option_snapshot"]));
        servingCell.textContent = ["× " + quantity.toLocaleString("en-PH", { maximumFractionDigits: 3 }), serving].filter(Boolean).join(" · ");
        row.appendChild(servingCell);

        var priceCell = make("td", "av-d-details av-d-price");
        priceCell.textContent = money(first(item, ["unit_price"])) + " each · " + money(first(item, ["subtotal", "line_total", "amount"])) + " total";
        row.appendChild(priceCell);
        menuList.appendChild(row);
      });
    }

    function amount(value) {
      var parsed = typeof value === "number" ? value : Number(String(value || "").replace(/[^\d.-]/g, ""));
      return Number.isFinite(parsed) ? parsed : 0;
    }

    function money(value) {
      return "₱" + amount(value).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function renderPayment(record) {
      var payment = record.payment || record.payment_details || {};
      if (Array.isArray(record.payments) && record.payments.length) payment = record.payments[record.payments.length - 1];
      var paymentStatus = asText(first(payment, ["status", "payment_status"]) || first(record, ["payment_status"]));
      var normalized = paymentStatus.toLowerCase();
      // "Unpaid" / "Partial" must not count as paid (the word "paid" is inside "unpaid")
      var verified = payment.verified === true || payment.is_verified === true ||
        (!/un-?paid|partial|pending|balance/.test(normalized) && /verified|confirmed|paid|complete/.test(normalized));
      var balanceLeft = amount(payment.remaining_balance !== undefined && payment.remaining_balance !== null ? payment.remaining_balance : 0);
      var isCompleted = /complete/i.test(asText(first(record, ["status", "booking_status"])));
      var hasPendingRequest = !!(record.payment_request && /pending/i.test(asText(record.payment_request.status)));
      var owesAfterEvent = balanceLeft > 0 && isCompleted;
      var icon = page.querySelector("#cbPaymentIcon i");
      if (owesAfterEvent && !hasPendingRequest) {
        setText("cbPaymentBannerTitle", "Balance due");
        setText("cbPaymentBannerText", "Your event is done, but " + money(balanceLeft) + " is still unpaid. Our catering team will send you a payment request, or you can message them in your Inbox.");
      } else {
        setText("cbPaymentBannerTitle", verified ? "Payment Confirmed" : paymentStatus || "Payment status unavailable");
        setText("cbPaymentBannerText", verified
          ? "Your deposit payment has been verified."
          : (paymentStatus ? "Payment status: " + paymentStatus + "." : "No payment information is available yet."));
      }
      setText("cbPaymentVerifiedAt", first(payment, ["verified_at", "payment_date", "paid_at"]), "");
      if (icon) icon.className = (verified && !owesAfterEvent) ? "bi bi-check-lg" : "bi bi-info-circle";

      var total = amount(first(payment, ["total_amount", "booking_total", "total"]) ||
        first(record, ["total_amount", "booking_total", "quoted_total"]));
      var deposit = amount(first(payment, ["deposit_amount", "deposit"]) || first(record, ["deposit_amount"]));
      var quoteDepositRate = Number(record.quotation && record.quotation.deposit_rate);
      if (!deposit && total && Number.isFinite(quoteDepositRate)) deposit = total * quoteDepositRate / 100;
      var paid = amount(first(payment, ["paid_amount", "amount_paid", "amount"]));
      if (!paid && verified) paid = deposit;
      var givenPercent = first(payment, ["percent_paid", "payment_percent"]);
      var percent = givenPercent !== "" ? amount(givenPercent) : (total ? paid / total * 100 : 0);
      percent = Math.max(0, Math.min(100, percent));

      setText("cbDepositAmount", money(deposit));
      setText("cbPaymentMethod", first(payment, ["method", "payment_method"]));
      setText("cbPaymentDate", first(payment, ["payment_date", "paid_at"]));
      setText("cbPaidAmount", money(paid));
      setText("cbTotalAmount", money(total));
      setText("cbPaymentProgressLabel", percent >= 100 ? "Paid in full" : (paid > 0 ? "Deposit Paid" : "No payment recorded"));
      setText("cbPaymentPercent", percent + "%");
      var bar = page.querySelector("#cbPaymentProgressBar");
      var progress = page.querySelector("#cbPaymentProgress");
      if (bar) bar.style.width = percent + "%";
      if (progress) progress.setAttribute("aria-valuenow", String(percent));
      renderPayRequest(record);
      renderAwaitingBalance(record, { paid: paid, total: total, percent: percent, hasPendingRequest: hasPendingRequest, owesAfterEvent: owesAfterEvent });

      var historyCard = page.querySelector("#cbPaymentHistoryCard");
      var historyList = page.querySelector("#cbPaymentHistory");
      var history = Array.isArray(record.payment_history) ? record.payment_history : [];
      if (historyList) historyList.replaceChildren();
      if (historyCard) historyCard.hidden = !history.length;
      history.forEach(function (entry) {
        var row = document.createElement("li");
        row.className = "cb-payment-history-item";
        var copy = document.createElement("div");
        copy.className = "cb-payment-history-copy";
        var title = document.createElement("strong");
        title.textContent = (asText(entry.type) || "Payment") + " · " + (asText(entry.status) || "Status unavailable");
        var meta = document.createElement("span");
        var dateValue = asText(first(entry, ["paid_at", "created_at"]));
        var dateText = dateValue;
        if (dateValue) {
          var parsedDate = new Date(dateValue.replace(" ", "T"));
          if (!Number.isNaN(parsedDate.getTime())) dateText = parsedDate.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
        }
        meta.textContent = [asText(entry.method), dateText, asText(entry.reference) ? "Ref. " + asText(entry.reference) : ""].filter(Boolean).join(" · ");
        copy.append(title, meta);
        var total = document.createElement("strong");
        total.className = "cb-payment-history-total";
        total.textContent = money(entry.amount);
        row.append(copy, total);
        historyList.appendChild(row);
      });
    }

    /* "Request Full Payment" from the sales staff: a payment banner (same classes as the Payment tab banner) with a Pay Now button.
       Put <div id="cbPayRequest"></div> in customer-bookings.html to choose where it appears; otherwise it is added after the progress bar. */
    function renderPayRequest(record) {
      var host = page.querySelector("#cbPayRequest");
      if (!host) {
        var anchor = page.querySelector("#cbPaymentProgress");
        if (!anchor) return;
        host = document.createElement("div");
        host.id = "cbPayRequest";
        anchor.insertAdjacentElement("afterend", host);
      }
      /* Inside the Full Payment Status card the request goes LAST: percent -> bar -> paid / total -> request + Pay Now */
      var payCard = host.closest(".cb-full-payment");
      if (payCard && host.parentNode !== payCard) payCard.appendChild(host);
      host.replaceChildren();
      var req = record && record.payment_request;
      if (!req || req.status !== "Pending") { host.hidden = true; return; }
      host.hidden = false;
      var banner = document.createElement("div");
      banner.className = "cb-payment-banner";
      var icon = document.createElement("span");
      icon.className = "cb-payment-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<i class="bi bi-cash-coin"></i>';
      var body = document.createElement("div");
      var title = document.createElement("strong");
      title.textContent = "Full payment requested";
      var text = document.createElement("p");
      text.textContent = "Please pay your remaining balance of " + money(req.amount) + (req.due_label ? " by " + req.due_label : "") + "." + (req.is_overdue ? " This payment is overdue." : "") + (req.note ? " Note from the catering team: " + req.note : "");
      body.append(title, text);
      if (req.pay_url) {   // hint for a customer who changes her mind on the Xendit page
        var payHint = document.createElement("small");
        payHint.className = "cb-pay-hint";
        payHint.style.cssText = "display:block;margin-top:4px;opacity:.75";
        payHint.textContent = "Changed your mind? On the Xendit page, press your browser's Back button or close the page. Nothing is charged until you pay.";
        body.append(payHint);
      }
      banner.append(icon, body);
      if (req.pay_url) {
        var pay = document.createElement("button");
        pay.type = "button";
        pay.className = "btn modal-btn-save cb-pay-now"; // shared green button (same look as Save / Send / View Details)
        pay.textContent = "Pay Now";
        pay.addEventListener("click", function () { window.location.href = req.pay_url; });
        banner.append(pay);
      }
      host.append(banner);
    }

    /* "Awaiting Balance Payment Request": deposit is paid, the sales staff has NOT sent the Request Full Payment yet.
       A second card (same .cb-payment-banner + .cb-payment-icon classes) is placed right under the status banner (Partially Paid).
       It disappears when a payment request is pending (the Pay Now banner takes over), when paid in full, or when nothing is paid yet. */
    function renderAwaitingBalance(record, info) {
      var old = page.querySelector("#cbAwaitBalance");
      if (old) old.remove();
      if (!record) return;
      if (!info || !(info.paid > 0) || info.percent >= 100 || info.hasPendingRequest || info.owesAfterEvent) return;
      if (/cancel|declin|reject/i.test(asText(first(record, ["status", "booking_status"])))) return;
      var statusBanner = page.querySelector("#cbPaymentBannerTitle");
      statusBanner = statusBanner && statusBanner.closest(".cb-payment-banner");
      if (!statusBanner) return;
      var card = document.createElement("div");
      card.id = "cbAwaitBalance";
      card.className = "cb-payment-banner cb-await-banner";
      card.setAttribute("role", "status");
      var icon = document.createElement("span");
      icon.className = "cb-payment-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<i class="bi bi-info-circle"></i>';
      var body = document.createElement("div");
      body.className = "cb-await-body";
      var title = document.createElement("strong");
      title.textContent = "Awaiting Balance Payment Request";
      var text = document.createElement("p");
      text.textContent = "Your " + Math.round(info.percent) + "% deposit has been verified. Our catering team will send your remaining balance payment request and deadline once they are ready. Please wait for the payment instructions before proceeding.";
      var hint = document.createElement("p");
      hint.className = "cb-await-hint";
      hint.textContent = "You\u2019ll be notified when the balance payment request becomes available.";
      body.append(title, text, hint);
      card.append(icon, body);
      statusBanner.insertAdjacentElement("afterend", card);
    }

    /* Xendit sends the customer back here after a "Request Full Payment": ?pay=balance_success|balance_cancelled|balance_pending|balance_review|balance_error (&msg=...) */
    function handleBalanceReturn() {
      var params;
      try { params = new URLSearchParams(window.location.search); } catch (e) { return; }
      var result = params.get("pay") || "";
      if (result.indexOf("balance_") !== 0) return;
      var messages = {
        balance_success: "Payment received. Thank you! Your booking has been updated.",
        balance_cancelled: "Payment cancelled. You can pay anytime with the Pay Now button.",
        balance_pending: "We are still waiting for Xendit to confirm your payment. Please refresh this page in a moment.",
        balance_review: "We received your payment, but our team needs to review it. We will contact you shortly.",
        balance_error: params.get("msg") || "We could not start that payment. Please contact the catering team."
      };
      var toastText = messages[result] || "";
      var toastType = result === "balance_success" ? "success" : (result === "balance_cancelled" ? "info" : (result === "balance_pending" || result === "balance_review" ? "warning" : "error"));
      if (window.crmToast) {
        window.crmToast(toastText, toastType, { duration: 4500 });   // same white pop-up as My Inquiries
      } else {   // toast.js did not load: keep the old green bar so the customer still sees the message
        var banner = document.createElement("div");
        banner.className = "cb-banner";
        banner.setAttribute("role", "status");
        banner.textContent = toastText;
        page.insertBefore(banner, page.firstChild);
        setTimeout(function () { if (banner.parentNode) banner.remove(); }, 12000);
      }
      params.delete("pay");
      params.delete("msg");
      var qs = params.toString();
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, "", window.location.pathname + (qs ? "?" + qs : "") + window.location.hash);
      }
    }

    function resetEmpty() {
      page.setAttribute("data-cb-view", "empty");
      if (count) count.textContent = "0 bookings";
      if (layout) layout.hidden = true;
      if (emptyState) emptyState.hidden = false;
      if (listState) listState.hidden = true;
      if (title) title.textContent = "Booking Overview";
      if (reference) { reference.textContent = ""; reference.hidden = true; }
      if (status) status.textContent = "—";
      renderSteps({});
      renderDetails({});
      renderPayment({});
      if (bookingIdInput) bookingIdInput.value = "";
      clearFeedbackImages();
      if (comments) {
        comments.value = "";
      }
      setFeedbackEnabled(false);
      setFeedbackReadOnly(null);
      syncFeedbackTab(null);
      if (commentsCount) commentsCount.textContent = "0 / 1,000";
      updateRating(0);
      showFeedbackMessage("Select a booking before submitting feedback.", "");
    }

    function selectBooking(record, index, mobileDetail) {
      if (feedbackSubmitting) return;
      // phones: "detail" shows the booking, "booking" keeps the list on screen
      page.setAttribute("data-cb-view", mobileDetail ? "detail" : "booking");
      listState.hidden = true;
      page.querySelectorAll(".cb-booking-button").forEach(function (button) {
        var active = Number(button.getAttribute("data-cb-index")) === index;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      var eventName = first(record, ["event_name", "booking_name", "title", "event_type"]);
      if (title) title.textContent = asText(eventName) || "Booking Details";
      var bookingRef = asText(first(record, ["booking_ref", "booking_reference", "reference"]));
      if (reference) {
        reference.textContent = bookingRef ? "Booking reference · " + bookingRef : "";
        reference.hidden = !bookingRef;
      }
      if (status) status.textContent = asText(first(record, ["status", "booking_status"])) || "—";
      var bannerEl = status && status.closest(".cb-banner");
      if (bannerEl) bannerEl.classList.toggle("is-negative", /cancel|declin/i.test(asText(first(record, ["status", "booking_status"]))));   // red banner for cancelled bookings
      renderSteps(record);
      renderDetails(record);
      renderPayment(record);
      syncFeedbackTab(record);

      var id = asText(first(record, ["booking_id", "id"]));
      var feedback = record.feedback || {};
      var rating = Number(first(feedback, ["rating", "stars"]) || first(record, ["feedback_rating"])) || 0;
      var priorComments = asText(first(feedback, ["comments", "comment"]) || first(record, ["feedback_comments"]));
      if (bookingIdInput) bookingIdInput.value = id;
      if (comments) {
        comments.value = priorComments;
      }
      clearFeedbackImages();
      var alreadyRated = rating > 0;
      var isCompleted = Boolean(id) && isCompletedBooking(record);
      setFeedbackEnabled(isCompleted && !alreadyRated);
      setFeedbackReadOnly(alreadyRated ? feedback : null);
      if (commentsCount) commentsCount.textContent = comments ? comments.value.length.toLocaleString("en-PH") + " / 1,000" : "0 / 1,000";
      updateRating(rating);
      if (alreadyRated && isCompleted) {
        showFeedbackMessage("Feedback already submitted.", "success");
      } else {
        showFeedbackMessage(id ? "" : "This booking does not include a booking_id yet.", "");
        if (submitButton) { submitButton.textContent = "Submit Feedback"; }
      }
    }

    function render(rows, preferredId) {
      while (list.firstChild) list.removeChild(list.firstChild);
      if (count) count.textContent = rows.length + (rows.length === 1 ? " booking" : " bookings");
      if (!rows.length) {
        resetEmpty();
        return;
      }
      if (emptyState) emptyState.hidden = true;
      if (layout) layout.hidden = false;
      listState.hidden = true;
      rows.forEach(function (record, index) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "cb-booking-button";
        if (/cancel|declin/i.test(asText(first(record, ["status", "booking_status"])))) button.classList.add("is-negative");   // red accent for cancelled bookings
        button.setAttribute("data-cb-index", String(index));
        button.setAttribute("aria-pressed", "false");
        var copy = document.createElement("span");
        copy.className = "cb-booking-copy";
        var name = document.createElement("span");
        name.className = "cb-booking-name";
        name.textContent = asText(first(record, ["event_name", "booking_name", "title", "event_type"])) || "Booking";
        copy.appendChild(name);
        var meta = document.createElement("span");
        meta.className = "cb-booking-meta";
        var date = document.createElement("span");
        date.textContent = asText(first(record, ["schedule", "event_schedule", "event_date", "date"])) || "—";
        meta.appendChild(date);
        var bookingRef = asText(first(record, ["booking_ref", "booking_reference", "reference"]));
        if (bookingRef) {
          var reference = document.createElement("span");
          reference.className = "cb-booking-ref-short";
          reference.textContent = bookingRef;
          meta.appendChild(reference);
        }
        var bookingStatus = asText(first(record, ["status", "booking_status"]));
        var bookingStage = bookingPhase(record);
        meta.appendChild(phaseTag(bookingStage, [bookingStatus || "Upcoming event", bookingStatus || "Event finished", bookingStatus || "Cancelled"]));
        if (showsGuests(record)) {
          var guests = document.createElement("span");
          guests.textContent = asText(first(record, ["expected_guests", "guest_count", "guests", "pax"])) + " guests";
          meta.appendChild(guests);
        }
        copy.appendChild(meta);
        var arrow = document.createElement("i");
        arrow.className = "bi bi-chevron-right cb-booking-arrow";
        arrow.setAttribute("aria-hidden", "true");
        button.appendChild(copy);
        button.appendChild(arrow);
        var item = document.createElement("li");
        item.appendChild(button);
        list.appendChild(item);
      });
      var index = 0;
      var matched = false;
      if (preferredId) {
        var match = rows.findIndex(function (record) {
          return ["booking_id", "id", "booking_ref", "reference"].some(function (key) {   // a booking id or a booking reference
            return asText(first(record, [key])) === String(preferredId);
          });
        });
        if (match < 0) {   // the Home card had no booking id: fall back to the event name
          match = rows.findIndex(function (record) {
            return asText(first(record, ["event_title", "event_name", "title", "name"])).toLowerCase() === String(preferredId).toLowerCase();
          });
        }
        if (match >= 0) { index = match; matched = true; }
      }
      var openFeedback = matched && wantFeedbackId !== "" && String(preferredId) === wantFeedbackId;
      if (preferredId && !matched) {
        if (typeof window.crmNavigationUnavailable === "function") window.crmNavigationUnavailable("booking");
        return;
      }
      selectBooking(rows[index], index, openFeedback || (matched && wantDetail));
      wantDetail = false;
      var chosenBtn = list.querySelector(".cb-booking-button.is-active");
      if (matched && chosenBtn && chosenBtn.scrollIntoView) chosenBtn.scrollIntoView({ block: "nearest" });
      if (openFeedback) { openFeedbackTab(); wantFeedbackId = ""; }
    }

    function load(preferredId) {
      if (!records.length) {
        page.setAttribute("data-cb-view", "loading");
        if (layout) layout.hidden = true;
        if (emptyState) emptyState.hidden = true;
      }
      showListMessage("Loading your bookings...", false);
      fetchBookings()
        .then(function (json) {
          if (!Array.isArray(json.bookings)) throw new Error("The bookings service returned an invalid booking list.");
          var rows = json.bookings;
          rows = sortBookings(rows);   // cancelled last, earliest event date first
          records = rows;
          render(rows, preferredId);
        })
        .catch(function (error) {
          console.warn("Bookings are not available yet:", error);
          if (!records.length) {
            page.setAttribute("data-cb-view", "error");
            if (layout) layout.hidden = true;
            if (emptyState) emptyState.hidden = true;
            showListMessage(error && error.message ? error.message : "Bookings could not be loaded. Please try again.", true);
          } else {
            listState.hidden = true;
          }
        });
    }

    list.addEventListener("click", function (event) {
      if (feedbackSubmitting) return;
      var button = event.target.closest ? event.target.closest(".cb-booking-button") : null;
      if (!button) return;
      var index = Number(button.getAttribute("data-cb-index"));
      if (records[index]) selectBooking(records[index], index, true);
    });

    var cbBack = page.querySelector("#cbBack");
    if (cbBack) cbBack.addEventListener("click", function () {
      page.setAttribute("data-cb-view", "booking");
      var body = document.querySelector(".content-body");
      if (body) body.scrollTop = 0;
    });
    var cbStartInquiry = page.querySelector("#cbStartInquiry");
    if (cbStartInquiry) cbStartInquiry.addEventListener("click", function () {
      try {
        sessionStorage.setItem("crmOpenInquiryWizardOnce", "1");
        sessionStorage.removeItem("crmOpenBookingId");
        sessionStorage.removeItem("crmOpenBookingTab");
      } catch (error) {
        console.warn("Could not save the inquiry navigation state.", error);
      }
      var inquiryLink = document.querySelector(".sidebar-nav a[onclick*=\"customer-inquiries.html\"]");
      if (inquiryLink) inquiryLink.click();
      else if (typeof window.loadPage === "function") window.loadPage("customer-inquiries.html");
      else console.error("The CRM page loader is unavailable; the inquiry page could not be opened.");
    });

    page.querySelectorAll("[data-tab-target]").forEach(function (tab) {
      tab.addEventListener("click", function () {
        var target = page.querySelector(tab.getAttribute("data-tab-target"));
        if (!target) return;
        page.querySelectorAll("[data-tab-target]").forEach(function (item) {
          var active = item === tab;
          item.classList.toggle("is-active", active);
          item.setAttribute("aria-selected", String(active));
          item.tabIndex = active ? 0 : -1;
        });
        page.querySelectorAll(".cb-tab-panel").forEach(function (panel) {
          panel.hidden = panel !== target;
        });
      });
    });

    if (stars) {
      stars.addEventListener("click", function (event) {
        var star = event.target.closest ? event.target.closest("[data-cb-rating]") : null;
        if (!star || star.disabled) return;
        updateRating(star.getAttribute("data-cb-rating"));
        showFeedbackMessage("", "");
      });
      stars.addEventListener("mouseover", function (event) {
        var star = event.target.closest ? event.target.closest("[data-cb-rating]") : null;
        if (!star || star.disabled) return;
        var preview = Number(star.getAttribute("data-cb-rating"));
        stars.querySelectorAll("[data-cb-rating]").forEach(function (item) {
          item.classList.toggle("is-preview", Number(item.getAttribute("data-cb-rating")) <= preview);
        });
      });
      stars.addEventListener("mouseleave", function () {
        stars.querySelectorAll("[data-cb-rating]").forEach(function (item) { item.classList.remove("is-preview"); });
      });
    }

    if (comments && commentsCount) {
      comments.addEventListener("input", function () {
        commentsCount.textContent = comments.value.length.toLocaleString("en-PH") + " / 1,000";
      });
    }

    if (imageInput) {
      imageInput.addEventListener("change", function () {
        var incoming = Array.from(imageInput.files || []);
        imageInput.value = "";
        if (!incoming.length) return;
        var errors = [];
        var seen = new Set(selectedImages.map(function (file) {
          return [file.name.toLowerCase(), file.size, file.lastModified, file.type].join("|");
        }));
        incoming.forEach(function (file) {
          var issue = feedbackImageError(file);
          if (issue) { errors.push(issue); return; }
          var key = [file.name.toLowerCase(), file.size, file.lastModified, file.type].join("|");
          if (seen.has(key)) { errors.push(file.name + " is already selected."); return; }
          if (selectedImages.length >= MAX_FEEDBACK_ATTACHMENTS) { errors.push("You can attach up to 4 files."); return; }
          seen.add(key);
          selectedImages.push(file);
        });
        renderImagePreviews();
        if (errors.length) showImageMessage(errors.join(" "), "error");
        else showImageMessage(selectedImages.length + " of 4 files selected.", "success");
      });
    }

    if (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (feedbackSubmitting) return;
        var bookingId = bookingIdInput ? bookingIdInput.value.trim() : "";
        var rating = ratingInput ? Number(ratingInput.value) : 0;
        if (!bookingId) {
          showFeedbackMessage("Select a booking before submitting feedback.", "error");
          return;
        }
        if (rating < 1 || rating > 5) {
          showFeedbackMessage("Choose a star rating before submitting.", "error");
          return;
        }
        var data = new FormData(form);
        data.set("booking_id", bookingId);
        data.set("rating", String(rating));
        data.delete("feedback_images[]");
        selectedImages.forEach(function (file) {
          data.append("feedback_images[]", file, file.name);
        });
        feedbackSubmitting = true;
        setFeedbackEnabled(false);
        if (submitButton) submitButton.textContent = "Submitting feedback...";
        showFeedbackMessage("Submitting feedback...", "");
        fetch(API + "?action=submit_feedback", {
          method: "POST",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          body: data
        })
          .then(parseResponse)
          .then(function (json) {
            var feedback = json.feedback || {};
            records.forEach(function (record) {
              if (asText(first(record, ["booking_id", "id"])) === bookingId) record.feedback = feedback;
            });
            clearFeedbackImages();
            setFeedbackEnabled(false);
            updateRating(feedback.rating || rating);
            setFeedbackReadOnly(feedback);
            if (window.crmToast) window.crmToast("Feedback Submitted Successfully", "success", { duration: 4500 });
          })
          .catch(function (error) {
            console.error("Feedback submission failed:", error);
            showFeedbackMessage(error.message || "Unable to submit feedback. Please try again.", "error");
          })
          .finally(function () {
            feedbackSubmitting = false;
            if (submitButton && !form.hidden) {
              setFeedbackEnabled(true);
              submitButton.textContent = "Submit Feedback";
            }
          });
      });
    }

    // Console testing: crmRenderBookingsPage([ {...}, {...} ])
    window.crmRenderBookingsPage = function (rows) { records = Array.isArray(rows) ? sortBookings(rows) : []; render(records, ""); };
    handleBalanceReturn();
    // Coming from the inbox "Rate Now" card: open that booking on its Feedback tab.
    var wantFeedbackId = "";
    try {
      wantFeedbackId = sessionStorage.getItem("crmOpenFeedbackBooking") || "";
      sessionStorage.removeItem("crmOpenFeedbackBooking");
    } catch (error) { wantFeedbackId = ""; }
    // Coming from the bell: the "How was your event?" notification also opens that booking on its Feedback tab.
    if (!wantFeedbackId && window.crmPendingFeedbackBookingRef) wantFeedbackId = String(window.crmPendingFeedbackBookingRef);
    window.crmPendingFeedbackBookingRef = null;
    var wantBookingRef = window.crmPendingBookingRef || "";
    window.crmPendingBookingRef = null;
    var wantDetail = !!window.crmPendingBookingDetail;   // from the Inbox "View Payment Details" button
    window.crmPendingBookingDetail = false;
    // Coming from Home "Payment Details": open the Payment tab.
    var wantTab = "";
    try {
      wantTab = sessionStorage.getItem("crmOpenBookingTab") || "";
      sessionStorage.removeItem("crmOpenBookingTab");
    } catch (error) { wantTab = ""; }
    if (wantTab && !wantFeedbackId) {
      var wantedTabButton = page.querySelector('[data-tab-target="' + wantTab + '"]');
      if (wantedTabButton) wantedTabButton.click();
    }
    // Coming from the Home booking card: select that booking in the list.
    var wantBookingId = "";
    try {
      wantBookingId = sessionStorage.getItem("crmOpenBookingId") || "";
      /* keep it for a few seconds: the Home card's retry timers may still need it, then clear it so it never goes stale */
      if (wantBookingId) setTimeout(function () { try { sessionStorage.removeItem("crmOpenBookingId"); } catch (e) { /* ignore */ } }, 4000);
    } catch (error) { wantBookingId = ""; }
    /* Home -> "View Booking Details" / "Payment Details" when this page was already loaded (so the code above did not run again):
       select the booking the Home card showed. Home calls this right after it opens My Bookings. */
    window.crmApplyHomeBookingSelection = function () {
      if (!page.isConnected || !records.length) return false;
      if (page.offsetParent === null && page.getClientRects().length === 0) return false;   // old / hidden copy of the page: leave the choice for the visible one
      var id = "", tab = "";
      try { id = sessionStorage.getItem("crmOpenBookingId") || ""; tab = sessionStorage.getItem("crmOpenBookingTab") || ""; } catch (error) { return false; }
      if (!id) return false;
      var idx = records.findIndex(function (record) { return asText(first(record, ["booking_id", "id"])) === String(id); });
      if (idx < 0) idx = records.findIndex(function (record) { return asText(first(record, ["event_title", "event_name", "title", "name"])).toLowerCase() === String(id).toLowerCase(); });
      if (idx < 0) return false;
      try { sessionStorage.removeItem("crmOpenBookingTab"); } catch (error) { /* ignore */ }
      selectBooking(records[idx], idx, false);
      var activeBtn = page.querySelector(".cb-booking-button.is-active");   // make sure the chosen booking is visible in the list
      if (activeBtn && activeBtn.scrollIntoView) activeBtn.scrollIntoView({ block: "nearest" });
      var tabButton = tab ? page.querySelector('[data-tab-target="' + tab + '"]') : page.querySelector("[data-tab-target]");
      if (tabButton) tabButton.click();
      return true;
    };
    load(wantFeedbackId || wantBookingId || wantBookingRef);
  }

  function scan() {
    document.querySelectorAll("#cbPage").forEach(init);
  }

  function start() {
    scan();
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();

/* ---------- Customer My Inquiries page (API-backed; no sample records) ---------- */
(function () {
  "use strict";

  /* My Inquiries order: cancelled ones last, the rest keep the server order. */
  function listText(record, keys) {
    for (var i = 0; i < keys.length; i++) {
      var v = record && record[keys[i]];
      if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
    }
    return "";
  }
  /* Phase of an inquiry: 0 = upcoming event, 1 = event date has passed, 2 = cancelled.
     (Stage "Completed" on an inquiry only means the deposit was paid and the booking exists, so it is NOT "finished".) */
  function inquiryDay(r) { var m = /^(\d{4}-\d{2}-\d{2})/.exec(listText(r, ["event_date", "date"])); return m ? m[1] : ""; }
  function inquiryPhase(r) {
    if (/declin|cancel/i.test(listText(r, ["status", "inquiry_status", "stage"]))) return 2;
    var d = new Date(), today = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    var day = inquiryDay(r);
    return day && day < today ? 1 : 0;
  }
  function inquiryPhaseLabels(r) {
    if (r && r.booking) return ["Booking linked", "Booking linked", "Cancelled"];
    return ["Upcoming", "Date passed", "Cancelled"];
  }
  /* Order of My Inquiries (strict, whatever the event date):
       0 New Inquiry
       1 In Progress (incl. In Discussion, Quotation Preparation)
       2 Quotation Sent (incl. Negotiation)
       -- these three keep the server order (newest submitted first) --
       3 other upcoming inquiries (Submitted, Quotation Accepted, ...), earliest event first
       4 date passed (most recent first)
       5 Converted to Booking, earliest event first
       6 cancelled */
  function inquiryGroup(r) {
    if (inquiryPhase(r) === 2) return 6;                                   // cancelled inquiries always last
    if (r && r.booking) return 5;                                          // "Converted to Booking" comes after every active inquiry
    var s = listText(r, ["stage", "status", "inquiry_status"]).toLowerCase();
    if (/new inquiry/.test(s)) return 0;
    if (/in progress|in discussion|quotation prep/.test(s)) return 1;
    if (/quotation sent|negotiation/.test(s)) return 2;
    return inquiryPhase(r) === 1 ? 4 : 3;
  }
  function sortInquiries(rows) {
    return rows.map(function (r, i) { return { r: r, i: i, k: inquiryGroup(r), d: inquiryDay(r) || "9999-99-99" }; }).sort(function (a, b) {
      if (a.k !== b.k) return a.k - b.k;
      if (a.k <= 2) return a.i - b.i;                                       // first three groups: server order
      if (a.d !== b.d) return a.k === 4 ? (a.d < b.d ? 1 : -1) : (a.d < b.d ? -1 : 1);   // date passed: most recent first; others: earliest first (converted + cancelled too)
      return a.i - b.i;
    }).map(function (x) { return x.r; });
  }

  if (window.__crmInquiryListLoaded) return;
  window.__crmInquiryListLoaded = true;

  var API = "customer-inquiries-api.php";
  var PAY_API = "xendit-api.php";   // xendit deposit payment (create_checkout)
  var STEP_LABELS = ["Submitted", "Under Review", "Quotation Sent", "Quotation Accepted", "Deposit Verified", "Booking Confirmed"];

  function asText(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "object") {
      if (value.name !== undefined) return String(value.name);
      if (value.label !== undefined) return String(value.label);
      return "";
    }
    return String(value);
  }

  function firstValue(object, keys) {
    for (var i = 0; i < keys.length; i++) {
      var value = object && object[keys[i]];
      if (value !== null && value !== undefined && value !== "") return value;
    }
    return "";
  }

  function parseResponse(response) {
    return response.text().then(function (text) {
      var json;
      try { json = text ? JSON.parse(text) : {}; }
      catch (error) {
        if (!response.ok) {
          throw new Error("Inquiry API request failed (HTTP " + response.status + "). Check customer-inquiries-api.php and its path.");
        }
        throw new Error("The inquiry service returned an invalid response.");
      }
      if (!response.ok) {
        throw new Error((json && json.message) || "Inquiry API request failed (HTTP " + response.status + ").");
      }
      if (!json || typeof json !== "object") throw new Error("The inquiry service returned an invalid response.");
      if (json.success === false) throw new Error(json.message || "Unable to load your inquiries.");
      return json;
    });
  }
  function empty(element) {
    while (element && element.firstChild) element.removeChild(element.firstChild);
  }

  function make(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function initInquiryListPage(page) {
    if (!page || page.getAttribute("data-ci-ready") === "1") return;
    var state = page.querySelector("#ciState");
    var layout = page.querySelector("#ciLayout");
    var list = page.querySelector("#ciList");
    var inquiryCount = page.querySelector("#ciInquiryCount");
    var detail = page.querySelector("#ciDetail");
    var emptyState = page.querySelector("#ciEmptyState");
    var back = page.querySelector("#ciBack");
    var heroTitle = page.querySelector("#ciHeroTitle");
    var heroDescription = page.querySelector("#ciHeroDescription");
    var heroReference = page.querySelector("#ciInquiryReference");
    var heroStatus = page.querySelector("#ciHeroStatus");
    var eventStrip = page.querySelector("#ciEventStrip");
    var stepper = page.querySelector("#ciStepper");
    var detailsPanel = page.querySelector("#ciPanelDetails");
    var quotePanel = page.querySelector("#ciPanelQuote");
    var detailsTab = page.querySelector("#ciTabDetails");
    var quoteTab = page.querySelector("#ciTabQuote");
    if (!state || !layout || !list || !detail) return;

    page.setAttribute("data-ci-ready", "1");
    page.setAttribute("data-ci-view", "list");
    var inquiries = [];
    var csrfToken = "";   // sent with Accept / Cancel of a quotation
    var keepIndex = -1;    // after answering a quotation, reload the list but stay on the same inquiry + Quotation tab
    var keepKey = "";      // ...found again by its id / reference, because the list is re-sorted (a cancelled inquiry moves to the bottom)
    function inquiryKey(record) {
      var id = firstValue(record, ["lead_id", "inquiry_id", "id"]);
      if (id !== undefined && id !== null && String(id) !== "") return "id:" + String(id);
      var ref = firstValue(record, ["inquiry_ref", "reference", "inquiry_reference"]);
      return ref ? "ref:" + String(ref) : "";
    }
    var keepTab = "";

    function showState(message, isError, canRetry) {
      empty(state);
      state.classList.toggle("is-error", !!isError);
      state.appendChild(document.createTextNode(message));
      if (canRetry) {
        state.appendChild(document.createElement("br"));
        var retry = make("button", "ci-btn-outline mt-3", "Try again");
        retry.type = "button";
        retry.addEventListener("click", loadInquiries);
        state.appendChild(retry);
      }
      state.hidden = false;
      layout.hidden = inquiries.length === 0;
      page.setAttribute("data-ci-view", inquiries.length ? "list" : "empty");
    }

    function showToast(message, ms) {
      var type = arguments.length > 2 ? arguments[2] : "success";
      if (window.crmToast) window.crmToast(message, type, { duration: ms || 4500 });
      else console.error("CRM toast component was not loaded before customer actions.");
    }

    function renderSteps(record) {
      empty(stepper);
      if (!stepper) return;
      var progress = Number(firstValue(record, ["progress_step", "current_step"]));
      if (/declin|cancel/i.test(asText(firstValue(record, ["status", "stage"])))) { stepper.hidden = true; return; }
      if (!Number.isInteger(progress) || progress < 1) progress = 1;
      if (record.booking) progress = 6;
      else if (record.quotation && record.quotation.status === "Accepted") progress = 4;
      else if (record.quotation && record.quotation.status === "Sent") progress = 3;
      progress = Math.min(progress, 6);
      empty(stepper);
      stepper.hidden = false;
      STEP_LABELS.forEach(function (label, index) {
        var number = index + 1;
        var item = make("li", "ci-step");
        item.classList.add(number < progress ? "is-done" : number === progress ? "is-current" : "is-todo");
        var node = make("span", "ci-node", number < progress ? "✓" : String(number));
        var caption = make("span", "ci-step-label", label);
        item.appendChild(node);
        item.appendChild(caption);
        if (number === progress) item.setAttribute("aria-current", "step");
        stepper.appendChild(item);
      });
    }

    function appendMeta(dl, label, value, wide) {
      var text = Array.isArray(value) ? value.map(asText).filter(Boolean).join(", ") : asText(value);
      if (!text) return;
      var item = make("div", "ci-meta-item" + (wide ? " is-wide" : ""));
      item.appendChild(make("dt", "", label));
      item.appendChild(make("dd", "", text));
      dl.appendChild(item);
    }

    /* ---- Details tab: same labels, classes and layout as the sales staff "View Details" (av-d-* in all-pages.css) ---- */
    function fmtDay(value) {
      var text = asText(value);
      if (!text) return "";
      var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
      var d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(text);
      if (isNaN(d.getTime())) return text;
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    }

    function avField(label, value, cls) {
      var box = make("div");
      box.appendChild(make("span", "av-d-label", label));
      box.appendChild(make("span", "av-d-value" + (cls ? " " + cls : ""), asText(value) || "\u2014"));
      return box;
    }

    function avCard(letter, title, right) {
      var card = make("section", "ci-box iq-detail-card av-d-card");
      var head = make("div", "av-d-card-head");
      head.appendChild(make("h3", "iq-section-title", letter + ". " + title));
      if (right) head.appendChild(right);
      card.appendChild(head);
      return card;
    }

    /* selected dishes -> [{ category, name, qty, details }]; accepts menu_items / food_orders / dishes (objects or labels) */
    function dishItems(record, hasPax) {
      var raw = record.dishes || record.selected_dishes;
      var source = [record.menu_items, record.food_orders, record.dishes, record.selected_dishes].find(Array.isArray);
      if (!source && typeof raw === "string") source = raw.split(/\s*,\s*(?!\d{3}\b)/).filter(Boolean);   // keeps "₱1,230.00" in one piece
      return (source || []).map(function (dish) {
        var o = { name: "", tier: "", price: "", pax: "", category: "", qty: "", details: "" };
        if (dish && typeof dish === "object") {
          o.name = asText(firstValue(dish, ["name", "dish_name", "item_name", "title"]));
          o.tier = asText(firstValue(dish, ["tier", "tier_name"]));
          o.price = asText(firstValue(dish, ["price", "price_label"]));
          o.pax = asText(firstValue(dish, ["pax"])).replace(/\s*PAX\s*$/i, "").trim();
          o.category = asText(firstValue(dish, ["category", "food_category", "type"]));
          o.qty = asText(firstValue(dish, ["quantity", "serving", "qty"]));
          o.details = asText(firstValue(dish, ["details", "order_details", "notes", "remarks"]));
        } else {
          var label = asText(dish).trim();
          var m = /^(.*?)\s+-\s+(.*?)\s+\(([^()]*)\)(?:\s+x(\d+))?\s*$/.exec(label);   // "PORK ADOBO - 1/4 KG Portion (₱230.00)"
          if (m) { o.name = m[1]; o.tier = m[2]; o.price = m[3]; if (m[4]) o.qty = "\u00D7 " + m[4]; } else { o.name = label; }
        }
        if (!o.qty && o.pax && hasPax) o.qty = o.pax + " PAX";
        if (!o.details) o.details = [o.tier, o.price].filter(Boolean).join(" \u00B7 ");
        return o;
      }).filter(function (o) { return o.name; });
    }

    function renderDishes(panel, record, hasPax, letter) {
      var items = dishItems(record, hasPax);
      var tag = make("span", "av-d-tag", items.length + " Item" + (items.length === 1 ? "" : "s") + " Requested");
      var card = avCard(letter || "B", "Food Orders", tag);
      if (!items.length) {
        card.appendChild(make("p", "av-d-menu-empty", "No dishes selected."));
        panel.appendChild(card);
        return;
      }
      /* a column is only drawn when at least one dish has something for it (no rows of "—") */
      var cols = [
        { key: "category", label: "Food Category", cls: "" },
        { key: "name", label: "Menu Item / Variety", cls: "av-d-item" },
        { key: "qty", label: "Quantity / Serving", cls: "av-d-qty" },
        { key: "details", label: "Price", cls: "av-d-details" }
      ].filter(function (c) {
        return c.key === "name" || items.some(function (it) { return it[c.key]; });
      });
      var wrap = make("div", "av-d-table-wrap");
      var table = make("table", "av-d-table");
      var thead = document.createElement("thead");
      var hr = document.createElement("tr");
      cols.forEach(function (c) { hr.appendChild(make("th", c.key === "qty" ? "av-d-qty" : (c.key === "details" ? "av-d-price" : ""), c.label)); });
      thead.appendChild(hr);
      table.appendChild(thead);
      var tbody = document.createElement("tbody");
      items.forEach(function (it) {
        var tr = document.createElement("tr");
        cols.forEach(function (c) {
          var td = make("td", c.cls);
          var v = it[c.key];
          if (c.key === "category" && v) td.appendChild(make("span", "av-d-cat", v));
          else td.textContent = c.key === "qty" ? crmDeduplicateServingText(v || "") || "\u2014" : (v || "\u2014");
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
      card.appendChild(wrap);
      panel.appendChild(card);
    }

    function renderDetails(record) {
      if (!detailsPanel) return;
      var detailsContent = page.querySelector("#ciDetailsContent") || detailsPanel;
      empty(detailsContent);
      var arrangement = crmCustomerArrangementLabel(asText(firstValue(record, ["arrangement", "service_arrangement"])));
      var hasPax = /buffet|set-?up|on-?site/i.test(arrangement);
      if (/declin|cancel/i.test(asText(firstValue(record, ["status", "stage"])))) {
        var why = asText(record.decline_reason);
        detailsContent.appendChild(make("div", "ci-note ci-note-negative mb-3", "This inquiry was cancelled" + (why ? ": " + why : ".") + " You are welcome to send a new inquiry anytime."));
      }

      /* A. Event Information (same look as the staff "View Details": av-d-* classes) */
      var info = avCard("A", hasPax ? "Event Information" : "Order Information");
      var grid = make("div", "av-d-grid av-d-grid-3");
      var inquiryRef = asText(firstValue(record, ["inquiry_ref", "reference", "inquiry_reference"]));
      if (inquiryRef) grid.appendChild(avField("Inquiry Reference", inquiryRef));
      if (hasPax) grid.appendChild(avField("Event Name", firstValue(record, ["event_name", "title"]), "is-lg"));
      grid.appendChild(avField(/pick/i.test(arrangement) ? "Pickup Date" : /deliver/i.test(arrangement) ? "Delivery Date" : "Event Date", fmtDay(firstValue(record, ["event_date", "date"]))));
      grid.appendChild(avField("Service Arrangement", arrangement));
      if (record.event_time_display || record.event_time) {
        grid.appendChild(avField(asText(record.event_time_label) || "Event Time", asText(record.event_time_display) || asText(record.event_time)));
      }
      if (hasPax) {
        var pax = asText(firstValue(record, ["pax", "expected_guests"]));
        if (pax) grid.appendChild(avField("Number of Guests", pax + " pax"));
      }
      info.appendChild(grid);

      var split = make("div", "av-d-split");
      var notes = make("div");
      notes.appendChild(make("span", "av-d-label", "Special Requests"));
      notes.appendChild(make("div", "av-d-note", asText(firstValue(record, ["special_requests", "notes", "customer_notes"])) || "\u2014"));
      split.appendChild(notes);
      info.appendChild(split);
      var pair = make("div", "ci-info-pair");   // Arrangement information + address side by side (like My Bookings)
      pair.appendChild(info);
      detailsContent.appendChild(pair);

      /* B. Delivery Address / Pickup Location / Event Location: its own card so the customer never mixes it up with the event details */
      var locationLabel = asText(record.event_location_label) || (/pick-?up/i.test(arrangement) ? "Pickup Location" : (/deliver/i.test(arrangement) ? "Delivery Address" : "Event Location"));
      var readOnlyAddress = crmFormatReadOnlyAddress(record, arrangement);
      var locationValue = readOnlyAddress.full;
      var detailRows = readOnlyAddress.extras;
      var hasLocation = asText(locationValue) || detailRows.length > 0;
      var nextLetter = "B";
      if (hasLocation) {
        var place = avCard("B", locationLabel);
        var placeGrid = make("div", "av-d-grid");
        var addressBox = avField(/deliver/i.test(arrangement) ? "Street / Address" : "Location", locationValue);   // the card title already says "Delivery Address"
        addressBox.className = "is-wide";
        placeGrid.appendChild(addressBox);
        detailRows.forEach(function (entry) {
          var box = avField(entry[0], entry[1]);
          if (/instructions|notes/.test(entry[0])) box.className = "is-wide";   // long text gets its own row
          placeGrid.appendChild(box);
        });
        place.appendChild(placeGrid);
        pair.appendChild(place);
        nextLetter = "C";
      }

      /* Food Orders */
      renderDishes(detailsContent, record, hasPax, nextLetter);
    }

    function peso(value) {
      var n = Number(value);
      return "₱ " + (isNaN(n) ? "0.00" : n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    }

    /* Popups in the app's own style (same classes as the CRM confirm modal) instead of the browser's "localhost says" box */
    function openDialog(inner) {
      var el = document.createElement("div");
      el.className = "modal fade";
      el.tabIndex = -1;
      el.setAttribute("aria-hidden", "true");
      el.innerHTML = '<div class="modal-dialog modal-dialog-centered"><div class="modal-content custom-modal-card"><div class="modal-body">' + inner + "</div></div></div>";
      document.body.appendChild(el);
      var inst = new window.bootstrap.Modal(el);
      el.addEventListener("hidden.bs.modal", function () { inst.dispose(); el.remove(); });
      inst.show();
      return { el: el, inst: inst };
    }

    function confirmDialog(opts) {
      return new Promise(function (resolve) {
        if (!window.bootstrap || !window.bootstrap.Modal) { resolve(window.confirm(opts.message)); return; }
        var d = openDialog(
          '<h5 class="modal-title mb-2" data-t></h5><p class="modal-delete-text mb-4" data-m></p>' +
          '<div class="d-flex justify-content-end align-items-center gap-3">' +
          '<button type="button" class="btn modal-btn-cancel px-3" data-no>Cancel</button>' +
          '<button type="button" class="btn ' + (opts.danger ? "modal-btn-danger" : "modal-btn-save") + ' px-3" data-ok></button></div>'
        );
        d.el.querySelector("[data-t]").textContent = opts.title;
        d.el.querySelector("[data-m]").textContent = opts.message;
        d.el.querySelector("[data-ok]").textContent = opts.confirmText;
        var answer = false;
        d.el.querySelector("[data-ok]").addEventListener("click", function () { answer = true; d.inst.hide(); });
        d.el.querySelector("[data-no]").addEventListener("click", function () { d.inst.hide(); });
        d.el.addEventListener("hidden.bs.modal", function () { resolve(answer); });
      });
    }

    // resolves with the reason text (may be empty) or null when cancelled
    function reasonDialog(opts) {
      return new Promise(function (resolve) {
        if (!window.bootstrap || !window.bootstrap.Modal) { resolve(window.prompt(opts.message, "")); return; }
        var d = openDialog(
          '<h5 class="modal-title mb-2" data-t></h5><p class="modal-delete-text mb-3" data-m></p>' +
          '<label class="modal-input-label" for="ciReason">Reason (optional)</label>' +
          '<textarea id="ciReason" class="modal-input-field" rows="3" maxlength="500"></textarea>' +
          '<div class="d-flex justify-content-end gap-2 mt-3"><button type="button" class="btn modal-btn-white px-3" data-no>Cancel</button>' +
          '<button type="button" class="btn modal-btn-danger px-3" data-ok></button></div>'
        );
        d.el.querySelector("[data-t]").textContent = opts.title;
        d.el.querySelector("[data-m]").textContent = opts.message;
        d.el.querySelector("[data-ok]").textContent = opts.confirmText;
        var answer = null;
        d.el.querySelector("[data-ok]").addEventListener("click", function () { answer = d.el.querySelector("#ciReason").value.trim(); d.inst.hide(); });
        d.el.querySelector("[data-no]").addEventListener("click", function () { d.inst.hide(); });
        d.el.addEventListener("hidden.bs.modal", function () { resolve(answer); });
      });
    }

    function respondToQuotation(quotation, decision, reason) {
      var body = new FormData();
      body.set("quotation_id", String(quotation.quotation_id));
      body.set("decision", decision);
      body.set("csrf_token", csrfToken);
      if (reason) body.set("reason", reason);
      return fetch(API + "?action=quotation_respond", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json", "X-CSRF-Token": csrfToken },
        body: body
      }).then(parseResponse);
    }

    /* Customer cancels her own inquiry (only before a quotation has been sent). Needs action=cancel in customer-inquiries-api.php. */
    function cancelInquiry(record, reason) {
      var body = new FormData();
      body.set("inquiry_ref", asText(firstValue(record, ["inquiry_ref", "reference", "inquiry_reference"])));
      body.set("inquiry_id", asText(firstValue(record, ["inquiry_id", "lead_id"])));
      body.set("csrf_token", csrfToken);
      if (reason) body.set("reason", reason);
      return fetch(API + "?action=cancel", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json", "X-CSRF-Token": csrfToken },
        body: body
      }).then(parseResponse);
    }

    /* Asks xendit-api.php for a checkout page and sends the customer to it (Xendit hosted page: GCash and Maya only). */
    function startPayment(quotation) {
      var body = new FormData();
      body.set("quotation_id", String(quotation.quotation_id));
      body.set("csrf_token", csrfToken);
      return fetch(PAY_API + "?action=create_checkout", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json", "X-CSRF-Token": csrfToken },
        body: body
      }).then(parseResponse).then(function (json) {
        if (!json.checkout_url) throw new Error("The payment page could not be opened. Please try again.");
        window.location.href = json.checkout_url;   // the redirect to Xendit
        return json;
      });
    }

    /* Xendit sends the customer back here as ?pay=success|cancelled|pending|review|error (&booking=BK-0001) */
    function handlePayReturn() {
      var params;
      try { params = new URLSearchParams(window.location.search); } catch (e) { return; }
      var result = params.get("pay");
      if (!result) return;
      var booking = params.get("booking") || "";
      var messages = {
        success: "Payment received. Your booking is confirmed. Thank you!",
        cancelled: "Payment cancelled. You can pay the deposit anytime from the Quotation tab.",
        pending: "We are still waiting for Xendit to confirm your payment. Please refresh this page in a moment.",
        review: "We received your payment, but our team needs to review it. We will contact you shortly.",
        error: "We could not find that payment. Please contact the catering team."
      };
      if (result.indexOf("balance_") === 0) return;   // a "Request Full Payment": handled on the My Bookings page (handleBalanceReturn)
      var resultType = result === "success" ? "success" : (result === "cancelled" ? "info" : (result === "pending" ? "warning" : (result === "review" ? "warning" : "error")));
      showToast(messages[result] || "", 4500, resultType);
      keepTab = "quote";
      params.delete("pay");
      params.delete("booking");
      var qs = params.toString();
      if (window.history && window.history.replaceState) {
        window.history.replaceState(null, "", window.location.pathname + (qs ? "?" + qs : "") + window.location.hash);
      }
    }

    function renderQuote(record) {
      if (!quotePanel) return;
      empty(quotePanel);
      var quotation = record.quotation || record.quote || null;
      if (!quotation) {
        /* no quotation yet: say where the inquiry is and what happens next, instead of one flat line */
        var stageNow = asText(firstValue(record, ["status", "stage"])).toLowerCase();
        var emptyTitle, emptyText;
        if (/declin|cancel/.test(stageNow)) {
          emptyTitle = "No quotation for this inquiry";
          emptyText = "This inquiry was closed, so no quotation will be prepared. You are welcome to send a new inquiry anytime.";
        } else if (/new inquiry/.test(stageNow)) {
          emptyTitle = "We received your inquiry";
          emptyText = "A member of our catering team will review it soon and prepare your quotation. You will be notified here and in your Inbox as soon as it is ready.";
        } else {
          emptyTitle = "Your quotation is being prepared";
          emptyText = "Our catering team is working on it. You will be notified here and in your Inbox as soon as it is ready. You can message the team from your Inbox if you have questions.";
        }
        var emptyBox = make("div", "ci-callout");
        emptyBox.appendChild(make("span", "ci-callout-icon", "\u20B1"));
        var emptyBody = make("div", "");
        emptyBody.appendChild(make("h4", "", emptyTitle));
        emptyBody.appendChild(make("p", "", emptyText));
        emptyBox.appendChild(emptyBody);
        quotePanel.appendChild(emptyBox);
        return;
      }
      var status = asText(quotation.status);
      var revisionPending = quotation.revision_pending === true;
      var statusLabel = status === "Declined" ? (revisionPending ? "Changes requested" : "Cancelled") : status;
      var expired = quotation.is_expired === true;
      var callout = make("div", "ci-callout");
      callout.appendChild(make("span", "ci-callout-icon", "₱"));
      var intro = make("div", "");
      var heading = (asText(firstValue(quotation, ["title"])) || "Quotation") + (status ? " · " + (expired ? "Expired" : statusLabel) : "");
      intro.appendChild(make("h4", "", heading));
      var line = [quotation.validity ? "Valid until " + quotation.validity : ""].filter(Boolean).join(" · ");
      if (line) intro.appendChild(make("p", "", line));
      if (quotation.message) intro.appendChild(make("p", "", asText(quotation.message)));
      callout.appendChild(intro);
      quotePanel.appendChild(callout);

      var items = quotation.items || quotation.lines || [];
      if (Array.isArray(items) && items.length) {
        var summary = make("section", "ci-summary ci-box");
        summary.appendChild(make("h4", "", "Quotation details"));
        var lines = make("ul", "ci-lines");
        items.forEach(function (item) {
          var row = make("li", "");
          var qty = Number(item.quantity);
          var label = asText(item.description || item.name || item.label);
          if (qty && qty !== 1) label += " × " + qty + (item.unit_price !== undefined ? " @ " + peso(item.unit_price) : "");
          row.appendChild(make("span", "", label));
          var amount = item.amount !== undefined ? item.amount : item.total;
          row.appendChild(make("strong", "", amount === undefined ? "" : peso(amount)));
          lines.appendChild(row);
        });
        if (Number(quotation.extra_charge) > 0) {
          var extraLine = make("li", "");
          extraLine.appendChild(make("span", "", "Additional fee"));
          extraLine.appendChild(make("strong", "", peso(quotation.extra_charge)));
          lines.appendChild(extraLine);
        }
        if (Number(quotation.discount) > 0) {
          var discLine = make("li", "");
          discLine.appendChild(make("span", "", "Discount"));
          discLine.appendChild(make("strong", "", "\u2212" + peso(quotation.discount)));
          lines.appendChild(discLine);
        }
        var total = firstValue(quotation, ["total", "total_amount"]);
        if (total !== "") {
          var totalLine = make("li", "ci-total");
          totalLine.appendChild(make("span", "", "Total"));
          totalLine.appendChild(make("strong", "", peso(total)));
          lines.appendChild(totalLine);
        }
        if (quotation.deposit_amount && !record.booking) {
          var dep = make("li", "");
      dep.appendChild(make("span", "", "Deposit to reserve your date (" + quotation.deposit_rate + "%)"));
          dep.appendChild(make("strong", "", peso(quotation.deposit_amount)));
          lines.appendChild(dep);
          var bal = make("li", "");
          bal.appendChild(make("span", "", "Balance after the deposit"));
          bal.appendChild(make("strong", "", peso(quotation.balance_after_deposit)));
          lines.appendChild(bal);
        }
        summary.appendChild(lines);
        quotePanel.appendChild(summary);
      }

      var actions = make("div", "ci-actions align-items-center mt-3");
      var paid = !!record.booking;
      var finishResponse = function (json) {
        keepIndex = inquiries.indexOf(record);
        keepKey = inquiryKey(record);
        keepTab = "quote";
        showToast((json && json.message) || "Done.");
        loadInquiries();
      };
      /* Open the existing inquiry form to edit the request for this quotation. */
      var addChangeButton = function () {
        var change = make("button", "ci-btn-outline", "Request changes");
        change.type = "button";
        change.addEventListener("click", function () {
          if (typeof window.crmOpenInquiryRevision === "function") window.crmOpenInquiryRevision(record, quotation);
          else showToast("The inquiry form could not be opened. Please refresh and try again.", 4500, "error");
        });
        actions.appendChild(change);
      };
      if (!revisionPending && status === "Sent" && !expired && quotation.quotation_id) {
        var accept = make("button", "ci-btn-primary", "Accept quotation");
        accept.type = "button";
        var decline = make("button", "ci-btn-outline ci-btn-decline", "Cancel quotation");
        decline.type = "button";
        var busy = function (on) { accept.disabled = on; decline.disabled = on; };
        var finish = finishResponse;
        accept.addEventListener("click", function () {
          confirmDialog({
            title: "Accept this quotation?",
            message: "Total " + peso(quotation.total) + ". We will let the catering team know that you accept. You can then pay the " + peso(quotation.deposit_amount) + " deposit with the Pay deposit button to confirm your booking.",
            confirmText: "Accept quotation"
          }).then(function (ok) {
            if (!ok) return;
            busy(true);
            // only sends the acceptance (and the "I accept quotation..." chat message); payment is a separate step
            respondToQuotation(quotation, "accept", "").then(function (json) {
              finish({ message: (json && json.message) || "Quotation accepted. You can now pay the deposit to confirm your booking." });
            }).catch(function (error) { busy(false); showToast(error.message || "Could not accept the quotation.", 4500, "error"); });
          });
        });
        decline.addEventListener("click", function () {
          reasonDialog({
            title: "Cancel this quotation?",
            message: "Let us know why you decided not to proceed. This will close the inquiry.",
            confirmText: "Cancel quotation"
          }).then(function (reason) {
            if (reason === null) return;
            busy(true);
            respondToQuotation(quotation, "decline", reason).then(finish).catch(function (error) { busy(false); showToast(error.message || "Could not cancel the quotation.", 4500, "error"); });
          });
        });
        actions.appendChild(accept);
        actions.appendChild(decline);
        addChangeButton();
      } else if (!revisionPending && status === "Sent" && expired && quotation.quotation_id) {
        addChangeButton();   // expired: she can still ask for a revised quotation
      }
      if (!revisionPending && status === "Accepted" && !paid && quotation.quotation_id) {
        var pay = make("button", "ci-btn-primary", "Pay deposit " + peso(quotation.deposit_amount));
        pay.type = "button";
        pay.addEventListener("click", function () {
          pay.disabled = true;
          startPayment(quotation).catch(function (error) {
            pay.disabled = false;
            showToast(error.message || "Could not open the payment page.", 4500, "error");
          });
        });
        actions.appendChild(pay);
        addChangeButton();   // changed her mind after accepting, before paying
        var ciPayNote = make("small", "ci-pay-hint", "Changed your mind? On the Xendit page, press your browser's Back button or close the page. Nothing is charged until you pay.");   // hint for a customer who changes her mind on the Xendit page
        ciPayNote.style.cssText = "display:block;margin-top:8px;opacity:.75";
      }
      if (!revisionPending) quotePanel.appendChild(actions);
      if (ciPayNote && !revisionPending) quotePanel.appendChild(ciPayNote);

      if (Array.isArray(quotation.history) && quotation.history.length > 1) {
        var history = make("details", "ci-quote-history");
        history.appendChild(make("summary", "", "Quotation history (" + quotation.history.length + " versions)"));
        quotation.history.forEach(function (version) {
          var versionStatus = version.status === "Declined" ? (revisionPending ? "Changes requested" : "Cancelled") : version.status;
          history.appendChild(make("div", "ci-quote-history-row", "Quotation v" + version.version + " · " + versionStatus + " · " + peso(version.amount)));
        });
        quotePanel.appendChild(history);
      }

      if (status === "Accepted" && paid) {
        var booking = record.booking;
        var payment = make("section", "ci-payment-confirmed ci-box");
        payment.appendChild(make("h4", "", "Payment Summary"));
        var bookingDepositRate = booking.total ? Math.round(Number(booking.deposit_required) / Number(booking.total) * 100) : 0;
        [["Total Amount", booking.total], ["Deposit Paid (" + bookingDepositRate + "%)", booking.deposit_paid], ["Remaining Balance", booking.remaining_balance]].forEach(function (row) {
          var line = make("div", "ci-payment-line" + (row[0] === "Remaining Balance" ? " is-balance" : ""));
          line.appendChild(make("span", "", row[0])); line.appendChild(make("strong", "", peso(row[1]))); payment.appendChild(line);
        });
        quotePanel.appendChild(payment);
        quotePanel.appendChild(make("div", "ci-payment-verified", "✓  Deposit has been verified. Your booking is now confirmed."));
      } else if (status === "Accepted") {
        quotePanel.appendChild(make("div", "ci-note", "You accepted this quotation. Pay the " + peso(quotation.deposit_amount) + " deposit online (GCash or Maya) to confirm your booking."));
      } else if (revisionPending) {
        quotePanel.appendChild(make("div", "ci-note", "Your change request has been submitted. Please wait for the revised quotation."));
      } else if (status === "Declined") {
        // a closed inquiry already shows its message on the Details tab, so only an open one gets a note here
        if (!/declin|cancel/i.test(asText(firstValue(record, ["status", "stage"])))) {
          quotePanel.appendChild(make("div", "ci-note", "You requested changes to this quotation. The catering team will send a revised version."));
        }
      } else if (expired) {
        quotePanel.appendChild(make("div", "ci-note", "This quotation has expired. Please message the catering team for a new one."));
      }
    }

    /* "Cancel inquiry" sits in the tab row (visible on Details and Quotation) while Sales Staff has not sent a quotation yet.
       Once a quotation exists the customer answers it with Accept / Decline instead, so the button is removed. */
    function renderCancelAction(record) {
      var old = page.querySelector("#ciCancelInquiry");
      if (old) old.remove();
      var tabs = page.querySelector(".ci-tabs");
      var stageNow = asText(firstValue(record, ["status", "stage"])).toLowerCase();
      if (!tabs || record.booking || record.quotation || record.quote || /declin|cancel|confirm|complet/.test(stageNow)) return;
      var btn = make("button", "btn modal-btn-danger ms-auto align-self-center", "Cancel inquiry");   // ms-auto keeps it at the right end; the rest is #ciCancelInquiry in all-pages.css
      btn.type = "button";
      btn.id = "ciCancelInquiry";
      btn.addEventListener("keydown", function (event) { event.stopPropagation(); });   // arrow keys switch tabs, not this button
      btn.addEventListener("click", function () {
        confirmDialog({
          title: "Cancel this inquiry?",
          message: "The catering team has not sent a quotation yet. Cancelling closes this inquiry. You are welcome to send a new inquiry anytime.",
          confirmText: "Cancel inquiry",
          danger: true
        }).then(function (ok) {
          if (!ok) return;
          btn.disabled = true;
          cancelInquiry(record, "").then(function (json) {
            keepIndex = inquiries.indexOf(record);
            keepKey = inquiryKey(record);
            keepTab = quotePanel && !quotePanel.hidden ? "quote" : "details";
            showToast((json && json.message) || "Your inquiry was cancelled.");
            loadInquiries();
          }).catch(function (error) {
            btn.disabled = false;
            showToast(error.message || "Could not cancel the inquiry.", 4500, "error");
          });
        });
      });
      tabs.appendChild(btn);
    }

    function openBooking(booking) {
      try { sessionStorage.setItem("crmOpenBookingId", String(booking.booking_id)); } catch (e) { /* continue to the bookings list */ }
      var nav = document.querySelector('a[href*="customer-bookings"], [data-page="customer-bookings.html"]');
      if (typeof window.loadPage === "function") window.loadPage("customer-bookings.html", nav || null);
      else window.location.href = "index.php#bookings";
    }

    /* Banner between the progress bar and the tabs, only when this inquiry already has a booking */
    function renderBookingBanner(record) {
      var old = page.querySelector("#ciBookingBanner");
      if (old) old.remove();
      var tabs = page.querySelector(".ci-tabs");
      if (!record.booking || !record.booking.booking_id || !tabs || !tabs.parentNode) return;
      var banner = make("div", "ci-callout ci-booking-banner");
      banner.id = "ciBookingBanner";
      banner.setAttribute("role", "status");
      var icon = make("span", "ci-callout-icon");
      var check = make("i", "bi bi-check-lg");
      check.setAttribute("aria-hidden", "true");
      icon.appendChild(check);
      var copy = make("div", "");
      copy.appendChild(make("h4", "", "This inquiry has been converted into a confirmed booking."));
      copy.appendChild(make("p", "", "Your event is now a confirmed booking. You can view the booking details, payments, and updates."));
      var go = make("button", "ci-btn-primary", "View Booking ");
      go.type = "button";
      var arrow = make("i", "bi bi-arrow-right");
      arrow.setAttribute("aria-hidden", "true");
      go.appendChild(arrow);
      go.addEventListener("click", function () { openBooking(record.booking); });
      banner.appendChild(icon);
      banner.appendChild(copy);
      banner.appendChild(go);
      tabs.parentNode.insertBefore(banner, tabs);
    }

    function activateTab(name) {
      var showQuote = name === "quote";
      if (detailsPanel) detailsPanel.hidden = showQuote;
      if (quotePanel) quotePanel.hidden = !showQuote;
      if (detailsTab) {
        detailsTab.classList.toggle("active", !showQuote);
        detailsTab.setAttribute("aria-selected", String(!showQuote));
        detailsTab.tabIndex = showQuote ? -1 : 0;
      }
      if (quoteTab) {
        quoteTab.classList.toggle("active", showQuote);
        quoteTab.setAttribute("aria-selected", String(showQuote));
        quoteTab.tabIndex = showQuote ? 0 : -1;
      }
    }

    function selectInquiry(record, index, mobileDetail) {
      page.querySelectorAll(".ci-card").forEach(function (card) {
        var selected = Number(card.getAttribute("data-ci-index")) === index;
        card.classList.toggle("is-selected", selected);
        card.setAttribute("aria-pressed", String(selected));
      });
      if (heroTitle) heroTitle.textContent = asText(firstValue(record, ["inquiry_title"])) || crmCustomerInquiryTitle(record);
      var inquiryRef = asText(firstValue(record, ["inquiry_ref", "reference", "inquiry_reference"]));
      if (heroReference) {
        heroReference.textContent = inquiryRef ? "Inquiry reference · " + inquiryRef : "";
        heroReference.hidden = !inquiryRef;
      }
    var displayStatus = asText(firstValue(record, ["inquiry_status", "status"])) || "In Progress";
    if (/^declined$/i.test(displayStatus)) displayStatus = "Cancelled"; // legacy terminal inquiry status
      if (heroStatus) heroStatus.textContent = displayStatus;
      if (heroStatus) heroStatus.dataset.status = displayStatus;
      if (heroDescription) heroDescription.textContent = record.booking ? "This inquiry is linked to confirmed booking " + (record.booking.booking_ref || "") + ". Its details and quotation history remain available here." : (record.quotation && record.quotation.status === "Sent" ? "Your quotation is ready for review." : (record.quotation && record.quotation.status === "Accepted" ? "Your quotation has been accepted. Pay the deposit to confirm your booking." : "Your inquiry is currently " + displayStatus.toLowerCase() + ". We’ll prepare a quotation for you soon."));
      if (heroStatus && heroStatus.closest(".ci-hero")) heroStatus.closest(".ci-hero").classList.toggle("is-negative", /declin|cancel/i.test(heroStatus.textContent));   // red banner
      if (eventStrip) {
        empty(eventStrip);
        var arrangement = asText(firstValue(record,["arrangement","service_arrangement"]));
        var dateLabel = /pick/i.test(arrangement) ? "Pickup Date" : /deliver/i.test(arrangement) ? "Delivery Date" : "Event Date";
        [["bi-calendar-event",dateLabel,fmtDay(firstValue(record,["event_date","date"]))], ["bi-clock",asText(record.event_time_label)||"Service Time",asText(record.event_time_display)||asText(record.event_time)], ["bi-layers","Service Arrangement",crmCustomerArrangementLabel(arrangement)], ["bi-cake2","Event Type",asText(firstValue(record,["event_type","type"])) || "—"]].forEach(function (v) {
          var cell=make("div","ci-event-summary-item"); cell.appendChild(make("i","bi "+v[0])); var copy=make("div",""); copy.appendChild(make("strong","",v[1])); copy.appendChild(make("span","",v[2]||"—")); cell.appendChild(copy); eventStrip.appendChild(cell);
        });
      }
      renderSteps(record);
      renderBookingBanner(record);
      renderDetails(record);
      renderQuote(record);
      renderCancelAction(record);
      activateTab(record.booking ? "quote" : "details");
      if (mobileDetail) page.setAttribute("data-ci-view", "detail");
    }

    function renderEmptyStructure() {
      page.setAttribute("data-ci-view", "empty");
      if (inquiryCount) inquiryCount.textContent = "0 inquiries";
      if (heroTitle) heroTitle.textContent = "Inquiry Overview";
      if (heroStatus) heroStatus.textContent = "0 inquiries";
      if (emptyState) emptyState.hidden = false;
      if (layout) layout.hidden = true;
      if (stepper) stepper.hidden = true;
    }
    function renderList(rows) {
      empty(list);
      rows = sortInquiries(rows);   // New, In Progress, Quotation Sent, other upcoming, date passed, cancelled
      inquiries = rows;
      rows.forEach(function (record, index) {
        var item = document.createElement("li");
        var button = make("button", "ci-card");
        button.type = "button";
        button.setAttribute("data-ci-index", String(index));
        button.setAttribute("aria-pressed", "false");
        var body = make("span", "ci-card-body");
        body.appendChild(make("span", "ci-card-title", asText(firstValue(record, ["inquiry_title"])) || crmCustomerInquiryTitle(record)));
        var inquiryRef = asText(firstValue(record, ["inquiry_ref", "reference", "inquiry_reference"]));
        if (inquiryRef) body.appendChild(make("span", "ci-reference", inquiryRef));
        var meta = make("span", "ci-card-meta");
        var date = asText(firstValue(record, ["event_date", "date", "created_at"]));
        if (date) meta.appendChild(make("span", "", fmtDay(date) || date));
        var phase = inquiryPhase(record);
        meta.appendChild(make("span", "list-phase " + ["is-upcoming", "is-finished", "is-cancelled"][phase], inquiryPhaseLabels(record)[phase]));
        body.appendChild(meta);
        var statusText = asText(firstValue(record, ["status", "inquiry_status"])) || "Submitted";
        if (/^declined$/i.test(statusText)) statusText = "Cancelled"; // legacy terminal inquiry status
        var status = make("span", "ci-pill", statusText);
        if (/declin|cancel/i.test(status.textContent)) status.classList.add("ci-pill-negative");   // declined / cancelled show in red
        var chevron = make("i", "bi bi-chevron-right ci-card-chevron");
        chevron.setAttribute("aria-hidden", "true");
        button.appendChild(body);
        button.appendChild(status);
        button.appendChild(chevron);
        item.appendChild(button);
        list.appendChild(item);
      });

      if (inquiryCount) {
        inquiryCount.textContent = rows.length + (rows.length === 1 ? " inquiry" : " inquiries");
      }
      if (!rows.length) {
        var pendingMissing = !!(window.crmPendingInquiryRef || window.crmPendingInquiryId || window.crmPendingInquiryChatId);
        window.crmPendingInquiryChatId = null;
        window.crmPendingInquiryRef = null;
        window.crmPendingInquiryId = null;
        window.crmPendingInquiryTab = null;
        if (pendingMissing && typeof window.crmNavigationUnavailable === "function") window.crmNavigationUnavailable("inquiry");
        renderEmptyStructure();
        showState("0 inquiries yet. Your requests will appear here.", false, false);
        return;
      }
      if (emptyState) emptyState.hidden = true;
      state.hidden = true;
      layout.hidden = false;
      page.setAttribute("data-ci-view", "list");
      var pendingInquiry = window.crmPendingInquiryRef || "";
      var pendingId = window.crmPendingInquiryId || "";
      var pendingChat = window.crmPendingInquiryChatId || "";   // from the Inbox "View Quotation" button
      var pendingAt = pendingInquiry || pendingId || pendingChat ? rows.findIndex(function (record) {
        return (pendingChat && String(record.conversation_id) === String(pendingChat)) ||
          (pendingId && String(firstValue(record, ["lead_id", "inquiry_id", "id"])) === String(pendingId)) ||
          (pendingInquiry && String(firstValue(record, ["inquiry_ref", "reference", "inquiry_reference"])) === String(pendingInquiry));
      }) : -1;
      var hasPending = pendingInquiry || pendingId || pendingChat;
      window.crmPendingInquiryChatId = null;
      window.crmPendingInquiryRef = null;
      window.crmPendingInquiryId = null;
      // stay on the inquiry that was just answered / cancelled, wherever the new sort order put it
      var keptAt = keepKey ? rows.findIndex(function (record) { return inquiryKey(record) === keepKey; }) : -1;
      var pick = pendingAt >= 0 ? pendingAt : (keptAt >= 0 ? keptAt : (keepIndex >= 0 && rows[keepIndex] ? keepIndex : 0));
      selectInquiry(rows[pick], pick, pendingAt >= 0 || keptAt >= 0);
      if (pendingAt < 0 && keptAt >= 0) {
        var keptCard = page.querySelector('.ci-card[data-ci-index="' + keptAt + '"]');
        if (keptCard && keptCard.scrollIntoView) keptCard.scrollIntoView({ block: "nearest" });   // it moved down the list: scroll to it
      }
      if (pendingAt >= 0 && window.crmPendingInquiryTab === "quote") activateTab("quote");
      window.crmPendingInquiryTab = null;
      if (hasPending && pendingAt < 0 && typeof window.crmNavigationUnavailable === "function") window.crmNavigationUnavailable("inquiry");
      if (keepTab) { activateTab(keepTab); keepTab = ""; }
      keepIndex = -1;
      keepKey = "";
    }

    function loadInquiries() {
      showState("Loading your inquiries...", false, false);
      fetch(API + "?action=list", {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        cache: "no-store"
      })
        .then(parseResponse)
        .then(function (json) {
          var rows = json.inquiries || json.data || json.items || json.records || [];
          if (!Array.isArray(rows)) throw new Error("The inquiry service returned an invalid list.");
          if (json.csrf_token) csrfToken = json.csrf_token;
          renderList(rows);
        })
        .catch(function (error) {
          console.warn("Inquiry list is not available yet:", error);
          if (!inquiries.length) {
            renderEmptyStructure();
            showState("0 inquiries available. Your records will appear here when the backend is connected.", false, true);
          } else {
            state.hidden = true;
            layout.hidden = false;
          }
        });
    }

    list.addEventListener("click", function (event) {
      var card = event.target.closest ? event.target.closest(".ci-card") : null;
      if (!card) return;
      var index = Number(card.getAttribute("data-ci-index"));
      if (inquiries[index]) selectInquiry(inquiries[index], index, true);
    });
    if (back) back.addEventListener("click", function () { page.setAttribute("data-ci-view", "list"); });
    if (detailsTab) detailsTab.addEventListener("click", function () { activateTab("details"); });
    if (quoteTab) quoteTab.addEventListener("click", function () { activateTab("quote"); });
    page.querySelector(".ci-tabs")?.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      if (event.target === detailsTab) { activateTab("quote"); if (quoteTab) quoteTab.focus(); }
      else { activateTab("details"); if (detailsTab) detailsTab.focus(); }
    });
    document.addEventListener("crm:inquiry-submitted", function (event) {
      if (!document.body.contains(page)) return;
      if (event.detail && event.detail.revisionSubmitted) {
        keepKey = event.detail.inquiry_id ? "id:" + String(event.detail.inquiry_id) : (event.detail.inquiry_ref ? "ref:" + String(event.detail.inquiry_ref) : "");
        keepIndex = -1;
        keepTab = "quote";
        loadInquiries();
        return;
      }
      var message = event.detail && event.detail.message;
      showToast(message || "Inquiry submitted.");
      loadInquiries();
    });

    handlePayReturn();
    loadInquiries();
  }

  function scan() {
    document.querySelectorAll("#ciPage").forEach(initInquiryListPage);
  }
  function start() {
    scan();
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();


/* Customer Inbox: DOM-only behavior; records and attachments come from customer-inbox-api.php. */
(function () {
  "use strict";

  function initCustomerInbox(page) {
    if (!page || page.dataset.cibReady === "true") return;
    page.dataset.cibReady = "true";

    var endpoint = page.dataset.apiUrl || "customer-inbox-api.php";
    var state = { conversations: [], tickets: [], conversationId: "", ticketId: "", conversationsLoaded: false, conversationsLoadFailed: false };
    var $ = function (selector) { return page.querySelector(selector); };
    var byId = function (id) { return document.getElementById(id); };

    function endpointUrl(action, params) {
      var url = new URL(endpoint, window.location.href);
      url.searchParams.set("action", action);
      Object.keys(params || {}).forEach(function (key) {
        if (params[key] !== undefined && params[key] !== null) url.searchParams.set(key, String(params[key]));
      });
      return url.toString();
    }

    async function request(action, options, params) {
      var controller = typeof window.AbortController === "function" ? new AbortController() : null;
      var timer;
      var fetchOptions = Object.assign({ credentials: "same-origin" }, options || {});
      if (controller) fetchOptions.signal = controller.signal;
      var operation = (async function () {
        var response = await fetch(endpointUrl(action, params), fetchOptions);
        var payload;
        var responseText = await response.text();
        try { payload = responseText ? JSON.parse(responseText) : {}; }
        catch (error) { throw new Error(response.status === 413 ? "Your attachments are too large to upload. Each attachment must be 25 MB or smaller. Please remove or replace the large file and try again." : "Inbox API returned non-JSON (HTTP " + response.status + "). Check customer-inbox-api.php and its response format."); }
        if (!response.ok || !payload || typeof payload !== "object" || payload.success === false || payload.error) {
          throw new Error((payload && (payload.message || payload.error)) || "Request failed (HTTP " + response.status + ").");
        }
        return payload;
      })();
      var timeout = new Promise(function (resolve, reject) {
        timer = window.setTimeout(function () {
          if (controller) controller.abort();
          reject(new Error("The inbox service took too long to respond. Please try again."));
        }, 15000);
      });
      try { return await Promise.race([operation, timeout]); }
      finally { window.clearTimeout(timer); }
    }

    function records(payload, keys) {
      if (Array.isArray(payload)) return payload;
      for (var i = 0; i < keys.length; i += 1) if (Array.isArray(payload[keys[i]])) return payload[keys[i]];
      if (payload.data && Array.isArray(payload.data)) return payload.data;
      return [];
    }

    function value(record, keys, fallback) {
      for (var i = 0; i < keys.length; i += 1) {
        var item = record && record[keys[i]];
        if (item !== undefined && item !== null && item !== "") return item;
      }
      return fallback || "";
    }

    function setState(node, message, visible) {
      if (!node) return;
      node.textContent = message || "";
      node.hidden = !visible;
    }

    // "No results found" card (green search icon + title + hint) - same design as the Users search
    function setNoResults(node, hint) {
      if (!node) return;
      var box = document.createElement("div");
      box.className = "crm-no-results-state";
      var icon = document.createElement("i");
      icon.className = "bi bi-search";
      icon.setAttribute("aria-hidden", "true");
      var title = document.createElement("p");
      title.className = "crm-no-results-title";
      title.textContent = "No results found";
      var desc = document.createElement("p");
      desc.className = "crm-no-results-description";
      desc.textContent = hint;
      box.append(icon, title, desc);
      node.replaceChildren(box);
      node.hidden = false;
    }

    function make(tag, className, text) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function dateText(input) {
      if (!input) return "";
      var date = new Date(input);
      return Number.isNaN(date.getTime()) ? String(input) : date.toLocaleString();
    }

    // same time / size formats as the staff inboxes
    function parseDate(input) { return new Date(String(input || "").trim().replace(" ", "T")); }
    function listTime(input) {
      var d = parseDate(input);
      if (Number.isNaN(d.getTime())) return "";
      return d.toDateString() === new Date().toDateString()
        ? d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })
        : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    }
    function messageTime(input) {
      var d = parseDate(input);
      if (Number.isNaN(d.getTime())) return String(input || "");
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) + " - " +
        d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    }
    function fileSizeText(bytes) {
      var n = Number(bytes);
      if (!n) return "";
      return n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
    }
    function ticketStatusClass(status) {
      return /closed/i.test(status) ? "crm-status-gray" : /resolved/i.test(status) ? "crm-status-green" : /progress/i.test(status) ? "crm-status-blue-light" : /pending/i.test(status) ? "crm-status-amber" : "crm-status-blue";
    }
    function isPhone() { return window.matchMedia("(max-width: 991.98px)").matches; }
    function showError(node, error, retry) {
      setState(node, error && error.message ? error.message : "Something went wrong. Please try again.", true);
      if (node && typeof retry === "function") {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "cib-retry";
        button.textContent = "Try again";
        button.addEventListener("click", retry);
        node.appendChild(button);
      }
    }

    function setActiveTab(tab) {
      var messagesActive = tab === "messages";
      $("#cibMessagesTab").setAttribute("aria-selected", String(messagesActive));
      $("#cibConcernsTab").setAttribute("aria-selected", String(!messagesActive));
      $("#cibMessagesPanel").hidden = !messagesActive;
      $("#cibConcernsPanel").hidden = messagesActive;
      $("#cibMessagesPanel").classList.toggle("is-active", messagesActive);
      $("#cibConcernsPanel").classList.toggle("is-active", !messagesActive);
      var inboxEmpty = $("#cibInboxEmpty");
      if (inboxEmpty) {
        var showEmpty = messagesActive && state.conversationsLoaded && !state.conversationsLoadFailed && state.conversations.length === 0 && !$("#cibConversationSearch").value.trim();
        var conversationEmpty = $("#cibConversationEmpty");
        inboxEmpty.hidden = !showEmpty;
        if (conversationEmpty) conversationEmpty.hidden = !showEmpty;
        $("#cibMessagesPanel").hidden = !messagesActive;
        $("#cibMessagesPanel").classList.toggle("is-active", messagesActive);
        $("#cibMessagesPanel").classList.toggle("is-empty", showEmpty);
        $("#cibThreadHeader").hidden = showEmpty;
        $("#cibMessageFeed").hidden = showEmpty;
        $("#cibMessageForm").hidden = showEmpty || !state.conversationId;
      }
    }

    /* Phone layout: the list shows first; opening a conversation / ticket shows the chat
       full height, and the Back button returns to the list. (Desktop ignores this class.) */
    function openThreadView(panelId) {
      var panel = document.getElementById(panelId);
      if (panel) panel.classList.add("is-thread-open");
    }

    function closeThreadView(panelId) {
      var panel = document.getElementById(panelId);
      if (panel) panel.classList.remove("is-thread-open");
    }

    document.querySelectorAll("#cibPage .cib-back-button").forEach(function (btn) {
      btn.addEventListener("click", function () { closeThreadView(btn.getAttribute("data-back-to")); });
      // same arrow + look as the staff inboxes
      var svg = btn.querySelector("svg");
      if (svg) { var arrow = document.createElement("i"); arrow.className = "bi bi-arrow-left"; arrow.setAttribute("aria-hidden", "true"); svg.replaceWith(arrow); }
      btn.classList.add("iq-back");
    });

    // list header like the staff inboxes: chat icon + CONVERSATIONS ... "N Unread" pill
    (function () {
      var countNode = $("#cibConversationCount");
      var header = countNode && countNode.closest(".cib-list-header");
      if (!header) return;
      var oldTitle = header.querySelector("h2");
      var row = make("div", "csi-list-title");
      var title = make("div", "iq-pool-title");
      title.innerHTML = '<i class="bi bi-chat-dots-fill" aria-hidden="true"></i>';
      title.append(document.createTextNode("Conversations"));
      row.append(title, countNode);
      if (oldTitle) oldTitle.replaceWith(row); else header.prepend(row);
    })();

    // count pill on an Inbox tab (same .mi-count pill as the Admin / Manager inbox tabs)
    function setTabCount(tabSelector, records) {
      var tab = $(tabSelector);
      if (!tab) return;
      var badge = tab.querySelector(".mi-count");
      if (!badge) { badge = make("span", "mi-count mi-count--warn"); tab.append(badge); }
      var total = records.filter(function (r) { return Number(value(r, ["unread_count", "unread"], 0)) > 0; }).length;
      badge.textContent = total > 99 ? "99+" : String(total);
      badge.title = total + " unread";
      badge.hidden = total === 0;
    }

    function renderConversations() {
      var list = $("#cibConversationList");
      var query = $("#cibConversationSearch").value.trim().toLowerCase();
      var conversationEmpty = $("#cibConversationEmpty");
      Array.prototype.forEach.call(list.querySelectorAll(".csi-item"), function (item) { item.remove(); });
      var inboxEmpty = $("#cibInboxEmpty");
      var showEmpty = state.conversationsLoaded && !state.conversationsLoadFailed && state.conversations.length === 0 && !query;
      if (inboxEmpty) inboxEmpty.hidden = !showEmpty;
      if (conversationEmpty) conversationEmpty.hidden = !showEmpty;
      var messagesPanel = $("#cibMessagesPanel");
      if (messagesPanel) {
        var messagesActive = $("#cibMessagesTab").getAttribute("aria-selected") === "true";
        messagesPanel.hidden = !messagesActive;
        messagesPanel.classList.toggle("is-active", messagesActive);
        messagesPanel.classList.toggle("is-empty", showEmpty);
        $("#cibThreadHeader").hidden = showEmpty;
        $("#cibMessageFeed").hidden = showEmpty;
        $("#cibMessageForm").hidden = showEmpty || !state.conversationId;
      }
      var filtered = state.conversations.filter(function (item) {
        var haystack = [value(item, ["title", "subject", "event_name", "inquiry_name"]), value(item, ["last_message", "preview"])].join(" ").toLowerCase();
        var matchesQuery = !query || haystack.includes(query);
        return matchesQuery;
      });
      var unreadTotal = state.conversations.filter(function (c) { return Number(value(c, ["unread_count", "unread"], 0)) > 0; }).length;
      var countNode = $("#cibConversationCount");
      countNode.classList.add("stage-pill", "stage-won");
      countNode.textContent = unreadTotal + " Unread";
      countNode.hidden = unreadTotal === 0;
      setTabCount("#cibMessagesTab", state.conversations);
      if (!filtered.length && query) setNoResults($("#cibConversationState"), "Try a different search term.");
      else setState($("#cibConversationState"), state.conversations.length ? "No conversations match your search." : "No conversations yet.", !filtered.length && !showEmpty);
      filtered.forEach(function (item) {
        var id = value(item, ["conversation_id", "id"]);
        if (!id) return;
        var button = make("button", "csi-item");
        button.type = "button";
        button.dataset.conversationId = String(id);
        button.setAttribute("aria-current", String(String(id) === String(state.conversationId)));
        var top = make("span", "csi-item-top");
        top.append(make("span", "csi-item-name", value(item, ["title", "subject", "event_name", "inquiry_name"], "Conversation")));
        var unreadCount = Number(value(item, ["unread_count", "unread"], 0));
        if (unreadCount > 0) { var dot = make("span", "csi-dot"); dot.setAttribute("aria-label", "Unread"); top.append(dot); }
        top.append(make("span", "csi-item-time", listTime(value(item, ["updated_at", "last_message_at"]))));
        button.append(top);
        var sender = value(item, ["team_name", "staff_name", "sender_name"]);
        if (sender) button.append(make("span", "csi-item-sender", sender));
        button.append(make("span", "csi-item-preview", (item.last_message_mine === true ? "You: " : "") + value(item, ["last_message", "preview"], "")));
        button.addEventListener("click", function () { openThreadView("cibMessagesPanel"); selectConversation(String(id)); });
        list.append(button);
      });
    }

    function renderTickets() {
      var list = $("#cibTicketList");
      var query = $("#cibTicketSearch").value.trim().toLowerCase();
      list.replaceChildren();
      setTabCount("#cibConcernsTab", state.tickets);
      var filtered = state.tickets.filter(function (ticket) {
        return [value(ticket, ["subject", "title", "concern"]), value(ticket, ["status", "state"])].join(" ").toLowerCase().includes(query);
      });
      if (!filtered.length && query) setNoResults($("#cibTicketState"), "Try a different search term.");
      else setState($("#cibTicketState"), filtered.length ? "" : "You have no support tickets yet.", !filtered.length);
      filtered.forEach(function (ticket) {
        var id = value(ticket, ["ticket_id", "id"]);
        if (!id) return;
        var button = make("button", "csi-item");
        button.type = "button";
        button.dataset.ticketId = String(id);
        button.setAttribute("aria-current", String(String(id) === String(state.ticketId)));
        var top = make("span", "csi-item-top");
        top.append(make("span", "csi-item-name", value(ticket, ["subject", "title", "concern"], "Support request")));
        top.append(make("span", "csi-item-time", listTime(value(ticket, ["updated_at", "created_at"]))));
        button.append(top);
        var meta = make("span", "csi-item-meta");
        var ticketStatus = String(value(ticket, ["status", "state"], "Open"));
        meta.append(make("span", "stage-pill " + ticketStatusClass(ticketStatus), ticketStatus));
        if (Number(value(ticket, ["unread_count", "unread"], 0)) > 0) { var tdot = make("span", "csi-dot"); tdot.setAttribute("aria-label", "Unread"); meta.append(tdot); }
        button.append(meta);
        var tPreview = (ticket.last_message_mine === true ? "You: " : "") + value(ticket, ["last_message", "preview"], "");
        if (tPreview) button.append(make("span", "csi-item-preview", tPreview));
        button.addEventListener("click", function () { openThreadView("cibConcernsPanel"); selectTicket(String(id)); });
        list.append(button);
      });
    }

    function renderQuote(quote) {
      if (!quote || typeof quote !== "object") return null;
      var card = make("article", "cib-quote");
      var head = make("div", "cib-quote-head");
      head.append(make("span", "", value(quote, ["title", "name"], "Quotation Summary")));
      card.append(head);
      var groups = Array.isArray(quote.groups) ? quote.groups : (Array.isArray(quote.sections) ? quote.sections : []);
      groups.forEach(function (group) {
        var section = make("div", "cib-quote-section");
        section.append(make("span", "", value(group, ["title", "name"], "Items")));
        if (value(group, ["total", "amount"])) section.append(make("span", "", value(group, ["total", "amount"])));
        card.append(section);
        (Array.isArray(group.items) ? group.items : []).forEach(function (line) {
          var row = make("div", "cib-quote-line");
          row.append(make("span", "", value(line, ["name", "description", "label"], "Item")));
          row.append(make("strong", "", value(line, ["amount", "total", "price"], "")));
          card.append(row);
        });
      });
      ["subtotal", "service_fee", "delivery_fee", "total", "required_deposit"].forEach(function (key) {
        if (value(quote, [key]) === "") return;
        var row = make("div", key === "total" ? "cib-quote-total" : "cib-quote-line");
        var label = key.replaceAll("_", " ").toUpperCase();
        row.append(make("span", "", label));
        row.append(make("strong", "", value(quote, [key])));
        card.append(row);
      });
      /* "View Quotation": opens this chat's inquiry on the Quotation tab, where the customer can accept, cancel or request changes */
      var chatId = state.conversationId;
      if (chatId) {
        var waiting = /\bsent\b/i.test(String(value(quote, ["status"], "") || value(quote, ["title", "name"], "")));
        var viewRow = make("div", "cib-quote-line");
        viewRow.append(make("span", "", waiting ? "Accept, cancel, or request changes" : "See this in My Inquiries"));
        var view = make("button", "cib-primary flex-shrink-0 text-nowrap align-self-center", "View Quotation");
        view.type = "button";
        view.addEventListener("click", function () { cibOpenQuotation(chatId); });
        viewRow.append(view);
        card.append(viewRow);
      }
      return card;
    }

    /* Opens My Inquiries on the Quotation tab of the inquiry that owns this chat (the inquiry list carries its conversation_id). */
    function cibOpenQuotation(chatId) {
      window.crmPendingInquiryChatId = String(chatId);
      window.crmPendingInquiryTab = "quote";
      var link = document.querySelector(".sidebar-nav a[onclick*=\"customer-inquiries.html\"]");
      if (link) link.click();
      else if (typeof window.loadPage === "function") window.loadPage("customer-inquiries.html");
      else window.location.href = "index.php?crm_page=customer-inquiries.html";
    }

    /* "Request Full Payment" card (same card classes as the quotation card): amount, due date and a Pay Now button
       that opens Xendit through xendit-api.php?action=pay_request. */
    function cibPayCard(p) {
      if (!p || typeof p !== "object") return null;
      var card = make("article", "cib-quote");
      var head = make("div", "cib-quote-head");
      head.append(make("span", "", "Full payment request"));
      head.append(make("span", "cib-tag", p.status === "Pending" ? (p.is_overdue ? "Overdue" : "Awaiting payment") : String(p.status || "")));
      card.append(head);
      var rows = [["Event", p.event_name], ["Pay by", p.due_label]];
      if (p.status === "Paid" && p.method) rows.push(["Paid via", p.method]);
      rows.forEach(function (r) {
        if (!r[1]) return;
        var row = make("div", "cib-quote-line");
        row.append(make("span", "", r[0]));
        row.append(make("strong", "", r[1]));
        card.append(row);
      });
      var total = make("div", "cib-quote-total");
      total.append(make("span", "", "AMOUNT DUE"));
      total.append(make("strong", "", p.amount_label || ""));
      card.append(total);
      if (p.status === "Pending" && p.pay_url) {
        var payRow = make("div", "cib-quote-line");
        payRow.append(make("span", "", "Pay online with GCash or Maya"));
        var pay = make("button", "cib-primary", "Pay Now");
        pay.type = "button";
        pay.addEventListener("click", function () { window.location.href = p.pay_url; });
        payRow.append(pay);
        card.append(payRow);
        var payHint = make("small", "cib-pay-hint", "Changed your mind? On the Xendit page, press your browser's Back button or close the page. Nothing is charged until you pay.");   // hint for a customer who changes her mind on the Xendit page
        payHint.style.cssText = "display:block;margin-top:6px;opacity:.75";
        card.append(payHint);
      }
      /* "View Payment Details": opens this booking in My Bookings on the Payment Details tab */
      var bookingKey = value(p, ["booking_id", "booking_ref", "event_name"]);
      if (bookingKey) {
        var viewRow = make("div", "cib-quote-line");
        viewRow.append(make("span", "", "See your balance"));
        var view = make("button", "cib-primary flex-shrink-0 text-nowrap align-self-center", "View Payment Details");
        view.type = "button";
        view.addEventListener("click", function () { cibOpenPaymentDetails(bookingKey); });
        viewRow.append(view);
        card.append(viewRow);
      }
      return card;
    }

    /* Opens My Bookings on the Payment Details tab of one booking (same saved values the Home "Payment Details" button uses). */
    function cibOpenPaymentDetails(bookingKey) {
      try {
        sessionStorage.setItem("crmOpenBookingId", String(bookingKey));
        sessionStorage.setItem("crmOpenBookingTab", "#tab-payment-details");
      } catch (error) { /* the bookings page still opens */ }
      window.crmPendingBookingDetail = true;   // phones: show the booking itself, not only the list
      var link = document.querySelector(".sidebar-nav a[onclick*=\"customer-bookings.html\"]");
      if (link) link.click();
      else if (typeof window.loadPage === "function") window.loadPage("customer-bookings.html");
      else window.location.href = "index.php?crm_page=customer-bookings.html";
    }

    /* Opens My Bookings on the Feedback tab of one booking (the sidebar link is clicked, like the Home page buttons do). */
    function cibOpenFeedback(bookingId) {
      try { sessionStorage.setItem("crmOpenFeedbackBooking", String(bookingId)); } catch (error) { /* continue */ }
      var links = Array.prototype.slice.call(document.querySelectorAll("a[href], [data-page], [data-route], [data-nav], [data-home-route], button"));
      for (var i = 0; i < links.length; i += 1) {
        var link = links[i];
        if (page.contains(link)) continue;
        var href   = (link.getAttribute("href") || "").toLowerCase();
        var dpag   = (link.getAttribute("data-page") || "").toLowerCase();
        var droute = (link.getAttribute("data-route") || "").toLowerCase();
        var dnav   = (link.getAttribute("data-nav") || "").toLowerCase();
        var dhome  = (link.getAttribute("data-home-route") || "").toLowerCase();
        var label  = (link.textContent || "").trim().toLowerCase();
        var target = href + " " + dpag + " " + droute + " " + dnav + " " + dhome;
        if (target.indexOf("customer-bookings") !== -1 || target.indexOf("bookings") !== -1 ||
            label.indexOf("booking") !== -1) {
          link.click(); return;
        }
      }
      // Fallback: navigate to the main app and let the SPA router handle #bookings
      window.location.href = "index.php";
    }

    /* "Rate our service" card the catering team posts after the event is completed (feedback_request from customer-inbox-api.php). */
    function cibFeedbackCard(f) {
      if (!f || typeof f !== "object" || !f.booking_id) return null;
      var card = make("article", "cib-quote");
      var head = make("div", "cib-quote-head");
      head.append(make("span", "", "Rate our service"));
      head.append(make("span", "cib-tag", f.rated ? "Rated" : "Awaiting your rating"));
      card.append(head);
      if (f.event_name) {
        var ev = make("div", "cib-quote-line");
        ev.append(make("span", "", "Event"));
        ev.append(make("strong", "", f.event_name));
        card.append(ev);
      }
      var row = make("div", "cib-quote-line");
      var n = Math.max(0, Math.min(5, Number(f.rating) || 0));
      row.append(make("span", "", f.rated ? "Your rating: " + Array(n + 1).join("\u2605") + Array(6 - n).join("\u2606") + " " + n + "/5" : "It only takes a minute"));
      /* Submitted feedback cannot be changed, so a rated card only offers "View". */
      var go = make("button", "cib-primary", f.rated ? "View" : "Rate Now");
      go.type = "button";
      go.addEventListener("click", function () { cibOpenFeedback(f.booking_id); });
      row.append(go);
      card.append(row);
      return card;
    }

    function isImageFile(file, url) {
      var mime = String(value(file, ["mime_type", "type", "mime"], "")).toLowerCase();
      if (mime.indexOf("image/") === 0) return true;
      var name = String(value(file, ["name", "filename", "original_name"], "") || url).split("?")[0];
      return /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(name) || /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(String(url).split("?")[0]);
    }

    function buildFileCard(file, url, name) {
      var card = make("div", "csi-file");
      var icon = make("span", "tk-icon");
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<i class="bi bi-paperclip"></i>';
      var main = make("div", "csi-file-main");
      main.append(make("span", "csi-file-name", name));
      var sizeText = fileSizeText(value(file, ["size"]));
      if (sizeText) main.append(make("span", "csi-file-size", "File size: " + sizeText));
      var link = make("a", "btn csi-outline-btn csi-download", "Download");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("download", "");
      card.append(icon, main, link);
      return card;
    }

    function appendAttachments(container, attachments, includeSize) {
      if (!Array.isArray(attachments)) return;
      attachments.forEach(function (file) {
        var url = value(file, ["url", "href", "path"]);
        if (!url) return;
        var name = value(file, ["name", "filename", "original_name"], "Attachment");

        var mediaType = String(value(file, ["media_type", "mime_type", "type", "mime"], "")).toLowerCase();
        if (mediaType.indexOf("video/") === 0 || /\.(mp4|webm)(?:$|\?)/i.test(String(url))) {
          var videoCard = make("div", "csi-image-card");
          var video = document.createElement("video");
          video.className = "csi-image";
          video.src = url;
          video.controls = true;
          video.playsInline = true;
          video.preload = "metadata";
          video.setAttribute("aria-label", name);
          var videoBar = make("div", "csi-image-bar");
          videoBar.append(make("span", "csi-file-name", name));
          var videoSize = fileSizeText(value(file, ["size"]));
          if (includeSize && videoSize) videoBar.append(make("span", "csi-file-size", videoSize));
          videoCard.append(video, videoBar);
          container.append(videoCard);
          return;
        }

        if (!isImageFile(file, url)) {
          container.append(buildFileCard(file, url, name));
          return;
        }

        /* Image: show the photo itself (click to open full size) with a Download button under it. */
        var card = make("div", "csi-image-card");
        var open = make("a", "csi-image-link");
        open.href = url;
        open.target = "_blank";
        open.rel = "noopener noreferrer";
        var img = document.createElement("img");
        img.className = "csi-image";
        img.alt = name;
        img.loading = "lazy";
        img.src = url;
        /* If the image cannot load, fall back to the normal file card so the file is still reachable. */
        img.addEventListener("error", function () {
          card.replaceWith(buildFileCard(file, url, name));
        }, { once: true });
        open.append(img);
        var bar = make("div", "csi-image-bar");
        bar.append(make("span", "csi-file-name", name));
        var imageSize = fileSizeText(value(file, ["size"]));
        if (includeSize && imageSize) bar.append(make("span", "csi-file-size", imageSize));
        var link = make("a", "btn csi-outline-btn csi-download", "Download");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.setAttribute("download", "");
        bar.append(link);
        card.append(open, bar);
        container.append(card);
      });
    }

    /* Greeting shown right under the customer's own concern in My Concerns.
       It is only displayed here: it is not saved, staff never see it, and it does not change the ticket. */
    function withTicketGreeting(messages, ticket) {
      var ref = value(ticket, ["ticket_number", "ref"], "");
      var greeting = {
        id: "ticket-greeting",
        is_mine: false,
        sender_type: "staff",
        sender_name: "Support Team",
        message: "Thank you for contacting us! We received your concern" + (ref ? " **" + ref + "**" : "") +
                 ". Our Customer Service team will reply here as soon as possible.",
        created_at: value(ticket, ["created_at"], "")
      };
      var list = messages.slice();
      list.splice(Math.min(1, list.length), 0, greeting);   // right after the first message (the concern itself)
      return list;
    }

    function renderMessages(feed, messages, ticketMessages) {
      feed.replaceChildren();
      if (!messages.length) {
        feed.append(make("p", "cib-state", "No messages in this conversation yet."));
        return;
      }
      var lastDay = "";
      messages.forEach(function (message) {
        /* day separator (Today / Yesterday / date) whenever the day changes, like a real chat */
        var when = parseDate(value(message, ["created_at", "sent_at", "timestamp"]));
        var validWhen = !Number.isNaN(when.getTime());
        if (validWhen) {
          var dayKey = when.toDateString();
          if (dayKey !== lastDay) {
            lastDay = dayKey;
            var now = new Date(), yest = new Date(); yest.setDate(now.getDate() - 1);
            feed.append(make("div", "cib-day-sep", dayKey === now.toDateString() ? "Today" : dayKey === yest.toDateString() ? "Yesterday" :
              when.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })));
          }
        }
        var mine = message.is_mine === true || String(value(message, ["direction", "sender_type"], "")).toLowerCase() === "outgoing" || message.from_customer === true;
        var systemUpdate = message.is_system === true;
        var bubble = make("article", "cib-message" + (mine ? " is-mine" : "") + (systemUpdate ? " is-system" : ""));
        var content = value(message, ["message", "body", "content", "text"]);
        if (content) {
          var textBox = make("div", "cib-bubble", "");
          String(content).split(/\*\*(.+?)\*\*/g).forEach(function (part, i) {
            if (!part) return;
            if (i % 2) { var strong = document.createElement("strong"); strong.textContent = part; textBox.append(strong); }
            else textBox.append(document.createTextNode(part));
          });
          bubble.append(textBox);
        }
        var messageAttachments = value(message, ["attachments", "files"], []);
        if (ticketMessages && Array.isArray(messageAttachments) && messageAttachments.length) bubble.append(make("div", "cib-ticket-attachment-label", "Attachments (" + messageAttachments.length + ")"));
        appendAttachments(bubble, messageAttachments, ticketMessages === true);
        var quote = renderQuote(value(message, ["quotation", "quote", "quotation_summary"]));
        if (quote) bubble.append(quote);
        var payCard = cibPayCard(value(message, ["payment_request"]));
        if (payCard) bubble.append(payCard);
        var rateCard = cibFeedbackCard(value(message, ["feedback_request"]));
        if (rateCard) bubble.append(rateCard);
        var who = systemUpdate ? (message.system_kind === "system" ? "System update" : "Payment update") : (mine ? "" : value(message, ["sender_name", "sender", "author_name"], ""));
        var sent = validWhen ? when.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : messageTime(value(message, ["created_at", "sent_at", "timestamp"]));
        bubble.append(make("div", "cib-message-meta", [who, sent].filter(Boolean).join(" · ")));
        feed.append(bubble);
      });
      /* The feed has a fixed height and scrolls: always show the newest message.
         Scroll again after layout and after images load, since they change the height. */
      var toBottom = function () { feed.scrollTop = feed.scrollHeight; };
      toBottom();
      requestAnimationFrame(toBottom);
      Array.prototype.forEach.call(feed.querySelectorAll("img"), function (img) {
        if (!img.complete) img.addEventListener("load", toBottom, { once: true });
      });
    }

    async function loadConversations() {
      var stateNode = $("#cibConversationState");
      var pendingTried = false;
      setState(stateNode, "Loading conversations…", true);
      try {
        var payload = await request("list_conversations");
        if (!Array.isArray(payload.conversations)) throw new Error("The inbox service returned an invalid conversation list.");
        state.conversations = payload.conversations;
        state.conversationsLoaded = true;
        state.conversationsLoadFailed = false;
        renderConversations();
        var pending = window.crmPendingCustomerConversationRef;
        if (pending) {
          pendingTried = true;
          window.crmPendingCustomerConversationRef = null;
          var match = state.conversations.find(function (record) {
            return String(value(record, ["reference", "conversation_ref", "id", "conversation_id"])) === String(pending);
          });
          if (match) await selectConversation(String(value(match, ["conversation_id", "id"])));
          else if (typeof window.crmNavigationUnavailable === "function") window.crmNavigationUnavailable("conversation");
        }
        if (!pendingTried) await openFirstConversation();
      } catch (error) {
        state.conversations = [];
        state.conversationsLoaded = true;
        state.conversationsLoadFailed = true;
        renderConversations();
        showError(stateNode, error, loadConversations);
        return [];
      }
      return state.conversations;
    }

    /* Desktop opens the newest chat by itself, but only on the visible tab, so a hidden one stays unread. */
    async function openFirstConversation() {
      if ($("#cibMessagesTab").getAttribute("aria-selected") !== "true" || isPhone()) return;
      if (state.conversationId || !state.conversations.length) return;
      var firstId = value(state.conversations[0], ["conversation_id", "id"]);
      if (firstId) await selectConversation(String(firstId));
    }

    async function openFirstTicket() {
      if ($("#cibConcernsTab").getAttribute("aria-selected") !== "true" || isPhone()) return;
      if (state.ticketId || !state.tickets.length) return;
      var firstId = value(state.tickets[0], ["ticket_id", "id"]);
      if (firstId) await selectTicket(String(firstId));
    }

    async function selectConversation(id) {
      state.conversationId = id;
      $("#cibMessageConversationId").value = id;
      $("#cibMessageText").disabled = false;
      $("#cibSendMessage").disabled = false;
      renderConversations();
      var item = state.conversations.find(function (record) { return String(value(record, ["conversation_id", "id"])) === id; }) || {};
      $("#cibThreadTitle").textContent = value(item, ["title", "subject", "event_name", "inquiry_name"], "Conversation");
      $("#cibThreadMeta").textContent = [value(item, ["contact_name", "staff_name", "customer_name"]), value(item, ["event_date", "date"])].filter(Boolean).join(" · ");
      var status = $("#cibThreadStatus");
      status.textContent = value(item, ["status"], "");
      status.hidden = !status.textContent;
      status.className = "stage-pill " + (/closed|cancel/i.test(status.textContent) ? "crm-status-gray" : /resolved/i.test(status.textContent) ? "crm-status-green" : "crm-status-blue");
      var feed = $("#cibMessageFeed");
      setState(feed, "Loading messages…", true);
      try {
        var payload = await request("messages", null, { conversation_id: id });
        var messages = records(payload, ["messages", "records"]);
        renderMessages(feed, messages);
        var latestTeamMessage = messages.slice().reverse().find(function (message) {
          var direction = String(value(message, ["direction", "sender_type"], "")).toLowerCase();
          return message.is_mine !== true && direction !== "outgoing" && message.from_customer !== true;
        });
        var teamName = value(item, ["staff_name", "team_name", "department_name"], "") ||
          (latestTeamMessage ? value(latestTeamMessage, ["sender_name", "sender", "author_name"], "") : "");
        $("#cibThreadMeta").textContent = [teamName, value(item, ["event_date", "date"])].filter(Boolean).join(" · ");
        if (item && (Number(item.unread) > 0 || Number(item.unread_count) > 0)) { item.unread = 0; item.unread_count = 0; renderConversations(); }
      } catch (error) { feed.replaceChildren(); feed.append(make("p", "cib-state", error.message)); }
    }

    async function loadTickets() {
      var stateNode = $("#cibTicketState");
      var pendingTried = false;
      setState(stateNode, "Loading support tickets…", true);
      try {
        var payload = await request("list_tickets");
        state.tickets = records(payload, ["tickets", "records"]);
        renderTickets();
        var pending = window.crmPendingCustomerTicketRef;
        if (pending) {
          pendingTried = true;
          window.crmPendingCustomerTicketRef = null;
          var match = state.tickets.find(function (ticket) {
            return String(value(ticket, ["ticket_number", "reference", "ticket_id", "id"])) === String(pending);
          });
          if (match) await selectTicket(String(value(match, ["ticket_id", "id"])));
          else if (typeof window.crmNavigationUnavailable === "function") window.crmNavigationUnavailable("ticket");
        }
        if (!pendingTried) await openFirstTicket();
      } catch (error) { showError(stateNode, error, loadTickets); }
    }

    var replyPlaceholder = $("#cibTicketReplyText").getAttribute("placeholder") || "";

    /* Resolved ticket: show the Resolved badge + Reopen Ticket, lock the reply box.
       Open ticket: unlock the reply box. Only staff can mark a ticket as resolved. */
    function applyTicketState(resolved) {
      $("#cibResolvedBadge").hidden = !resolved;
      $("#cibReopenTicket").hidden = !resolved;
      var text = $("#cibTicketReplyText");
      text.disabled = resolved;
      text.placeholder = resolved ? "This ticket is marked as resolved. Click 'Reopen Ticket' to reply." : replyPlaceholder;
      $("#cibSendTicketReply").disabled = resolved;
      $("#cibReplyAttach").disabled = resolved;
    }

    async function selectTicket(id) {
      state.ticketId = id;
      $("#cibReplyTicketId").value = id;
      renderTickets();
      var ticket = state.tickets.find(function (record) { return String(value(record, ["ticket_id", "id"])) === id; }) || {};
      $("#cibTicketTitle").textContent = value(ticket, ["subject", "title", "concern"], "Support request");
      $("#cibTicketMeta").textContent = [value(ticket, ["status", "state"], "Open"), dateText(value(ticket, ["created_at"]))].filter(Boolean).join(" · ");
      applyTicketState(/resolved|closed/i.test(String(value(ticket, ["status", "state"], ""))));
      var feed = $("#cibTicketFeed");
      feed.replaceChildren(make("p", "cib-state", "Loading ticket messages…"));
      try {
        var payload = await request("ticket_messages", null, { ticket_id: id });
        renderMessages(feed, withTicketGreeting(records(payload, ["messages", "replies", "records"]), ticket), true);
        if (ticket && (Number(ticket.unread) > 0 || Number(ticket.unread_count) > 0)) { ticket.unread = 0; ticket.unread_count = 0; renderTickets(); }
      } catch (error) { feed.replaceChildren(make("p", "cib-state", error.message)); }
    }

    function wireAttachments(inputId, buttons, labelId) {
      var input = byId(inputId);
      var label = byId(labelId);
      buttons.forEach(function (entry) {
        byId(entry.id).addEventListener("click", function () {
          input.accept = entry.imagesOnly ? "image/*" : "image/*,.pdf,.doc,.docx,.xls,.xlsx";
          input.click();
        });
      });
      input.addEventListener("change", function () {
        if (label) label.textContent = Array.from(input.files || []).map(function (file) { return file.name; }).join(", ");
      });
    }

    $("#cibMessagesTab").addEventListener("click", function () { setActiveTab("messages"); openFirstConversation(); });
    $("#cibConcernsTab").addEventListener("click", function () { setActiveTab("concerns"); openFirstTicket(); });
    $("#cibConversationSearch").addEventListener("input", renderConversations);
    $("#cibTicketSearch").addEventListener("input", renderTickets);

    // Green clear "x" for the two Inbox search boxes, pinned to the right edge of the box.
    // data-clear-ready tells search-clear.js to skip these boxes (no double x).
    ["#cibConversationSearch", "#cibTicketSearch"].forEach(function (sel) {
      var input = $(sel);
      if (!input || !input.parentNode) return;
      input.setAttribute("data-clear-ready", "");
      var row = input.parentNode;
      Array.prototype.forEach.call(row.querySelectorAll(".search-clear-btn"), function (old) { old.remove(); });
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cib-clear-btn";
      btn.setAttribute("aria-label", "Clear search");
      btn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="#2bb673" stroke-width="2" stroke-linecap="round" fill="none"/></svg>';
      btn.hidden = !input.value;
      row.appendChild(btn);
      input.addEventListener("input", function () { btn.hidden = !input.value; });
      btn.addEventListener("click", function () {
        input.value = "";
        btn.hidden = true;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
      });
    });

    // The message boxes stay locked until a conversation / ticket is opened.
    // Say so in the placeholder, and restore the normal one when they unlock.
    [["cibMessageText", "Select a conversation to start typing..."], ["cibTicketReplyText", "Select a concern to start typing..."]].forEach(function (pair) {
      var box = $("#" + pair[0]);
      if (!box) return;
      var normal = box.getAttribute("placeholder") || "Type your message...";
      var sync = function () { box.setAttribute("placeholder", box.disabled ? pair[1] : normal); };
      new MutationObserver(sync).observe(box, { attributes: true, attributeFilter: ["disabled"] });
      sync();
    });

    /* Message boxes grow with the text (like Messenger) up to the CSS max-height,
       then show a scrollbar inside the box. */
    function autoGrowComposer(box) {
      if (!box) return;
      box.style.height = "auto";
      var style = window.getComputedStyle(box);
      var max = parseFloat(style.maxHeight) || 140;
      var min = parseFloat(style.minHeight) || 48;
      var chrome = box.offsetHeight - box.clientHeight;
      var wanted = box.scrollHeight + chrome;
      box.style.height = Math.max(min, Math.min(wanted, max)) + "px";
      box.style.overflowY = wanted > max ? "auto" : "hidden";
    }

    ["cibMessageText", "cibTicketReplyText"].forEach(function (id) {
      var box = $("#" + id);
      if (!box) return;
      box.addEventListener("input", function () { autoGrowComposer(box); });
      autoGrowComposer(box);
    });
    window.addEventListener("resize", function () {
      autoGrowComposer($("#cibMessageText"));
      autoGrowComposer($("#cibTicketReplyText"));
    });
    /* switching tabs un-hides a panel, so re-measure then */
    ["cibMessagesTab", "cibConcernsTab"].forEach(function (id) {
      var tab = $("#" + id);
      if (tab) tab.addEventListener("click", function () {
        window.setTimeout(function () {
          autoGrowComposer($("#cibMessageText"));
          autoGrowComposer($("#cibTicketReplyText"));
        }, 0);
      });
    });

    wireAttachments("cibMessageFiles", [{ id: "cibAttachFile" }, { id: "cibAttachImage", imagesOnly: true }], "cibMessageFileLabel");
    wireAttachments("cibReplyFiles", [{ id: "cibReplyAttach" }], "cibTicketReplyFileLabel");

    $("#cibMessageForm").addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!state.conversationId) return;
      var form = event.currentTarget;
      var text = $("#cibMessageText");
      if (!text.value.trim() && !$("#cibMessageFiles").files.length) return;
      var button = $("#cibSendMessage");
      button.disabled = true;
      try {
        var data = new FormData(form);
        data.set("conversation_id", state.conversationId);
        await request("send_message", { method: "POST", body: data });
        form.reset();
        autoGrowComposer(text);
        $("#cibMessageConversationId").value = state.conversationId;
        $("#cibMessageFileLabel").textContent = "";
        await selectConversation(state.conversationId);
      } catch (error) { $("#cibThreadMeta").textContent = error.message; }
      finally { button.disabled = false; }
    });

    $("#cibTicketReplyForm").addEventListener("submit", async function (event) {
      event.preventDefault();
      if (!state.ticketId) return;
      var form = event.currentTarget;
      var text = $("#cibTicketReplyText");
      if (!text.value.trim() && !$("#cibReplyFiles").files.length) return;
      var button = $("#cibSendTicketReply");
      button.disabled = true;
      try {
        var data = new FormData(form);
        data.set("ticket_id", state.ticketId);
        await request("reply_ticket", { method: "POST", body: data });
        form.reset();
        autoGrowComposer(text);
        $("#cibReplyTicketId").value = state.ticketId;
        $("#cibTicketReplyFileLabel").textContent = "";
        await selectTicket(state.ticketId);
      } catch (error) { $("#cibTicketMeta").textContent = error.message; }
      finally { button.disabled = false; }
    });

    var modal = document.getElementById("createTicketModal");
    var ticketForm = document.getElementById("cibCreateTicketForm");
    var discardPrompt = document.getElementById("confirmTicketCloseModal");
    var ticketSubject = document.getElementById("ticketSubject");
    var ticketDescription = document.getElementById("ticketDescription");
    var ticketAttachmentInput = document.getElementById("cibTicketAttachments");
    var ticketAttachmentPreviews = document.getElementById("cibTicketAttachmentPreviews");
    var ticketAttachmentCount = document.getElementById("cibTicketAttachmentCount");
    var ticketAttachmentMessage = document.getElementById("cibTicketAttachmentMessage");
    var ticketFiles = [];
    var ticketPreviewUrls = [];
    var ticketSubmitting = false;
    var modalApi = modal && window.bootstrap && window.bootstrap.Modal ? window.bootstrap.Modal.getOrCreateInstance(modal) : null;
    var ticketSnapshot = "";
    var forceTicketClose = false;
    var discardFocusReturn = null;

    function renderTicketAttachments() {
      if (!ticketAttachmentPreviews) return;
      ticketPreviewUrls.forEach(URL.revokeObjectURL);
      ticketPreviewUrls = [];
      ticketAttachmentPreviews.replaceChildren();
      ticketFiles.forEach(function (file, index) {
        var card = document.createElement("div"); card.className = "cb-image-preview cb-feedback-attachment";
        var url = URL.createObjectURL(file); ticketPreviewUrls.push(url);
        if (file.type === "video/mp4" || file.type === "video/webm") {
          var video = document.createElement("video"); video.src = url; video.controls = true; video.playsInline = true; video.preload = "metadata"; video.setAttribute("aria-label", file.name); card.appendChild(video);
        } else {
          var link = document.createElement("a"); link.className = "cb-image-preview-media"; link.href = url; link.target = "_blank"; link.rel = "noopener";
          var image = document.createElement("img"); image.src = url; image.alt = file.name; link.appendChild(image); card.appendChild(link);
        }
        var details = document.createElement("div"); details.className = "cb-image-preview-details";
        var name = document.createElement("p"); name.className = "cb-image-preview-name"; name.textContent = file.name; name.title = file.name;
        var size = document.createElement("span"); size.className = "cb-image-preview-size"; size.textContent = file.size < 1048576 ? Math.max(1, Math.round(file.size / 1024)) + " KB" : (file.size / 1048576).toFixed(file.size >= 10485760 ? 0 : 1) + " MB";
        details.append(name, size);
        var remove = document.createElement("button"); remove.type = "button"; remove.className = "cb-image-remove"; remove.textContent = "×"; remove.setAttribute("aria-label", "Remove " + file.name);
        remove.addEventListener("click", function () { ticketFiles.splice(index, 1); renderTicketAttachments(); });
        card.append(details, remove); ticketAttachmentPreviews.appendChild(card);
      });
      if (ticketFiles.length < 4) {
        var add = document.createElement("button"); add.type = "button"; add.className = "cb-image-add"; add.innerHTML = '<i class="bi bi-plus-lg" aria-hidden="true"></i><span>Add Files</span><small>' + (4 - ticketFiles.length) + ' attachment' + (ticketFiles.length === 3 ? '' : 's') + ' remaining</small>';
        add.addEventListener("click", function () { ticketAttachmentInput.click(); }); ticketAttachmentPreviews.appendChild(add);
      }
      if (ticketAttachmentCount) ticketAttachmentCount.textContent = ticketFiles.length + " of 4 attachments selected";
      /* Tell the customer the rules up front (an upload error stays visible until the next change). */
      if (ticketAttachmentMessage && ticketAttachmentMessage.className.indexOf("is-error") === -1) { ticketAttachmentMessage.textContent = "JPG, PNG, WebP, MP4 or WebM \u00B7 up to 25 MB per attachment"; ticketAttachmentMessage.className = "cb-image-message"; }
    }
    if (ticketAttachmentInput) ticketAttachmentInput.addEventListener("change", function () {
      if (ticketAttachmentMessage) { ticketAttachmentMessage.textContent = ""; ticketAttachmentMessage.className = "cb-image-message"; }
      var added = Array.from(ticketAttachmentInput.files || []);
      if (ticketFiles.length + added.length > 4 && ticketAttachmentMessage) { ticketAttachmentMessage.textContent = "You can attach up to 4 attachments."; ticketAttachmentMessage.className = "cb-image-message is-error"; }
      added.forEach(function (file) {
        if (ticketFiles.length >= 4) return;
        var ext = (file.name.split(".").pop() || "").toLowerCase(), mime = file.type.toLowerCase();
        var image = ["image/jpeg", "image/png", "image/webp"].includes(mime) && ["jpg", "jpeg", "png", "webp"].includes(ext);
        var video = (mime === "video/mp4" && ext === "mp4") || (mime === "video/webm" && ext === "webm");
        if (!image && !video) { if (ticketAttachmentMessage) { ticketAttachmentMessage.textContent = "Only JPG, PNG, WebP, MP4, and WebM files are allowed."; ticketAttachmentMessage.className = "cb-image-message is-error"; } return; }
        if (file.size > 25 * 1048576) { if (ticketAttachmentMessage) { ticketAttachmentMessage.textContent = file.name + " is larger than 25 MB. Each attachment must be 25 MB or smaller."; ticketAttachmentMessage.className = "cb-image-message is-error"; } return; }
        ticketFiles.push(file);
      });
      ticketAttachmentInput.value = ""; renderTicketAttachments();
    });
    renderTicketAttachments();

    /* Subject dropdown: uses the ticket form's own dropdown styles in all-pages.css
       (cib-ticket-dropdown / cib-dropdown-toggle / cib-dropdown-menu / custom-dropdown-item), so it looks like the rest of the site.
       The original #ticketSubject input stays the real field (name="subject"): the backend is unchanged.
       Choosing "Other" shows that input so the customer can type their own subject. */
    var SUBJECT_CHOICES = [
      "Payment problem",
      "Menu or package concern",
      "Delivery or setup concern",
      "Complaint about service or staff",
      "Refund request"
    ];
    var subjectChoice = "";                       // "" = nothing picked yet, "__other" = Other
    ticketSubject.required = false;               // the dropdown decides when a subject is missing (a hidden required field would block the form silently)

    var subjectDd = document.createElement("div");
    subjectDd.className = "cib-ticket-dropdown";
    var subjectToggle = document.createElement("button");
    subjectToggle.type = "button";
    subjectToggle.id = "ticketSubjectChoice";
    subjectToggle.className = "cib-dropdown-toggle";
    subjectToggle.setAttribute("aria-haspopup", "listbox");
    subjectToggle.setAttribute("aria-expanded", "false");
    var subjectLabel = document.createElement("span");
    var subjectChevron = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    subjectChevron.setAttribute("class", "cib-dropdown-chevron");
    subjectChevron.setAttribute("viewBox", "0 0 24 24");
    subjectChevron.setAttribute("aria-hidden", "true");
    subjectChevron.innerHTML = '<path d="m6 9 6 6 6-6"></path>';
    subjectToggle.append(subjectLabel, subjectChevron);

    var subjectMenu = document.createElement("div");
    subjectMenu.className = "cib-dropdown-menu";
    subjectMenu.setAttribute("role", "listbox");
    subjectMenu.hidden = true;
    subjectMenu.style.boxShadow = "none";          // no glow around the list
    var subjectItems = SUBJECT_CHOICES.map(function (label) { return [label, label]; }).concat([["__other", "Other"]]).map(function (pair) {
      var item = document.createElement("button");
      item.type = "button";
      item.className = "custom-dropdown-item";
      item.setAttribute("role", "option");
      item.setAttribute("data-value", pair[0]);
      item.textContent = pair[1];
      subjectMenu.appendChild(item);
      return item;
    });
    subjectDd.append(subjectToggle, subjectMenu);
    ticketSubject.insertAdjacentElement("beforebegin", subjectDd);

    function toggleSubjectMenu(open) {
      subjectMenu.hidden = !open;
      subjectToggle.setAttribute("aria-expanded", String(open));
      subjectChevron.style.transform = open ? "rotate(180deg)" : "";
    }

    function setSubjectChoice(choice) {
      var wasOther = subjectChoice === "__other";
      subjectChoice = choice;
      subjectLabel.textContent = choice === "" ? "Select a subject" : (choice === "__other" ? "Other" : choice);
      subjectLabel.style.opacity = choice === "" ? "0.7" : "";
      subjectToggle.removeAttribute("aria-invalid");
      subjectToggle.style.borderColor = "";
      subjectItems.forEach(function (item) { item.setAttribute("aria-selected", String(item.getAttribute("data-value") === choice)); });
      if (choice === "__other") {
        if (!wasOther) ticketSubject.value = "";
        ticketSubject.style.display = "";
        ticketSubject.style.marginTop = "10px";
        ticketSubject.placeholder = "Type your subject";
        ticketSubject.required = true;
      } else {
        ticketSubject.value = choice;             // "" until a subject is picked, so an empty subject is never sent
        ticketSubject.style.display = "none";
        ticketSubject.required = false;
      }
    }

    subjectToggle.addEventListener("click", function () { toggleSubjectMenu(subjectMenu.hidden); });
    subjectMenu.addEventListener("click", function (event) {
      var item = event.target.closest ? event.target.closest(".custom-dropdown-item") : null;
      if (!item) return;
      setSubjectChoice(item.getAttribute("data-value"));
      toggleSubjectMenu(false);
      if (subjectChoice === "__other") ticketSubject.focus(); else subjectToggle.focus();
    });
    document.addEventListener("click", function (event) { if (!subjectMenu.hidden && !subjectDd.contains(event.target)) toggleSubjectMenu(false); });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !subjectMenu.hidden) { event.stopImmediatePropagation(); toggleSubjectMenu(false); subjectToggle.focus(); }
    }, true);
    ticketForm.addEventListener("reset", function () { window.setTimeout(function () { setSubjectChoice(""); toggleSubjectMenu(false); }, 0); });
    setSubjectChoice("");

    function ticketFormSnapshot() {
      return [ticketSubject.value.trim(), ticketDescription.value.trim(), ticketFiles.map(function (f) { return [f.name, f.size, f.lastModified].join(":"); }).join("|")].join("\u0000");
    }

    function ticketHasChanges() { return ticketFormSnapshot() !== ticketSnapshot; }

    function clearTicketForm() {
      ticketForm.reset();
      ticketFiles = [];
      if (ticketAttachmentMessage) { ticketAttachmentMessage.textContent = ""; ticketAttachmentMessage.className = "cb-image-message"; }
      renderTicketAttachments();
      setState(document.getElementById("cibCreateTicketState"), "", false);
    }

    function showTicketModal() {
      clearTicketForm();
      ticketSnapshot = ticketFormSnapshot();
      if (modalApi) modalApi.show();
      else { modal.style.display = "block"; modal.classList.add("show"); modal.setAttribute("aria-hidden", "false"); document.body.classList.add("modal-open"); }
      window.setTimeout(function () { (subjectChoice === "__other" ? ticketSubject : subjectToggle).focus(); }, 0);
    }

    function hideTicketModal() {
      if (modalApi) modalApi.hide();
      else { modal.classList.remove("show"); modal.style.display = "none"; modal.setAttribute("aria-hidden", "true"); document.body.classList.remove("modal-open"); }
    }

    function openDiscardPrompt() {
      discardFocusReturn = document.activeElement;
      discardPrompt.hidden = false;
      document.getElementById("cibKeepTicketEditing").focus();
    }

    function closeDiscardPrompt() {
      discardPrompt.hidden = true;
      if (discardFocusReturn && discardFocusReturn.focus) discardFocusReturn.focus();
    }

    function requestTicketClose() {
      if (ticketHasChanges()) { openDiscardPrompt(); return; }
      forceTicketClose = true;
      hideTicketModal();
    }

    function finishTicketClose() {
      forceTicketClose = true;
      closeDiscardPrompt();
      hideTicketModal();
      clearTicketForm();
      ticketSnapshot = ticketFormSnapshot();
    }

    $("#cibOpenTicketModal").addEventListener("click", showTicketModal);
    document.getElementById("cibCloseTicketModal").addEventListener("click", requestTicketClose);
    document.getElementById("cibCancelTicketModal").addEventListener("click", requestTicketClose);
    document.getElementById("cibKeepTicketEditing").addEventListener("click", closeDiscardPrompt);
    document.getElementById("cibDiscardTicketChanges").addEventListener("click", finishTicketClose);
    discardPrompt.addEventListener("click", function (event) { if (event.target === discardPrompt) closeDiscardPrompt(); });

    modal.addEventListener("hide.bs.modal", function (event) {
      if (!forceTicketClose && ticketHasChanges()) { event.preventDefault(); openDiscardPrompt(); }
    });
    modal.addEventListener("hidden.bs.modal", function () {
      forceTicketClose = false;
      clearTicketForm();
      ticketSnapshot = ticketFormSnapshot();
      document.getElementById("cibOpenTicketModal").focus();
    });
    modal.addEventListener("click", function (event) {
      if (!modalApi && event.target === modal) requestTicketClose();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !discardPrompt.hidden) { event.stopPropagation(); closeDiscardPrompt(); }
      if (event.key === "Escape" && !modalApi && modal.classList.contains("show")) requestTicketClose();
    }, true);

    ticketForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      if (ticketSubmitting) return;
      var button = document.getElementById("cibSubmitTicket");
      var errorNode = document.getElementById("cibCreateTicketState");
      var subject = ticketSubject.value.trim();
      var description = ticketDescription.value.trim();
      if (!subject || !description) {
        if (!subject && subjectChoice !== "__other") {
          subjectToggle.setAttribute("aria-invalid", "true");
          subjectToggle.style.borderColor = "var(--error-color, #ff4d4f)";
          setState(errorNode, "Please choose a subject.", true);
        }
        ticketForm.reportValidity();
        return;
      }
      ticketSubmitting = true;
      button.disabled = true;
      setState(errorNode, "Creating ticket…", true);
      try {
        var formData = new FormData(ticketForm);
        ticketFiles.forEach(function (file) { formData.append("attachments[]", file, file.name); });
        /* The backend can use the same details as the first chat message. */
        formData.set("initial_message", description);
        formData.set("message", description);
        var created = await request("create_ticket", { method: "POST", body: formData });
        var data = created && created.data && !Array.isArray(created.data) ? created.data : created;
        var createdTicket = created.ticket || data.ticket || {};
        var createdConversation = created.conversation || data.conversation || createdTicket.conversation || {};
        var conversationId = value(created, ["conversation_id", "conversationId"], value(data, ["conversation_id", "conversationId"], value(createdConversation, ["conversation_id", "id"], value(createdTicket, ["conversation_id"], ""))));
        forceTicketClose = true;
        hideTicketModal();
        clearTicketForm();
        ticketSnapshot = ticketFormSnapshot();
        /* Stay on My Concerns: reload the tickets and open the one just created. */
        state.ticketId = "";
        setActiveTab("concerns");
        await loadTickets();
        var newTicketId = String(value(createdTicket, ["ticket_id", "id"], ""));
        var matchingTicket = state.tickets.find(function (item) {
          return newTicketId && String(value(item, ["ticket_id", "id"])) === newTicketId;
        });
        if (!matchingTicket) {
          var normalizedSubject = subject.toLowerCase();
          matchingTicket = state.tickets.find(function (item) {
            return String(value(item, ["subject", "title", "concern"], "")).trim().toLowerCase() === normalizedSubject;
          });
        }
        openThreadView("cibConcernsPanel");
        if (matchingTicket) {
          await selectTicket(String(value(matchingTicket, ["ticket_id", "id"])));
        } else {
          renderTickets();
        }
      } catch (error) { showError(errorNode, error); }
      finally { ticketSubmitting = false; button.disabled = false; }
    });

    /* "Reopen this ticket?" question, so an accidental click does not reopen it.
       Uses the shared styled confirm (crmConfirm) when it is loaded; otherwise the same card with the same classes. */
    function confirmReopen() {
      var opts = {
        title: "Reopen this ticket?",
        message: "Do you want to reopen this ticket? Customer Service Staff will see it as open again and can reply to you.",
        confirmText: "Yes, Reopen",
        cancelText: "Cancel"
      };
      if (typeof window.crmConfirm === "function") return window.crmConfirm(opts);
      return new Promise(function (resolve) {
        if (!window.bootstrap || !window.bootstrap.Modal) { resolve(window.confirm(opts.message)); return; }
        var el = document.createElement("div");
        el.className = "modal fade";
        el.tabIndex = -1;
        el.setAttribute("aria-hidden", "true");
        el.innerHTML = '<div class="modal-dialog modal-dialog-centered"><div class="modal-content custom-modal-card"><div class="modal-body">' +
          '<h5 class="modal-title mb-2" data-t></h5><p class="modal-delete-text mb-4" data-m></p>' +
          '<div class="d-flex justify-content-end gap-2"><button type="button" class="btn modal-btn-white px-3" data-no></button>' +
          '<button type="button" class="btn modal-btn-save px-3" data-ok></button></div></div></div></div>';
        el.querySelector("[data-t]").textContent = opts.title;
        el.querySelector("[data-m]").textContent = opts.message;
        el.querySelector("[data-no]").textContent = opts.cancelText;
        el.querySelector("[data-ok]").textContent = opts.confirmText;
        document.body.appendChild(el);
        var answer = false;
        var inst = new window.bootstrap.Modal(el);
        el.querySelector("[data-ok]").addEventListener("click", function () { answer = true; inst.hide(); });
        el.querySelector("[data-no]").addEventListener("click", function () { inst.hide(); });
        el.addEventListener("hidden.bs.modal", function () { inst.dispose(); el.remove(); resolve(answer); });
        inst.show();
      });
    }

    /* Reopen Ticket: restores an accidentally closed concern (needs action=reopen_ticket in the API). */
    $("#cibReopenTicket").addEventListener("click", async function (event) {
      if (!state.ticketId) return;
      var button = event.currentTarget;
      if (!(await confirmReopen())) return;
      button.disabled = true;
      try {
        var data = new FormData();
        data.set("ticket_id", state.ticketId);
        await request("reopen_ticket", { method: "POST", body: data });
        await loadTickets();
        if (state.ticketId) await selectTicket(state.ticketId);
        $("#cibTicketReplyText").focus();
      } catch (error) { $("#cibTicketMeta").textContent = error.message; }
      finally { button.disabled = false; }
    });

    loadConversations();
    loadTickets();
  }

  function scanCustomerInbox() {
    document.querySelectorAll("#cibPage").forEach(initCustomerInbox);
  }

  if (document.body) {
    scanCustomerInbox();
    new MutationObserver(scanCustomerInbox).observe(document.body, { childList: true, subtree: true });
  } else document.addEventListener("DOMContentLoaded", scanCustomerInbox, { once: true });
})();



/* Customer Home dashboard: data is supplied by customer-home-api.php. */
(function () {
  "use strict";

  var ARRANGEMENTS = {
    "on_site_catering": "On Site Catering",
    "on-site catering": "On Site Catering",
    "onsite catering": "On Site Catering",
    "customer_pickup": "Pickup",
    "customer pickup": "Pickup",
    "pickup": "Pickup",
    "food_delivery": "Delivery",
    "delivery": "Delivery",
    "buffet with setup": "On-site Catering",
    "buffet set-up": "On-site Catering",
    "buffet service": "On-site Catering",
    "buffet setup": "On-site Catering",
    "on-site catering": "On-site Catering",
    "onsite catering": "On-site Catering",
    "on-site": "On-site Catering"
  };

  function firstValue(object, keys) {
    if (!object || typeof object !== "object") return "";
    for (var i = 0; i < keys.length; i += 1) {
      var value = object[keys[i]];
      if (value !== undefined && value !== null && String(value).trim() !== "") return value;
    }
    return "";
  }

  function text(page, id, value) {
    var node = page.querySelector("#" + id);
    if (node) node.textContent = value === undefined || value === null || value === "" ? "—" : String(value);
  }

  function normalizeStatus(value) {
    return String(value || "").trim().toLowerCase().replace(/[_-]+/g, " ");
  }

  function isConfirmed(item) {
    var status = normalizeStatus(firstValue(item, ["status", "booking_status", "bookingStatus"]));
    return item && (item.is_confirmed === true || item.isConfirmed === true || item.confirmed === true || status.indexOf("confirm") !== -1);
  }

  function isActiveInquiry(item) {
    var status = normalizeStatus(firstValue(item, ["status", "inquiry_status", "inquiryStatus"]));
    return status.indexOf("submit") !== -1 || status.indexOf("review") !== -1 || status.indexOf("quotation") !== -1 || status.indexOf("in progress") !== -1;
  }

  function pickRecord(data, singularKeys, listKeys, predicate) {
    for (var i = 0; i < singularKeys.length; i += 1) {
      var record = data && data[singularKeys[i]];
      if (record && typeof record === "object" && !Array.isArray(record) && (!predicate || predicate(record))) return record;
    }
    for (var j = 0; j < listKeys.length; j += 1) {
      var list = data && data[listKeys[j]];
      if (Array.isArray(list)) {
        for (var k = 0; k < list.length; k += 1) if (list[k] && (!predicate || predicate(list[k]))) return list[k];
      }
    }
    return null;
  }

  function arrangement(value) {
    var key = String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
    return ARRANGEMENTS[key] || "—";
  }

  function formatDate(value) {
    if (!value) return "—";
    var raw = String(value).trim();
    // A date-only value (2026-11-20) is read as local time, so it never shifts a day.
    var dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    var date = dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(raw);
    if (isNaN(date.getTime())) return raw;
    // Show the time only when there is one (midnight means "no time given").
    var hasTime = !dateOnly && (date.getHours() !== 0 || date.getMinutes() !== 0);
    var options = { month: "short", day: "numeric", year: "numeric" };
    if (hasTime) { options.hour = "numeric"; options.minute = "2-digit"; }
    try {
      return new Intl.DateTimeFormat(undefined, options).format(date);
    } catch (error) {
      return raw;
    }
  }

  function guestCount(value) {
    if (value === 0 || value === "0") return "0 PAX";
    if (!value) return "—";
    var str = String(value).trim();
    return /^\d+(\.\d+)?$/.test(str) ? str + " PAX" : str;
  }

  // Booking progress: 0 Inquiry Received, 1 In Progress, 2 Quotation Sent,
  // 3 Awaiting Your Response, 4 Booking Confirmation.
  function stepFor(status, booking) {
    var value = normalizeStatus(status);
    if (value.indexOf("complete") !== -1) return 4;
    if (value.indexOf("await") !== -1 || value.indexOf("response") !== -1 || value.indexOf("payment pending") !== -1) return 3;
    if (value.indexOf("confirm") !== -1) return 4;
    if (value.indexOf("quotation") !== -1 || value.indexOf("quote") !== -1) return 2;
    if (value.indexOf("review") !== -1 || value.indexOf("progress") !== -1 || value.indexOf("preparation") !== -1 || value.indexOf("delivery") !== -1) return 1;
    return 0;
  }

  /* Inquiry card progress bar: 3 steps -> Inquiry Sent / Quotation in Preparation / Quotation Sent */
  var INQUIRY_STEPS = ["Inquiry Sent", "Quotation in Preparation", "Quotation Sent"];

  function buildInquiryStepper(page) {
    var list = page.querySelector("#homeInquiryStepper");
    if (!list || list.getAttribute("data-built") === "3") return;
    list.setAttribute("data-built", "3");
    list.innerHTML = "";
    INQUIRY_STEPS.forEach(function (label, index) {
      var item = document.createElement("li");
      item.setAttribute("data-step-index", String(index));
      var dot = document.createElement("span");
      dot.className = "ch-step-dot";
      dot.textContent = String(index + 1);
      var name = document.createElement("span");
      name.className = "ch-step-label";
      name.textContent = label;
      item.appendChild(dot);
      item.appendChild(name);
      list.appendChild(item);
    });
  }

  /* Home booking card: the steps come from the server (they change with pickup / delivery / buffet). */
  function buildBookingStepper(page, labels) {
    var list = page.querySelector("#homeBookingStepper");
    if (!list) return;
    var signature = labels.join("|");
    if (list.getAttribute("data-built") === signature) return;
    list.setAttribute("data-built", signature);
    list.innerHTML = "";
    labels.forEach(function (label, index) {
      var item = document.createElement("li");
      item.setAttribute("data-step-index", String(index));
      var dot = document.createElement("span");
      dot.className = "ch-step-dot";
      dot.textContent = String(index + 1);
      var name = document.createElement("span");
      name.className = "ch-step-label";
      name.textContent = label;
      item.appendChild(dot);
      item.appendChild(name);
      list.appendChild(item);
    });
  }

  // 0 = Inquiry Sent is current, 1 = Quotation in Preparation, 2 = Quotation Sent
  // (a submitted inquiry is already "sent", so the current stage is the quotation being prepared)
  function inquiryStepFor(status) {
    var value = normalizeStatus(status);
    if (value.indexOf("accept") !== -1) return 3;
    if (value.indexOf("prepar") !== -1) return 1;
    if (value.indexOf("complete") !== -1 || value.indexOf("confirm") !== -1 || value.indexOf("await") !== -1 || value.indexOf("response") !== -1 || value.indexOf("sent") !== -1 || value.indexOf("quotation") !== -1 || value.indexOf("quote") !== -1) return 2;
    return 1;
  }

  function paintStepper(page, id, current) {
    var steps = page.querySelectorAll("#" + id + " [data-step-index]");
    steps.forEach(function (step) {
      var index = Number(step.getAttribute("data-step-index"));
      step.classList.toggle("is-complete", index < current);
      step.classList.toggle("is-current", index === current);
      if (index === current) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    });
  }

  /* ---- greeting + date: always shown, name = the customer who is logged in ---- */
  function knownCustomerName(page) {
    // 1) set by the server on the page: <main ... data-customer-name="Maria Santos">
    var fromPage = page && page.getAttribute("data-customer-name");
    if (fromPage) return fromPage;
    // 2) the logged-in user's name from the PHP session. app-layout.php refreshes it on every
    //    page load, so it is always the current user (never a name left over from someone else).
    try { return (localStorage.getItem("userName") || "").trim(); } catch (error) { return ""; }
  }

  function setGreeting(page, name) {
    var who = name || knownCustomerName(page);
    var hour = new Date().getHours();
    var greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    var first = who ? String(who).trim().split(/\s+/)[0] : "";
    var node = page.querySelector("#homeGreeting");
    if (node) node.textContent = first ? greeting + ", " + first + "!" : "Welcome back!";
    var dateNode = page.querySelector("#homeTodayDate");
    var dateLabel = page.querySelector("#homeTodayDateLabel") || dateNode;
    if (dateLabel) dateLabel.textContent = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date());
  }

  function renderRecord(page, record, kind) {
    var booking = kind === "booking";
    var prefix = booking ? "homeBooking" : "homeInquiry";
    var title = booking ? firstValue(record, ["event_name", "eventName", "inquiry_name", "inquiryName", "title", "subject", "name"]) : (firstValue(record, ["inquiry_title"]) || crmCustomerInquiryTitle(record));
    var status = firstValue(record, ["status", "booking_status", "bookingStatus", "inquiry_status", "inquiryStatus"]);
    var date = firstValue(record, ["event_datetime", "eventDateTime", "event_date", "eventDate", "preferred_date", "preferredDate", "schedule", "date"]);
    var guests = firstValue(record, ["expected_guests", "expectedGuests", "guest_count", "guestCount", "pax", "guests"]);
    var venue = firstValue(record, ["venue", "event_venue", "eventVenue", "location"]);
    var service = firstValue(record, ["service_arrangement", "serviceArrangement", "arrangement", "service_type", "serviceType"]);

    text(page, prefix + "Title", title);
    text(page, prefix + "Status", booking ? (status || "Confirmed") : status);
    text(page, prefix + "Date", formatDate(date));
    if (booking) {
      // Guests only for On-site Catering that has a pax number; otherwise the whole row is removed.
      var guestsOn = /buffet|set-?up|on-?site/i.test(String(service || "")) && parseInt(guests, 10) > 0;
      text(page, prefix + "Guests", guestsOn ? guestCount(guests) : "");
      var gNode = page.querySelector("#" + prefix + "Guests");
      var vNode = page.querySelector("#" + prefix + "Venue");
      if (gNode) {
        var gRow = gNode;
        while (gRow.parentElement && gRow.parentElement !== page && !(vNode && gRow.parentElement.contains(vNode))) gRow = gRow.parentElement;
        var gTargets = [gRow];
        if (gRow.tagName === "DD" && gRow.previousElementSibling && gRow.previousElementSibling.tagName === "DT") gTargets.push(gRow.previousElementSibling);
        gTargets.forEach(function (t) { t.hidden = !guestsOn; t.style.display = guestsOn ? "" : "none"; });
      }
    }
    text(page, prefix + "Venue", venue);
    text(page, booking ? "homeBookingServiceArrangement" : "homeServiceArrangement", arrangement(service));
    /* customers see the event name only: hide the reference field (and its label) */
    var refNode = page.querySelector("#" + prefix + "Reference");
    if (refNode) {
      refNode.textContent = "";
      refNode.hidden = true;
      var refHolder = refNode.parentElement;
      if (refHolder && /^\s*[A-Za-z ]*reference[A-Za-z ]*:?\s*$/i.test(refHolder.textContent || "")) refHolder.hidden = true;
    }
    if (booking) {
      if (record.progress && record.progress.steps && record.progress.steps.length) {
        buildBookingStepper(page, record.progress.steps);
        paintStepper(page, "homeBookingStepper", Number(record.progress.current));
        if (record.progress.status_label && !record.progress.is_done) text(page, "homeBookingStatus", record.progress.status_label);
      } else {
        paintStepper(page, "homeBookingStepper", stepFor(status, booking));
      }
    } else {
      buildInquiryStepper(page);
      paintStepper(page, "homeInquiryStepper", inquiryStepFor(status));
    }
    var section = page.querySelector(booking ? "#homeBookingState" : "#homeInquiryState");
    if (section) section.hidden = false;
  }

  function renderHome(page, payload) {
    var data = payload && payload.data && typeof payload.data === "object" ? payload.data : payload;
    var customer = data && (data.customer || data.user) || {};
    var name = firstValue(customer, ["full_name", "fullName", "name", "customer_name", "customerName"]) || firstValue(data, ["customer_name", "customerName", "full_name", "fullName"]);
    setGreeting(page, name);

    var booking = pickRecord(data, ["confirmed_booking", "confirmedBooking", "active_booking", "activeBooking", "booking"], ["bookings", "confirmed_bookings", "confirmedBookings"], isConfirmed);
    var inquiry = pickRecord(data, ["active_inquiry", "activeInquiry", "inquiry"], ["active_inquiries", "activeInquiries", "inquiries"], isActiveInquiry);
    var declined = data && data.declined_inquiry;
    var inquiryRecord = inquiry || declined;
    var inquiryState = page.querySelector("#homeInquirySummaryState");
    var inquiryDescription = page.querySelector("#homeInquirySummaryDescription");
    var bookingState = page.querySelector("#homeBookingSummaryState");
    var bookingDescription = page.querySelector("#homeBookingSummaryDescription");
    if (inquiryState) inquiryState.textContent = inquiryRecord
      ? (firstValue(inquiryRecord, ["inquiry_title"]) || crmCustomerInquiryTitle(inquiryRecord))
      : "No inquiries yet.";
    if (inquiryDescription) inquiryDescription.textContent = inquiryRecord
      ? [firstValue(inquiryRecord, ["status", "stage", "inquiry_status"]), (function () { var date = firstValue(inquiryRecord, ["event_datetime", "event_date", "eventDate"]); return date ? formatDate(date) : ""; })()].filter(Boolean).join(" · ") || "Your submitted catering request is shown here."
      : "Your submitted catering requests will appear here.";
    if (bookingState) bookingState.textContent = booking
      ? (firstValue(booking, ["event_name", "eventName", "title", "name"]) || "Your confirmed catering event")
      : "No bookings yet.";
    if (bookingDescription) bookingDescription.textContent = booking
      ? [firstValue(booking, ["status", "booking_status", "bookingStatus"]), (function () { var date = firstValue(booking, ["event_datetime", "event_date", "eventDate"]); return date ? formatDate(date) : ""; })()].filter(Boolean).join(" · ") || "Your confirmed catering event is shown here."
      : "Your confirmed catering events will appear here.";
    /* remember WHICH booking the card shows, so "View Booking Details" / "Payment Details" open that one (not the first in the list) */
    page.dataset.homeBookingKey = booking ? String(firstValue(booking, ["booking_id", "bookingId", "id"]) || firstValue(booking, ["event_name", "eventName", "event_title", "title", "name"]) || "") : "";
    var empty = page.querySelector("#homeEmptyState");
    if (booking) renderRecord(page, booking, "booking");
    else if (inquiry) renderRecord(page, inquiry, "inquiry");
    else if (empty) {
      var declined = data && data.declined_inquiry;
      var emptyTitle = empty.querySelector("#homeEmptyTitle");
      var emptyText = empty.querySelector("p");
      if (emptyTitle) emptyTitle.textContent = declined ? "Your inquiry was cancelled" : "No upcoming bookings yet";
      if (emptyText) emptyText.textContent = declined
        ? crmCustomerInquiryTitle(declined) + " was cancelled" + (declined.reason ? ": " + String(declined.reason) : ".") + " You are welcome to send a new inquiry anytime."
        : "Once your booking is confirmed, you can track its progress here.";
      empty.hidden = false;
    }
    adaptHomeExtras(page);
  }

  /* New customers see the first-event prompt + "How it works".
     Customers who already have a booking/inquiry see "Planning another event?" and no tutorial. */
  function adaptHomeExtras(page) {
    var how = page.querySelector(".ch-how-it-works");
    if (how) { how.hidden = false; how.style.display = ""; }
  }

  function routeFor(root, route) {
    var file = route === "inquiries" || route === "new-inquiry" ? "customer-inquiries.html" : route === "inbox" ? "customer-inbox.html" : "customer-bookings.html";
    var links = Array.prototype.slice.call(document.querySelectorAll("a[href], [data-page], [data-route]"));
    for (var i = 0; i < links.length; i += 1) {
      var link = links[i];
      if (root.contains(link)) continue;
      // only the sidebar menu counts (not notification-bell items, header links, etc.)
      if (!link.closest("aside, nav, .sidebar, #sidebar, [class*='sidebar'], [class*='navbar-menu']")) continue;
      if (link.closest("header, .topbar, [class*='notif'], [class*='dropdown']")) continue;
      var href = link.getAttribute("href") || "";
      var pageName = link.getAttribute("data-page") || link.getAttribute("data-route") || "";
      var label = (link.textContent || "").trim().toLowerCase();
      if (href.indexOf(file) !== -1 || pageName.indexOf(file.replace(".html", "")) !== -1 || (route.indexOf("inquir") !== -1 && label.indexOf("inquir") !== -1) || (route.indexOf("inbox") !== -1 && label.indexOf("inbox") !== -1) || (route.indexOf("book") !== -1 && label.indexOf("book") !== -1)) return link;
    }
    return null;
  }

  function tryOpenInquiryWizard() {
    try {
      if (sessionStorage.getItem("crmOpenInquiryWizardOnce") !== "1") return;
      var modal = document.querySelector("#inquiryWizardModal");
      if (!modal) return;
      sessionStorage.removeItem("crmOpenInquiryWizardOnce");
      // Open through the wizard itself. It sets up the modal first (moves it to <body>,
      // wires the X / Cancel buttons, creates the one Bootstrap instance it controls).
      // Calling bootstrap.Modal.getOrCreateInstance(modal).show() here made a second,
      // separate instance, so the wizard's close buttons could not close it.
      document.dispatchEvent(new CustomEvent("crm:add-inquiry"));
    } catch (error) { /* Storage can be unavailable in restricted browser contexts. */ }
  }

  function initCustomerHome(page) {
    if (!page || page.dataset.homeInitialized === "true") return;
    page.dataset.homeInitialized = "true";
    setGreeting(page); // greeting + date show right away, even if the API is down
    var statusNode = page.querySelector("#homeDashboardStatus");
    var retry = page.querySelector("#homeRetryButton");
    var empty = page.querySelector("#homeEmptyState");
    var inquiry = page.querySelector("#homeInquiryState");
    var booking = page.querySelector("#homeBookingState");
    var errorCard = page.querySelector("#homeErrorState");
    var errorMessage = page.querySelector("#homeErrorMessage");

    function load() {
      page.setAttribute("aria-busy", "true");
      if (statusNode) { statusNode.hidden = false; statusNode.textContent = "Loading dashboard..."; }
      if (errorCard) errorCard.hidden = true;
      if (empty) empty.hidden = true;
      if (inquiry) inquiry.hidden = true;
      if (booking) booking.hidden = true;
      fetch(page.getAttribute("data-api-url") || "customer-home-api.php?action=summary", { credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (response) {
          if (!response.ok) throw new Error("Dashboard request failed (" + response.status + ").");
          return response.json();
        })
        .then(function (payload) {
          if (payload && payload.success === false) throw new Error(payload.message || "Dashboard data could not be loaded.");
          renderHome(page, payload || {});
          page.classList.remove("is-load-error");
          if (statusNode) statusNode.hidden = true;
          page.setAttribute("aria-busy", "false");
        })
        .catch(function () {
          if (statusNode) statusNode.hidden = true;
          if (errorMessage) errorMessage.textContent = "Dashboard data could not be loaded. Check the Home API and try again.";
          if (errorCard) errorCard.hidden = false;
          page.classList.add("is-load-error");
          page.setAttribute("aria-busy", "false");
        });
    }

    if (retry) retry.addEventListener("click", load);
    /* ANY button or link of the booking card ("View Booking Details", "Payment Details", ...) opens THAT booking in My Bookings.
       This runs in the CAPTURE phase (and on pointerdown too), so it still runs when another handler (the sidebar navigation, a plain link)
       takes over the click and changes the page before a normal click handler would run. */
    function rememberHomeBooking(event) {
      var key = page.dataset.homeBookingKey;
      if (!key || !event.target || !event.target.closest) return;
      var el = event.target.closest("a, button, [data-home-route]");
      if (!el || !page.contains(el)) return;
      var label = String(el.textContent || "").toLowerCase();
      var route = String(el.getAttribute("data-home-route") || "").toLowerCase();
      var isBookingControl = !!el.closest("#homeBookingState") || /booking/.test(route) || /booking details|payment details|view details/.test(label);
      if (!isBookingControl || /inquir|inbox/.test(route)) return;
      try { sessionStorage.setItem("crmOpenBookingId", key); } catch (error) { /* Storage can be unavailable in restricted browser contexts. */ }
      /* "View Booking Details" may be a plain link without data-home-route, so the handler below never sees it: select the booking from here too */
      if (event.type === "click") {
        if (!/payment/.test(route + " " + label)) { try { sessionStorage.removeItem("crmOpenBookingTab"); } catch (error) { /* ignore */ } }
        [60, 400, 1200, 2500].forEach(function (ms) {
          setTimeout(function () { if (typeof window.crmApplyHomeBookingSelection === "function") window.crmApplyHomeBookingSelection(); }, ms);
        });
      }
    }
    ["pointerdown", "click"].forEach(function (name) { page.addEventListener(name, rememberHomeBooking, true); });
    page.addEventListener("click", function (event) {
      var button = event.target.closest("[data-home-route]");
      if (!button) return;
      var route = button.getAttribute("data-home-route");
      if (route === "new-inquiry") {
        try { sessionStorage.setItem("crmOpenInquiryWizardOnce", "1"); } catch (error) { /* Continue to inquiry page. */ }
      }
      // "Payment Details" opens My Bookings on the Payment tab; "View Booking Details" opens the normal first tab.
      try {
        if (route === "booking-payment") sessionStorage.setItem("crmOpenBookingTab", "#tab-payment-details");
        else sessionStorage.removeItem("crmOpenBookingTab");
        // buttons that are not on the booking card and lead away from bookings must not carry an old booking id
        if (/inquir|inbox/.test(route) && !event.target.closest("#homeBookingState")) sessionStorage.removeItem("crmOpenBookingId");
      } catch (error) { /* Continue to bookings page. */ }
      var link = routeFor(page, route);
      if (link) {
        event.preventDefault();
        link.click();
        if (route !== "new-inquiry" && !/inquir|inbox/.test(route)) {
          [60, 400, 1200].forEach(function (ms) {
            setTimeout(function () { if (typeof window.crmApplyHomeBookingSelection === "function") window.crmApplyHomeBookingSelection(); }, ms);
          });
        }
      } else if (route === "new-inquiry") {
        window.location.href = "index.php?crm_page=customer-inquiries.html#inquiryWizardModal";
      }
    });
    load();
  }

  // Console testing: crmRenderHome({ inquiries: [...], bookings: [...] })
  window.crmRenderHome = function (payload) {
    var page = document.querySelector("#customerHomePage");
    if (!page) return;
    ["#homeEmptyState", "#homeInquiryState", "#homeBookingState", "#homeErrorState", "#homeDashboardStatus"].forEach(function (sel) {
      var node = page.querySelector(sel);
      if (node) node.hidden = true;
    });
    renderHome(page, payload || {});
    page.setAttribute("aria-busy", "false");
  };
  function scanCustomerHome() {
    document.querySelectorAll("#customerHomePage").forEach(initCustomerHome);
    tryOpenInquiryWizard();
  }

  if (document.body) {
    scanCustomerHome();
    new MutationObserver(scanCustomerHome).observe(document.body, { childList: true, subtree: true });
  } else document.addEventListener("DOMContentLoaded", scanCustomerHome, { once: true });
})();