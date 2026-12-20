import { CONFIG } from './config.js';
import { initAuth, signIn, getToken, signOut, tokenExpiresAt } from './auth.js';
import { DriveBackend, DemoBackend, AuthError } from './drive.js';
import { Store, Status, slugify, PALETTE } from './store.js';
import { renderMap, laneInfo } from './map.js';
import { ChapterEditor } from './editor.js';
import { renderMd } from './render.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const demo = new URLSearchParams(location.search).has('demo');
const mq = matchMedia('(max-width: 900px)');
const isMobile = () => mq.matches;

const TIPOS = {
  frase: 'Frase', cajon: 'Cajón de sastre', personaje: 'Personaje', correccion: 'Corrección',
  estructura: 'Estructura', documentacion: 'Documentación', idea: 'Idea',
};
const TAREAS = { 'sugerir-docs': 'Sugerir documentación', 'revision-basica': 'Revisión básica', 'revision-profunda': 'Revisión profunda', peticion: 'Petición', estructura: 'Estructura', contexto: 'Contexto', documentacion: 'Documentación' };
const DOC_TIPOS = { real: 'Hecho real', universo: 'Invención del universo', otro: 'Sin tipo' };
const DOC_ESTADOS = { pendiente: 'Por leer', uso: 'Lo uso', descartado: 'Descartado' };
const CTX_FIELDS = [['ocurre', 'Qué ocurre'], ['desde', 'De dónde vengo'], ['hacia', 'Hacia dónde va'], ['suceder', 'Qué tiene que suceder'], ['personajes', 'En qué punto están los personajes']];
const ESTADOS = [['borrador', 'Borrador'], ['revision', 'En revisión'], ['cerrado', 'Cerrado']];

let store;
let editor;
let section = 'novela';
let current = null; // capítulo abierto
let currentChar = null; // personaje abierto
let inboxFilter = 'todas';
let inboxCache = null;
let dirty = false;
let unlocked = false; // móvil: escritura desbloqueada a propósito
let saveTimer = null;
let notesTimer = null;
let charTimer = null;
let ctxTimer = null;
let laneTimer = null;
let mapGroup = localStorage.getItem('nadir.mapGroup') || 'tiempos';
let mapCard = null; // {type:'station'|'lane', id}
let docsFilter = 'todo';
let docsCache = null;
let openDoc = null;
let docSuggCache = null;

// ---------- Utilidades ----------
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), ms);
}

// Pantalla de espera para las acciones explícitas: bloquea hasta que Drive confirma.
async function busy(msg, fn) {
  const ov = $('#busy');
  $('#busy-msg').textContent = msg;
  ov.hidden = false;
  const t0 = Date.now();
  try {
    const r = await fn();
    const ok = await store.flush();
    if (ok === false && !demo) toast('No se pudo subir a Drive ahora. Queda guardado en este navegador y se subirá al reconectar.', 6500);
    return r;
  } catch (e) {
    console.error(e);
    toast('Algo ha fallado: ' + e.message, 6500);
    return undefined;
  } finally {
    setTimeout(() => { ov.hidden = true; }, Math.max(0, 500 - (Date.now() - t0)));
  }
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c);
  return e;
}

function hhmm(d) { return d ? d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : ''; }
function chTitle(id) { return store.index.capitulos[id]?.titulo || id; }

// ---------- Arranque ----------
async function boot() {
  $('#version').textContent = 'v' + CONFIG.appVersion;
  if ('serviceWorker' in navigator && !demo) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (demo) return start(new DemoBackend());
  try {
    await initAuth();
  } catch {
    showLogin('No se pudo cargar el inicio de sesión de Google. Revisa la conexión.');
    return;
  }
  if (getToken()) start(new DriveBackend());
  else showLogin();
}

function showLogin(msg = '') {
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#login-msg').textContent = msg;
}

$('#btn-login').addEventListener('click', async () => {
  $('#login-msg').textContent = '';
  try {
    await signIn();
    start(new DriveBackend());
  } catch (e) {
    $('#login-msg').textContent = 'No se completó el inicio de sesión (' + e.message + ').';
  }
});

async function start(backend) {
  $('#login').hidden = true;
  $('#app').hidden = false;
  document.body.classList.toggle('demo', demo);
  store = new Store(backend);
  store.on(renderStatus);
  renderStatus();
  editor = new ChapterEditor($('#editor'), { onChange: onEdit });
  try {
    $('#busy-msg').textContent = 'Cargando la novela desde Google Drive…';
    $('#busy').hidden = false;
    await store.loadIndex();
  } catch (e) {
    $('#busy').hidden = true;
    if (e instanceof AuthError) { showLogin('La sesión de Google ha caducado. Vuelve a entrar.'); return; }
    toast('No se pudo leer el proyecto: ' + e.message, 8000);
    return;
  }
  $('#busy').hidden = true;
  if (!store.index.partes.length) store.addPart('Primera parte');
  renderTree();
  const last = store.index.ultimoCapitulo || localStorage.getItem('nadir.last');
  if (last && store.index.capitulos[last] && !isMobile()) openChapter(last);
  else showEmpty();
  if (store.pending.size) store.flush();
  window.addEventListener('online', () => store.flush());
  applyTypography();
  refreshClaude();
  setInterval(refreshClaude, 10 * 60 * 1000);
}

// Relee lo que ha dejado Claude (pasadas y propuestas) y actualiza avisos.
async function refreshClaude() {
  if (!store) return;
  try {
    await store.loadClaude();
    await store.loadProposals();
  } catch (e) { console.warn(e); return; }
  const n = store.proposals.reduce((a, p) => a + p.pendientes, 0);
  $('#btn-props').hidden = n === 0;
  $('#props-count').textContent = n ? `· ${n}` : '';
  try { docSuggCache = await store.loadDocSuggestions(); } catch { docSuggCache = []; }
  const ns = docSuggCache.filter((x) => x.estado === 'pendiente').length;
  $('#docs-count').textContent = ns ? `· ${ns}` : '';
  renderTree();
  if (section === 'docs') renderDocs();
  if (!$('#panel').hidden) renderPanel();
  if (section === 'personajes') renderCharList();
  if (section === 'mapa') renderMapSection();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { saveNow(); store?.flush(); }
  else refreshClaude();
});

// ---------- Estado de Drive ----------
// ---------- Avisos grandes de conexión ----------
let authDismissed = false;
let expiryWarn = false;

function banner(kind, msg, btn, action) {
  const el_ = $('#conn-banner');
  if (!kind) { el_.hidden = true; return; }
  el_.hidden = false;
  el_.dataset.kind = kind;
  $('#conn-msg').textContent = msg;
  const b = $('#conn-btn');
  b.textContent = btn;
  b.onclick = action;
}

async function reconnect() {
  try {
    await signIn();
    authDismissed = false;
    expiryWarn = false;
    if ($('#dlg-auth').open) $('#dlg-auth').close();
    store.setStatus(Status.PENDING);
    await store.flush();
    toast('Reconectado con Google. Todo subido.');
    refreshClaude();
  } catch (e) {
    toast('No se pudo reconectar: ' + e.message, 6000);
  }
}

$('#auth-now').addEventListener('click', reconnect);
$('#auth-later').addEventListener('click', () => { authDismissed = true; $('#dlg-auth').close(); });

function renderConnection() {
  if (demo || !store) return;
  const s = store.status;
  if (s === Status.AUTH) {
    banner('bad', 'Sin conexión con Google: no se está guardando en Drive. Lo que escribas queda en este navegador.', 'Reconectar ahora', reconnect);
    if (!authDismissed && !$('#dlg-auth').open) $('#dlg-auth').showModal();
    return;
  }
  if ($('#dlg-auth').open) $('#dlg-auth').close();
  if (s === Status.OFFLINE) banner('warn', 'Sin internet: lo que escribas se guarda en este navegador y se subirá al volver la conexión.', 'Reintentar', () => store.flush());
  else if (s === Status.ERROR) banner('bad', 'Error al guardar en Google Drive.', 'Reintentar', () => store.flush());
  else if (expiryWarn) banner('warn', 'La sesión de Google caduca en unos minutos.', 'Renovar ahora', reconnect);
  else banner(null);
}

// Vigila la caducidad de la sesión aunque no se esté guardando nada.
setInterval(() => {
  if (demo || !store) return;
  const left = tokenExpiresAt() - Date.now();
  if (left <= 0 && store.status !== Status.AUTH) store.setStatus(Status.AUTH);
  else if (left > 0) {
    const warn = left < 5 * 60 * 1000;
    if (warn !== expiryWarn) { expiryWarn = warn; renderConnection(); }
  }
}, 20000);

