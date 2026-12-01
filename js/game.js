// ============ Meme-Partie: Lobby + Spiel-Phasen ============
import { el, t, LS, rand, shuffle, toast, confetti, roomCode, uid } from './lib.js';
import { MemeCanvas, renderMemeToDataUrl, renderMemeToCanvas } from './editor.js';
import { zoneFor, layerPatch, normLayers } from './textzones.js';
import { Packs, ServerAPI } from './packs.js';
import { Room } from './net.js';
import { createZip } from './zip.js';
import { scoreRound, applyTotals, allVotedFor } from './scoring.js';

// Spiel-Styles liegen in css/game.css; index.html bleibt unangetastet.
if (!document.querySelector('link[data-game-css]')) {
  document.head.append(el('link', { rel: 'stylesheet', href: 'css/game.css', 'data-game-css': '' }));
}

function fallbackCopy(text) {
  const tmp = el('input', { type: 'text', value: text, readonly: true, 'aria-hidden': 'true', tabindex: '-1', class: 'copy-helper' });
  document.body.append(tmp);
  tmp.select();
  tmp.setSelectionRange(0, text.length);
  const ok = document.execCommand?.('copy');
  tmp.remove();
  if (!ok) throw new Error('copy failed');
}

function copyText(text) {
  return new Promise((resolve, reject) => {
    const done = () => { try { fallbackCopy(text); resolve(); } catch { reject(new Error('copy failed')); } };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(resolve, done);
    else done();
  });
}

export const THEMES = [
  'Montagmorgen',
  'Dein Browser mit 47 Tabs',
  'Der erste Tag an der Uni',
  'WLAN im Urlaub',
  'Dein Code um 2 Uhr nachts',
  'Veganer in der Grillhütte',
  'Black-Friday-Warenschlachten',
  'Katze vs. Fenster',
  'Der letzte Platz im Kino',
  'Mama ruft zum dritten Mal',
  'Fitnessstudio am Sonntag',
  'Stau um 17:05',
  'Deine Gruppe „Wir antworten nicht"',
  'Prüfungsvorbereitung, Woche 1',
  'Der Drucker, der nie Papier findet',
  'Sushi oder Curry?',
  'Dein Wecker um 6:00',
  'Sommerfest bei den Nachbarn',
  'Die letzte U-Bahn',
  'Excel-Zeile 14.302',
  'Gaming-Abend, Runde 1',
  'Der Kofferraum vor dem Urlaub',
  'Werkstatttermin, Termin 2',
  'Dein Garten im Mai',
  'Silvester um 23:59',
  'Der Meeting-Nachtrag um 22:41',
];

const THEMES_EN = [
  'Monday morning',
  'Your browser with 47 tabs',
  'First day at university',
  'Wi-Fi on holiday',
  'Your code at 2 a.m.',
  'Vegan at the barbecue',
  'Black Friday panic',
  'Cat vs. window',
  'The last seat in the cinema',
  'Mum calls for the third time',
  'Sunday gym session',
  'Rush hour at 5:05 p.m.',
  'Your group chat “we never reply”',
  'Exam prep, week one',
  'The printer that never finds paper',
  'Sushi or curry?',
  'Your alarm at 6 a.m.',
  'Neighbourhood summer party',
  'The last train home',
  'Spreadsheet row 14,302',
  'Game night, round one',
  'The car boot before the holiday',
  'Garage appointment, take two',
  'Your garden in May',
  'New Year’s Eve at 23:59',
  'The follow-up meeting at 10:41 p.m.',
];

const INSPO_TOPS = ['WHEN THE', 'DER MOMENT ALS', 'POV: DU', 'WANN DICH', 'EINMAL', 'JEDER WEISS, DASS'];
const INSPO_BOTTOMS = ['NIE WIEDER SLEEPS', 'DEIN CHAT VERLÄSST DEN RAUM', 'DAS BÄRKCHEN AUFTAUCHT', 'DU SCHON GEWUSST HAST', 'DER PLAN GEHT AUF', 'SIE DIE TÜR FALSCH AUFMACHT'];
const INSPO_TOPS_EN = ['WHEN THE', 'THE MOMENT', 'POV: YOU', 'EVERY TIME', 'NOBODY TOLD ME', 'ME EXPLAINING'];
const INSPO_BOTTOMS_EN = ['WI-FI DIES AGAIN', 'YOUR CHAT LEAVES THE ROOM', 'THE PLOT TWIST ARRIVES', 'YOU ALREADY KNEW', 'THE PLAN WORKS OUT', 'THEY OPEN THE WRONG DOOR'];

function themesForLang() { return LS.get('lang', 'de') === 'en' ? THEMES_EN : THEMES; }

const tplCache = new Map(); // key -> { blob, name }; Vorlagen sind unveränderlich
export async function resolveTpl(key) {
  if (!key) return null;
  if (tplCache.has(key)) return tplCache.get(key);
  let out = null;
  if (window.__lanTpls?.[key]) {
    const res = await fetch(window.__lanTpls[key]);
    if (res.ok) out = { blob: await res.blob(), name: key };
  } else if (key.startsWith('srv:')) {
    const res = await fetch(ServerAPI.url(key.slice(4)));
    if (res.ok) out = { blob: await res.blob(), name: key };
  } else {
    const tpl = await Packs.getTemplate(key);
    if (tpl) out = { blob: tpl.blob, name: tpl.name };
  }
  if (out) tplCache.set(key, out);
  return out;
}

// Vorlagen im Hintergrund holen, während die Runde noch läuft.
function preloadTemplates(keys = []) {
  for (const key of keys) resolveTpl(key).catch(() => {});
}

function clearTplCache() { tplCache.clear(); }

// Ein Reload ist auf Handys normal: Identität und Raum kurzzeitig merken,
// damit Gäste wieder reinfinden und der Host die Runde sauber abbrechen kann.
const ROOM_SESSION_KEY = 'mm_room';
function readRoomSession() {
  try {
    const v = JSON.parse(sessionStorage.getItem(ROOM_SESSION_KEY) || 'null');
    if (!v || !/^[A-Z0-9]{6}$/.test(String(v.code)) || !v.selfId || !v.token) return null;
    return v;
  } catch { return null; }
}
function saveRoomSession(v) {
  try { sessionStorage.setItem(ROOM_SESSION_KEY, JSON.stringify(v)); } catch {}
}
function clearRoomSession() {
  try { sessionStorage.removeItem(ROOM_SESSION_KEY); } catch {}
}

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = reject;
  fr.readAsDataURL(blob);
});

// Server-Templates laden Gäste direkt (GIFs bleiben animiert und HTTP-gecacht).
// Lokale Templates müssen durch den WebSocket; nur kleine GIFs bleiben GIF.
// Größere GIFs gehen als kompaktes JPEG raus, damit Handys nicht ewig laden.
const GIF_WS_LIMIT = 2 * 1024 * 1024;
const REVIEW_WIDTH = 360; // Review-Karten und Finale; hält auch 30 Spieler unter dem WS-Limit
async function guestTemplatePayload(tpl, gifBudget = GIF_WS_LIMIT) {
  if (tpl.blob?.type === 'image/gif' && tpl.blob.size <= Math.min(GIF_WS_LIMIT, gifBudget)) {
    return { data: await blobToDataUrl(tpl.blob), gifBytes: tpl.blob.size };
  }
  return {
    data: await renderMemeToDataUrl({ blob: tpl.blob, id: tpl.id || '', top: '', bottom: '' }, 900),
    gifBytes: 0,
  };
}

async function templateKeyPool() {
  const local = (await Packs.allTemplates()).map((t) => t.id);
  let server = [];
  if (ServerAPI.available) {
    try {
      server = (await ServerAPI.library())
        .filter((item) => item.public)
        .map((item) => `srv:${item.id}`);
    } catch { /* Server kurz weg – lokale Packs reichen */ }
  }
  return [...local, ...server];
}

async function pickTemplates(count, mode, idList = [], ownPools = null) {
  const keys = await templateKeyPool();
  // ownPacks: pro Spieler eigene Keys ('srv:...') – nur wenn der Host sie erlaubt.
  const needPool = mode === 'same' || !ownPools || idList.some((id) => !ownPools.get(id)?.length);
  if (!keys.length && needPool) throw new Error(t('spiel.noTemplates'));
  const pool = shuffle(keys);
  const out = [];
  for (let i = 0; i < count; i++) {
    // 'same' behält bewusst EIN gemeinsames Template – eigene Packs gelten nur in random/theme
    const own = ownPools && mode !== 'same' ? ownPools.get(idList[i]) : null;
    if (own?.length) { out.push(rand(own)); continue; }
    out.push(mode === 'same' ? pool[0] : pool[i % pool.length]);
  }
  return out;
}

// Mini-Studio in der Runde: beliebig viele Textfelder, Klick/Drag auf dem Bild positioniert das fokussierte Feld

