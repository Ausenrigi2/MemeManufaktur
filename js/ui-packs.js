// ============ Pakete-Seite ============
import { el, t, toast, uid } from './lib.js';
import { Packs, ServerAPI, optimizeImage } from './packs.js';

// Eigene Styles, ohne styles.css anzufassen (index.html bleibt unverändert).
if (!document.querySelector('link[href="css/packs.css"]')) {
  document.head.append(el('link', { rel: 'stylesheet', href: 'css/packs.css' }));
}

const PAGE_SIZE = 60;
let thumbUrls = [];

function revokeThumbs() {
  for (const url of thumbUrls) URL.revokeObjectURL(url);
  thumbUrls = [];
}

// Verlässt man die Pakete-Seite, hängen sonst alle Thumbnail-Blobs im Speicher.
window.addEventListener('hashchange', () => {
  if (!location.hash.startsWith('#/pakete')) revokeThumbs();
});

// ---------- Modale (statt prompt/confirm) ----------
function openModal(title, buildBody, onClose) {
  const body = el('div', { class: 'modal-body' });
  const titleId = 'modal-title-' + Math.random().toString(36).slice(2, 8);
  const closeBtn = el('button', { class: 'btn btn-icon btn-sm', type: 'button', 'aria-label': t('ui.close') }, '✕');
  const modal = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    el('div', { class: 'modal-head' }, el('h3', { id: titleId, style: 'margin:0' }, title), closeBtn),
    body,
  );
  const backdrop = el('div', { class: 'modal-backdrop' }, modal);
  const close = (val) => {
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    onClose(val);
  };
  const onKey = (e) => { if (e.key === 'Escape') close(null); };
  closeBtn.addEventListener('click', () => close(null));
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(null); });
  backdrop.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const focusables = [...modal.querySelectorAll('button, input, select, textarea, a[href]')]
      .filter((n) => !n.disabled && n.getClientRects().length);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  document.addEventListener('keydown', onKey);
  document.body.append(backdrop);
  body.append(buildBody(close));
  queueMicrotask(() => modal.querySelector('button, input, select, textarea')?.focus());
  return backdrop;
}

function promptModal({ title, value = '', placeholder = '', okLabel = t('ui.create') }) {
  return new Promise((resolve) => {
    let input;
    openModal(title, (close) => {
      input = el('input', { type: 'text', value, placeholder, maxlength: 60 });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value); });
      return el('div', {},
        input,
        el('div', { style: 'display:flex;gap:10px;justify-content:flex-end;margin-top:16px' },
          el('button', { class: 'btn', type: 'button', onclick: () => close(null) }, t('ui.cancel')),
          el('button', { class: 'btn btn-primary', type: 'button', onclick: () => close(input.value) }, okLabel),
        ),
      );
    }, (val) => resolve(val && String(val).trim() ? String(val).trim() : null));
    queueMicrotask(() => { input?.focus(); input?.select(); });
  });
}

function confirmModal(message, okLabel = t('ui.delete')) {
  return new Promise((resolve) => {
    openModal('⚠️', (close) => el('div', {},
      el('p', { style: 'margin-top:0' }, message),
      el('div', { style: 'display:flex;gap:10px;justify-content:flex-end' },
        el('button', { class: 'btn', type: 'button', onclick: () => close(false) }, t('ui.cancel')),
        el('button', { class: 'btn btn-red', type: 'button', onclick: () => close(true) }, okLabel),
      ),
    ), (val) => resolve(!!val));
  });
}

const mbText = (n) => (n / 1048576).toFixed(n < 10485760 ? 1 : 0);