function renderStatus() {
  renderConnection();
  const b = $('#status');
  const label = b.querySelector('.label');
  b.dataset.state = store.status;
  if (demo) { label.textContent = 'Modo demo · solo en este navegador'; b.dataset.state = 'demo'; return; }
  switch (store.status) {
    case Status.OK: label.textContent = store.lastSaved ? `Guardado en Drive · ${hhmm(store.lastSaved)}` : 'Conectado a Drive'; break;
    case Status.SAVING: label.textContent = 'Guardando…'; break;
    case Status.PENDING: label.textContent = 'Cambios sin subir'; break;
    case Status.OFFLINE: label.textContent = 'Sin conexión · se subirá al volver'; break;
    case Status.AUTH: label.textContent = 'Reconectar Google'; break;
    default: label.textContent = 'Error al guardar · reintentar';
  }
}

$('#status').addEventListener('click', async () => {
  if (demo) return;
  if (store.status === Status.AUTH) {
    await reconnect();
  } else {
    await store.flush();
  }
});

// ---------- Secciones ----------
for (const b of $$('#nav button')) b.addEventListener('click', () => setSection(b.dataset.sec));

function setSection(sec) {
  if (section === 'novela' && sec !== 'novela') { setLock(false); saveNow(); }
  section = sec;
  for (const b of $$('#nav button')) b.classList.toggle('on', b.dataset.sec === sec);
  $('#side-novela').hidden = sec !== 'novela';
  $('#side-personajes').hidden = sec !== 'personajes';
  $('#side-mapa').hidden = sec !== 'mapa';
  $('#side-docs').hidden = sec !== 'docs';
  $('#pane-docs').hidden = sec !== 'docs';
  $('#pane-mapa').hidden = sec !== 'mapa';
  $('#side-bandeja').hidden = sec !== 'bandeja';
  $('#pane-novela').hidden = sec !== 'novela';
  $('#pane-personaje').hidden = sec !== 'personajes' || !currentChar;
  $('#pane-bandeja').hidden = sec !== 'bandeja';
  document.body.dataset.section = sec;
  document.body.dataset.view = 'tree';
  $('#ch-words').textContent = '';
  if (sec === 'novela') {
    if (current) { $('#ch-title').textContent = chTitle(current); updateWords(); if (!isMobile()) document.body.dataset.view = 'reader'; }
    else showEmpty();
  } else if (sec === 'docs') {
    $('#ch-title').textContent = 'Documentación';
    docsCache = null;
    renderDocs();
    if (!isMobile()) document.body.dataset.view = 'reader';
  } else if (sec === 'mapa') {
    $('#ch-title').textContent = 'Mapa de tramas';
    renderMapSection();
    document.body.dataset.view = 'reader';
  } else if (sec === 'personajes') {
    $('#ch-title').textContent = currentChar ? currentChar.nombre : 'Personajes';
    renderCharList();
    if (currentChar && !isMobile()) document.body.dataset.view = 'reader';
  } else {
    $('#ch-title').textContent = 'Bandeja';
    inboxCache = null;
    renderInbox();
    if (!isMobile()) document.body.dataset.view = 'reader';
  }
  setChapterButtons(sec === 'novela' && !!current);
}

// ---------- Árbol de partes y capítulos ----------
function renderTree() {
  const tree = $('#tree');
  tree.innerHTML = '';
  const ix = store.index;
  ix.partes.forEach((p, pi) => {
    const head = el('div', { class: 'part-head' },
      el('span', { class: 'part-title', title: 'Doble clic para renombrar', ondblclick: () => renamePart(p.id) }, p.titulo),
      el('span', { class: 'row-tools' },
        el('button', { class: 'mini', title: 'Subir parte', disabled: pi === 0, onclick: () => { store.movePart(p.id, -1); renderTree(); } }, '↑'),
        el('button', { class: 'mini', title: 'Bajar parte', disabled: pi === ix.partes.length - 1, onclick: () => { store.movePart(p.id, 1); renderTree(); } }, '↓'),
        el('button', { class: 'mini', title: 'Renombrar parte', onclick: () => renamePart(p.id) }, '✎'),
      ),
    );
    const list = el('ol', { class: 'chapters' });
    p.capitulos.forEach((id) => {
      const c = ix.capitulos[id];
      const pend = (store.proposals || []).filter((x) => x.capitulo === id).reduce((a, x) => a + x.pendientes, 0);
      list.append(el('li', { class: 'chapter' + (id === current ? ' active' : ''), 'data-id': id },
        el('button', { class: 'ch-open', onclick: () => openChapter(id) },
          el('span', { class: 'ch-name' }, laneDot(c), c.titulo || 'Sin título'),
          el('span', { class: 'ch-meta' }, metaLine(c) + (pend ? ` · ${pend} propuesta(s)` : '')),
        ),
        el('span', { class: 'row-tools' },
          el('button', { class: 'mini', title: 'Subir capítulo', onclick: () => { store.moveChapter(id, -1); renderTree(); } }, '↑'),
          el('button', { class: 'mini', title: 'Bajar capítulo', onclick: () => { store.moveChapter(id, 1); renderTree(); } }, '↓'),
          el('button', { class: 'mini', title: 'Renombrar capítulo', onclick: () => renameChapter(id) }, '✎'),
        ),
      ));
    });
    const add = el('button', { class: 'ghost add-ch', onclick: () => addChapter(p.id) }, '+ Capítulo');
    tree.append(el('section', { class: 'part' }, head, list, add));
  });
  const total = Object.values(ix.capitulos).reduce((a, c) => a + (c.palabras || 0), 0);
  $('#total-words').textContent = `${total.toLocaleString('es-ES')} palabras en total`;
}

function laneDot(c) {
  const t = store.index.tramas.find((x) => x.id === (c.tramas || [])[0]);
  return t ? el('span', { class: 'dot', style: `background:${t.color}`, title: t.nombre }) : null;
}

function metaLine(c) {
  return `${(c.palabras || 0).toLocaleString('es-ES')} pal.` + (c.version ? ` · v${c.version}` : '');
}

function renamePart(id) {
  const p = store.index.partes.find((x) => x.id === id);
  const t = prompt('Nombre de la parte', p.titulo);
  if (t && t.trim()) { store.renamePart(id, t.trim()); renderTree(); }
}

function renameChapter(id) {
  const c = store.index.capitulos[id];
  const t = prompt('Título del capítulo', c.titulo);
  if (t && t.trim()) {
    store.renameChapter(id, t.trim());
    if (id === current) { $('#ch-title').textContent = t.trim(); dirty = true; saveNow(); }
    renderTree();
  }
}

function addChapter(partId) {
  const t = prompt('Título del capítulo (provisional, se puede cambiar)', '');
  if (t === null) return;
  const id = store.addChapter(partId, t.trim() || 'Sin título');
  renderTree();
  openChapter(id);
}

$('#btn-add-part').addEventListener('click', () => {
  const t = prompt('Nombre de la parte', `Parte ${store.index.partes.length + 1}`);
  if (t && t.trim()) { store.addPart(t.trim()); renderTree(); }
});

// ---------- Capítulo abierto ----------
function showEmpty() {
  current = null;
  $('#editor').hidden = true;
  $('#empty').hidden = false;
  $('#ch-title').textContent = '';
  $('#ch-words').textContent = '';
  document.body.dataset.view = 'tree';
  setChapterButtons(false);
}

function setChapterButtons(on) {
  for (const b of $$('.needs-chapter')) b.disabled = !on;
}

// Candado del móvil: cerrado por defecto; se vuelve a cerrar al salir del capítulo.
function setLock(open) {
  if (!open && unlocked) saveNow();
  unlocked = open;
  document.body.classList.toggle('unlocked', open);
  const b = $('#btn-lock');
  b.textContent = open ? '🔓' : '🔒';
  b.title = open ? 'Bloquear escritura' : 'Activar escritura';
  b.setAttribute('aria-pressed', String(open));
  if (current) editor.setEditable(!isMobile() || open);
}

$('#btn-lock').addEventListener('click', () => {
  setLock(!unlocked);
  if (unlocked) { toast('Escritura activada en este capítulo.'); $('#editor').focus(); }
  else toast('Escritura bloqueada.');
});