// ============ Gemeinsame Views ============
// ============ Lobby (erstellen + beitreten) ============
export async function openLobby(container) {
  container.innerHTML = '';
  if (!ServerAPI.available) {
    container.append(el('div', { class: 'wrap' },
      el('div', { class: 'card', style: 'max-width:560px;margin:34px auto' },
        el('h2', {}, t('lobby.title')),
        el('p', { style: 'color:var(--muted)' }, t('lobby.needserver')),
      ),
    ));
    return;
  }

  const savedName = LS.get('playerName', '');
  const guestName = () => savedName || 'Gast_' + Math.floor(Math.random() * 900 + 100);
  const wantsCode = new URLSearchParams(location.hash.split('?')[1] || '').get('code');
  const storedRoom = readRoomSession();

  // Einladungslink (#/spiel?code=XXXXXX): erst Name, dann direkt in die Lobby.
  if (wantsCode) {
    const code = String(wantsCode).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    // Reload derselben Runde: mit gemerkter Identität direkt wieder rein.
    if (storedRoom?.code === code) {
      enterLobby({ code, host: !!storedRoom.host, name: storedRoom.name, resume: storedRoom });
      return;
    }
    const nameInput = el('input', { id: 'player-name', type: 'text', name: 'name', autocomplete: 'name', maxlength: 40, value: guestName() });
    const statusEl = el('p', { class: 'panel-note', 'aria-live': 'polite', hidden: true });
    let joining = false;
    async function submit(e) {
      e?.preventDefault();
      const name = nameInput.value.trim();
      if (!name) { toast(t('spiel.yourName')); return; }
      if (!/^[A-Z0-9]{6}$/.test(code)) { toast(t('lobby.codeBad')); return; }
      if (joining) return;
      joining = true;
      LS.set('playerName', name);
      await enterLobby({ code, host: false, name, statusEl });
    }
    container.append(el('div', { class: 'wrap' },
      el('div', { class: 'card', style: 'max-width:440px;margin:40px auto' },
        el('h2', {}, '🎉 ' + t('spiel.invite.joinTitle')),
        el('p', { class: 'lobby-hint' }, t('spiel.invite.joinLead', { code })),
        el('form', { onsubmit: submit },
          el('label', { for: 'player-name' }, t('spiel.yourName')),
          nameInput,
          el('div', { class: 'lobby-actions' },
            el('button', { class: 'btn btn-primary', type: 'submit' }, '🚀 ' + t('spiel.invite.join')),
          ),
        ),
        statusEl,
      ),
    ));
    nameInput.focus();
    return;
  }

  const nameInput = el('input', { id: 'player-name', type: 'text', name: 'name', autocomplete: 'name', maxlength: 40, value: guestName() });
  const lobbyInput = el('input', { id: 'lobby-name', type: 'text', name: 'lobby', placeholder: t('lobby.name') });
  const codeInput = el('input', { type: 'text', name: 'code', maxlength: 6, 'aria-label': t('lobby.byCode') });
  const statusEl = el('p', { class: 'panel-note', 'aria-live': 'polite', hidden: true });
  let poll = null;
  let entering = false;

  async function join(code, opts = {}) {
    const name = nameInput.value.trim();
    if (!name) { toast(t('spiel.yourName')); return; }
    if (entering) return;
    entering = true;
    LS.set('playerName', name);
    clearInterval(poll);
    await enterLobby({ code, host: !!opts.host, name, statusEl, lobby: opts.lobby, pub: !!opts.pub });
  }

  function createLobby(pub) {
    join(roomCode(), { host: true, pub, lobby: lobbyInput.value.trim() || null });
  }

  async function quickPlay() {
    let list = [];
    try { list = await ServerAPI.lobbies(); } catch { list = []; }
    if (list.length) join(list[0].code, { pub: true });
    else createLobby(true);
  }

  function joinByCode() {
    const code = codeInput.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) { toast(t('lobby.codeBad')); return; }
    join(code, {});
  }
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinByCode(); });

  const listWrap = el('div', { class: 'lobby-list' });
  async function renderLobbies() {
    let list = [];
    try { list = await ServerAPI.lobbies(); } catch { return; }
    listWrap.innerHTML = '';
    if (!list.length) { listWrap.append(el('p', { class: 'panel-note', style: 'margin:0' }, t('lobby.noOpen'))); return; }
    for (const l of list) {
      listWrap.append(el('div', { class: 'lobby-row' },
        el('span', {}, (l.name || l.code) + ' · ' + t('lobby.playersInMax', { n: l.players, max: l.max })),
        el('button', { class: 'btn btn-sm btn-blue', type: 'button', onclick: () => join(l.code, { pub: true }) }, '→ ' + t('lobby.join')),
      ));
    }
  }

  function art(icons) {
    return el('span', { class: 'pc-stack', 'aria-hidden': 'true' },
      ...icons.map((icon) => el('span', { class: 'pc-photo' }, icon)),
    );
  }

  function playCard({ cls, tag = 'button', href, onclick, emoji, title, desc, cta, images }) {
    return el(tag, { class: `play-card ${cls}`, ...(href ? { href } : { type: 'button', onclick }) },
      art(images),
      el('span', { class: 'pc-emoji', 'aria-hidden': 'true' }, emoji),
      el('span', { class: 'pc-copy' },
        el('span', { class: 'pc-title' }, title),
        el('span', { class: 'pc-desc' }, desc),
        el('span', { class: 'pc-cta' }, cta + ' →'),
      ),
    );
  }

  let resumeCard = null;
  if (storedRoom) {
    resumeCard = el('div', { class: 'card', style: 'max-width:560px;margin:18px auto 0' },
      el('h2', {}, '↩️ ' + t('spiel.resumeTitle')),
      el('p', { class: 'lobby-hint' }, t('spiel.resumeLead', { code: storedRoom.code })),
      el('div', { class: 'lobby-actions' },
        el('button', {
          class: 'btn btn-primary', type: 'button',
          onclick: () => {
            clearInterval(poll);
            enterLobby({ code: storedRoom.code, host: !!storedRoom.host, name: storedRoom.name, resume: storedRoom });
          },
        }, '▶ ' + t('spiel.resume')),
        el('button', {
          class: 'btn', type: 'button',
          onclick: () => { clearRoomSession(); resumeCard.remove(); },
        }, t('spiel.resumeDiscard')),
      ),
    );
  }

  container.append(
    el('div', { class: 'wrap home' },
      resumeCard,
      el('section', { class: 'home-hero' },
        el('span', { class: 'kicker' }, '🎉 ' + t('home.kicker')),
        el('h1', { html: t('home.title') }),
        el('p', { class: 'home-lead' }, t('home.lead')),
      ),
      el('details', { class: 'home-setup' },
        el('summary', {}, '👤 ' + t('home.setup')),
        el('div', { class: 'home-fields' },
          el('div', {}, el('label', { for: 'player-name' }, t('spiel.yourName')), nameInput),
          el('div', {}, el('label', { for: 'lobby-name' }, t('home.lobbyName')), lobbyInput),
        ),
      ),
      el('div', { class: 'play-grid' },
        playCard({
          cls: 'quick', onclick: quickPlay, emoji: '⚡',
          title: t('home.quick'), desc: t('home.quick.d'), cta: t('home.quick.cta'),
          images: ['😂', '💥', '⚡'],
        }),
        playCard({
          cls: 'private', onclick: () => createLobby(false), emoji: '🔒',
          title: t('home.private'), desc: t('home.private.d'), cta: t('home.private.cta'),
          images: ['🤫', '🎉', '🔒'],
        }),
        playCard({
          cls: 'studio', tag: 'a', href: '#/studio', emoji: '🖌️',
          title: t('home.studio'), desc: t('home.studio.d'), cta: t('home.studio.cta'),
          images: ['🖌️', '🖼️', '✨'],
        }),
      ),
      el('div', { class: 'home-lower' },
        el('div', { class: 'card home-panel' },
          el('h2', {}, '🌍 ' + t('lobby.openList')),
          listWrap,
          el('h3', {}, t('lobby.byCode')),
          el('div', { class: 'join-code' }, codeInput, el('button', { class: 'btn btn-blue', type: 'button', onclick: joinByCode }, t('lobby.join'))),
          statusEl,
        ),
        el('section', { class: 'how' },
          el('h2', {}, t('home.how')),
          el('div', { class: 'how-grid' },
            ...[t('home.step1'), t('home.step2'), t('home.step3')].map((label, i) =>
              el('div', { class: 'how-step' }, el('b', {}, String(i + 1)), el('span', {}, label)),
            ),
          ),
        ),
      ),
    ),
  );

  renderLobbies();
  // shortcut: polling alle 5s, wenn die Lobby-Liste lebt; upgrade auf WS-Push, wenn Live-Updates gefordert sind
  poll = setInterval(() => { if (!listWrap.isConnected) return clearInterval(poll); renderLobbies(); }, 5000);
}