export function openPacks() {
  revokeThumbs();
  const app = document.getElementById('app');
  app.innerHTML = '';

  const state = { q: '', limit: PAGE_SIZE };
  let packs = [];
  let templatesById = new Map();
  let serverItems = [];
  let meInfo = null;
  let uploading = false;
  let ready = false;
  let serverErrorShown = false;

  // ---------- Upload ----------
  const dropzone = el('div', { class: 'dropzone', role: 'button', tabindex: 0 },
    '🖼️ ' + t('pakete.drop'),
  );
  const dzInput = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const packSelect = el('select', { id: 'packs-target', 'aria-label': t('pakete.targetPack') });
  const newPackBtn = el('button', { class: 'btn btn-primary', type: 'button', onclick: () => newPack() }, '＋ ' + t('pakete.newPack'));

  const uploadCard = el('div', { class: 'card packs-upload' },
    el('div', { class: 'fieldrow' },
      el('div', { class: 'grow' }, el('label', { for: 'packs-target' }, t('pakete.targetPack')), packSelect),
      newPackBtn,
    ),
    dropzone, dzInput,
  );

  // ---------- Direkt auf den Server ----------
  const serverDropzone = el('div', { class: 'dropzone server-dropzone', role: 'button', tabindex: 0 },
    '☁️ ' + t('pakete.serverDrop'),
  );
  const serverInput = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  const sharedRadio = el('input', { type: 'radio', name: 'server-visibility', value: 'shared', checked: true });
  const privateRadio = el('input', { type: 'radio', name: 'server-visibility', value: 'private', disabled: !ServerAPI.user });
  const privateHint = el('p', { class: 'packs-sub' }, t('pakete.privateNeedAccount'));
  privateHint.hidden = !!ServerAPI.user;
  const serverUploadCard = el('div', { class: 'card packs-upload server-upload' },
    el('h2', {}, '🌐 ' + t('pakete.serverUpload')),
    el('p', { class: 'packs-sub' }, t('pakete.serverUploadLead')),
    el('p', { class: 'packs-sub server-upload-hint' }, t('pakete.serverUploadHint')),
    el('div', { class: 'fieldrow' },
      el('label', { class: 'packs-shared' }, sharedRadio, el('span', {}, t('pakete.shared'))),
      el('label', { class: 'packs-shared' }, privateRadio, el('span', {}, t('pakete.private'))),
    ),
    privateHint,
    serverDropzone, serverInput,
  );
  let serverUploading = false;

  function setServerBusy(busy) {
    serverUploading = busy;
    serverDropzone.classList.toggle('busy', busy);
    serverDropzone.setAttribute('aria-busy', String(busy));
    serverDropzone.setAttribute('aria-disabled', String(busy));
    serverDropzone.tabIndex = busy ? -1 : 0;
    serverInput.disabled = busy;
    sharedRadio.disabled = busy;
    privateRadio.disabled = busy || !ServerAPI.user;
  }

  async function uploadDirectToServer(fileList) {
    if (serverUploading) return;
    const files = [...fileList].filter((f) => !f.type || f.type.startsWith('image/'));
    if (!files.length) { toast('⚠️ ' + t('pakete.uploadNoImages')); return; }
    setServerBusy(true);
    serverInput.value = '';
    const shared = sharedRadio.checked || !ServerAPI.user;
    toast(t('pakete.serverUploading', { n: files.length }), 60000);
    let ok = 0;
    let failed = 0;
    try {
      // Erst alle optimieren, damit die Quota-Prüfung die echten Bytes sieht.
      const prepared = [];
      for (const raw of files) prepared.push(await optimizeImage(raw));

      let info = meInfo;
      if (ServerAPI.user) {
        try { info = await ServerAPI.me(); } catch { /* Session evtl. abgelaufen */ }
      }
      if (info?.quota) {
        const need = prepared.reduce((sum, f) => sum + f.size, 0);
        const free = Math.max(0, info.quota - info.used);
        if (need > free) {
          toast('⚠️ ' + t('pakete.serverUploadQuota', { need: mbText(need), free: mbText(free) }), 10000);
          return;
        }
      }

      // Einzelne Fehler (zu groß, kaputt, fremder Typ) stoppen den Rest nicht.
      for (let i = 0; i < prepared.length; i++) {
        const file = prepared[i];
        const id = uid('tpl');
        const name = file.name.replace(/\.[^.]+$/, '') || t('pakete.serverUpload');
        try {
          await ServerAPI.upload({ id, name, blob: file, mime: file.type || 'image/png', shared });
          ok++;
        } catch (e) {
          console.error(e);
          failed++;
          // Quota voll: der Rest passt garantiert auch nicht mehr.
          if (e.status === 413 && /quota/i.test(e.message)) {
            failed += prepared.length - i - 1;
            break;
          }
        }
      }
      if (ok) await refresh();
      if (failed) toast('⚠️ ' + t('pakete.serverUploadPartial', { ok, n: files.length, failed }), 10000);
      else toast(t('pakete.serverUploaded', { n: ok }));
    } catch (e) {
      console.error(e);
      toast('⚠️ ' + t('pakete.serverUploadFailed'));
    } finally {
      setServerBusy(false);
      serverInput.value = '';
    }
  }

  const openServerPicker = () => { if (!serverUploading) serverInput.click(); };
  serverDropzone.addEventListener('click', openServerPicker);
  serverDropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openServerPicker(); }
  });
  ['dragover', 'dragenter'].forEach((ev) => serverDropzone.addEventListener(ev, (e) => { e.preventDefault(); serverDropzone.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => serverDropzone.addEventListener(ev, (e) => { e.preventDefault(); serverDropzone.classList.remove('drag'); }));
  serverDropzone.addEventListener('drop', (e) => uploadDirectToServer(e.dataTransfer.files));
  serverInput.addEventListener('change', () => uploadDirectToServer(serverInput.files));

  function setBusy(busy) {
    uploading = busy;
    dropzone.classList.toggle('busy', busy);
    dropzone.setAttribute('aria-busy', String(busy));
    dropzone.setAttribute('aria-disabled', String(busy));
    dropzone.tabIndex = busy ? -1 : 0;
    dzInput.disabled = busy;
    packSelect.disabled = busy;
    newPackBtn.disabled = busy;
    listWrap.querySelectorAll('[data-upload]').forEach((b) => { b.disabled = busy; });
  }

  async function handleFiles(fileList) {
    if (uploading || !ready) return;
    const files = [...fileList].filter((f) => !f.type || f.type.startsWith('image/'));
    if (!files.length) { toast('⚠️ ' + t('pakete.uploadNoImages')); return; }
    if (!packs.length) { toast('⚠️ ' + t('pakete.uploadNeedPack')); return; }
    const packId = packs.some((p) => p.id === packSelect.value) ? packSelect.value : packs[0].id;

    setBusy(true);
    toast(t('pakete.uploading', { n: files.length }), 60000);
    try {
      const res = await Packs.uploadFiles(files, packId);
      toast(t('pakete.uploaded', { n: res.length }));
    } catch (e) {
      console.error(e);
      toast('⚠️ ' + t('pakete.uploadFailed'));
    } finally {
      setBusy(false);
      dzInput.value = '';
      await refresh();
    }
  }

  const openPicker = () => { if (!uploading) dzInput.click(); };
  dropzone.addEventListener('click', openPicker);
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); }
  });
  ['dragover', 'dragenter'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('drag'); }));
  dropzone.addEventListener('drop', (e) => handleFiles(e.dataTransfer.files));
  dzInput.addEventListener('change', () => {
    const files = [...dzInput.files];
    dzInput.value = '';
    handleFiles(files);
  });

  // ---------- Aktionen ----------
  async function newPack() {
    const name = await promptModal({ title: t('pakete.newPack'), placeholder: t('pakete.namePlaceholder') });
    if (!name) return;
    await Packs.createPack(name);
    await refresh();
  }
  async function renamePack(pack) {
    const name = await promptModal({ title: t('pakete.rename'), value: pack.name, okLabel: t('ui.save') });
    if (!name) return;
    pack.name = name;
    await Packs.updatePack(pack);
    await refresh();
  }
  async function deletePack(pack) {
    if (!(await confirmModal(t('pakete.confirmDelPack')))) return;
    await Packs.deletePack(pack.id);
    await refresh();
  }
  async function removeTemplate(id) {
    if (!(await confirmModal(t('pakete.confirmDelTpl')))) return;
    await Packs.removeTemplateFromPack(id);
    await refresh();
  }
  function useTemplate(tpl) {
    location.hash = `#/studio?template=${encodeURIComponent(tpl.id)}`;
  }
  function useServerTemplate(item) {
    location.hash = `#/studio?template=${encodeURIComponent('srv:' + item.id)}`;
  }
  function pickFor(pack) {
    if (uploading) return;
    packSelect.value = pack.id;
    dzInput.value = '';
    dzInput.click();
  }

  // ---------- Suche & Zähler ----------
  const searchInput = el('input', {
    type: 'search', class: 'packs-search-input', id: 'packs-search',
    placeholder: t('pakete.search'), 'aria-label': t('pakete.searchLabel'),
    autocomplete: 'off', spellcheck: 'false',
  });
  const countsEl = el('p', { class: 'packs-count', 'aria-live': 'polite' });
  const toolbar = el('div', { class: 'packs-toolbar' },
    el('div', { class: 'packs-search' }, searchInput),
    countsEl,
  );

  let searchTimer = 0;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.q = searchInput.value.trim().toLowerCase();
      state.limit = PAGE_SIZE;
      drawPacks();
      drawServer();
    }, 120);
  });

  // ---------- Render ----------
  const listWrap = el('div', { class: 'pack-grid' });
  const serverWrap = el('section', { class: 'server-section' });
  const accountHost = el('div');

  // ---------- Account (optional – nur mit Server) ----------
  function accountSection(info) {
    const body = el('div', { class: 'account-body' });
    if (!ServerAPI.available) { body.append(el('p', { style: 'color:var(--muted)' }, t('account.needserver'))); }
    else if (!info) {
      let mode = 'login';
      let busy = false;
      const email = el('input', { id: 'account-email', type: 'email', name: 'email', autocomplete: 'username', spellcheck: false, placeholder: 'you@example.com…' });
      const pw = el('input', { id: 'account-password', type: 'password', name: 'password', autocomplete: 'current-password', minlength: 8 });
      const errorEl = el('p', { class: 'panel-note', role: 'alert', hidden: true, style: 'color:var(--ink);font-weight:800' });
      const submit = el('button', { class: 'btn btn-primary', type: 'submit' }, t('account.login'));
      const loginTab = el('button', { class: 'btn btn-sm', type: 'button', 'aria-pressed': 'true' }, t('account.login'));
      const registerTab = el('button', { class: 'btn btn-sm', type: 'button', 'aria-pressed': 'false' }, t('account.register'));
      const tabs = el('div', { role: 'group', style: 'display:flex;gap:8px;margin:10px 0' }, loginTab, registerTab);
      const setMode = (next) => {
        mode = next;
        loginTab.setAttribute('aria-pressed', String(mode === 'login'));
        registerTab.setAttribute('aria-pressed', String(mode === 'register'));
        submit.textContent = t(mode === 'login' ? 'account.login' : 'account.register');
        pw.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
        errorEl.hidden = true;
      };
      const errorKey = (e) => ({
        email_taken: 'account.emailTaken',
        bad_credentials: 'account.badLogin',
        invalid_email: 'account.emailBad',
        password_short: 'account.pwShort',
        rate_limited: 'account.rateLimited',
      }[e.code] || null);
      const onSubmit = async (e) => {
        e.preventDefault();
        if (busy) return;
        const emailValue = email.value.trim();
        if (!emailValue) {
          errorEl.textContent = t('account.emailBad');
          errorEl.hidden = false;
          email.focus();
          return;
        }
        if (mode === 'register' && pw.value.length < 8) {
          errorEl.textContent = t('account.pwShort');
          errorEl.hidden = false;
          pw.focus();
          return;
        }
        busy = true;
        errorEl.hidden = true;
        const label = submit.textContent;
        submit.disabled = true;
        submit.textContent = label + ' …';
        try {
          if (mode === 'login') await ServerAPI.login(emailValue, pw.value);
          else await ServerAPI.register(emailValue, pw.value);
          await refresh();
        } catch (err) {
          const key = errorKey(err);
          errorEl.textContent = key ? t(key) : t('account.needserver');
          errorEl.hidden = false;
          if (err.code === 'email_taken' || err.code === 'invalid_email') email.focus();
          else pw.focus();
        } finally {
          busy = false;
          submit.disabled = false;
          submit.textContent = label;
        }
      };
      loginTab.addEventListener('click', () => setMode('login'));
      registerTab.addEventListener('click', () => setMode('register'));
      body.append(
        el('p', { style: 'color:var(--muted)' }, t('account.lead')),
        tabs,
        el('form', { onsubmit: onSubmit },
          el('div', { class: 'fieldrow' },
            el('div', { class: 'grow' }, el('label', { for: 'account-email' }, t('account.email')), email),
            el('div', { class: 'grow' }, el('label', { for: 'account-password' }, t('account.password')), pw),
          ),
          errorEl,
          el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap' }, submit),
        ),
      );
    } else {
      const pct = Math.min(100, Math.round((info.used / info.quota) * 100));
      const mb = (n) => (n / (1024 * 1024)).toFixed(n < 1048576 ? 1 : 0);
      body.append(
        el('p', {}, t('account.who', { email: info.user.email })),
        el('div', { class: 'quota' },
          el('div', { class: 'quota-track', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': info.quota, 'aria-valuenow': info.used, 'aria-label': t('account.quota', { used: mb(info.used), max: mb(info.quota) }) },
            el('i', { style: `width:${pct}%` }),
          ),
          el('span', {}, t('account.quota', { used: mb(info.used), max: mb(info.quota) })),
        ),
        el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap' },
          el('button', { class: 'btn btn-red', type: 'button', onclick: async () => { await ServerAPI.logout(); refresh(); } }, t('account.logout')),
          el('button', {
            class: 'btn btn-red', type: 'button',
            onclick: async () => {
              if (!(await confirmModal(t('account.deleteConfirm'), t('account.delete')))) return;
              try { await ServerAPI.deleteAccount(); await refresh(); toast(t('account.deleted')); }
              catch { toast('⚠️ ' + t('account.deleteFailed')); }
            },
          }, t('account.delete')),
        ),
      );
    }
    return el('details', { class: 'card account' },
      el('summary', {}, '👤 ' + (info ? info.user.email : t('account.summary'))),
      body,
    );
  }

  function packTemplates(pack) {
    return pack.tplIds.map((id) => templatesById.get(id)).filter(Boolean);
  }

  function matches(value, q) {
    return String(value || '').toLowerCase().includes(q);
  }

  function fillPackSelect() {
    const prev = packSelect.value;
    packSelect.replaceChildren(...packs.map((p) => el('option', { value: p.id }, p.name)));
    if (packs.some((p) => p.id === prev)) packSelect.value = prev;
  }

  function drawPacks() {
    revokeThumbs();
    listWrap.replaceChildren();
    const q = state.q;
    let visiblePacks = 0;

    for (const pack of packs) {
      const allTpls = packTemplates(pack);
      const packHit = !q || matches(pack.name, q);
      const tpls = packHit ? allTpls : allTpls.filter((tpl) => matches(tpl.name, q));
      if (q && !packHit && !tpls.length) continue;
      visiblePacks++;

      const thumbs = tpls.map((tpl) => {
        const img = el('img', { alt: tpl.name, loading: 'lazy', decoding: 'async' });
        const url = URL.createObjectURL(tpl.blob);
        thumbUrls.push(url);
        img.src = url;
        const open = () => useTemplate(tpl);
        return el('div', {
          class: 'pack-thumb', title: t('pakete.edit'), role: 'button', tabindex: 0,
          onclick: open,
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
        },
          img,
          el('button', { type: 'button', title: t('pakete.delTpl'), 'aria-label': t('pakete.delTpl'), onclick: (e) => { e.stopPropagation(); removeTemplate(tpl.id); } }, '🗑'),
          el('button', { class: 'edit', type: 'button', title: t('pakete.edit'), 'aria-label': t('pakete.edit'), onclick: (e) => { e.stopPropagation(); open(); } }, '✏️'),
        );
      });

      const countLabel = q && tpls.length !== allTpls.length
        ? `${tpls.length} / ${allTpls.length} ×`
        : `${allTpls.length} ×`;

      listWrap.append(
        el('article', { class: 'card pack-card' },
          el('div', { class: 'pack-head' },
            el('h3', {}, pack.name, pack.builtin ? el('span', { class: 'sticker', style: 'margin-left:8px' }, 'Built-in') : null),
            el('span', { class: 'pack-count' }, countLabel),
          ),
          tpls.length
            ? el('div', { class: 'pack-thumbs' }, ...thumbs)
            : el('p', { class: 'packs-sub' }, q
              ? t('pakete.noLocalResults', { q: searchInput.value.trim() })
              : t('pakete.empty')),
          el('div', { class: 'pack-actions' },
            el('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-upload': true, disabled: uploading, onclick: () => pickFor(pack) }, '＋ ' + t('pakete.addImages')),
            pack.builtin ? null : el('button', { class: 'btn btn-sm', type: 'button', onclick: () => renamePack(pack) }, t('pakete.rename')),
            pack.builtin ? null : el('button', { class: 'btn btn-sm btn-red', type: 'button', onclick: () => deletePack(pack) }, t('pakete.delete')),
          ),
        ),
      );
    }

    if (!visiblePacks) {
      const message = q && packs.length
        ? t('pakete.noLocalResults', { q: searchInput.value.trim() })
        : t('pakete.emptyAll');
      listWrap.append(el('div', { class: 'packs-empty' }, message));
    }
  }

  function serverHaystack(item) {
    const votes = Array.isArray(item.votes) ? item.votes.length : 0;
    return [item.name, item.id, item.mime, item.own ? 'own meins mine' : '', votes].join(' ').toLowerCase();
  }

  function serverCard(item) {
    const img = el('img', { alt: item.name, loading: 'lazy', decoding: 'async' });
    img.src = ServerAPI.url(item.id);
    const votes = Array.isArray(item.votes) ? item.votes : [];
    let voted = !!(meInfo && votes.includes(meInfo.user.id));

    let voteBtn = null;
    if (!item.own) {
      voteBtn = el('button', {
        class: 'btn btn-sm vote', type: 'button', disabled: !meInfo,
        'aria-pressed': String(voted), title: voted ? t('vote.undo') : t('vote.btn'),
      }, '▲ ' + votes.length);
      voteBtn.addEventListener('click', async () => {
        try {
          const d = await ServerAPI.vote(item.id);
          voted = !voted;
          voteBtn.setAttribute('aria-pressed', String(voted));
          voteBtn.title = voted ? t('vote.undo') : t('vote.btn');
          voteBtn.textContent = '▲ ' + d.votes;
        } catch (e) {
          console.error(e);
          toast('⚠️ ' + t('vote.failed'));
        }
      });
    }

    const removeBtn = item.own ? el('button', {
      class: 'btn btn-sm server-del', type: 'button',
      title: t('pakete.removeServer'), 'aria-label': t('pakete.removeServer'),
      onclick: async () => {
        if (!(await confirmModal(t('pakete.confirmDelTpl')))) return;
        try { await ServerAPI.remove(item.id); await refresh(); }
        catch (e) { console.error(e); toast('⚠️ ' + t('pakete.removeFailed')); }
      },
    }, '🗑') : null;

    return el('div', { class: 'server-tpl' },
      el('button', {
        class: 'server-open', type: 'button',
        title: t('pakete.use'), 'aria-label': t('pakete.use') + ': ' + item.name,
        onclick: () => useServerTemplate(item),
      }, img),
      el('div', { class: 'server-meta' },
        el('div', { class: 'server-name', title: item.name },
          el('span', { class: 'server-name-text' }, item.name),
          item.own ? el('span', { class: 'badge-own' }, t('pakete.own')) : null,
          !item.public ? el('span', { class: 'badge-own' }, t('pakete.privateBadge')) : null,
        ),
        (voteBtn || removeBtn)
          ? el('div', { class: 'server-actions' }, voteBtn, removeBtn)
          : null,
      ),
    );
  }

  function drawServer() {
    serverWrap.replaceChildren();
    if (!ServerAPI.available) return;

    const q = state.q;
    const filtered = q ? serverItems.filter((item) => serverHaystack(item).includes(q)) : serverItems;
    const nodes = [
      el('div', { class: 'server-head' },
        el('h2', {}, '🌐 ' + t('pakete.serverTitle')),
        el('span', { class: 'server-count' }, t('pakete.serverCount', { n: filtered.length })),
      ),
      el('p', { class: 'packs-sub' }, t('pakete.serverLead')),
      meInfo ? null : el('p', { class: 'packs-sub' }, t('vote.hint')),
    ];

    if (!filtered.length) {
      nodes.push(el('div', { class: 'packs-empty' },
        q ? t('pakete.noServerResults', { q: searchInput.value.trim() }) : t('pakete.serverEmpty'),
      ));
    } else {
      const visible = filtered.slice(0, state.limit);
      nodes.push(el('div', { class: 'server-list' }, ...visible.map(serverCard)));
      if (filtered.length > visible.length) {
        nodes.push(el('div', { class: 'packs-more' },
          el('button', { class: 'btn btn-sm', type: 'button', onclick: () => { state.limit += PAGE_SIZE; drawServer(); } }, t('pakete.loadMore')),
          el('small', {}, t('pakete.showing', { shown: visible.length, total: filtered.length })),
        ));
      }
    }
    serverWrap.append(...nodes.filter(Boolean));
  }

  function updateCounts() {
    let templates = 0;
    for (const pack of packs) templates += packTemplates(pack).length;
    let text = t('pakete.counts', { packs: packs.length, templates });
    if (ServerAPI.available) text += ' · ' + t('pakete.serverCount', { n: serverItems.length });
    countsEl.textContent = text;
  }

  async function refresh() {
    try {
      packs = await Packs.allPacks();
      const all = await Packs.allTemplates();
      templatesById = new Map(all.map((tpl) => [tpl.id, tpl]));
      meInfo = null;
      if (ServerAPI.available) {
        try { meInfo = await ServerAPI.me(); } catch {}
        try {
          serverItems = await ServerAPI.library();
          window.__serverTpls = serverItems;
        } catch (e) {
          console.error(e);
          serverItems = [];
          if (!serverErrorShown) {
            serverErrorShown = true;
            toast('⚠️ ' + t('pakete.serverError'));
          }
        }
      } else {
        serverItems = [];
      }
      ready = true;
    } catch (e) {
      console.error(e);
      toast('⚠️ ' + t('pakete.loadFailed'));
    }
    fillPackSelect();
    privateRadio.disabled = !ServerAPI.user;
    if (!ServerAPI.user) sharedRadio.checked = true;
    privateHint.hidden = !!ServerAPI.user;
    accountHost.replaceChildren(accountSection(meInfo));
    drawPacks();
    drawServer();
    updateCounts();
  }

  app.append(
    el('div', { class: 'wrap' },
      el('h1', {}, t('pakete.title')),
      el('p', { class: 'packs-lead' }, t('pakete.lead')),
      toolbar,
      accountHost,
      ServerAPI.available ? serverUploadCard : null,
      uploadCard,
      listWrap,
      serverWrap,
    ),
  );

  refresh();
}