async function openChapter(id, { keepScroll = false } = {}) {
  if (section !== 'novela') setSection('novela');
  if (id !== current) setLock(false);
  if (current && dirty) saveNow();
  const prevScroll = $('#main').scrollTop;
  if (current && current !== id) localStorage.setItem('nadir.scroll.' + current, String(prevScroll));
  current = id;
  localStorage.setItem('nadir.last', id);
  const c = store.index.capitulos[id];
  $('#empty').hidden = true;
  $('#editor').hidden = false;
  $('#ch-title').textContent = c.titulo;
  document.body.dataset.view = 'reader';
  setChapterButtons(true);
  editor.setEditable(false);
  renderTree();
  try {
    const md = await store.loadChapter(id);
    if (current !== id) return;
    editor.load(md);
  } catch (e) {
    toast('No se pudo abrir el capítulo: ' + e.message, 6000);
    return;
  }
  editor.setEditable(!isMobile() || unlocked);
  dirty = false;
  updateWords();
  $('#main').scrollTop = keepScroll ? prevScroll : Number(localStorage.getItem('nadir.scroll.' + id) || 0);
  if (!isMobile() && !keepScroll) {
    const ed = $('#editor');
    ed.focus({ preventScroll: true });
    const sel = window.getSelection();
    sel.selectAllChildren(ed);
    sel.collapseToEnd();
  }
  if (!$('#panel').hidden) renderPanel();
}

function updateWords() {
  if (!current) return;
  $('#ch-words').textContent = `${editor.words().toLocaleString('es-ES')} palabras`;
}

function onEdit() {
  dirty = true;
  updateWords();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 1200);
}

function saveNow() {
  clearTimeout(saveTimer);
  if (!current || !dirty) return;
  store.saveChapter(current, editor.markdown(), editor.words());
  dirty = false;
  const meta = document.querySelector(`.chapter[data-id="${current}"] .ch-meta`);
  if (meta) meta.textContent = metaLine(store.index.capitulos[current]);
}

window.addEventListener('pagehide', () => { saveNow(); store?.flush(); });

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveNow();
    store?.flush();
  }
});

for (const b of $$('#toolbar button')) {
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => editor.cmd(b.dataset.cmd));
}

$('#btn-back').addEventListener('click', () => {
  setLock(false);
  saveNow();
  document.body.dataset.view = 'tree';
});

mq.addEventListener('change', () => { if (current) editor.setEditable(!isMobile() || unlocked); });

// ---------- Subir versión ----------
$('#btn-version').addEventListener('click', async () => {
  if (!current) return;
  saveNow();
  const c = store.index.capitulos[current];
  if (!confirm(`¿Subir «${c.titulo}» a la versión ${(c.version || 0) + 1}?\nSe guarda una copia fechada y se pide a Claude la revisión básica para esta noche.`)) return;
  const body = editor.markdown();
  const n = await busy('Guardando la versión en Google Drive…', () => store.newVersion(current, body));
  renderTree();
  if (n) toast(`Versión ${n} guardada. Revisión básica en cola para esta noche.`);
});

// ---------- Apuntar ----------
let notePassage = '';
function openNote() {
  notePassage = (section === 'novela' && editor) ? (editor.selectedText() || window.getSelection().toString()) : '';
  const c = section === 'novela' && current ? store.index.capitulos[current] : null;
  const ctx = [];
  if (c) ctx.push(`Capítulo: ${c.titulo}`);
  if (section === 'personajes' && currentChar) ctx.push(`Personaje: ${currentChar.nombre}`);
  if (notePassage) ctx.push(`Pasaje: «${notePassage.slice(0, 120)}${notePassage.length > 120 ? '…' : ''}»`);
  $('#note-ctx').textContent = ctx.join(' · ') || 'Nota suelta';
  $('#note-text').value = '';
  $('#dlg-note').showModal();
  $('#note-text').focus();
}

$('#btn-note').addEventListener('click', openNote);
$('#fab-note').addEventListener('click', openNote);
$('#note-cancel').addEventListener('click', () => $('#dlg-note').close());
$('#note-save').addEventListener('click', async (e) => {
  e.preventDefault();
  const text = $('#note-text').value;
  if (!text.trim()) { $('#dlg-note').close(); return; }
  $('#dlg-note').close();
  const extra = { origen: isMobile() ? 'móvil' : 'escritorio', pasaje: notePassage };
  if (section === 'novela' && current) extra.capitulo = current;
  const body = section === 'personajes' && currentChar ? `[Personaje: ${currentChar.nombre}] ${text}` : text;
  const ok = await busy('Guardando la nota en Google Drive…', () => store.addNote(body, extra));
  inboxCache = null;
  if (ok) toast('Apuntado en la bandeja.');
  if (section === 'bandeja') renderInbox();
});

// ---------- Panel lateral ----------
function openPanel(tab) {
  $('#panel').hidden = false;
  if (tab) $('#panel').dataset.tab = tab;
  renderPanel();
}
$('#btn-panel').addEventListener('click', () => {
  if ($('#panel').hidden) openPanel(); else $('#panel').hidden = true;
});
$('#btn-props').addEventListener('click', () => openPanel('propuestas'));
$('#panel-close').addEventListener('click', () => { $('#panel').hidden = true; });
for (const t of $$('#panel .tab')) t.addEventListener('click', () => openPanel(t.dataset.tab));

function renderPanel() {
  const tab = $('#panel').dataset.tab || 'contexto';
  for (const t of $$('#panel .tab')) t.classList.toggle('on', t.dataset.tab === tab);
  for (const name of ['contexto', 'notas', 'propuestas', 'revision', 'estado']) $(`#tab-${name}`).hidden = tab !== name;
  ({ contexto: renderContext, notas: renderNotes, propuestas: renderProposals, revision: renderReview, estado: renderState })[tab]();
}

// Notas del capítulo
async function renderNotes() {
  const ta = $('#ch-notes');
  if (!current) { ta.value = ''; ta.disabled = true; ta.placeholder = 'Abre un capítulo para ver sus notas.'; return; }
  ta.disabled = false;
  ta.placeholder = 'Notas de trabajo de este capítulo: dudas, ideas, cosas que tienen que pasar…';
  const id = current;
  const text = await store.loadChapterNotes(id);
  if (current === id) ta.value = text;
}

$('#ch-notes').addEventListener('input', () => {
  const id = current;
  clearTimeout(notesTimer);
  notesTimer = setTimeout(() => store.saveChapterNotes(id, $('#ch-notes').value), 1500);
});

// Propuestas de corrección
function diffView(c) {
  const ctx = c.contexto && c.contexto.includes(c.antes) ? c.contexto : c.antes;
  const i = ctx.indexOf(c.antes);
  return el('p', { class: 'diff' },
    ctx.slice(0, i), el('del', {}, c.antes), c.despues ? el('ins', {}, c.despues) : null, ctx.slice(i + c.antes.length));
}

function renderProposals() {
  const box = $('#tab-propuestas');
  box.innerHTML = '';
  const props = (store.proposals || []).filter((p) => p.pendientes > 0)
    .sort((a, b) => (b.capitulo === current) - (a.capitulo === current));
  if (!props.length) {
    box.append(el('p', { class: 'small' }, 'No hay propuestas pendientes. Llegan tras la pasada nocturna de Claude, después de subir versión o de apuntar una corrección.'));
    return;
  }
  for (const p of props) {
    const head = el('div', { class: 'prop-head' },
      el('strong', {}, chTitle(p.capitulo)),
      el('span', { class: 'small' }, ` · ${p.origen === 'nota' ? 'de tus notas' : 'revisión v' + p.version} · ${p.fecha || ''}`),
      p.capitulo !== current ? el('button', { class: 'mini link', onclick: () => openChapter(p.capitulo) }, 'Abrir') : null,
    );
    const list = el('div', {});
    for (const c of p.cambios.filter((x) => x.estado === 'pendiente')) {
      list.append(el('div', { class: 'change' },
        el('div', { class: 'small' }, c.motivo || ''),
        diffView(c),
        el('div', { class: 'row' },
          el('button', { class: 'primary small-btn', onclick: () => resolve(p, c, 'aceptado') }, 'Aceptar'),
          el('button', { class: 'small-btn', onclick: () => resolve(p, c, 'rechazado') }, 'Rechazar'),
        ),
      ));
    }
    box.append(el('section', { class: 'prop' }, head, list));
  }
}

async function resolve(p, c, decision) {
  if (p.capitulo === current) saveNow();
  const estado = await busy(decision === 'aceptado' ? 'Aplicando el cambio y guardando en Google Drive…' : 'Guardando en Google Drive…', () => store.resolveChange(p, c, decision));
  if (!estado) return;
  if (estado === 'no-encontrado') toast('Ese texto ya no está en el capítulo; la propuesta se descarta.');
  else if (estado === 'aceptado') toast('Cambio aplicado.');
  if (estado === 'aceptado' && p.capitulo === current) await openChapter(current, { keepScroll: true });
  const n = store.proposals.reduce((a, x) => a + x.pendientes, 0);
  $('#btn-props').hidden = n === 0;
  $('#props-count').textContent = n ? `· ${n}` : '';
  renderTree();
  renderProposals();
}