function enterLobby({ code, host, name, statusEl, lobby, pub, resume }) {
  return new Promise((resolve) => {
    const app = document.getElementById('app');
    const gameHash = location.hash;
    const room = new Room(code, name, {
      lobby, pub, create: !!host,
      selfId: resume?.selfId, token: resume?.token,
    });
    saveRoomSession({ code, name, host: !!host, selfId: room.selfId, token: room.token });
    const players = new Map(); // selfId -> name
    let myId = room.selfId;
    let hostId = host ? myId : null;
    let leftGame = false;
    let startedFlag = false; // true sobald „start“ im Raum angekommen ist
    let hostAbortedResume = false;
    const gonePlayers = new Set(); // Host: nach einem echten Disconnect auf Wiederkehr warten
    const lastResume = new Map(); // Host: Resume-Spam pro Spieler begrenzen
    let maxPlayers = 12;
    let ownKeys = []; // eigene Server-Keys dieser Person ('srv:...')
    lanState.room = room;
    clearTplCache();
    window.__mmInGame = true;
    document.body.classList.add('in-game');

    function setStatus(msg) {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.hidden = false;
      if (!statusEl.isConnected) lobbyCard.append(statusEl); // nach dem Beitreten ist statusEl nicht mehr im DOM
    }

    const chipsWrap = el('div', { class: 'player-chips' });
    const lobbyCard = el('div', { class: 'card', style: 'max-width:560px;margin:26px auto' });
    let setupCardOuter = null; // Host-Einstellungen (erst nach dem Setup zugewiesen)

    function renderLobby() {
      lanState.hostId = hostId;
      lobbyCard.innerHTML = '';
      const inviteUrl = `${location.origin}${location.pathname}#/spiel?code=${encodeURIComponent(code)}`;

      async function copyInvite() {
        try {
          await copyText(`${t('spiel.invite.text', { code })} ${inviteUrl}`);
          toast(t('spiel.invite.copied'));
        } catch {
          toast(t('spiel.invite.failed'));
        }
      }

      lobbyCard.append(
        el('h2', {}, t('spiel.lobby')),
        el('div', { class: 'lobby-code' },
          el('span', { class: 'lobby-code-label' }, t('spiel.lobby.code')),
          el('div', { class: 'invite-bar' },
            el('code', { class: 'invite-code' }, code),
            el('button', {
              class: 'btn btn-sm invite-copy', type: 'button',
              title: t('spiel.invite.copy'), 'aria-label': t('spiel.invite.copy'),
              onclick: copyInvite,
            }, '🔗 ' + t('spiel.invite.copy')),
          ),
        ),
        el('label', {}, `${t('spiel.players')} · ${t('lobby.playersInMax', { n: players.size, max: maxPlayers })}`),
        chipsWrap,
      );
      chipsWrap.innerHTML = '';
      for (const [id, pname] of players) {
        chipsWrap.append(el('span', { class: 'chip' }, id === myId ? '⭐ ' : '', pname));
      }
      if (!players.size) chipsWrap.append(el('span', { style: 'color:var(--muted)' }, t('spiel.lobby.wait')));
      if (ownKeys.length && cfg.ownPacks) lobbyCard.append(el('p', { style: 'color:var(--muted);font-size:0.85rem;margin-top:10px' }, t('spiel.ownPacks.use')));
      if (cfg.ownPacks) lobbyCard.append(el('p', { style: 'color:var(--muted);font-size:0.85rem;margin-top:10px' }, t('spiel.ownPacks.on')));
      if (hostId === myId) {
        const canStart = players.size >= 2;
        lobbyCard.append(el('div', { class: 'lobby-actions' },
          el('button', {
            class: 'btn btn-primary', type: 'button', disabled: !canStart,
            title: canStart ? null : t('spiel.lobby.needPlayers'),
            onclick: () => startFromLobby(),
          }, '🚀 ' + t('spiel.start')),
          el('a', { class: 'btn', href: '#/pakete', target: '_blank', rel: 'noopener' }, '⬆ ' + t('studio.uploadTemplates')),
          el('button', { class: 'btn', type: 'button', onclick: () => leave() }, '← ' + t('spiel.final.home')),
        ));
        if (!canStart) lobbyCard.append(el('p', { class: 'lobby-hint', role: 'status' }, '⏳ ' + t('spiel.lobby.needPlayers')));
      } else {
        lobbyCard.append(
          el('div', { class: 'lobby-waitbox', role: 'status', 'aria-live': 'polite' },
            el('span', { class: 'wait-dots', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')),
            el('strong', {}, t('spiel.lobby.hostWait')),
            el('p', { class: 'lobby-hint' }, t('spiel.lobby.guestHint')),
          ),
          el('div', { class: 'lobby-actions' },
            el('button', { class: 'btn', type: 'button', onclick: () => leave() }, '← ' + t('spiel.final.home')),
          ),
        );
      }
      if (setupCardOuter) setupCardOuter.style.display = hostId === myId ? '' : 'none';
    }

    // Setup-Formular für Host in der Lobby
    let cfg = { mode: 'random', relaxed: false, rounds: 3, timeSec: 90, ownPacks: false, autoNext: false };
    let maxSel = null;
    function setupControls() {
      const g = el('div', { class: 'card', style: 'max-width:560px;margin:14px auto' });
      const set = (k, v) => { cfg[k] = v; };
      const radios = el('div', { class: 'mode-cards' });
      for (const m of ['random', 'same', 'theme']) {
        radios.append(el('label', { class: 'mode-card' },
          el('input', { type: 'radio', name: 'lm', value: m, checked: m === 'random' ? 'checked' : '' }),
          el('span', { class: 'mode-copy' },
            el('strong', {}, t(`spiel.modes.${m}`)),
            el('small', {}, t(`spiel.modes.${m}.d`)),
          ),
        ));
      }
      radios.querySelectorAll('input').forEach((r) => r.addEventListener('change', () => set('mode', radios.querySelector('input:checked').value)));
      const rel = el('input', { type: 'checkbox' });
      rel.addEventListener('change', () => set('relaxed', rel.checked));
      const roundsSel = el('select', { id: 'lobby-rounds' }, ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => el('option', { value: n, ...(n === 3 ? { selected: '' } : {}) }, String(n))));
      roundsSel.addEventListener('change', () => set('rounds', Number(roundsSel.value) || 3));
      const timeSel = el('select', { id: 'lobby-time' }, ...[45, 60, 90, 120].map((n) => el('option', { value: n, ...(n === 90 ? { selected: '' } : {}) }, n + ' s')));
      timeSel.addEventListener('change', () => set('timeSec', Number(timeSel.value) || 90));
      maxSel = el('select', { id: 'lobby-max' }, ...[2, 4, 6, 8, 10, 12, 16, 20, 24, 30].map((n) => el('option', { value: n, ...(n === 12 ? { selected: '' } : {}) }, String(n))));
      maxSel.addEventListener('change', () => {
        const max = Number(maxSel.value) || 12;
        set('max', max);
        lanState.room?.send({ type: 'maxplayers', max });
      });
      const ownChk = el('input', { type: 'checkbox' });
      ownChk.addEventListener('change', () => set('ownPacks', ownChk.checked));
      const autoChk = el('input', { type: 'checkbox' });
      autoChk.addEventListener('change', () => set('autoNext', autoChk.checked));
      g.append(
        el('h3', {}, t('spiel.setup.t')),
        radios,
        el('label', { style: 'display:flex;gap:8px;align-items:center;margin-top:10px' }, rel, el('span', {}, t('spiel.relaxed'))),
        el('label', { style: 'display:flex;gap:8px;align-items:center;margin-top:10px' }, autoChk, el('span', { title: t('spiel.autoNext.d') }, t('spiel.autoNext'))),
        el('label', { style: 'display:flex;gap:8px;align-items:center;margin-top:10px' }, ownChk, el('span', {}, t('spiel.ownPacks'))),
        el('div', { class: 'fieldrow', style: 'margin-top:10px' },
          el('div', {}, el('label', { for: 'lobby-rounds' }, t('spiel.rounds')), roundsSel),
          el('div', {}, el('label', { for: 'lobby-time' }, t('spiel.time')), timeSel),
          el('div', {}, el('label', { for: 'lobby-max' }, t('lobby.maxPlayers')), maxSel),
        ),
      );
      return g;
    }

    const gameArea = el('div');
    setupCardOuter = setupControls();
    const lobbyView = el('div', { class: 'wrap' }, lobbyCard, setupCardOuter, gameArea);
    app.innerHTML = '';
    app.append(lobbyView);
    renderLobby();
    window.scrollTo(0, 0);

    function resetRoundTimers() {
      clearTimeout(lanState.turnTimer);
      lanState.turnTimer = null;
      clearTimeout(lanState.reviewTimer);
      lanState.reviewTimer = null;
      lanState.reviewAdvance = null;
      clearTimeout(lanState.voteTimer);
      lanState.voteTimer = null;
      lanState.voteAdvance = null;
      lanState.turnAdvance = null;
      lanState.collecting = false;
      lanState.voting = false;
      lanState.voteActive = null;
      lanState.voteMemes = [];
      lanState.lastResult = null;
      lanState.lastFinal = null;
      lanState.turnUntil = 0;
      lanState.phase = 'idle';
      gonePlayers.clear();
      lastResume.clear();
    }

    function showLobby() {
      startedFlag = false;
      resetRoundTimers();
      app.innerHTML = '';
      app.append(lobbyView);
      renderLobby();
      window.scrollTo(0, 0);
    }

    function hardLeave() {
      leftGame = true;
      window.__mmInGame = false;
      window.__mmLeaveGame = null;
      window.__lanRematch = null;
      clearRoomSession();
      resetRoundTimers();
      document.body.classList.remove('in-game');
      if (lanState.room === room) lanState.room = null;
      room.close();
    }
    function leave() {
      hardLeave();
      location.hash = '#/';
    }
    window.__mmLeaveGame = leave;

    // Wer die Spiel-Route per Navigation verlässt, verlässt auch den Raum –
    // sonst warten die anderen auf eine Caption/Stimme, die nie kommt.
    window.addEventListener('hashchange', () => {
      // Auch #/spiel -> #/spiel?code=… oder zurück verlässt die Runde.
      if (!leftGame && location.hash !== gameHash) hardLeave();
    });
    window.addEventListener('pagehide', (e) => { if (!e.persisted) { try { room.close(); } catch {} } }, { once: true });

    async function sendOwnPack() {
      try {
        const me = await ServerAPI.me();
        if (!me) return;
        const items = await ServerAPI.library();
        // Private Einträge bleiben privat: nur geteilte Bilder dürfen in fremde Runden.
        ownKeys = items.filter((x) => x.own && x.public).map((x) => 'srv:' + x.id);
        if (ownKeys.length) room.send({ type: 'ownpack', selfId: myId, tpls: ownKeys });
      } catch {}
    }

    room.onStatus((s) => {
      if (s === 'closed') {
        if (lobbyCard.isConnected) setStatus('⚠️ ' + t('lobby.error'));
        else toast('⚠️ ' + t('lobby.error'));
      } else if (s === 'open' && ownKeys.length) {
        room.send({ type: 'ownpack', selfId: myId, tpls: ownKeys });
      }
    });

    room.onMessage(async (msg) => {
      if (leftGame) return;
      switch (msg.type) {
        case 'ownpack':
          if (hostId === myId) {
            lanState.ownPacks.set(msg.selfId, msg.tpls || []);
            if (!startedFlag) renderLobby();
          }
          break;
        case 'roster':
          players.clear();
          for (const p of msg.players) players.set(p.selfId, p.name);
          hostId = msg.hostId || (msg.players[0]?.selfId ?? null);
          maxPlayers = msg.max || maxPlayers;
          if (msg.started) {
            startedFlag = true;
            // Ein Host, der die Seite neu geladen hat, beendet die laufende Runde
            // sauber und kehrt mit allen in die Lobby zurück, statt sie zu blockieren.
            // Nur ein bewusst fortgesetzter Seiten-Reload bricht die Runde ab;
            // ein kurzer WebSocket-Reconnect derselben Seite spielt weiter.
            // shortcut: Host-Reload kostet die laufende Runde (zurück in die Lobby),
            // vollständiger Host-State-Restore wäre ein eigener Ausbau.
            if (resume && msg.hostId === myId && !hostAbortedResume) {
              hostAbortedResume = true;
              room.send({ type: 'abort' });
            }
          }
          if (!startedFlag) renderLobby();
          break;
        case 'joined':
          if (!players.has(msg.selfId)) { hostId = msg.hostId || hostId || msg.selfId; }
          players.set(msg.selfId, msg.name);
          maxPlayers = msg.max || maxPlayers;
          if (maxSel) maxSel.value = String(maxPlayers);
          if (hostId === myId && startedFlag && msg.selfId !== myId && gonePlayers.has(msg.selfId)) {
            gonePlayers.delete(msg.selfId);
            resumePlayer(msg.selfId);
          } else if (!startedFlag) {
            renderLobby();
          }
          break;
        case 'resumed':
          if (hostId === myId && startedFlag && msg.selfId !== myId) {
            const now = Date.now();
            if (now - (lastResume.get(msg.selfId) || 0) < 5000) break;
            lastResume.set(msg.selfId, now);
            gonePlayers.delete(msg.selfId);
            resumePlayer(msg.selfId);
          }
          break;
        case 'maxplayers':
          maxPlayers = msg.max || maxPlayers;
          if (maxSel) maxSel.value = String(maxPlayers);
          if (!startedFlag) renderLobby();
          break;
        case 'rejected': {
          const key = msg.reason === 'notfound' ? 'lobby.notfound'
            : msg.reason === 'taken' ? 'lobby.taken'
              : msg.reason === 'full' ? 'lobby.full'
                : msg.reason === 'started' ? 'lobby.started'
                  : msg.reason === 'rate' ? 'lobby.rate'
                    : 'lobby.conflict';
          toast('⚠️ ' + t(key));
          leave();
          break;
        }
        case 'abort':
          showLobby();
          toast(t('spiel.aborted'));
          break;
        case 'left':
          players.delete(msg.selfId);
          if (hostId === myId && startedFlag && msg.selfId !== myId) {
            gonePlayers.add(msg.selfId);
            // Bereits abgegebene Captions/Votes nicht durch einen Disconnect löschen.
            if (lanState.collecting && !lanState.memes.some((m) => m.playerId === msg.selfId)) {
              handleHostSubmit({ selfId: msg.selfId, layers: [] });
            }
            if (lanState.voting) window.__lanHostVote({ selfId: msg.selfId, gone: true });
          }
          if (hostId === msg.selfId) {
            if (!startedFlag) {
              // Noch in der Lobby: nächste:r Spieler:in wird Host (Server-ID bevorzugen)
              const next = [...players.keys()][0];
              hostId = msg.hostId || next || null;
              renderLobby();
            } else if (!leftGame) {
              app.innerHTML = '';
              app.append(el('div', { class: 'wrap phase-screen' },
                el('div', { class: 'card', style: 'max-width:480px;margin:20px auto;text-align:center' },
                  el('p', { style: 'font-size:1.1rem;font-weight:700' }, '🫠 ' + t('spiel.hostLeft')),
                  el('button', { class: 'btn', style: 'margin-top:10px', onclick: () => leave() }, '← ' + t('spiel.final.home')),
                ),
              ));
            }
            return;
          }
          if (!startedFlag) renderLobby();
          break;
        case 'start':
          startedFlag = true;
          if (msg.hostId !== myId) announceStart(msg);
          break;
        case 'templates':
          Object.assign(window.__lanTpls = window.__lanTpls || {}, msg.tpls || {});
          preloadTemplates(msg.keys);
          break;
        case 'vote-next':
          window.__lanVoteNext?.(msg.index);
          break;
        case 'turn':
          // Alle erstellen parallel – nur der eigene Turn betrifft einen selbst
          startedFlag = true;
          if (msg.playerId === myId) doTurn(msg);
          break;
        case 'state':
          if (msg.playerId === myId) {
            startedFlag = true;
            if (msg.kind === 'vote') doVote(msg.data);
            else if (msg.kind === 'result') doResult(msg.data);
            else if (msg.kind === 'final') doFinal(msg.data);
          }
          break;
        case 'submit':
          // Nur der Host sammelt die Captions der Runde
          if (hostId === myId) handleHostSubmit(msg);
          break;
        case 'vote':
          if (hostId === myId) hostHandleVote(msg);
          break;
        case 'reroll':
          if (hostId === myId) window.__lanHostReroll?.(msg);
          break;
        case 'rerolled':
          lanState.rerollApply?.(msg);
          break;
        case 'voting-start':
          startedFlag = true;
          if (msg.myId === myId) doVote(msg);
          break;
        case 'result':
          doResult(msg);
          break;
        case 'final':
          doFinal(msg);
          break;
      }
    });

    room.connect();
    room.send({ type: 'hello', selfId: myId, name });
    // Nur ein frisch geladener Gast meldet sich als „resumed“; ein kurzer
    // WebSocket-Reconnect derselben Seite behält seinen Editorstand.
    if (resume && !host) room.send({ type: 'resumed', selfId: myId });
    sendOwnPack();

    // Host-Logik in derselben Closure – über Modulebene erreichbar:
    function startFromLobby() { window.__lanHostStart(cfg, room, players, myId); }
    function hostHandleVote(msg) { window.__lanHostVote(msg); }
    window.__lanRematch = () => {
      if (leftGame || hostId !== myId) return;
      if (players.size < 2) { toast(t('spiel.lobby.needPlayers')); return; }
      startFromLobby();
    };
  });
}

// ---------- Host/Guest-Phasen (auf Modulebene, da Closure-Shared-State nötig) ----------
const lanState = { cfg: null, room: null, round: 0, rounds: 3, memes: [], votes: [], totals: new Map(), theme: null, players: [], assignments: new Map(), tpls: {}, publicInfo: new Map(), turnAdvance: null, turnTimer: null, reviewAdvance: null, reviewTimer: null, voteTimer: null, voteIndex: 0, voteMemes: [], voteActive: null, voteAdvance: null, ownPacks: new Map(), collecting: false, voting: false, allMemes: [], phase: 'idle', turnUntil: 0, lastResult: null, lastFinal: null }; // ownPacks: selfId -> [srv-Keys]

/** Host: Caption aus einer „submit“-Nachricht in die laufende Runde übernehmen */
export function handleHostSubmit(msg) {
  if (!lanState.collecting) return; // späte Captions nach Ablauf der Runde ignorieren
  if (!msg?.selfId) return;
  if (msg.round && Number(msg.round) !== lanState.round) return; // Caption aus einer alten Runde
  const top = String(msg.top ?? '').slice(0, 200);
  const bottom = String(msg.bottom ?? '').slice(0, 200);
  const layers = normLayers(msg.layers);
  const p = lanState.players.find((x) => x.id === msg.selfId);
  if (!p) return;
  // Nur Templates dieser Runde akzeptieren; sonst fällt der Host auf die Zuteilung zurück.
  const requested = typeof msg.tplKey === 'string' ? msg.tplKey : null;
  const tplKey = requested && lanState.validTpls?.has(requested) ? requested : (lanState.assignments.get(p.id) || null);
  const found = lanState.memes.find((m) => m.playerId === msg.selfId);
  if (found) {
    found.top = top; found.bottom = bottom; found.layers = layers;
    if (tplKey) found.tplKey = tplKey;
    lanState.turnAdvance?.();
    return;
  }
  lanState.memes.push({ playerId: p.id, name: p.name, top, bottom, layers, tplKey });
  lanState.turnAdvance?.();
}

/** Einem wieder verbundenen Gast den gerade laufenden Spielzustand schicken. */
function resumePlayer(playerId) {
  if (!lanState.room || !lanState.players.some((p) => p.id === playerId)) return;
  const player = lanState.players.find((p) => p.id === playerId);
  if (Object.keys(lanState.tpls || {}).length) {
    lanState.room.send({ type: 'templates', tpls: lanState.tpls, keys: Object.keys(lanState.tpls) });
  }
  if (lanState.phase === 'turn' && lanState.collecting) {
    const left = Math.max(1, Math.round((lanState.turnUntil - Date.now()) / 1000));
    lanState.room.send({
      type: 'turn', playerId, name: player.name, round: lanState.round,
      theme: lanState.theme, tplKey: lanState.assignments.get(playerId),
      until: lanState.turnUntil, timeSec: left,
    });
  } else if (lanState.phase === 'vote' && lanState.voting) {
    const v = lanState.votes.find((x) => x.selfId === playerId);
    lanState.voteActive?.add(playerId); // zurück im Raum: wieder mitwarten
    lanState.room.send({
      type: 'state', playerId, kind: 'vote',
      data: {
        myId: playerId, memes: lanState.voteMemes, perMeme: 20,
        startIndex: lanState.voteIndex,
        myVotes: v ? { ups: v.ups, downs: v.downs, mehs: v.mehs, peak: v.peak } : null,
      },
    });
  } else if (lanState.phase === 'review' && lanState.lastResult) {
    lanState.room.send({ type: 'state', playerId, kind: 'result', data: lanState.lastResult });
  } else if (lanState.phase === 'final' && lanState.lastFinal) {
    lanState.room.send({ type: 'state', playerId, kind: 'final', data: lanState.lastFinal });
  }
}

async function announceStart(msg) {
  lanState.phase = 'start';
  clearTplCache();
  window.__lanTpls = {};
  lanState.cfg = msg.cfg;
  lanState.round = 0;
  lanState.totals = new Map(msg.players.map((p) => [p.id, 0]));
  const app = document.getElementById('app');
  app.innerHTML = '';
  app.append(el('div', { class: 'wrap phase-screen waiting' },
    el('div', { class: 'spinner-meme' }, '🎬'),
    el('h1', {}, t('spiel.round.start', { n: 1 })),
  ));
  window.scrollTo(0, 0);
}

function doTurn(msg) {
  lanState.phase = 'turn';
  if (msg.tpls) Object.assign(window.__lanTpls = window.__lanTpls || {}, msg.tpls);
  const app = document.getElementById('app');
  let settled = false;
  let currentTplKey = msg.tplKey; // was der Editor wirklich anzeigt – auch nach einem Reroll

  async function setupPreview() {
    const tpl = await resolveTpl(msg.tplKey);
    if (!tpl) throw new Error('Template fehlt');
    const canvas = el('canvas', { width: 640, height: 640, 'aria-label': t('spiel.turn.yours') });
    const mc = new MemeCanvas(canvas);
    const fieldsWrap = el('div', { class: 'turn-fields' });
    const rows = new Map();

    function addRow(layer) {
      const inp = el('textarea', { rows: 2, 'aria-label': t('spiel.turn.field', { n: rows.size + 1 }), placeholder: t('spiel.turn.field', { n: rows.size + 1 }) });
      const row = el('div', { style: 'display:flex;gap:6px;align-items:flex-start;margin-bottom:8px' },
        inp,
        el('button', { class: 'btn btn-sm btn-red', type: 'button', title: t('pakete.delTpl'), 'aria-label': t('pakete.delTpl'), onclick: () => { mc.removeLayer(layer.id); row.remove(); rows.delete(layer.id); } }, '🗑'),
      );
      inp.addEventListener('input', () => { mc.updateLayer(layer.id, { text: inp.value }); });
      inp.addEventListener('focus', () => { if (mc.selectedId !== layer.id) mc.select(layer.id); });
      rows.set(layer.id, inp);
      fieldsWrap.append(row);
    }

    mc.onChange = () => { if (rows.has(mc.selectedId)) rows.get(mc.selectedId).focus(); };
    mc.bindPointer();
    await mc.setImage(tpl.blob);
    const base = Math.min(mc.cw, mc.ch);
    const z = zoneFor(tpl.id);
    const def = (y) => ({ y, fontSize: Math.round(base * 0.11), strokeWidth: Math.max(5, Math.round(base * 0.012)) });
    addRow(mc.addLayer({ text: '', ...(layerPatch(mc, z?.top) || def(Math.round(base * 0.13))) }));
    addRow(mc.addLayer({ text: '', ...(layerPatch(mc, z?.bottom) || def(mc.ch - Math.round(base * 0.13))) }));

    const timerWrap = el('div', { class: 'timerbar' }, el('i'));
    const turnSecs = el('span', { class: 'vote-secs', 'aria-hidden': 'true' });
    const timerRow = el('div', { class: 'turn-timer' }, timerWrap, turnSecs);

    async function finish() {
      if (settled) return;
      settled = true;
      clearInterval(iv);
      let preview = null;
      try {
        // toBlob komponiert bei GIFs Bild + Text; canvas.toDataURL wäre nur Text.
        const blob = await mc.toBlob('image/jpeg', 0.85);
        preview = blob ? await blobToDataUrl(blob) : null;
      } catch { /* Canvas gesperrt – ohne Vorschau weitermachen */ }
      const room = lanState.room;
      const layers = mc.layers.map((l) => ({ text: String(l.text).slice(0, 200), xF: +(l.x / mc.cw).toFixed(3), yF: +(l.y / mc.ch).toFixed(3), fsF: +(l.fontSize / base).toFixed(3) }));
      mc.destroy();
      lanState.rerollApply = null;
      // Das tatsächlich bearbeitete Template mitschicken: verhindert, dass ein
      // spätes Reroll im Review ein anderes Bild zeigt als im Editor.
      room?.send({ type: 'submit', selfId: room.selfId, layers, tplKey: currentTplKey, round: msg.round });
      showSubmitted(preview);
    }

    function showSubmitted(preview) {
      if (lanState.phase !== 'turn') return;
      const hooks = ['spiel.turn.quip1', 'spiel.turn.quip2', 'spiel.turn.quip3', 'spiel.turn.quip4'];
      const quip = el('p', { class: 'submitted-quip', 'aria-live': 'polite' }, t(rand(hooks)));
      const box = el('div', { class: 'wrap phase-screen turn-screen submitted-screen' },
        el('h1', {}, '🏆 ' + t('spiel.turn.submitted')),
        el('div', { class: 'card submitted-card' },
          preview ? el('img', { class: 'submitted-meme', src: preview, alt: '' }) : null,
          el('h2', { class: 'submitted-hook' }, t('spiel.turn.waitTitle')),
          quip,
          el('p', { class: 'lobby-hint' }, t('spiel.turn.waitOthers')),
        ),
      );
      app.innerHTML = '';
      app.append(box);
      window.scrollTo(0, 0);
      const quipIv = setInterval(() => {
        if (!box.isConnected) { clearInterval(quipIv); return; }
        quip.textContent = t(rand(hooks));
      }, 2600);
    }

    let rerollBusy = false;
    const rerollBtn = el('button', {
      class: 'btn btn-sm', type: 'button', title: t('spiel.turn.reroll'),
      onclick: () => {
        if (settled || rerollBusy || !lanState.room) return;
        rerollBusy = true;
        rerollBtn.disabled = true;
        rerollBtn.textContent = '… ' + t('spiel.turn.reroll');
        lanState.room.send({ type: 'reroll', selfId: msg.playerId });
        setTimeout(() => {
          if (settled || !rerollBusy) return;
          rerollBusy = false;
          rerollBtn.disabled = false;
          rerollBtn.textContent = '🎲 ' + t('spiel.turn.reroll');
        }, 5000);
      },
    }, '🎲 ' + t('spiel.turn.reroll'));

    lanState.rerollApply = async (m) => {
      if (settled || !canvas.isConnected || m.playerId !== msg.playerId) return;
      try {
        if (m.tpl) {
          window.__lanTpls = window.__lanTpls || {};
          window.__lanTpls[m.tplKey] = m.tpl;
        }
        const tpl = await resolveTpl(m.tplKey);
        if (!tpl) throw new Error('Template');
        await mc.setImage(tpl.blob, m.name || m.tplKey);
        currentTplKey = m.tplKey;
      } catch (e) {
        console.error(e);
        toast('⚠️ ' + t('spiel.turn.error'));
      } finally {
        rerollBusy = false;
        rerollBtn.disabled = false;
        rerollBtn.textContent = '🎲 ' + t('spiel.turn.reroll');
      }
    };

    app.innerHTML = '';
    app.append(el('div', { class: 'wrap phase-screen turn-screen' },
      el('h1', {}, `${t('spiel.turn.yours')}${msg.theme ? ` · 🎭 ${msg.theme}` : ''}`),
      el('div', { class: 'turn-box card turn-layout' },
        el('div', { class: 'turn-canvas' },
          el('div', { class: 'meme-preview' }, canvas),
          el('p', { class: 'turn-place' }, t('spiel.turn.place')),
          timerRow,
          rerollBtn,
        ),
        el('div', { class: 'turn-controls' },
          fieldsWrap,
          el('div', { class: 'turn-actions' },
            el('button', { class: 'btn btn-sm', type: 'button', onclick: () => addRow(mc.addLayer({ text: '' })) }, '+ ' + t('studio.addLayer')),
            el('button', {
              class: 'btn btn-sm', type: 'button',
              onclick: () => {
                const target = rows.get(mc.selectedId) || [...rows.values()].find((n) => !n.value.trim()) || [...rows.values()][0];
                if (!target) return;
                const en = LS.get('lang', 'de') === 'en';
                target.value = en ? rand(INSPO_TOPS_EN.concat(INSPO_BOTTOMS_EN)) : rand(INSPO_TOPS.concat(INSPO_BOTTOMS));
                target.dispatchEvent(new Event('input', { bubbles: true }));
                target.focus();
              },
            }, '💡 ' + t('spiel.turn.inspo')),
          ),
          el('div', { class: 'turn-submit' }, el('button', { class: 'btn btn-green', onclick: finish }, '✅ ' + t('spiel.turn.submit'))),
        ),
      ),
    ));
    // Canvas ist jetzt im DOM – GIF-Overlay sofort aktivieren, unabhängig
    // davon, ob der Browser gerade requestAnimationFrame drosselt.
    mc.startAnimation();
    window.scrollTo(0, 0);
    navigator.vibrate?.([120, 80, 120]); // Handy in der Tasche merkt, dass der Turn dran ist

    // Lokale Rundenzeit statt Geräteuhr: verhindert, dass ein Handy mit falscher Uhrzeit sofort abgibt.
    const leftSec = Math.max(1, Number(msg.timeSec) || Math.round((msg.until - Date.now()) / 1000));
    turnSecs.textContent = leftSec + ' s';
    const startedAt = Date.now();
    const iv = setInterval(() => {
      if (settled || !timerRow.isConnected) return clearInterval(iv);
      const left = Math.max(0, leftSec - Math.floor((Date.now() - startedAt) / 1000));
      turnSecs.textContent = left + ' s';
      timerWrap.firstElementChild.style.width = (left / leftSec) * 100 + '%';
      timerWrap.classList.toggle('warn', left <= 10);
      if (left <= 0) { clearInterval(iv); finish(); }
    }, 250);
  }

  setupPreview().catch((e) => {
    console.error(e);
    if (settled) return;
    settled = true;
    toast('⚠️ ' + t('spiel.turn.error'));
    const room = lanState.room;
    room?.send({ type: 'submit', selfId: room.selfId, layers: [] });
    app.innerHTML = '';
    app.append(el('div', { class: 'wrap phase-screen' },
      el('h1', {}, t('spiel.turn.yours')),
      el('div', { class: 'card phase-wait' },
        el('div', { class: 'spinner-meme', 'aria-hidden': 'true' }, '⏭️'),
        el('p', { class: 'wait-title' }, t('spiel.turn.error')),
        el('p', { class: 'lobby-hint' }, t('spiel.vote.wait')),
      ),
    ));
  });
}

function doVote(msg) {
  lanState.phase = 'vote';
  if (msg.tpls) Object.assign(window.__lanTpls = window.__lanTpls || {}, msg.tpls);
  window.__lanVoteNext = null;
  const app = document.getElementById('app');
  const room = lanState.room;
  // Der Host hat die Reihenfolge gemischt; alle sehen exakt dieselbe Reihenfolge.
  const list = Array.isArray(msg.memes) ? msg.memes : [];
  const myId = msg.myId;

  if (!list.length) {
    window.__lanVoteNext = null;
    room?.send({ type: 'vote', selfId: room.selfId, ups: [], downs: [], mehs: [], peak: null });
    app.innerHTML = '';
    app.append(el('div', { class: 'wrap phase-screen' },
      el('h1', {}, t('spiel.vote.title')),
      el('div', { class: 'card phase-wait' },
        el('div', { class: 'spinner-meme', 'aria-hidden': 'true' }, '🗳️'),
        el('p', { class: 'wait-title' }, t('spiel.vote.none')),
        el('p', { class: 'lobby-hint', role: 'status' }, t('spiel.vote.wait')),
      ),
    ));
    return;
  }

  const perMeme = Number(msg.perMeme) || 20; // Sekunden pro Meme, für alle gleich
  const prev = msg.myVotes || {};
  const valid = new Set(list.map((m) => m.playerId));
  const ups = new Set((prev.ups || []).filter((id) => valid.has(id)));
  const downs = new Set((prev.downs || []).filter((id) => valid.has(id)));
  const mehs = new Set((prev.mehs || []).filter((id) => valid.has(id)));
  const cache = {};
  let peak = valid.has(prev.peak) ? prev.peak : null;
  let ended = false;
  let idx = Math.max(0, Math.min(list.length - 1, Number(msg.startIndex) || 0));
  let showSeq = 0, clock = null, fallbackTimer = null;
  let memeStartedAt = Date.now();

  const mediaFrame = el('div', { class: 'vote-media-frame' });
  let liveView = null;
  function clearLiveView() {
    if (liveView) { liveView.destroy(); liveView = null; }
    mediaFrame.replaceChildren();
  }
  const meta = el('div', { class: 'vote-meta' });
  const upB = el('button', { class: 'vbtn vbtn-up', type: 'button', title: t('spiel.vote.up'), 'aria-label': t('spiel.vote.up'), 'aria-pressed': 'false' }, t('spiel.vote.upBtn'));
  const dnB = el('button', { class: 'vbtn vbtn-down', type: 'button', title: t('spiel.vote.down'), 'aria-label': t('spiel.vote.down'), 'aria-pressed': 'false' }, t('spiel.vote.downBtn'));
  const pkB = el('button', { class: 'vbtn vbtn-peak', type: 'button', title: t('spiel.vote.peak'), 'aria-label': t('spiel.vote.peak'), 'aria-pressed': 'false' }, '⛰️ ' + t('spiel.vote.peakBtn'));
  const mehB = el('button', { class: 'vbtn vbtn-meh', type: 'button', title: t('spiel.vote.meh'), 'aria-label': t('spiel.vote.meh'), 'aria-pressed': 'false' }, '😐 ' + t('spiel.vote.mehBtn'));
  const timerWrap = el('div', { class: 'timerbar', 'aria-hidden': 'true' }, el('i'));
  const secs = el('span', { class: 'vote-secs', 'aria-hidden': 'true' });
  const step = el('p', { class: 'vote-step', 'aria-live': 'polite' });
  const ownNote = el('p', { class: 'vote-own-note', hidden: true }, '🙈 ' + t('spiel.vote.ownBlocked'));
  const dots = el('div', { class: 'vote-dots', 'aria-hidden': 'true' });
  const dotBtns = list.map((m, i) => el('span', { class: 'vote-dot' }, String(i + 1)));
  dots.append(...dotBtns);

  function isMine() { return !!list[idx] && list[idx].playerId === myId; }

  function sendVote() {
    // Ohne Abgeben-Button zählt jede Auswahl sofort; spätere Änderungen
    // überschreiben die Stimme beim Host.
    room?.send({ type: 'vote', selfId: room.selfId, ups: [...ups], downs: [...downs], mehs: [...mehs], peak });
    paint();
  }

  function paint() {
    const cur = list[idx];
    if (!cur) return;
    const mine = cur.playerId === myId;
    upB.classList.toggle('active', ups.has(cur.playerId));
    dnB.classList.toggle('active', downs.has(cur.playerId));
    mehB.classList.toggle('active', mehs.has(cur.playerId));
    pkB.classList.toggle('active', peak === cur.playerId);
    upB.setAttribute('aria-pressed', String(ups.has(cur.playerId)));
    dnB.setAttribute('aria-pressed', String(downs.has(cur.playerId)));
    mehB.setAttribute('aria-pressed', String(mehs.has(cur.playerId)));
    pkB.setAttribute('aria-pressed', String(peak === cur.playerId));
    // Peak gibt es nur einmal pro Runde: auf anderen Memes ist der Button gesperrt.
    const peakTaken = peak !== null && peak !== cur.playerId;
    upB.disabled = dnB.disabled = mehB.disabled = mine || ended;
    pkB.disabled = mine || ended || peakTaken;
    dotBtns.forEach((b, i) => b.classList.toggle('active', i === idx));
    ownNote.hidden = !mine;
    step.textContent = ended ? t('spiel.vote.wait') : `${idx + 1} / ${list.length}`;
  }

  function endVote() {
    if (ended) return;
    ended = true;
    if (clock) clearInterval(clock);
    clock = null;
    clearTimeout(fallbackTimer);
    fallbackTimer = null;
    secs.textContent = '0 s';
    timerWrap.firstElementChild.style.width = '0%';
    sendVote();
  }

  function nextMeme(index) {
    if (ended || !mediaFrame.isConnected) return;
    clearTimeout(fallbackTimer);
    fallbackTimer = null;
    if (index >= list.length) { endVote(); return; }
    idx = index;
    memeStartedAt = Date.now();
    show();
    paint();
  }
  window.__lanVoteNext = nextMeme;

  async function show() {
    const seq = ++showSeq;
    const m = list[idx];
    if (!m) return;
    meta.textContent = m.name;
    paint();
    clearLiveView();
    const tpl = await resolveTpl(m.tplKey);
    if (seq !== showSeq) return;
    if (!tpl) { paint(); return; }
    if (tpl.blob.type === 'image/gif') {
      // GIF-Templates live animieren, statt sie zu einem JPEG einzufrieren.
      const view = await renderMemeToCanvas({ blob: tpl.blob, id: tpl.id, top: m.top, bottom: m.bottom, layers: m.layers });
      if (seq !== showSeq) { view.mc.destroy(); return; }
      view.canvas.className = 'vote-img';
      view.canvas.setAttribute('aria-label', m.name);
      mediaFrame.append(view.canvas);
      view.mc.startAnimation();
      liveView = view.mc;
    } else {
      if (!cache[m.playerId]) {
        cache[m.playerId] = await renderMemeToDataUrl({ blob: tpl.blob, id: tpl.id, top: m.top, bottom: m.bottom, layers: m.layers });
      }
      if (seq !== showSeq) return;
      mediaFrame.append(el('img', { class: 'vote-img', alt: '', decoding: 'async', src: cache[m.playerId] }));
    }
    paint();
  }

  upB.addEventListener('click', () => {
    const cur = list[idx];
    if (!cur || ended || isMine()) return;
    const id = cur.playerId;
    if (ups.has(id)) ups.delete(id); else { downs.delete(id); mehs.delete(id); ups.add(id); }
    sendVote();
  });
  dnB.addEventListener('click', () => {
    const cur = list[idx];
    if (!cur || ended || isMine()) return;
    const id = cur.playerId;
    if (downs.has(id)) downs.delete(id); else { ups.delete(id); mehs.delete(id); downs.add(id); }
    sendVote();
  });
  mehB.addEventListener('click', () => {
    const cur = list[idx];
    if (!cur || ended || isMine()) return;
    const id = cur.playerId;
    if (mehs.has(id)) mehs.delete(id); else { ups.delete(id); downs.delete(id); mehs.add(id); }
    sendVote();
  });
  pkB.addEventListener('click', () => {
    const cur = list[idx];
    if (!cur || ended || isMine()) return;
    peak = peak === cur.playerId ? null : cur.playerId;
    sendVote();
  });

  // Pro Meme eine eigene Uhr. Der Host schaltet weiter, sobald alle gevotet
  // haben; die lokale Uhr ist nur der Fallback. 2 s Gnade, damit ein leicht
  // verspätetes vote-next nicht ein Meme überspringt.
  clock = setInterval(() => {
    if (!mediaFrame.isConnected) { clearInterval(clock); clearLiveView(); return; }
    const left = perMeme - (Date.now() - memeStartedAt) / 1000;
    secs.textContent = Math.max(0, Math.ceil(left)) + ' s';
    timerWrap.firstElementChild.style.width = `${Math.max(0, left / perMeme) * 100}%`;
    timerWrap.classList.toggle('warn', left <= 3);
    if (left <= 0 && !fallbackTimer) {
      const at = idx;
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null;
        if (!ended && idx === at) nextMeme(at + 1);
      }, 2000);
    }
  }, 100);

  app.innerHTML = '';
  app.append(el('div', { class: 'wrap phase-screen vote-screen' },
    el('h1', {}, t('spiel.vote.title')),
    el('div', { class: 'card turn-box vote-card-live' },
      el('p', { class: 'vote-hint' }, t('spiel.vote.hint')),
      ownNote,
      el('div', { class: 'vote-main' },
        el('div', { class: 'vote-media' },
          mediaFrame,
          meta,
          dots,
        ),
        el('div', { class: 'vote-controls' },
          el('p', { class: 'vote-timing' }, t('spiel.vote.timing')),
          el('div', { class: 'vote-btns vote-btns-live' }, upB, pkB, dnB, mehB),
          el('div', { class: 'vote-timer' }, timerWrap, secs),
          step,
        ),
      ),
    ),
  ));
  window.scrollTo(0, 0);
  navigator.vibrate?.(80);
  show();
}

