/**
 * legal-pages.js - Terms & Privacy editor (Admin only).
 * Load AFTER pages.js. Page: Settings tab "Terms & Privacy" (html-content-navbar/settings-pages.html)  <->  legal-api.php
 * Pages are loaded into the main area at runtime, so this file watches for #legalPagesPage and starts itself.
 */
(() => {
  'use strict';

  const NAMES = { terms: 'Terms of Service', privacy: 'Privacy Policy' };

  function init(page) {
    if (page.dataset.ready === '1') return;
    page.dataset.ready = '1';

    const $ = (id) => page.querySelector('#' + id);
    const api = page.dataset.api || 'legal-api.php';
    const editor = $('lgEditor');
    const note = $('lgNote');
    const saveBtn = $('lgSave');
    const discardBtn = $('lgDiscard');
    const msgBox = $('lgMsg');
    const state = { type: 'terms', docs: null, csrf: '', busy: false, baseline: '', viewing: null };

    /* ---------------- small helpers ---------------- */

    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined && text !== null) n.textContent = text;
      return n;
    };

    function showMsg(text, kind) {
      msgBox.textContent = text;
      msgBox.className = 'lg-msg ' + (kind || 'ok');
      msgBox.hidden = false;
      clearTimeout(showMsg.t);
      if (kind !== 'err') showMsg.t = setTimeout(() => { msgBox.hidden = true; }, 5000);
    }

    function formatDate(value) {
      if (!value) return '';
      const d = new Date(String(value).replace(' ', 'T'));
      return isNaN(d) ? String(value) : d.toLocaleString('en-PH', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }

    async function request(action, params, post) {
      const query = new URLSearchParams(Object.assign({ action }, post ? {} : params || {}));
      const options = { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
      if (post) {
        const body = new URLSearchParams(Object.assign({}, params || {}, { csrf_token: state.csrf }));
        options.method = 'POST';
        options.body = body;
        options.headers['X-CSRF-Token'] = state.csrf;
      }
      const response = await fetch(api + '?' + query.toString(), options);
      let json = null;
      try { json = await response.json(); } catch (e) { /* not JSON */ }
      if (!response.ok || !json || !json.success) {
        const text = (json && json.message) || 'Something went wrong. Please try again.';
        const error = new Error(text + (json && json.detail ? ' [' + json.detail + ']' : ''));
        error.status = response.status;
        throw error;
      }
      return json;
    }

    // A stale token ("session expired") is fixed automatically: get a new token and try once more.
    async function call(action, params, post) {
      try {
        return await request(action, params, post);
      } catch (error) {
        if (post && error.status === 403 && /session expired/i.test(error.message)) {
          const fresh = await request('token');
          state.csrf = fresh.csrf_token || state.csrf;
          return await request(action, params, post);
        }
        throw error;
      }
    }

    /* ---------------- editor state ---------------- */

    const isDirty = () => !state.viewing && editor.innerHTML !== state.baseline;

    function setReadOnly(on) {
      editor.setAttribute('contenteditable', on ? 'false' : 'true');
      page.classList.toggle('lg-readonly', on);
      saveBtn.disabled = on;
      discardBtn.disabled = on;
      note.disabled = on;
    }

    function placeholdersLeft() {
      return Array.from(editor.querySelectorAll('span.fill')).filter((s) => /^\s*\[.*\]\s*$/.test(s.textContent)).length;
    }

    function setMeta(doc) {
      const meta = $('lgMeta');
      meta.replaceChildren();
      if (!doc) {
        meta.textContent = 'No text saved yet for the ' + NAMES[state.type] + '.';
        return;
      }
      meta.append(
        el('strong', '', 'Version ' + doc.version),
        document.createTextNode(' - last updated ' + formatDate(doc.created_at) + ' by ' + doc.author)
      );
    }

    function showCurrent() {
      const doc = state.docs && state.docs[state.type] ? state.docs[state.type].current : null;
      state.viewing = null;
      editor.innerHTML = doc ? doc.content : '';
      state.baseline = editor.innerHTML;   // the browser's own version of the HTML, so "changed?" is accurate
      note.value = '';
      $('lgViewBanner').hidden = true;
      $('lgDraftBanner').hidden = true;
      setReadOnly(false);
      setMeta(doc);
    }

    function renderTabs() {
      page.querySelectorAll('.lg-tab').forEach((tab) => {
        const on = tab.dataset.type === state.type;
        tab.classList.toggle('is-active', on);
        tab.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }

    function renderVersions() {
      const list = $('lgVersions');
      list.replaceChildren();
      const versions = state.docs && state.docs[state.type] ? state.docs[state.type].versions : [];
      if (!versions.length) {
        list.appendChild(el('li', 'lg-version-meta', 'No versions yet.'));
        return;
      }
      versions.forEach((v) => {
        const li = el('li', 'lg-version');
        const top = el('div', 'lg-version-top');
        top.appendChild(el('span', '', 'Version ' + v.version));
        if (v.is_current) top.appendChild(el('span', 'lg-badge', 'Current'));
        li.appendChild(top);
        li.appendChild(el('div', 'lg-version-meta', formatDate(v.created_at) + ' - ' + v.author));
        if (v.change_note) li.appendChild(el('div', 'lg-version-note', v.change_note));

        if (!v.is_current) {
          const actions = el('div', 'lg-version-actions');
          const view = el('button', 'lg-link-btn', 'View');
          view.type = 'button';
          view.addEventListener('click', () => viewVersion(v.version));
          const restore = el('button', 'lg-link-btn is-accent', 'Restore');
          restore.type = 'button';
          restore.addEventListener('click', () => restoreVersion(v.version));
          actions.append(view, restore);
          li.appendChild(actions);
        }
        list.appendChild(li);
      });
    }

    // Modals live at the bottom of the Settings page (same design as the other Settings confirmations).
    const modalRoot = page.closest('#crmSettingsPage') || document;
    const modalById = (id) => modalRoot.querySelector('#' + id);

    /** Styled confirmation. Resolves true only when the person presses the main button. */
    function askConfirm(opts) {
      const modalEl = modalById('legalConfirmModal');
      if (!modalEl || !window.bootstrap || !window.bootstrap.Modal) return Promise.resolve(window.confirm(opts.text));

      const yes = modalEl.querySelector('[data-lg-yes]');
      modalEl.querySelector('[data-lg-title]').textContent = opts.title;
      modalEl.querySelector('[data-lg-text]').textContent = opts.text;
      yes.textContent = opts.yes || 'Yes';
      yes.className = 'btn px-4 py-2 ' + (opts.danger ? 'modal-btn-danger' : 'modal-btn-save');

      return new Promise((resolve) => {
        let answer = false;
        const modal = window.bootstrap.Modal.getOrCreateInstance(modalEl);
        const onYes = () => { answer = true; modal.hide(); };
        const onHidden = () => {
          yes.removeEventListener('click', onYes);
          modalEl.removeEventListener('hidden.bs.modal', onHidden);
          resolve(answer);
        };
        yes.addEventListener('click', onYes);
        modalEl.addEventListener('hidden.bs.modal', onHidden);
        modal.show();
      });
    }

    /** Styled "link address" box. Resolves with the address, or null when cancelled. */
    function askLink() {
      const modalEl = modalById('legalLinkModal');
      if (!modalEl || !window.bootstrap || !window.bootstrap.Modal) {
        const url = window.prompt('Link address (starts with https://, mailto: or tel:)', 'https://');
        return Promise.resolve(url && /^(https?:\/\/|mailto:|tel:)/i.test(url.trim()) ? url.trim() : null);
      }

      const form = modalEl.querySelector('form');
      const input = modalEl.querySelector('[data-lg-link-input]');
      const error = modalEl.querySelector('[data-lg-link-error]');
      input.value = 'https://';
      error.classList.add('d-none');

      return new Promise((resolve) => {
        let result = null;
        const modal = window.bootstrap.Modal.getOrCreateInstance(modalEl);
        const onSubmit = (e) => {
          e.preventDefault();
          const value = input.value.trim();
          if (!/^(https?:\/\/|mailto:|tel:)\S+/i.test(value)) {
            error.textContent = 'The link must start with https://, mailto: or tel:';
            error.classList.remove('d-none');
            input.focus();
            return;
          }
          result = value;
          modal.hide();
        };
        const onShown = () => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); };
        const onHidden = () => {
          form.removeEventListener('submit', onSubmit);
          modalEl.removeEventListener('shown.bs.modal', onShown);
          modalEl.removeEventListener('hidden.bs.modal', onHidden);
          resolve(result);
        };
        form.addEventListener('submit', onSubmit);
        modalEl.addEventListener('shown.bs.modal', onShown);
        modalEl.addEventListener('hidden.bs.modal', onHidden);
        modal.show();
      });
    }

    async function discardCheck() {
      if (!isDirty()) return true;
      const ok = await askConfirm({
        title: 'Discard changes?',
        text: 'You have unsaved changes to the ' + NAMES[state.type] + '. Restoring an older version will discard them. Continue?',
        yes: 'Discard Changes',
        danger: true
      });
      if (ok) clearDraft(state.type);
      return ok;
    }

    /* ---------------- auto-saved draft (kept in this browser) ---------------- */
    // Your unsaved text and change note are copied to this browser while you type, so a refresh, a closed tab or
    // going to another page does not lose them. It is NOT a new version: customers see nothing until you press
    // "Save as new version". The draft is removed once you save or discard.

    const draftKey = (type) => 'lg_draft_v1_' + type;
    const draftStatus = $('lgDraftStatus');
    let draftTimer = null;

    function currentVersion() {
      const doc = state.docs && state.docs[state.type] ? state.docs[state.type].current : null;
      return doc ? Number(doc.version) : 0;
    }

    function clockText(ms) {
      return new Date(ms).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
    }

    function clearDraft(type) {
      clearTimeout(draftTimer);
      try { window.localStorage.removeItem(draftKey(type)); } catch (e) { /* storage blocked */ }
      if (draftStatus) draftStatus.textContent = '';
      const banner = $('lgDraftBanner');
      if (banner) banner.hidden = true;
    }

    function draftHtml() {
      const copy = editor.cloneNode(true);
      copy.querySelectorAll('[data-lg-ph]').forEach((s) => {
        if (s.textContent.replace(/\u200b/g, '') === '') s.remove(); else s.removeAttribute('data-lg-ph');
      });
      return copy.innerHTML.replace(/\u200b/g, '');
    }

    function saveDraft() {
      clearTimeout(draftTimer);
      if (!state.docs || state.viewing || state.busy) return;
      try {
        const html = draftHtml();
        if (html === state.baseline && !note.value.trim()) {
          window.localStorage.removeItem(draftKey(state.type));
          if (draftStatus) draftStatus.textContent = '';
          return;
        }
        const at = Date.now();
        window.localStorage.setItem(draftKey(state.type), JSON.stringify({
          html: html, note: note.value, base: currentVersion(), at: at
        }));
        if (draftStatus) draftStatus.textContent = 'Draft saved ' + clockText(at);
      } catch (e) {
        if (draftStatus) draftStatus.textContent = 'Draft could not be saved on this browser';
      }
    }

    function scheduleDraft() {
      if (state.viewing) return;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(saveDraft, 500);
    }

    function restoreDraft() {
      let draft = null;
      try { draft = JSON.parse(window.localStorage.getItem(draftKey(state.type)) || 'null'); } catch (e) { draft = null; }
      if (!draft || typeof draft.html !== 'string') return;
      if (draft.html === state.baseline && !String(draft.note || '').trim()) { clearDraft(state.type); return; }

      editor.innerHTML = draft.html;
      note.value = draft.note || '';
      let text = 'Your unsaved draft from ' + clockText(draft.at) + ' was restored.';
      if (Number(draft.base) !== currentVersion()) {
        text += ' A newer version was saved after this draft was started, so please check it before saving.';
      }
      $('lgDraftText').textContent = text;
      $('lgDraftBanner').hidden = false;
      if (draftStatus) draftStatus.textContent = 'Draft saved ' + clockText(draft.at);
    }

    /* ---------------- actions ---------------- */

    async function load() {
      const json = await request('list');
      state.docs = json.documents;
      state.csrf = json.csrf_token || state.csrf;
      renderTabs();
      renderVersions();
      showCurrent();
      restoreDraft();
    }

    async function viewVersion(version) {
      saveDraft();   // your unsaved text is kept as a draft, so no question is needed
      try {
        const json = await request('version', { type: state.type, version: String(version) });
        state.viewing = version;
        editor.innerHTML = json.content;
        setReadOnly(true);
        $('lgViewText').textContent = 'Viewing version ' + version + ' (read only). Restore it from the history list, or go back.';
        $('lgViewBanner').hidden = false;
        editor.scrollTop = 0;
      } catch (error) {
        showMsg(error.message, 'err');
      }
    }

    async function restoreVersion(version) {
      if (!(await discardCheck())) return;
      const ok = await askConfirm({
        title: 'Restore version ' + version + '?',
        text: 'It will be saved as a new version of the ' + NAMES[state.type] + ' and shown to customers right away.',
        yes: 'Yes, Restore'
      });
      if (!ok) return;
      try {
        const json = await call('restore', { type: state.type, version: String(version) }, true);
        await load();
        showMsg(json.message, 'ok');
      } catch (error) {
        showMsg(error.message, 'err');
      }
    }

    async function save() {
      if (state.busy || state.viewing) return;

      tidy();
      if (!editor.textContent.trim()) {
        showMsg('The text is empty.', 'err');
        editor.focus();
        return;
      }
      if (!isDirty()) {
        showMsg('No changes to save.', 'err');
        return;
      }
      const changeNote = note.value.trim();
      if (!changeNote) {
        showMsg('Write a short note about what you changed.', 'err');
        note.focus();
        return;
      }
      const left = placeholdersLeft();
      if (left) {
        const ok = await askConfirm({
          title: 'Placeholders still in the text',
          text: left + ' [bracket] placeholder(s) are still in the text and customers will see them. Save anyway?',
          yes: 'Save Anyway'
        });
        if (!ok) return;
      }

      state.busy = true;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving...';
      try {
        const json = await call('save', { type: state.type, content: editor.innerHTML, change_note: changeNote }, true);
        clearDraft(state.type);
        await load();
        showMsg(json.message + ' Customers see the new text now.', 'ok');
      } catch (error) {
        showMsg(error.message, 'err');
      } finally {
        state.busy = false;
        saveBtn.textContent = 'Save as new version';
        saveBtn.disabled = !!state.viewing;
      }
    }

    /* ---------------- text size and color ---------------- */
    // Saved as CSS classes fs-8 ... fs-72 (the number is the size in px) instead of inline styles. The same class
    // names are defined in all-pages.css (this editor) and terms.css (public page).
    // legal-api.php must allow <span class="fs-NN">.

    const SIZE_MIN = 8;
    const SIZE_MAX = 72;

    function hasPrefix(node, prefix) {
      return Array.from(node.classList).some((c) => c.indexOf(prefix) === 0);
    }

    function hasAncestorWith(node, prefix) {
      for (let n = node.parentElement; n && n !== editor; n = n.parentElement) {
        if (n.tagName === 'SPAN' && hasPrefix(n, prefix)) return true;
      }
      return false;
    }

    function dropClasses(node, prefix) {
      Array.from(node.classList).filter((c) => c.indexOf(prefix) === 0).forEach((c) => node.classList.remove(c));
      if (!node.classList.length) node.removeAttribute('class');
    }

    // execCommand makes <font size> tags; turn them into <span class="..."> and keep the text selected.
    function convertFonts(attr, prefix, className) {
      const made = [];
      editor.querySelectorAll('font[' + attr + ']').forEach((font) => {
        const span = document.createElement('span');
        span.className = className;
        while (font.firstChild) span.appendChild(font.firstChild);
        font.replaceWith(span);
        span.querySelectorAll('span').forEach((inner) => dropClasses(inner, prefix));   // the newest choice wins
        made.push(span);
      });
      if (made.length) {
        const range = document.createRange();
        range.setStart(made[0], 0);
        range.setEnd(made[made.length - 1], made[made.length - 1].childNodes.length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }

    // The size box shows the real size (in px) of the selected text, or of the cursor position.
    const sizeVal = $('lgSizeVal');
    let savedRange = null;   // the selection inside the editor, kept while the person types in the size box
    // Size chosen with no text selected: an empty sized <span> (holding one invisible character) is placed at the
    // cursor, so the cursor itself grows or shrinks and whatever is typed next gets that size (like Word).
    let pendingSpan = null;

    function sizeAt(node) {
      const el = node && node.nodeType !== 1 ? node.parentElement : node;
      return el ? Math.round(parseFloat(window.getComputedStyle(el).fontSize)) : 15;
    }

    function updateSizeLabel() {
      const sel = window.getSelection();
      if (!sizeVal || !sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) return;
      savedRange = sel.getRangeAt(0).cloneRange();
      // the cursor moved away from the waiting span, so it is no longer needed
      if (pendingSpan && (!pendingSpan.isConnected || !pendingSpan.contains(sel.anchorNode))) dropPlaceholder();
      if (document.activeElement !== sizeVal) sizeVal.value = String(sizeAt(sel.anchorNode));
    }

    /* ---------------- text alignment (left / center / right / justify) ---------------- */
    // Saved as a class on the line (ta-center, ta-right, ta-justify); left is the normal look and has no class.
    const ALIGNS = ['left', 'center', 'right', 'justify'];
    const ALIGN_ICONS = { left: 'bi-text-left', center: 'bi-text-center', right: 'bi-text-right', justify: 'bi-justify' };
    const alignWrap = $('lgAlign');
    const alignBtn = $('lgAlignBtn');
    const alignMenu = $('lgAlignMenu');
    const alignIcon = $('lgAlignIcon');
    const alignCaption = $('lgAlignCaption');
    const ALIGN_NAMES = { left: 'Align left', center: 'Center', right: 'Align right', justify: 'Justify' };
    let alignCurrent = 'left';

    function alignOf(block) {
      for (let i = 1; i < ALIGNS.length; i++) if (block.classList.contains('ta-' + ALIGNS[i])) return ALIGNS[i];
      return 'left';
    }

    // The lines (paragraphs, headings, list items) touched by the cursor or the selection.
    function selectedBlocks() {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) return [];
      let blocks;
      if (sel.isCollapsed) {
        const one = blockOf(sel.anchorNode);
        blocks = one === editor ? [] : [one];
      } else {
        const range = sel.getRangeAt(0);
        blocks = Array.from(editor.querySelectorAll('p, h2, h3, h4, li, blockquote')).filter((el) => {
          if (!range.intersectsNode(el)) return false;
          const inside = document.createRange();
          inside.selectNodeContents(el);
          // skip a line that the selection only touches at its very start or end (e.g. after a triple-click)
          return range.compareBoundaryPoints(Range.END_TO_START, inside) < 0 && range.compareBoundaryPoints(Range.START_TO_END, inside) > 0;
        });
      }
      return blocks.filter((b) => !blocks.some((o) => o !== b && b.contains(o)));
    }

    function closeAlign() {
      alignMenu.hidden = true;
      alignBtn.classList.remove('is-open');
      alignBtn.setAttribute('aria-expanded', 'false');
    }

    // Some lines were "centered" by typing many blank spaces in front of the text. Those spaces push the text
    // sideways and make the alignment buttons look broken, so they are removed from the line when you align it.
    function trimEdgeSpaces(block) {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (let i = 0; i < nodes.length; i++) {            // from the start
        const n = nodes[i];
        const lead = /^[\u00a0\u200b\s]+/.exec(n.data);
        if (!lead) break;
        n.deleteData(0, lead[0].length);
        if (n.data.length) break;
      }
      for (let i = nodes.length - 1; i >= 0; i--) {       // from the end
        const n = nodes[i];
        const tail = /[\u00a0\u200b\s]+$/.exec(n.data);
        if (!tail) { if (n.data.length) break; continue; }
        n.deleteData(n.data.length - tail[0].length, tail[0].length);
        if (n.data.length) break;
      }
    }

    function setAlign(name) {
      if (editor.getAttribute('contenteditable') !== 'true' || ALIGNS.indexOf(name) === -1) return;
      editor.focus();
      let blocks = selectedBlocks();
      if (!blocks.length) {   // loose text with no line around it yet
        document.execCommand('formatBlock', false, '<p>');
        blocks = selectedBlocks();
      }
      if (!blocks.length) return;
      blocks.forEach((b) => {
        trimEdgeSpaces(b);
        ALIGNS.forEach((a) => b.classList.remove('ta-' + a));
        if (name !== 'left') b.classList.add('ta-' + name);
        if (!b.classList.length) b.removeAttribute('class');
      });
      updateToolbarState();
      scheduleDraft();
    }

    // Lights up the toolbar buttons that match the text at the cursor / selection (Bold, Italic, Heading, list...).
    const BLOCK_BUTTONS = { '<h3>': 'H3', '<h4>': 'H4', '<p>': 'P' };
    const TOGGLE_CMDS = ['bold', 'italic', 'underline', 'insertUnorderedList', 'insertOrderedList'];

    function updateToolbarState() {
      if (editor.getAttribute('contenteditable') !== 'true') return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) return;

      let blockTag = '';
      let inLink = false;
      for (let n = sel.anchorNode; n && n !== editor; n = n.parentNode) {
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'A') inLink = true;
        if (!blockTag && /^(H3|H4|P|LI|BLOCKQUOTE|DIV)$/.test(n.tagName)) blockTag = n.tagName;
      }
      if (blockTag === 'DIV' || !blockTag) blockTag = 'P';   // plain text with no tag counts as a paragraph

      page.querySelectorAll('.lg-tool[data-cmd]').forEach((btn) => {
        const cmd = btn.dataset.cmd;
        let on = false;
        if (cmd === 'formatBlock') {
          on = BLOCK_BUTTONS[btn.dataset.val] === blockTag;
        } else if (cmd === 'createLink') {
          on = inLink;
        } else if (TOGGLE_CMDS.indexOf(cmd) !== -1) {
          try { on = document.queryCommandState(cmd); } catch (e) { on = false; }
        } else {
          return;
        }
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });

      // the alignment button shows the alignment of the current line, like Google Docs
      const blocks = selectedBlocks();
      const current = blocks.length ? alignOf(blocks[0]) : 'left';
      alignCurrent = current;
      alignIcon.className = 'bi ' + ALIGN_ICONS[current];
      alignCaption.textContent = 'Now: ' + ALIGN_NAMES[current];
      alignMenu.querySelectorAll('[data-align]').forEach((opt) => opt.classList.toggle('is-active', opt.dataset.align === current));
    }

    const onSelectionChange = () => {
      if (!page.isConnected) { document.removeEventListener('selectionchange', onSelectionChange); return; }
      updateSizeLabel();
      updateToolbarState();
    };
    document.addEventListener('selectionchange', onSelectionChange);

    function applySize(px) {
      px = Math.max(SIZE_MIN, Math.min(SIZE_MAX, Math.round(px)));
      document.execCommand('styleWithCSS', false, false);
      document.execCommand('fontSize', false, '7');
      convertFonts('size', 'fs-', 'fs-' + px);
      updateSizeLabel();
    }

    function dropPlaceholder() {
      const span = pendingSpan;
      pendingSpan = null;
      if (!span || !span.isConnected) return;
      if (span.textContent.replace(/\u200b/g, '') === '') span.remove();   // nothing was typed in it
      else span.removeAttribute('data-lg-ph');
    }

    // Text was typed in the waiting span: remove its invisible character (the cursor stays where it is).
    function settlePlaceholder() {
      const span = pendingSpan;
      if (!span || !span.isConnected || span.textContent.replace(/\u200b/g, '') === '') return;
      const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        let at;
        while ((at = node.data.indexOf('\u200b')) !== -1) node.deleteData(at, 1);
      }
      span.removeAttribute('data-lg-ph');
      pendingSpan = null;
    }

    // Selected text: change it now. Only a cursor: put a sized, empty span at the cursor for the next typing.
    function setSize(px) {
      px = Math.max(SIZE_MIN, Math.min(SIZE_MAX, Math.round(px)));
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) {
        showMsg('Click in the text first, then change its size.', 'err');
        return;
      }
      if (!sel.isCollapsed) {
        dropPlaceholder();
        applySize(px);
      } else if (pendingSpan && pendingSpan.isConnected && pendingSpan.contains(sel.anchorNode)) {
        pendingSpan.className = 'fs-' + px;   // still empty: only change its size
      } else {
        dropPlaceholder();
        const span = document.createElement('span');
        span.className = 'fs-' + px;
        span.setAttribute('data-lg-ph', '1');
        const mark = document.createTextNode('\u200b');
        span.appendChild(mark);
        sel.getRangeAt(0).insertNode(span);
        pendingSpan = span;
        const caret = document.createRange();
        caret.setStart(mark, 1);
        caret.collapse(true);
        sel.removeAllRanges();
        sel.addRange(caret);
      }
      sizeVal.value = String(px);
      if (/text first|Type a size/.test(msgBox.textContent)) msgBox.hidden = true;
    }

    // Bullet/number buttons can leave a <p> inside each <li>, which adds extra space and makes the other
    // items look different. Remove that extra wrapper and keep the cursor where it was.
    function fixLists() {
      const sel = window.getSelection();
      const range = sel && sel.rangeCount && editor.contains(sel.anchorNode) ? sel.getRangeAt(0) : null;
      let pos = range ? [range.startContainer, range.startOffset, range.endContainer, range.endOffset] : null;
      editor.querySelectorAll('li > p, li > div').forEach((block) => {
        const li = block.parentNode;
        const alone = Array.from(li.childNodes).every((n) => n === block || (n.nodeType === 3 && !n.textContent.trim()));
        if (!alone) return;
        const idx = Array.prototype.indexOf.call(li.childNodes, block);
        if (pos) {
          if (pos[0] === block) pos[1] += idx, pos[0] = li;
          if (pos[2] === block) pos[3] += idx, pos[2] = li;
        }
        Array.from(block.classList).filter((cl) => cl.indexOf('ta-') === 0).forEach((cl) => li.classList.add(cl));   // keep the alignment
        while (block.firstChild) li.insertBefore(block.firstChild, block);
        block.remove();
      });
      if (pos && pos[0].isConnected && pos[2].isConnected) {
        try {
          const fresh = document.createRange();
          fresh.setStart(pos[0], pos[1]);
          fresh.setEnd(pos[2], pos[3]);
          sel.removeAllRanges();
          sel.addRange(fresh);
        } catch (e) { /* the cursor simply stays where the browser put it */ }
      }
    }

    // "Clear formatting" should also remove our size/color classes from the selected text.
    function clearCustom() {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      editor.querySelectorAll('span').forEach((s) => {
        if (sel.containsNode(s, true)) { dropClasses(s, 'fs-'); }
      });
    }

    // Before saving: remove choices that change nothing (normal size on plain text) and empty spans.
    function tidy() {
      fixLists();
      pendingSpan = null;
      editor.querySelectorAll('[data-lg-ph]').forEach((s) => s.removeAttribute('data-lg-ph'));
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      const texts = [];
      while (walker.nextNode()) texts.push(walker.currentNode);
      texts.forEach((t) => { if (t.data.indexOf('\u200b') !== -1) t.data = t.data.replace(/\u200b/g, ''); });
      editor.querySelectorAll('span[class]').forEach((s) => {   // sized spans with nothing inside
        if (/(?:^|\s)fs-\d+(?:\s|$)/.test(s.className) && !s.textContent && !s.querySelector('br, img')) s.remove();
      });
      editor.querySelectorAll('span').forEach((s) => {
        if (!s.classList.length) s.removeAttribute('class');
      });
      editor.querySelectorAll('span').forEach((s) => {
        if (s.attributes.length) return;
        while (s.firstChild) s.parentNode.insertBefore(s.firstChild, s);
        s.remove();
      });
      editor.normalize();
    }

    /* ---------------- events ---------------- */

    page.querySelectorAll('.lg-tab').forEach((tab) => {
      tab.addEventListener('click', async () => {
        if (tab.dataset.type === state.type) return;
        saveDraft();   // your unsaved text stays as a draft for this document, so no question is needed
        state.type = tab.dataset.type;
        renderTabs();
        renderVersions();
        showCurrent();
        restoreDraft();
      });
    });

    page.querySelectorAll('[data-cmd]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => e.preventDefault());   // keep the text selection
      btn.addEventListener('click', async () => {
        if (editor.getAttribute('contenteditable') !== 'true') return;
        editor.focus();
        const cmd = btn.dataset.cmd;
        if (cmd === 'createLink') {
          const selection = window.getSelection();
          if (!selection || selection.isCollapsed) {
            showMsg('Select the text first, then click the link button.', 'err');
            return;
          }
          const saved = selection.getRangeAt(0).cloneRange();   // the box below steals the selection
          const url = await askLink();
          if (!url) return;
          editor.focus();
          selection.removeAllRanges();
          selection.addRange(saved);
          document.execCommand('createLink', false, url);
          return;
        }
        document.execCommand(cmd, false, btn.dataset.val || null);
        if (cmd === 'removeFormat') clearCustom();
        if (cmd === 'insertUnorderedList' || cmd === 'insertOrderedList') fixLists();
        updateToolbarState();
      });
    });

    page.querySelectorAll('[data-size]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => e.preventDefault());   // keep the text selection
      btn.addEventListener('click', () => {
        if (editor.getAttribute('contenteditable') !== 'true') return;
        editor.focus();
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) {
          showMsg('Click in the text first, then change its size.', 'err');
          return;
        }
        setSize(sizeAt(sel.anchorNode) + Number(btn.dataset.size));   // always exactly 1px
      });
    });

    alignBtn.addEventListener('mousedown', (e) => e.preventDefault());   // keep the text selection
    alignMenu.addEventListener('mousedown', (e) => e.preventDefault());
    alignBtn.addEventListener('click', () => {
      const opening = alignMenu.hidden;
      alignMenu.hidden = !opening;
      alignBtn.classList.toggle('is-open', opening);
      alignBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
    });
    alignMenu.querySelectorAll('[data-align]').forEach((opt) => {
      opt.addEventListener('click', () => { setAlign(opt.dataset.align); closeAlign(); });
      opt.addEventListener('mouseenter', () => { alignCaption.textContent = ALIGN_NAMES[opt.dataset.align]; });
    });
    alignMenu.addEventListener('mouseleave', () => { alignCaption.textContent = 'Now: ' + ALIGN_NAMES[alignCurrent]; });
    const onOutside = (e) => {
      if (!page.isConnected) {
        document.removeEventListener('mousedown', onOutside);
        document.removeEventListener('keydown', onOutside);
        return;
      }
      if (alignMenu.hidden) return;
      if (e.type === 'keydown' ? e.key === 'Escape' : !alignWrap.contains(e.target)) closeAlign();
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onOutside);

    // Type an exact size (8-72) and press Enter: it is applied to the selected text, or to the next text you type.
    sizeVal.addEventListener('input', () => { sizeVal.value = sizeVal.value.replace(/\D/g, '').slice(0, 2); });
    sizeVal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); editor.focus(); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (editor.getAttribute('contenteditable') !== 'true') return;
      const px = parseInt(sizeVal.value, 10);
      if (!(px >= SIZE_MIN && px <= SIZE_MAX)) {
        showMsg('Type a size between ' + SIZE_MIN + ' and ' + SIZE_MAX + '.', 'err');
        return;
      }
      editor.focus();
      if (savedRange) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(savedRange);
      }
      setSize(px);
    });

    // Deleting letters should not change the size you were typing at. When a delete empties a sized piece of text
    // inside the same line, the browser falls back to the size around it (for example 28); put the old size back.
    let deleteInfo = null;

    function blockOf(node) {
      for (let n = node; n && n !== editor; n = n.parentNode) {
        if (n.nodeType === 1 && /^(P|H3|H4|LI|BLOCKQUOTE|DIV)$/.test(n.tagName)) return n;
      }
      return editor;
    }

    editor.addEventListener('beforeinput', (e) => {
      deleteInfo = null;
      if (!/^delete/.test(e.inputType)) return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) return;
      const start = sel.getRangeAt(0).startContainer;
      deleteInfo = { size: sizeAt(start), block: blockOf(start) };
    });

    editor.addEventListener('input', (e) => {
      settlePlaceholder();
      const info = deleteInfo;
      deleteInfo = null;
      if (!info || !/^delete/.test(e.inputType)) return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed || !editor.contains(sel.anchorNode)) return;
      if (!info.block.isConnected || blockOf(sel.anchorNode) !== info.block) return;   // lines were joined: keep the browser's choice
      if (sizeAt(sel.anchorNode) !== info.size) setSize(info.size);
    });

    editor.addEventListener('focus', () => {
      try {
        document.execCommand('styleWithCSS', false, false);
        document.execCommand('defaultParagraphSeparator', false, 'p');
      } catch (e) { /* older browsers */ }
    });

    // Paste as plain text: text copied from Word or a website brings hidden styles with it.
    editor.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData('text/plain');
      document.execCommand('insertText', false, text);
    });

    $('lgBackToCurrent').addEventListener('click', () => { showCurrent(); restoreDraft(); });
    discardBtn.addEventListener('click', async () => {
      if (!isDirty()) return;
      const ok = await askConfirm({
        title: 'Discard changes?',
        text: 'Your changes to the ' + NAMES[state.type] + ' will be lost and the saved text will come back.',
        yes: 'Discard Changes',
        danger: true
      });
      if (ok) { clearDraft(state.type); showCurrent(); }
    });
    saveBtn.addEventListener('click', save);

    // draft: copy to this browser while typing, and once more when the page is left or hidden
    editor.addEventListener('input', scheduleDraft);
    note.addEventListener('input', scheduleDraft);
    editor.addEventListener('blur', saveDraft);
    note.addEventListener('blur', saveDraft);
    const flushDraft = () => {
      if (!page.isConnected) {   // this page was replaced; stop listening so an old copy never overwrites a newer draft
        window.removeEventListener('pagehide', flushDraft);
        document.removeEventListener('visibilitychange', onHidden);
        return;
      }
      saveDraft();
    };
    const onHidden = () => { if (document.hidden) flushDraft(); };
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('visibilitychange', onHidden);
    $('lgDraftDiscard').addEventListener('click', async () => {
      const ok = await askConfirm({
        title: 'Discard draft?',
        text: 'The restored draft will be deleted and the saved text of the ' + NAMES[state.type] + ' will come back.',
        yes: 'Discard Draft',
        danger: true
      });
      if (ok) { clearDraft(state.type); showCurrent(); }
    });

    load().catch((error) => {
      $('lgMeta').textContent = '';
      showMsg(error.message, 'err');
    });
  }

  function scan() {
    const page = document.getElementById('legalPagesPage');
    // Admin only (the server refuses everyone else too). The same "role-admin" class settings.js uses.
    if (!document.documentElement.classList.contains('role-admin')) return;
    if (page && page.dataset.ready !== '1') init(page);
  }

  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
  scan();
})();