// Revisión del capítulo
async function renderReview() {
  const box = $('#tab-revision');
  box.innerHTML = '';
  if (!current) { box.append(el('p', { class: 'small' }, 'Abre un capítulo para ver sus revisiones.')); return; }
  const names = await store.loadReviews(current);
  if (!names.length) {
    box.append(el('p', { class: 'small' }, 'Este capítulo aún no tiene revisiones. Al subir versión, Claude la revisa esa noche.'));
    return;
  }
  const sel = el('select', {}, names.map((n) => el('option', { value: n }, n.replace(/\.md$/, '').replace(`${current}_`, '').replace(/_/g, ' · '))));
  const out = el('div', { class: 'report' });
  const show = async () => { out.innerHTML = renderMd((await store.readImmutable(`claude/revisiones/${sel.value}`)) || ''); };
  sel.addEventListener('change', show);
  box.append(sel, out);
  show();
}

// Estado
async function renderState() {
  const box = $('#tab-estado');
  const folder = store.backend.folderUrl();
  const labels = { ok: 'Conectado, todo subido', saving: 'Guardando', pending: 'Cambios sin subir', offline: 'Sin conexión', auth: 'Sesión caducada', error: 'Error al guardar' };
  const ask = el('textarea', { id: 'ask-text', lang: 'es', placeholder: 'Pedir algo a Claude para esta noche (p. ej. «documéntate sobre las estaciones de amarre de cable submarino en la costa de Cádiz»)' });
  box.innerHTML = '';
  box.append(...[
    el('h3', {}, 'Drive'),
    el('p', {}, demo ? 'Modo demo: los datos viven solo en este navegador.' : labels[store.status] + (store.lastSaved ? ` · último guardado ${hhmm(store.lastSaved)}` : '')),
    el('p', { class: 'small' }, `Pendiente de subir: ${store.pending.size} archivo(s)`),
    folder ? el('p', {}, el('a', { href: folder, target: '_blank', rel: 'noopener' }, 'Abrir la carpeta en Drive')) : null,
    el('h3', {}, 'Tareas para Claude esta noche'),
    el('div', { id: 'queue' }, el('p', { class: 'small' }, 'Cargando…')),
    ask,
    el('div', { class: 'row end' }, el('button', { onclick: async () => {
      const t = ask.value.trim();
      if (!t) return;
      await busy('Enviando la petición a la cola…', () => store.addTask('peticion', { detalle: t }));
      ask.value = '';
      toast('Petición en cola para esta noche.');
      renderState();
    } }, 'Añadir a la cola')),
    el('h3', {}, 'Última pasada de Claude'),
    el('div', { id: 'lastrun' }, el('p', { class: 'small' }, 'Cargando…')),
    el('h3', {}, 'La novela'),
    el('div', { class: 'row' }, el('button', { onclick: openStats }, 'Cómo va y exportar manuscrito')),
    el('h3', {}, 'Aplicación'),
    el('p', { class: 'small' }, `Versión ${CONFIG.appVersion}`),
    el('div', { class: 'row' },
      el('button', { onclick: () => { saveNow(); store.flush(); } }, 'Forzar guardado'),
      demo ? null : el('button', { class: 'ghost', onclick: () => { if (confirm('¿Cerrar la sesión de Google en este navegador?')) { signOut(); location.reload(); } } }, 'Cerrar sesión'),
    ),
  ].filter(Boolean));
  try {
    const pend = await store.pendingTasks();
    const q = $('#queue');
    q.innerHTML = '';
    if (!pend.length) q.append(el('p', { class: 'small' }, 'Nada pendiente.'));
    else q.append(el('ul', { class: 'tasks' }, pend.map((t) => el('li', {},
      el('strong', {}, TAREAS[t.tipo] || t.tipo), ' · ',
      t.capitulo ? `«${chTitle(t.capitulo)}» v${t.version}` : (t.detalle || ''),
      el('span', { class: 'small' }, ` · ${t.fecha}`)))));
  } catch { $('#queue').textContent = 'No se pudo leer la cola.'; }
  const last = store.claude?.ultima;
  const lr = $('#lastrun');
  lr.innerHTML = '';
  if (!last) lr.append(el('p', { class: 'small' }, 'Todavía no ha pasado ninguna noche.'));
  else {
    lr.append(el('p', { class: 'small' }, last.fecha), el('div', { class: 'report', html: renderMd(last.resumen || '') }));
    const errs = (last.tareas || []).filter((t) => t.estado !== 'hecha');
    if (errs.length) lr.append(el('ul', { class: 'tasks' }, errs.map((t) => el('li', {}, `${t.estado}: ${t.nota || t.id}`))));
  }
}


// ---------- Contexto del capítulo ----------
function renderContext() {
  const box = $('#tab-contexto');
  box.innerHTML = '';
  if (!current) { box.append(el('p', { class: 'small' }, 'Abre un capítulo para ver su contexto.')); return; }
  const id = current;
  const c = store.index.capitulos[id];
  c.contexto = c.contexto || {};
  const ix = store.index;
  const save = () => { clearTimeout(ctxTimer); ctxTimer = setTimeout(() => store.setChapterMeta(id, { contexto: c.contexto }), 1200); };

  // Tramas
  const chips = el('div', { class: 'chips' });
  const drawChips = () => {
    chips.innerHTML = '';
    if (!ix.tramas.length) { chips.append(el('span', { class: 'small' }, 'Define las tramas en «Mapa».')); return; }
    for (const t of ix.tramas) {
      const on = (c.tramas || []).includes(t.id);
      const main = (c.tramas || [])[0] === t.id;
      chips.append(el('button', {
        class: 'chip toggle' + (on ? ' on' : ''), style: on ? `background:${t.color};border-color:${t.color}` : `border-color:${t.color}`,
        title: on ? (main ? 'Trama principal' : 'Pulsa para quitar') : 'Pulsa para añadir',
        onclick: () => {
          const cur = c.tramas || [];
          c.tramas = cur.includes(t.id) ? cur.filter((x) => x !== t.id) : [...cur, t.id];
          store.setChapterMeta(id, { tramas: c.tramas });
          drawChips(); renderTree();
        },
      }, (main ? '★ ' : '') + t.nombre));
    }
  };
  drawChips();

  const tiempo = el('select', { onchange: (e) => { store.setChapterMeta(id, { tiempo: e.target.value }); } },
    el('option', { value: '' }, ix.tiempos.length ? '—' : 'Define los tiempos en «Mapa»'),
    ix.tiempos.map((t) => el('option', { value: t.id, selected: c.tiempo === t.id }, t.nombre)));
  const estado = el('select', { onchange: async (e) => {
    const v = e.target.value;
    if (v === 'cerrado' && c.estado !== 'cerrado') {
      if (!confirm('Cerrar el capítulo guarda una versión y pide a Claude la revisión profunda de estilo para esta noche. ¿Seguir?')) { e.target.value = c.estado || 'borrador'; return; }
      if (id === current) saveNow();
      const n = await busy('Cerrando el capítulo y guardando en Google Drive…', async () => {
        const body = id === current ? editor.markdown() : await store.loadChapter(id);
        store.setChapterMeta(id, { estado: v });
        return store.newVersion(id, body, { tarea: 'revision-profunda' });
      });
      if (n) toast(`Capítulo cerrado (versión ${n}). Revisión profunda en cola para esta noche.`);
    } else store.setChapterMeta(id, { estado: v });
    renderTree();
  } },
    ESTADOS.map(([v, l]) => el('option', { value: v, selected: (c.estado || 'borrador') === v }, l)));

  box.append(
    el('h3', {}, 'Tramas'), chips,
    el('p', { class: 'small' }, 'La primera que marques (★) es la principal.'),
    el('div', { class: 'two' }, el('label', {}, el('h3', {}, 'Tiempo'), tiempo), el('label', {}, el('h3', {}, 'Estado'), estado)),
  );

  const prop = store.claude?.contextos.get(id);
  for (const [k, label] of CTX_FIELDS) {
    const ta = el('textarea', { class: 'ctx', lang: 'es', spellcheck: 'true', rows: 3 });
    ta.value = c.contexto[k] || '';
    ta.addEventListener('input', () => { c.contexto[k] = ta.value; save(); });
    box.append(el('h3', {}, label), ta);
    if (prop?.[k] && prop[k].trim() !== (c.contexto[k] || '').trim()) {
      box.append(el('div', { class: 'suggest' },
        el('span', { class: 'small' }, 'Claude propone: '), prop[k],
        el('button', { class: 'mini link', onclick: (e) => { ta.value = prop[k]; c.contexto[k] = prop[k]; save(); e.target.closest('.suggest').remove(); } }, 'Usar')));
    }
  }
  box.append(el('div', { class: 'row end' }, el('button', { class: 'small-btn', onclick: async () => {
    await busy('Enviando la petición a la cola…', () => store.addTask('contexto', { capitulo: id, version: c.version || 0, titulo: c.titulo }));
    toast('Claude propondrá el contexto esta noche. Tú decides qué usar.');
  } }, 'Pedir a Claude que lo proponga'), el('button', { class: 'small-btn', onclick: () => askDocSuggestions([id]) }, 'Sugerir documentación')));
}