function memeFileName(m, rank) {
  const safe = String(m.name || 'meme')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'meme';
  return `meme-${String(rank).padStart(2, '0')}-${safe}${m.round ? `-r${m.round}` : ''}.jpg`;
}

function voteSummary(m) {
  // Stimmen anonym: nur die Anzahl. Peaks nennen die Person, die ihn gegeben hat.
  return [
    m.up ? t('spiel.vote.upBtn') + ': ' + m.up : null,
    m.down ? t('spiel.vote.downBtn') + ': ' + m.down : null,
    m.meh ? t('spiel.vote.mehBtn') + ': ' + m.meh : null,
    m.peaks ? t('spiel.vote.peakBtn') + ': ' + (m.peakBy?.join(', ') || m.peaks) : null,
  ].filter(Boolean).join('  ·  ') || '—';
}

/** Galerie für Runden-Review und Game-Review; liefert Karten + Download-Daten. */
function buildMemeReview(memes, lazy = false) {
  const grid = el('div', { class: 'review-grid' });
  const items = memes.map((m, i) => {
    const img = el('img', { class: 'review-img', alt: '', loading: lazy ? 'lazy' : 'eager', decoding: 'async' });
    const dl = el('a', {
      class: 'btn btn-sm review-dl', download: memeFileName(m, i + 1),
      'aria-disabled': 'true', href: '#',
    }, '⬇ ' + t('spiel.review.download'));
    grid.append(el('article', { class: 'review-card' },
      el('span', { class: 'review-rank' }, '#' + (i + 1)),
      el('div', { class: 'review-img-wrap' }, img),
      el('div', { class: 'review-meta' },
        el('strong', {}, m.name, m.round ? el('span', { class: 'review-round' }, ` · R${m.round}`) : null),
        el('span', { class: 'review-pts' }, `${m.pts ?? 0} P.`),
      ),
      el('div', { class: 'voters' }, voteSummary(m)),
      dl,
    ));
    const item = { m, url: m.img || null, promise: null };
    if (m.img) {
      // Der Host hat das Review-Bild schon gerendert – sofort anzeigen.
      img.src = m.img;
      dl.href = m.img;
      dl.removeAttribute('aria-disabled');
      item.promise = Promise.resolve(m.img);
    } else {
      item.promise = (async () => {
        const tpl = await resolveTpl(m.tplKey);
        if (!tpl) return null;
        const url = await renderMemeToDataUrl({ blob: tpl.blob, id: tpl.id, top: m.top, bottom: m.bottom, layers: m.layers }, REVIEW_WIDTH);
        item.url = url;
        img.src = url;
        dl.href = url;
        dl.removeAttribute('aria-disabled');
        return url;
      })().catch(() => null);
    }
    return item;
  });
  return { grid, items };
}