// ---------- Mapa ----------
for (const b of $$('#map-group button')) {
  b.addEventListener('click', () => {
    mapGroup = b.dataset.group;
    localStorage.setItem('nadir.mapGroup', mapGroup);
    renderMapSection();
  });
}

for (const b of $$('.add-lane')) {
  b.addEventListener('click', () => {
    const kind = b.dataset.kind;
    const n = prompt(kind === 'tramas' ? 'Nombre de la trama' : 'Nombre del tiempo (p. ej. «La universidad», «La cena de Navidad»)');
    if (n && n.trim()) { const id = store.addLane(kind, n.trim()); mapCard = { type: 'lane', kind, id }; renderMapSection(); }
  });
}

function renderLaneList(kind) {
  const ul = $(`#list-${kind}`);
  ul.innerHTML = '';
  const arr = store.lanes(kind);
  if (!arr.length) ul.append(el('li', { class: 'small pad' }, kind === 'tramas' ? 'Sin tramas todavía.' : 'Sin tiempos todavía.'));
  arr.forEach((l, i) => {
    ul.append(el('li', { class: 'lane-row' },
      el('button', { class: 'swatch', style: `background:${l.color}`, title: 'Cambiar color', onclick: () => {
        const j = (PALETTE.indexOf(l.color) + 1) % PALETTE.length;
        store.updateLane(kind, l.id, { color: PALETTE[j] }); renderMapSection();
      } }),
      el('button', { class: 'lane-name', onclick: () => { mapCard = { type: 'lane', kind, id: l.id }; renderMapSection(); } }, l.nombre),
      el('span', { class: 'row-tools' },
        el('button', { class: 'mini', title: 'Subir', disabled: i === 0, onclick: () => { store.moveLane(kind, l.id, -1); renderMapSection(); } }, '↑'),
        el('button', { class: 'mini', title: 'Bajar', disabled: i === arr.length - 1, onclick: () => { store.moveLane(kind, l.id, 1); renderMapSection(); } }, '↓'),
        el('button', { class: 'mini', title: 'Renombrar', onclick: () => {
          const n = prompt('Nuevo nombre', l.nombre);
          if (n && n.trim()) { store.updateLane(kind, l.id, { nombre: n.trim() }); renderMapSection(); }
        } }, '✎'),
        el('button', { class: 'mini', title: 'Fusionar con otra', disabled: arr.length < 2, onclick: () => mergeLanePrompt(kind, l) }, '⇢'),
        el('button', { class: 'mini', title: 'Eliminar', onclick: () => {
          if (confirm(`¿Eliminar «${l.nombre}»? Los capítulos no se borran: solo dejan de estar asignados.`)) {
            store.removeLane(kind, l.id); if (mapCard?.id === l.id) mapCard = null; renderMapSection(); renderTree();
          }
        } }, '×'),
      ),
    ));
  });
}

function mergeLanePrompt(kind, l) {
  const others = store.lanes(kind).filter((x) => x.id !== l.id);
  const n = prompt(`Fusionar «${l.nombre}» dentro de…\n${others.map((x, i) => `${i + 1}. ${x.nombre}`).join('\n')}\n\nEscribe el número.`);
  const target = others[Number(n) - 1];
  if (!target) return;
  if (!confirm(`Los capítulos de «${l.nombre}» pasarán a «${target.nombre}» y «${l.nombre}» desaparecerá. ¿Seguir?`)) return;
  store.mergeLane(kind, l.id, target.id);
  mapCard = { type: 'lane', kind, id: target.id };
  renderMapSection();
  renderTree();
}

function renderMapSection() {
  for (const b of $$('#map-group button')) b.classList.toggle('on', b.dataset.group === mapGroup);
  renderLaneList('tiempos');
  renderLaneList('tramas');
  const other = mapGroup === 'tiempos' ? store.index.tramas : store.index.tiempos;
  const hint = $('#map-hint');
  hint.innerHTML = '';
  hint.append(
    mapGroup === 'tiempos' ? 'Cada carril es un tiempo; el color de cada capítulo, su trama principal. ' : 'Cada carril es una trama; el color, su tiempo. Los puntos pequeños son tramas secundarias. ',
    'La línea gris sigue el orden de lectura; un punto blanco, capítulo cerrado. ',
    ...other.map((t) => el('span', { class: 'legend' }, el('span', { class: 'dot', style: `background:${t.color}` }), t.nombre)),
  );
  renderMap($('#map-wrap'), store, {
    group: mapGroup,
    current,
    onStation: (id) => { mapCard = { type: 'station', id }; renderMapCard(); },
    onLane: (l) => { mapCard = { type: 'lane', kind: mapGroup, id: l.id }; renderMapCard(); },
  });
  renderMapCard();
  renderStructure();
}

function renderMapCard() {
  const box = $('#map-card');
  box.innerHTML = '';
  if (!mapCard) { box.append(el('p', { class: 'small' }, 'Pulsa un capítulo o un carril para ver el detalle.')); return; }
  const ix = store.index;
  if (mapCard.type === 'station') {
    const id = mapCard.id;
    const c = ix.capitulos[id];
    if (!c) { mapCard = null; return renderMapCard(); }
    const n = store.order().indexOf(id) + 1;
    const ti = ix.tiempos.find((t) => t.id === c.tiempo);
    const prop = store.claude?.contextos.get(id);
    const ctx = c.contexto || {};
    box.append(el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('h2', {}, `${n}. ${c.titulo}`),
        el('span', { class: 'small' }, `${store.partOf(id)?.titulo || ''} · ${metaLine(c)} · ${(ESTADOS.find(([v]) => v === (c.estado || 'borrador')) || [])[1]}`)),
      el('div', { class: 'chips' },
        (c.tramas || []).map((t, i) => { const tr = ix.tramas.find((x) => x.id === t); return tr ? el('span', { class: 'chip', style: `background:${tr.color};color:#fff` }, (i === 0 ? '★ ' : '') + tr.nombre) : null; }),
        ti ? el('span', { class: 'chip', style: `border:1px solid ${ti.color}` }, '⏱ ' + ti.nombre) : el('span', { class: 'chip pend' }, 'Sin tiempo')),
      CTX_FIELDS.map(([k, label]) => {
        const v = ctx[k] || '';
        const pv = !v && prop?.[k] ? prop[k] : '';
        if (!v && !pv) return null;
        return el('div', { class: 'ctx-line' }, el('strong', {}, label + ': '), v || el('em', { class: 'small' }, `${pv} (propuesta de Claude)`));
      }),
      !Object.values(ctx).some(Boolean) && !prop ? el('p', { class: 'small' }, 'Sin contexto todavía. Rellénalo en la pestaña «Contexto» del capítulo.') : null,
      el('div', { class: 'row' },
        el('button', { class: 'primary small-btn', onclick: () => openChapter(id) }, 'Abrir capítulo'),
        el('button', { class: 'small-btn', onclick: async () => { await openChapter(id); openPanel('contexto'); } }, 'Editar contexto')),
    ));
  } else {
    const kind = mapCard.kind || mapGroup;
    const l = mapCard.id === '' ? null : store.lanes(kind).find((x) => x.id === mapCard.id);
    if (mapCard.id !== '' && !l) { mapCard = null; return renderMapCard(); }
    const order = store.order();
    const { member } = laneInfo(store, kind);
    const chs = order.filter((id) => member(id, mapCard.id));
    const words = chs.reduce((a, id) => a + (ix.capitulos[id].palabras || 0), 0);
    const last = chs.length ? order.length - 1 - order.indexOf(chs[chs.length - 1]) : null;
    const ta = l ? el('textarea', { class: 'ctx', lang: 'es', rows: 4, placeholder: kind === 'tramas' ? 'De qué va esta trama, adónde tiene que llegar…' : 'Cuándo es este tiempo, qué lo define…' }) : null;
    if (ta) {
      ta.value = l.resumen || '';
      ta.addEventListener('input', () => { clearTimeout(laneTimer); laneTimer = setTimeout(() => store.updateLane(kind, l.id, { resumen: ta.value }), 1200); });
    }
    box.append(el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('h2', {}, el('span', { class: 'dot big', style: `background:${l ? l.color : '#b9b1a4'}` }), l ? l.nombre : 'Sin asignar'),
        el('span', { class: 'small' }, `${kind === 'tramas' ? 'Trama' : 'Tiempo'} · ${chs.length} capítulo(s) · ${words.toLocaleString('es-ES')} palabras` +
          (last === null ? '' : last === 0 ? ' · aparece en el último capítulo' : ` · última aparición hace ${last} capítulo(s)`))),
      ta ? el('h3', {}, 'Resumen') : null, ta,
      el('h3', {}, 'Capítulos'),
      chs.length ? el('ol', { class: 'lane-chs' }, chs.map((id) => el('li', { value: order.indexOf(id) + 1 },
        el('button', { class: 'mini link', onclick: () => { mapCard = { type: 'station', id }; renderMapCard(); } }, ix.capitulos[id].titulo)))) : el('p', { class: 'small' }, 'Ninguno todavía.'),
    ));
  }
}

// ---------- Notas de estructura ----------
async function renderStructure() {
  const notes = await store.loadStructureNotes();
  $('#struct-notes').innerHTML = notes.trim() ? renderMd(notes) : '<p class="small">Sin notas todavía.</p>';
  const names = await store.loadStructureSuggestions();
  const box = $('#struct-sugg');
  box.innerHTML = '';
  if (!names.length) { box.append(el('p', { class: 'small' }, 'Cuando guardes una nota pidiendo ayuda, esa noche Claude te dirá a qué capítulos afecta y qué habría que tocar. Sin escribir nada por ti.')); return; }
  names.forEach((n, i) => {
    const body = el('div', { class: 'report' });
    const d = el('details', { open: i === 0 }, el('summary', {}, n.replace(/\.md$/, '').replace(/_/g, ' ')), body);
    const load = async () => { if (!body.dataset.loaded) { body.innerHTML = renderMd((await store.readImmutable(`claude/estructura/${n}`)) || ''); body.dataset.loaded = '1'; } };
    d.addEventListener('toggle', () => { if (d.open) load(); });
    if (i === 0) load();
    box.append(d);
  });
}

$('#struct-save').addEventListener('click', async () => {
  const t = $('#struct-text').value.trim();
  if (!t) return;
  const ask = $('#struct-ask').checked;
  await busy('Guardando la nota de estructura en Google Drive…', () => store.addStructureNote(t, ask));
  $('#struct-text').value = '';
  toast(ask ? 'Nota guardada. Claude propondrá cómo aplicarla esta noche.' : 'Nota guardada.');
  renderStructure();
});


// ---------- Documentación ----------
const DOC_FILTROS = [['todo', 'Todo'], ['real', 'Hechos reales'], ['universo', 'Invención del universo'], ['uso', 'Lo uso'], ['pendiente', 'Por leer'], ['descartado', 'Descartados']];

async function askDocSuggestions(ids) {
  if (!ids.length) { toast('Marca al menos un capítulo.'); return; }
  const titulos = ids.map((id) => chTitle(id));
  await busy('Enviando la petición a la cola…', () => store.addTask('sugerir-docs', { capitulos: ids, detalle: titulos.join(' · ') }));
  toast('Esta noche Claude leerá ' + (ids.length === 1 ? `«${titulos[0]}»` : `${ids.length} capítulos`) + ' y te propondrá documentación.');
}

function renderSuggChapters() {
  const box = $('#sugg-chapters');
  const prev = new Set([...box.querySelectorAll('input:checked')].map((i) => i.value));
  box.innerHTML = '';
  const order = store.order();
  if (!order.length) { box.append(el('p', { class: 'small' }, 'Aún no hay capítulos.')); return; }
  order.forEach((id, i) => box.append(el('label', {}, el('input', { type: 'checkbox', value: id, checked: prev.has(id) }), ` ${i + 1}. ${chTitle(id)}`)));
}

$('#sugg-ask-btn').addEventListener('click', () => {
  const ids = [...$$('#sugg-chapters input:checked')].map((i) => i.value);
  askDocSuggestions(ids).then(() => { for (const i of $$('#sugg-chapters input')) i.checked = false; });
});

function renderDocSuggestions() {
  const box = $('#docs-sugg');
  box.innerHTML = '';
  const pend = (docSuggCache || []).filter((x) => x.estado === 'pendiente');
  if (!pend.length) return;
  const order = store.order();
  box.append(el('h3', {}, `Claude sugiere documentar (${pend.length})`));
  for (const sg of pend) {
    const caps = sg.capitulos.map((id) => `${order.indexOf(id) + 1}. ${chTitle(id)}`).join(' · ');
    box.append(el('div', { class: 'sugg-card' },
      el('div', { class: 'chips' }, el('span', { class: `chip ${sg.tipo === 'universo' ? 'universo' : sg.tipo === 'real' ? 'real' : 'otro'}` }, DOC_TIPOS[sg.tipo] || 'A decidir'), caps ? el('span', { class: 'small' }, caps) : null),
      el('h4', {}, sg.titulo),
      sg.porque ? el('p', { class: 'small-prose' }, sg.porque) : null,
      el('div', { class: 'row' },
        el('button', { class: 'primary small-btn', onclick: async () => {
          await busy('Encargando el artículo para esta noche…', () => store.resolveDocSuggestion(sg, 'aceptada'));
          toast('Encargado: el artículo llegará tras la pasada de esta noche.'); refreshClaude();
        } }, 'Quiero leerlo'),
        el('button', { class: 'small-btn', onclick: async () => {
          await busy('Guardando en Google Drive…', () => store.resolveDocSuggestion(sg, 'rechazada')); refreshClaude();
        } }, 'No, gracias')),
    ));
  }
}

async function renderDocs() {
  renderSuggChapters();
  renderDocSuggestions();
  const list = $('#docs-list');
  if (!docsCache) { list.innerHTML = '<p class="small">Cargando…</p>'; docsCache = await store.listDocs(); }
  const docs = docsCache;
  const count = (k) => docs.filter((d) => matchDoc(d, k)).length;
  const ul = $('#docs-filters');
  ul.innerHTML = '';
  for (const [k, label] of DOC_FILTROS) {
    ul.append(el('li', {}, el('button', { class: 'list-btn' + (docsFilter === k ? ' active' : ''), onclick: () => { docsFilter = k; openDoc = null; document.body.dataset.view = 'reader'; renderDocs(); } },
      el('span', {}, label), el('span', { class: 'small' }, String(count(k))))));
  }
  const q = $('#docs-search').value.trim().toLowerCase();
  const shown = docs.filter((d) => matchDoc(d, docsFilter) && (!q || (d.titulo + ' ' + d.cuerpo).toLowerCase().includes(q)));
  $('#docs-title').textContent = `${DOC_FILTROS.find(([k]) => k === docsFilter)[1]} (${shown.length})`;
  list.innerHTML = '';
  if (!shown.length) {
    list.append(el('p', { class: 'small' }, docs.length ? 'Nada por aquí.' : 'Aún no hay documentación. Pídela a la izquierda y llegará tras la pasada de la noche.'));
    return;
  }
  for (const d of shown) {
    const isOpen = openDoc === d.archivo;
    const preview = d.cuerpo.split(/^##\s*Fuentes/mi)[0].replace(/^#+.*$/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 220);
    list.append(el('article', { class: 'doc-card' + (isOpen ? ' open' : '') + (d.estado === 'descartado' ? ' discarded' : '') },
      el('div', { class: 'chips' },
        el('span', { class: `chip ${d.tipo}` }, DOC_TIPOS[d.tipo]),
        d.estado !== 'pendiente' ? el('span', { class: `chip st-${d.estado}` }, DOC_ESTADOS[d.estado]) : null,
        d.fecha ? el('span', { class: 'small' }, d.fecha) : null),
      el('h2', { class: 'doc-title', onclick: () => { openDoc = isOpen ? null : d.archivo; renderDocs(); } }, d.titulo),
      isOpen ? el('div', { class: 'report', html: renderMd(d.cuerpo) }) : el('p', { class: 'doc-preview', onclick: () => { openDoc = d.archivo; renderDocs(); } }, preview + (d.cuerpo.length > 220 ? '…' : '')),
      isOpen ? el('div', { class: 'row' },
        ['uso', 'pendiente', 'descartado'].map((st) => el('button', {
          class: 'small-btn' + (d.estado === st ? ' primary' : ''),
          onclick: async () => { await busy('Guardando en Google Drive…', () => store.setDocState(d.archivo, st)); d.estado = st; renderDocs(); },
        }, DOC_ESTADOS[st]))) : null,
    ));
  }
}

function matchDoc(d, k) {
  if (k === 'todo') return d.estado !== 'descartado';
  if (k === 'real' || k === 'universo') return d.tipo === k && d.estado !== 'descartado';
  return d.estado === k;
}

$('#docs-search').addEventListener('input', () => { if (section === 'docs') renderDocs(); });
$('#doc-ask-btn').addEventListener('click', async () => {
  const t = $('#doc-ask').value.trim();
  if (!t) return;
  await busy('Enviando la petición a la cola…', () => store.addTask('documentacion', { detalle: t, modo: $('#doc-mode').value }));
  $('#doc-ask').value = '';
  toast('Pedido. Llegará tras la pasada de esta noche.');
});

// ---------- Búsqueda en la novela ----------
let searchSeq = 0;
$('#novel-search').addEventListener('input', () => {
  clearTimeout(searchSeq);
  searchSeq = setTimeout(runNovelSearch, 350);
});

async function runNovelSearch() {
  const q = $('#novel-search').value.trim();
  const box = $('#search-results');
  if (q.length < 3) { box.hidden = true; $('#tree').hidden = false; return; }
  saveNow();
  box.hidden = false;
  $('#tree').hidden = true;
  box.innerHTML = '<p class="small pad">Buscando…</p>';
  const res = await store.searchChapters(q);
  if ($('#novel-search').value.trim() !== q) return;
  box.innerHTML = '';
  const total = res.reduce((a, r) => a + r.hits.length, 0);
  box.append(el('p', { class: 'small pad' }, total ? `${total} resultado(s) en ${res.length} capítulo(s)` : 'Sin resultados.'));
  const order = store.order();
  for (const r of res) {
    box.append(el('div', { class: 'hit' },
      el('button', { class: 'mini link hit-title', onclick: () => openChapter(r.id) }, `${order.indexOf(r.id) + 1}. ${chTitle(r.id)}`),
      r.hits.map((h) => el('p', { class: 'hit-snip', onclick: () => openChapter(r.id), html: highlight(h, q) }))));
  }
}

function highlight(text, q) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const n = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const i = n(text).indexOf(n(q));
  if (i < 0) return '…' + esc(text) + '…';
  return '…' + esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length)) + '…';
}