async function dataUrlBytes(url) {
  const res = await fetch(url);
  return new Uint8Array(await res.arrayBuffer());
}

function saveBlob(blob, filename) {
  const a = el('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function doResult(msg) {
  lanState.phase = 'review';
  window.__lanVoteNext = null;
  const app = document.getElementById('app');
  const isFinal = msg.round >= msg.rounds;
  const isHost = lanState.hostId === lanState.room?.selfId;
  const autoNext = !!msg.autoNext;
  const advanceIn = Number(msg.advanceIn) || 0;
  const { grid } = buildMemeReview(msg.scores, true);

  const action = isHost
    ? el('button', {
      class: 'btn btn-primary', type: 'button',
      onclick: (e) => {
        e.currentTarget.disabled = true;
        e.currentTarget.textContent = t('spiel.review.waitHost');
        window.__lanAdvanceReview?.();
      },
    }, autoNext ? t('spiel.review.now') : (isFinal ? t('spiel.review.final') : t('spiel.review.next')))
    : (autoNext ? null : el('p', { class: 'review-wait', role: 'status' }, '⏳ ' + t('spiel.review.waitHost')));

  const autoStatus = autoNext && advanceIn > 0
    ? el('p', { class: 'review-countdown', 'aria-live': 'polite' }, t('spiel.review.autoIn', { n: advanceIn }))
    : null;
  if (autoStatus) {
    let left = advanceIn;
    const iv = setInterval(() => {
      if (!autoStatus.isConnected) { clearInterval(iv); return; }
      left -= 1;
      if (left <= 0) { clearInterval(iv); autoStatus.textContent = t('spiel.review.autoNow'); }
      else autoStatus.textContent = t('spiel.review.autoIn', { n: left });
    }, 1000);
  }

  app.innerHTML = '';
  app.append(el('div', { class: 'wrap phase-screen review-screen' },
    el('h1', {}, '🏆 ' + t('spiel.review.title')),
    el('p', { class: 'review-sub' }, `${t('spiel.review.round', { n: msg.round, total: msg.rounds })} · ${t('spiel.review.subtitle')}`),
    grid,
    el('div', { class: 'review-actions' }, action, autoStatus),
  ));
  window.scrollTo(0, 0);
}

function doFinal(msg) {
  lanState.phase = 'final';
  lanState.lastFinal = msg;
  window.__lanVoteNext = null;
  confetti();
  const app = document.getElementById('app');
  const isHost = lanState.hostId === lanState.room?.selfId;
  const medals = ['🥇', '🥈', '🥉'];
  const allMemes = (msg.allMemes || [])
    .slice().sort((a, b) => (b.pts || 0) - (a.pts || 0));
  const { grid, items } = buildMemeReview(allMemes, true);

  const zipBtn = el('button', { class: 'btn btn-primary', type: 'button' }, '⬇ ' + t('spiel.final.zip'));
  zipBtn.addEventListener('click', async () => {
    const label = zipBtn.textContent;
    zipBtn.disabled = true;
    zipBtn.textContent = t('spiel.final.zipping');
    try {
      const urls = await Promise.all(items.map((it) => it.url || it.promise));
      const files = [];
      for (let i = 0; i < items.length; i++) {
        const url = urls[i];
        if (!url) continue;
        files.push({ name: memeFileName(items[i].m, i + 1), data: await dataUrlBytes(url) });
      }
      if (!files.length) throw new Error('keine Memes');
      saveBlob(createZip(files), 'meme-manufaktur-alle-memes.zip');
    } catch (e) {
      console.error(e);
      toast('⚠️ ' + t('spiel.final.zipFailed'));
    } finally {
      zipBtn.disabled = false;
      zipBtn.textContent = label;
    }
  });

  // Zurück zur Startseite/Lobby und den Raum sauber schließen.
  function replay() {
    lanState.room?.close();
    lanState.room = null;
    lanState.phase = 'idle';
    clearRoomSession();
    window.__mmInGame = false;
    window.__mmLeaveGame = null;
    clearTimeout(lanState.reviewTimer);
    lanState.reviewTimer = null;
    lanState.reviewAdvance = null;
    clearTimeout(lanState.voteTimer);
    lanState.voteTimer = null;
    lanState.voteAdvance = null;
    window.__lanRematch = null;
    document.body.classList.remove('in-game');
    if (location.hash === '#/spiel') window.dispatchEvent(new CustomEvent('mm:goto', { detail: '#/spiel' }));
    else location.hash = '#/spiel';
  }

  app.innerHTML = '';
  app.append(el('div', { class: 'wrap phase-screen final-screen' },
    el('h1', {}, '👑 ' + t('spiel.final.title')),
    el('div', { class: 'card' },
      el('h2', {}, '🏆 ' + t('spiel.final.podium')),
      el('div', { class: 'final-rank' },
        ...msg.standings.map((s, i) => el('div', { class: `final-row${i === 0 ? ' first' : ''}` },
          el('span', { class: 'medal' }, i < 3 ? medals[i] : `${i + 1}.`),
          s.name,
          el('span', { class: 'pts' }, String(s.pts) + (msg.relaxed ? '' : ' P.')),
        )),
      ),
    ),
    el('section', { class: 'final-review' },
      el('div', { class: 'final-review-head' },
        el('div', {},
          el('h2', {}, '🖼️ ' + t('spiel.final.reviewTitle')),
          el('p', { class: 'review-sub' }, t('spiel.final.reviewLead')),
        ),
        zipBtn,
      ),
      grid,
    ),
    el('div', { class: 'final-actions' },
      isHost
        ? el('button', { class: 'btn btn-primary', type: 'button', onclick: () => window.__lanRematch?.() }, '🔁 ' + t('spiel.final.again'))
        : el('p', { class: 'review-wait', role: 'status' }, '⏳ ' + t('spiel.final.waitRematch')),
      el('button', { class: 'btn', type: 'button', onclick: replay }, '🏠 ' + t('spiel.final.leave')),
    ),
  ));
  window.scrollTo(0, 0);
}

// Host-Seite (wird von der Lobby-Closure aufgerufen)
window.__lanHostStart = function (cfg, room, playersMap, myId) {
  if (!['idle', 'final'].includes(lanState.phase)) return; // Doppelstart/Rematch-Spam
  lanState.cfg = cfg;
  lanState.room = room;
  lanState.hostId = myId;
  lanState.rounds = cfg.rounds;
  lanState.totals = new Map([...playersMap.keys()].map((id) => [id, 0]));
  lanState.allMemes = [];
  lanState.tpls = {};
  clearTimeout(lanState.reviewTimer);
  lanState.reviewTimer = null;
  lanState.reviewAdvance = null;
  clearTimeout(lanState.turnTimer);
  lanState.turnTimer = null;
  lanState.collecting = false;
  lanState.voting = false;
  lanState.voteActive = null;
  lanState.voteMemes = [];
  lanState.voteIndex = 0;
  clearTimeout(lanState.voteTimer);
  lanState.voteTimer = null;
  lanState.voteAdvance = null;
  lanState.lastResult = null;
  lanState.lastFinal = null;
  lanState.turnUntil = 0;
  let playerList = [...playersMap.entries()].map(([id, name]) => ({ id, name }));
  if (playerList.length < 2) { toast(t('spiel.lobby.needPlayers')); return; }
  lanState.phase = 'start';
  clearTplCache();
  window.__lanTpls = {};
  lanState.players = playerList;
  let startSent = false;

  async function runRound(r) {
    lanState.round = r;
    lanState.memes = [];
    lanState.votes = [];
    const themes = themesForLang();
    const theme = cfg.mode === 'theme' ? themes[(r * 7) % themes.length] : null;
    lanState.theme = theme;
    let tplKeys;
    // Während des Template-Ladens kann noch jemand beitreten. Erst starten,
    // wenn die Spielerliste stabil ist, sonst bekommt die Person keinen Turn.
    for (;;) {
      try {
        tplKeys = await pickTemplates(playerList.length, cfg.mode, playerList.map((p) => p.id), cfg.ownPacks ? lanState.ownPacks : null);
      } catch (e) {
        toast(e.message);
        lanState.phase = 'idle';
        return;
      }
      const latest = [...playersMap.entries()].map(([id, name]) => ({ id, name }));
      if (latest.length === playerList.length && latest.every((p, i) => p.id === playerList[i].id)) break;
      playerList = latest;
    }
    if (playerList.length < 2) {
      toast(t('spiel.lobby.needPlayers'));
      lanState.phase = 'idle';
      return;
    }
    lanState.players = playerList;
    // Erst wenn wirklich Vorlagen da sind, startet die Runde für die Gäste.
    if (!startSent) {
      startSent = true;
      room.send({ type: 'start', hostId: myId, players: playerList, cfg });
    }
    lanState.assignments = new Map(playerList.map((p, i) => [p.id, tplKeys[i]]));
    lanState.validTpls = new Set(tplKeys);

    // Öffentliche Server-Templates holen Gäste selbst (GIF bleibt animiert und
    // HTTP-gecacht). Private/lokale gehen einmal an den ganzen Raum – nicht in
    // jeder Turn-Nachricht erneut, sonst laden Handys minutenlang.
    let publicInfo = new Map();
    if (ServerAPI.available) {
      try {
        publicInfo = new Map((await ServerAPI.library()).filter((x) => x.public).map((x) => [`srv:${x.id}`, x]));
      } catch {}
    }
    lanState.publicInfo = publicInfo;
    const tpls = {};
    let gifBudget = GIF_WS_LIMIT;
    for (const k of new Set(tplKeys)) {
      // Kleine öffentliche Templates holen Gäste direkt (HTTP-cachebar, GIF animiert).
      // Große bekommen ein kompaktes Vorschaubild, damit Handys nicht ewig laden.
      const info = publicInfo.get(k);
      if (info && (info.size || 0) <= GIF_WS_LIMIT) continue;
      try {
        const tpl = await resolveTpl(k);
        if (!tpl) continue;
        const { data, gifBytes } = await guestTemplatePayload(tpl, gifBudget);
        tpls[k] = data;
        gifBudget -= gifBytes;
      } catch { /* eine defekte Vorlage soll die Runde nicht blockieren */ }
    }
    lanState.tpls = tpls;
    room.send({ type: 'templates', tpls, keys: [...new Set(tplKeys)] });

    // Turn-Phase: alle erstellen parallel, gemeinsames Zeitfenster
    const until = Date.now() + cfg.timeSec * 1000;
    lanState.collecting = true;
    lanState.phase = 'turn';
    lanState.turnUntil = until;
    for (let i = 0; i < playerList.length; i++) {
      room.send({
        type: 'turn', playerId: playerList[i].id, name: playerList[i].name, round: r,
        theme, tplKey: tplKeys[i], until, timeSec: cfg.timeSec,
      });
    }
    let turnDone = false;
    const finishTurn = () => {
      if (turnDone || lanState.phase !== 'turn' || lanState.round !== r) return;
      turnDone = true;
      lanState.collecting = false;
      clearTimeout(turnTimer);
      lanState.turnTimer = null;
      for (const p of playerList) {
        if (!lanState.memes.some((m) => m.playerId === p.id)) {
          lanState.memes.push({ playerId: p.id, name: p.name, top: '', bottom: '', tplKey: lanState.assignments.get(p.id) || null });
        }
      }
      startVoting();
    };
    const turnTimer = setTimeout(finishTurn, cfg.timeSec * 1000 + 1500);
    lanState.turnTimer = turnTimer;
    // Wenn alle Captions da sind, geht es sofort ins Voting
    lanState.turnAdvance = () => {
      if (playerList.every((p) => lanState.memes.some((m) => m.playerId === p.id))) finishTurn();
    };

    function startVoting() {
      const memes = shuffle(lanState.memes.map((m) => ({ playerId: m.playerId, name: m.name, top: m.top, bottom: m.bottom, layers: m.layers, tplKey: m.tplKey })));
      lanState.voteMemes = memes;
      lanState.voteIndex = 0;
      lanState.voteActive = new Set(playerList.map((p) => p.id));
      lanState.voting = true;
      lanState.phase = 'vote';
      const perMeme = 20;

      // Review-Bilder schon während der Abstimmung auf dem Host rendern.
      // Gäste bekommen danach fertige JPEGs, statt selbst GIFs zu dekodieren.
      const reviewImages = (async () => {
        const imgs = new Map();
        for (const m of memes) {
          try {
            const tpl = await resolveTpl(m.tplKey);
            if (!tpl) continue;
            imgs.set(m.playerId, await renderMemeToDataUrl({ blob: tpl.blob, id: tpl.id, top: m.top, bottom: m.bottom, layers: m.layers }, REVIEW_WIDTH));
          } catch { /* dann rendert der Gast zur Not selbst */ }
        }
        return imgs;
      })();

      let voteDone = false;
      let voteTimer = null;
      const stopVoteTimer = () => {
        clearTimeout(voteTimer);
        voteTimer = null;
        lanState.voteTimer = null;
      };
      const finishVote = () => {
        if (voteDone) return;
        voteDone = true;
        stopVoteTimer();
        lanState.voting = false;
        lanState.voteAdvance = null;
        for (const v of playerList) if (!lanState.votes.some((x) => x.selfId === v.id)) lanState.votes.push({ selfId: v.id, ups: [], downs: [], mehs: [], peak: null });
        tally(reviewImages);
      };
      // Sobald alle für das aktuelle Meme gestimmt haben, geht es sofort weiter.
      const advanceVote = () => {
        if (voteDone) return;
        lanState.voteIndex += 1;
        if (lanState.voteIndex >= memes.length) { finishVote(); return; }
        room.send({ type: 'vote-next', index: lanState.voteIndex });
        stopVoteTimer();
        voteTimer = setTimeout(advanceVote, perMeme * 1000);
        lanState.voteTimer = voteTimer;
      };
      lanState.voteAdvance = advanceVote;
      for (const v of playerList) {
        room.send({ type: 'voting-start', myId: v.id, memes, perMeme });
      }
      voteTimer = setTimeout(advanceVote, perMeme * 1000);
      lanState.voteTimer = voteTimer;
    }

    async function tally(reviewImages) {
      // Punkte: ±1000 relativ zur Spielerzahl (Krocha − Gschissn), dazu +10 pro ⛰️ Peak.
      const scores = scoreRound({ memes: lanState.memes, votes: lanState.votes, players: playerList, round: r });
      if (!cfg.relaxed) applyTotals(lanState.totals, scores, lanState.votes);
      let imgs = new Map();
      try { imgs = await reviewImages; } catch {}
      for (const s of scores) {
        const img = imgs.get(s.playerId);
        if (img) s.img = img;
      }

      // Kompakte 360-px-Bilder bleiben im Finale; kein Re-Render auf jedem Handy.
      lanState.allMemes.push(...scores);
      lanState.phase = 'review';
      const isLast = r >= lanState.rounds;
      const autoNext = !!cfg.autoNext;
      const advanceIn = autoNext ? 10 : 0;
      lanState.lastResult = { type: 'result', round: r, rounds: lanState.rounds, scores, autoNext, advanceIn };
      room.send(lanState.lastResult);

      // Review bleibt stehen, bis der Host weiterklickt – oder läuft automatisch weiter.
      let advanced = false;
      clearTimeout(lanState.reviewTimer);
      lanState.reviewAdvance = () => {
        if (advanced) return;
        advanced = true;
        clearTimeout(lanState.reviewTimer);
        lanState.reviewTimer = null;
        lanState.reviewAdvance = null;
        if (isLast) {
          const standings = playerList
            .map((p) => ({ id: p.id, name: p.name, pts: lanState.totals.get(p.id) || 0 }))
            .sort((a, b) => b.pts - a.pts);
          const allMemes = [...lanState.allMemes].sort((a, b) => b.pts - a.pts);
          room.send({ type: 'final', standings, relaxed: cfg.relaxed, allMemes });
        } else {
          runRound(r + 1);
        }
      };
      if (autoNext) lanState.reviewTimer = setTimeout(() => lanState.reviewAdvance?.(), advanceIn * 1000);
    }
  }

  runRound(1);
};

window.__lanHostVote = function (msg) {
  if (!lanState.voting) return; // späte Stimmen nach der Auswertung ignorieren
  if (msg?.gone) {
    // Stimme behalten, nur nicht mehr auf die Person warten.
    lanState.voteActive?.delete(msg.selfId);
  } else {
    const next = { selfId: msg.selfId, ups: msg.ups || [], downs: msg.downs || [], mehs: msg.mehs || [], peak: msg.peak || null };
    const existing = lanState.votes.find((v) => v.selfId === msg.selfId);
    if (existing) Object.assign(existing, next);
    else lanState.votes.push(next);
  }
  const cur = lanState.voteMemes?.[lanState.voteIndex];
  if (cur && lanState.voteActive
    && allVotedFor({ votes: lanState.votes, voters: lanState.voteActive, memePlayerId: cur.playerId })) {
    lanState.voteAdvance?.();
  }
};

window.__lanHostReroll = async function (msg) {
  if (!lanState.collecting || lanState.phase !== 'turn' || !msg?.selfId) return;
  if (!lanState.players.some((p) => p.id === msg.selfId)) return;
  const current = lanState.assignments.get(msg.selfId);
  const pool = (await templateKeyPool()).filter((key) => key !== current);
  if (!pool.length) return;
  const tplKey = rand(pool);
  const tpl = await resolveTpl(tplKey);
  if (!tpl) return;
  const info = lanState.publicInfo?.get(tplKey);
  const needsPayload = !info || (info.size || 0) > GIF_WS_LIMIT;
  const payload = needsPayload ? (await guestTemplatePayload(tpl)).data : null;
  lanState.assignments.set(msg.selfId, tplKey);
  lanState.validTpls?.add(tplKey);
  lanState.tpls = lanState.tpls || {};
  if (payload) lanState.tpls[tplKey] = payload;
  lanState.room?.send({ type: 'rerolled', playerId: msg.selfId, tplKey, name: tpl.name, tpl: payload });
};

window.__lanAdvanceReview = function () {
  lanState.reviewAdvance?.();
};