// ---------- Personajes ----------
async function renderCharList() {
  const ul = $('#char-list');
  const chars = await store.listCharacters();
  ul.innerHTML = '';
  if (!chars.length) ul.append(el('li', { class: 'small pad' }, 'Aún no hay personajes.'));
  for (const c of chars) {
    const warn = store.claude?.personajes.get(c.slug)?.avisos?.length;
    ul.append(el('li', {}, el('button', { class: 'list-btn' + (currentChar?.slug === c.slug ? ' active' : ''), onclick: () => openCharacter(c) },
      el('span', {}, c.nombre), warn ? el('span', { class: 'badge', title: 'Avisos de coherencia' }, `${warn} aviso(s)`) : null)));
  }
}

$('#btn-add-char').addEventListener('click', async () => {
  const nombre = prompt('Nombre del personaje');
  if (!nombre || !nombre.trim()) return;
  let slug = slugify(nombre.trim());
  const existing = new Set((await store.listCharacters()).map((c) => c.slug));
  let i = 2;
  const base = slug;
  while (existing.has(slug)) slug = `${base}-${i++}`;
  await busy('Creando el personaje en Google Drive…', async () => store.saveCharacter(slug, nombre.trim(), ''));
  const c = { slug, nombre: nombre.trim(), propio: true };
  openCharacter(c);
});

async function openCharacter(c) {
  currentChar = c;
  $('#pane-personaje').hidden = false;
  document.body.dataset.view = 'reader';
  $('#ch-title').textContent = c.nombre;
  $('#char-name').textContent = c.nombre;
  $('#char-text').value = '';
  renderCharList();
  const text = await store.loadCharacter(c.slug);
  if (currentChar !== c) return;
  $('#char-text').value = text;
  const p = store.claude?.personajes.get(c.slug);
  $('#char-portrait').innerHTML = p ? renderMd(p.retrato || '') + `<p class="small">Actualizado: ${p.fecha}</p>` : '<p class="small">Claude escribirá aquí un retrato a partir de lo que digas y de lo que aparezca en los capítulos.</p>';
  $('#char-warn').innerHTML = '';
  if (p?.avisos?.length) $('#char-warn').append(el('div', { class: 'warn' }, el('strong', {}, 'Avisos de coherencia'), el('ul', {}, p.avisos.map((a) => el('li', {}, a)))));
  const notes = (inboxCache || await store.loadInbox()).filter((n) =>
    n.clase?.personaje === c.slug || n.texto.includes(`[Personaje: ${c.nombre}]`));
  $('#char-notes').innerHTML = '';
  $('#char-notes').append(notes.length ? el('ul', { class: 'tasks' }, notes.map((n) => el('li', {}, n.texto.replace(`[Personaje: ${c.nombre}] `, ''), el('span', { class: 'small' }, ` · ${n.meta.fecha || ''}`)))) : el('p', { class: 'small' }, 'Ninguna todavía.'));
}

$('#char-text').addEventListener('input', () => {
  const c = currentChar;
  if (!c) return;
  clearTimeout(charTimer);
  charTimer = setTimeout(() => store.saveCharacter(c.slug, c.nombre, $('#char-text').value), 1500);
});

// ---------- Bandeja ----------
const FILTROS = [['todas', 'Todas'], ['sin', 'Sin clasificar'], ...Object.entries(TIPOS)];

function renderFilters(items) {
  const counts = { todas: items.length, sin: items.filter((n) => !n.clase).length };
  for (const n of items) if (n.clase) counts[n.clase.tipo] = (counts[n.clase.tipo] || 0) + 1;
  const ul = $('#inbox-filters');
  ul.innerHTML = '';
  for (const [k, label] of FILTROS) {
    if (k !== 'todas' && k !== 'sin' && !counts[k]) continue;
    ul.append(el('li', {}, el('button', { class: 'list-btn' + (inboxFilter === k ? ' active' : ''), onclick: () => {
      inboxFilter = k; document.body.dataset.view = 'reader'; renderInbox();
    } }, el('span', {}, label), el('span', { class: 'small' }, String(counts[k] || 0)))));
  }
  $('#inbox-count').textContent = counts.sin ? `· ${counts.sin}` : '';
}

async function renderInbox() {
  const list = $('#inbox-list');
  if (!inboxCache) {
    list.innerHTML = '<p class="small">Cargando…</p>';
    inboxCache = await store.loadInbox();
  }
  const items = inboxCache;
  renderFilters(items);
  const q = $('#inbox-search').value.trim().toLowerCase();
  const shown = items.filter((n) => {
    if (inboxFilter === 'sin' && n.clase) return false;
    if (inboxFilter !== 'todas' && inboxFilter !== 'sin' && n.clase?.tipo !== inboxFilter) return false;
    if (!q) return true;
    const hay = [n.texto, n.clase?.titulo, ...(n.clase?.etiquetas || []), ...(n.clase?.enganches || [])].join(' ').toLowerCase();
    return hay.includes(q);
  });
  $('#inbox-title').textContent = FILTROS.find(([k]) => k === inboxFilter)[1] + ` (${shown.length})`;
  list.innerHTML = '';
  if (!shown.length) { list.append(el('p', { class: 'small' }, 'Nada por aquí.')); return; }
  for (const n of shown) {
    const pas = n.texto.match(/\n?> Pasaje seleccionado: (.*)$/);
    const texto = pas ? n.texto.slice(0, pas.index).trim() : n.texto;
    list.append(el('article', { class: 'note-card' },
      el('div', { class: 'note-meta small' },
        `${n.meta.fecha || n.archivo} · ${n.meta.origen || ''}`,
        n.meta.capitulo && store.index.capitulos[n.meta.capitulo] ? ` · «${chTitle(n.meta.capitulo)}»` : ''),
      n.clase?.titulo ? el('h4', {}, n.clase.titulo) : null,
      el('p', { class: 'note-text' }, texto),
      pas ? el('blockquote', {}, pas[1]) : null,
      el('div', { class: 'chips' },
        n.clase ? el('span', { class: 'chip type' }, TIPOS[n.clase.tipo] || n.clase.tipo) : el('span', { class: 'chip pend' }, 'Sin clasificar'),
        (n.clase?.etiquetas || []).map((t) => el('span', { class: 'chip' }, t)),
        (n.clase?.enganches || []).map((t) => el('span', { class: 'chip hook' }, '↳ ' + t)),
      ),
    ));
  }
}

$('#inbox-search').addEventListener('input', () => { if (section === 'bandeja') renderInbox(); });

// ---------- Cómo va ----------
$('#btn-stats').addEventListener('click', openStats);
$('#stats-close').addEventListener('click', () => $('#dlg-stats').close());

function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }
function isoDay(d) { return d.toISOString().slice(0, 10); }

async function openStats() {
  saveNow();
  const box = $('#stats-body');
  box.innerHTML = '<p class="small">Calculando…</p>';
  $('#dlg-stats').showModal();
  const ix = store.index;
  const caps = store.order().map((id) => ix.capitulos[id]);
  const total = store.totalWords();
  const objetivo = ix.objetivo || 100000;
  const inicio = (ix.iniciada || '').slice(0, 10);
  const hoy = isoDay(new Date());
  const dias = inicio ? daysBetween(inicio, hoy) + 1 : 0;
  const cerrados = caps.filter((c) => c.estado === 'cerrado').length;
  const enRev = caps.filter((c) => c.estado === 'revision').length;
  const versiones = caps.reduce((a, c) => a + (c.version || 0), 0);

  // Ritmo de los últimos 14 días a partir del registro diario de palabras.
  const prog = ix.progreso || {};
  const fechas = Object.keys(prog).sort();
  const totalEn = (d) => { let v = 0; for (const f of fechas) { if (f <= d) v = prog[f]; else break; } return v; };
  const ultimos = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const k = isoDay(d);
    const prev = new Date(d); prev.setDate(prev.getDate() - 1);
    ultimos.push({ k, delta: Math.max(0, totalEn(k) - totalEn(isoDay(prev))) });
  }
  const semana = ultimos.slice(-7).reduce((a, x) => a + x.delta, 0);

  let personajes = 0; let notas = 0; let sinClas = 0; let docs = 0; let docsUso = 0;
  try { personajes = (await store.listCharacters()).length; } catch { /* nada */ }
  try { const inbox = await store.loadInbox(); notas = inbox.length; sinClas = inbox.filter((n) => !n.clase).length; } catch { /* nada */ }
  try { const d = await store.listDocs(); docs = d.length; docsUso = d.filter((x) => x.estado === 'uso').length; } catch { /* nada */ }

  const fmt = (n) => n.toLocaleString('es-ES');
  const pct = Math.min(100, Math.round((total / objetivo) * 100));
  const tile = (num, label, sub) => el('div', { class: 'tile' }, el('div', { class: 'tile-num' }, num), el('div', { class: 'tile-label' }, label), sub ? el('div', { class: 'small' }, sub) : null);

  const max = Math.max(1, ...ultimos.map((x) => x.delta));
  const bars = el('div', { class: 'bars', title: 'Palabras nuevas por día, últimos 14 días' },
    ultimos.map((x) => el('div', { class: 'bar-col', title: `${x.k}: +${fmt(x.delta)}` },
      el('div', { class: 'bar', style: `height:${Math.round((x.delta / max) * 100)}%` }),
      el('div', { class: 'bar-day' }, x.k.slice(8)))));

  const porLane = (kind) => {
    const lanes = store.lanes(kind);
    const rows = lanes.map((l) => {
      const w = caps.filter((c) => (kind === 'tramas' ? (c.tramas || [])[0] === l.id : c.tiempo === l.id)).reduce((a, c) => a + (c.palabras || 0), 0);
      return { l, w };
    });
    const sinAsignar = total - rows.reduce((a, r) => a + r.w, 0);
    const m = Math.max(1, ...rows.map((r) => r.w), sinAsignar);
    return el('div', { class: 'lane-bars' },
      rows.map(({ l, w }) => el('div', { class: 'lane-bar' },
        el('span', { class: 'lb-name' }, el('span', { class: 'dot', style: `background:${l.color}` }), l.nombre),
        el('span', { class: 'lb-track' }, el('span', { class: 'lb-fill', style: `width:${(w / m) * 100}%;background:${l.color}` })),
        el('span', { class: 'lb-num' }, fmt(w)))),
      sinAsignar > 0 ? el('div', { class: 'lane-bar' },
        el('span', { class: 'lb-name small' }, 'Sin asignar'),
        el('span', { class: 'lb-track' }, el('span', { class: 'lb-fill', style: `width:${(sinAsignar / m) * 100}%;background:#b9b1a4` })),
        el('span', { class: 'lb-num' }, fmt(sinAsignar))) : null,
      !lanes.length ? el('p', { class: 'small' }, `Sin ${kind} definidas todavía.`) : null);
  };

  const exportBtn = el('button', { class: 'primary', onclick: async () => {
    const link = await busy('Montando el manuscrito y guardándolo en Google Drive…', () => store.exportManuscript());
    if (link) { toast('Manuscrito exportado a Google Docs.'); window.open(link, '_blank', 'noopener'); }
    else if (demo) toast('Modo demo: se ha descargado como archivo HTML.');
  } }, 'Exportar manuscrito a Google Docs');

  box.innerHTML = '';
  box.append(
    el('div', { class: 'progress' },
      el('div', { class: 'progress-top' },
        el('strong', {}, `${fmt(total)} palabras`),
        el('button', { class: 'mini link', title: 'Cambiar objetivo', onclick: () => {
          const v = prompt('Objetivo de palabras', String(objetivo));
          const n = Number(String(v || '').replace(/\D/g, ''));
          if (n > 0) { ix.objetivo = n; store.saveIndex(); openStats(); }
        } }, `de ${fmt(objetivo)} · ${pct}%`)),
      el('div', { class: 'progress-track' }, el('div', { class: 'progress-fill', style: `width:${pct}%` }))),
    el('div', { class: 'tiles' },
      tile(String(caps.length), 'capítulos', `${cerrados} cerrados · ${enRev} en revisión · ${ix.partes.length} parte(s)`),
      tile(dias ? String(dias) : '—', 'días desde el inicio', inicio ? `desde el ${inicio.split('-').reverse().join('/')}` : ''),
      tile(`+${fmt(semana)}`, 'palabras esta semana', caps.length ? `media de ${fmt(Math.round(total / Math.max(1, caps.length)))} por capítulo` : ''),
      tile(String(versiones), 'versiones subidas', ''),
      tile(String(personajes), 'personajes', ''),
      tile(String(notas), 'notas', sinClas ? `${sinClas} sin clasificar` : 'todas clasificadas'),
      tile(String(docs), 'documentos', `${docsUso} en uso`),
      tile(store.claude?.ultima ? store.claude.ultima.fecha.slice(5).split(' ')[0].split('-').reverse().join('/') : '—', 'última pasada de Claude', store.claude?.ultima?.fecha.slice(11) || '')),
    el('h3', {}, 'Ritmo · palabras nuevas por día (14 días)'), bars,
    el('h3', {}, 'Palabras por trama principal'), porLane('tramas'),
    el('h3', {}, 'Palabras por tiempo'), porLane('tiempos'),
    el('div', { class: 'row between export-row' },
      el('span', { class: 'small' }, 'Crea un Google Doc con todos los capítulos en orden, en la carpeta «exportaciones». Desde ahí puedes descargarlo en Word o PDF.'),
      exportBtn),
  );
}

// ---------- Tipografía ----------
const FONTS = {
  literata: '"Literata", Georgia, serif',
  garamond: '"EB Garamond", Garamond, serif',
  source: '"Source Serif 4", Georgia, serif',
  sistema: 'Georgia, "Times New Roman", serif',
};
function typo() {
  try { return { font: 'literata', size: 19, width: 'normal', ...JSON.parse(localStorage.getItem('nadir.typo') || '{}') }; }
  catch { return { font: 'literata', size: 19, width: 'normal' }; }
}
function applyTypography() {
  const t = typo();
  const root = document.documentElement.style;
  root.setProperty('--prose-font', FONTS[t.font] || FONTS.literata);
  root.setProperty('--prose-size', t.size + 'px');
  root.setProperty('--prose-width', { estrecho: '32em', normal: '36em', ancho: '42em' }[t.width] || '36em');
  $('#typo-font').value = t.font;
  $('#typo-size').textContent = t.size + ' px';
  $('#typo-width').value = t.width;
}
function setTypo(patch) {
  localStorage.setItem('nadir.typo', JSON.stringify({ ...typo(), ...patch }));
  applyTypography();
}
$('#btn-type').addEventListener('click', () => { $('#typo').hidden = !$('#typo').hidden; });
$('#typo-font').addEventListener('change', (e) => setTypo({ font: e.target.value }));
$('#typo-width').addEventListener('change', (e) => setTypo({ width: e.target.value }));
$('#typo-minus').addEventListener('click', () => setTypo({ size: Math.max(14, typo().size - 1) }));
$('#typo-plus').addEventListener('click', () => setTypo({ size: Math.min(28, typo().size + 1) }));
document.addEventListener('click', (e) => {
  if (!$('#typo').hidden && !e.target.closest('#typo') && e.target.id !== 'btn-type') $('#typo').hidden = true;
});

boot();
