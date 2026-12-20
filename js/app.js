import { CONFIG } from './config.js';
import { initAuth, signIn, getToken, signOut } from './auth.js';
import { DriveBackend, DemoBackend, AuthError } from './drive.js';
import { Store, Status } from './store.js';
import { ChapterEditor } from './editor.js';

const $ = (s) => document.querySelector(s);
const demo = new URLSearchParams(location.search).has('demo');
const mq = matchMedia('(max-width: 900px)');
const isMobile = () => mq.matches;

let store;
let editor;
let current = null;
let dirty = false;
let saveTimer = null;
let notesTimer = null;

// ---------- Utilidades de interfaz ----------
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), ms);
}

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) e.append(c);
  return e;
}

function hhmm(d) { return d ? d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : ''; }

// ---------- Arranque ----------
async function boot() {
  $('#version').textContent = 'v' + CONFIG.appVersion;
  if ('serviceWorker' in navigator && !demo) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (demo) return start(new DemoBackend());
  try {
    await initAuth();
  } catch (e) {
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
    await store.loadIndex();
  } catch (e) {
    if (e instanceof AuthError) { showLogin('La sesión de Google ha caducado. Vuelve a entrar.'); return; }
    toast('No se pudo leer el proyecto: ' + e.message, 8000);
    return;
  }
  if (!store.index.partes.length) store.addPart('Primera parte');
  renderTree();
  const last = store.index.ultimoCapitulo || localStorage.getItem('nadir.last');
  if (last && store.index.capitulos[last] && !isMobile()) openChapter(last);
  else showEmpty();
  if (store.pending.size) store.flush();
  window.addEventListener('online', () => store.flush());
  applyTypography();
}

// ---------- Estado de Drive ----------
function renderStatus() {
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
  if (!$('#panel').hidden && $('#panel').dataset.tab === 'estado') renderState();
}

$('#status').addEventListener('click', async () => {
  if (demo) return;
  if (store.status === Status.AUTH) {
    try { await signIn(); store.setStatus(Status.PENDING); await store.flush(); toast('Reconectado. Todo subido.'); }
    catch (e) { toast('No se pudo reconectar: ' + e.message); }
  } else {
    await store.flush();
  }
});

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
      const li = el('li', { class: 'chapter' + (id === current ? ' active' : ''), 'data-id': id },
        el('button', { class: 'ch-open', onclick: () => openChapter(id) },
          el('span', { class: 'ch-name' }, c.titulo || 'Sin título'),
          el('span', { class: 'ch-meta' }, `${(c.palabras || 0).toLocaleString('es-ES')} pal.` + (c.version ? ` · v${c.version}` : '')),
        ),
        el('span', { class: 'row-tools' },
          el('button', { class: 'mini', title: 'Subir capítulo', onclick: () => { store.moveChapter(id, -1); renderTree(); } }, '↑'),
          el('button', { class: 'mini', title: 'Bajar capítulo', onclick: () => { store.moveChapter(id, 1); renderTree(); } }, '↓'),
          el('button', { class: 'mini', title: 'Renombrar capítulo', onclick: () => renameChapter(id) }, '✎'),
        ),
      );
      list.append(li);
    });
    const add = el('button', { class: 'ghost add-ch', onclick: () => addChapter(p.id) }, '+ Capítulo');
    tree.append(el('section', { class: 'part' }, head, list, add));
  });
  const total = Object.values(ix.capitulos).reduce((a, c) => a + (c.palabras || 0), 0);
  $('#total-words').textContent = `${total.toLocaleString('es-ES')} palabras en total`;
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
    if (id === current) { $('#ch-title').textContent = t.trim(); saveNow(); }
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
  for (const b of document.querySelectorAll('.needs-chapter')) b.disabled = !on;
}

async function openChapter(id) {
  if (current && dirty) saveNow();
  if (current) localStorage.setItem('nadir.scroll.' + current, String($('#main').scrollTop));
  current = id;
  localStorage.setItem('nadir.last', id);
  const c = store.index.capitulos[id];
  $('#empty').hidden = true;
  $('#editor').hidden = false;
  $('#ch-title').textContent = c.titulo;
  document.body.dataset.view = 'reader';
  setChapterButtons(true);
  editor.load('');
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
  editor.setEditable(!isMobile());
  dirty = false;
  updateWords();
  $('#main').scrollTop = Number(localStorage.getItem('nadir.scroll.' + id) || 0);
  if (!isMobile()) {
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
  const c = store.index.capitulos[current];
  if (meta) meta.textContent = `${(c.palabras || 0).toLocaleString('es-ES')} pal.` + (c.version ? ` · v${c.version}` : '');
}

window.addEventListener('pagehide', () => { saveNow(); store?.flush(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { saveNow(); store?.flush(); } });

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveNow();
    store?.flush();
  }
});

for (const b of document.querySelectorAll('#toolbar button')) {
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => editor.cmd(b.dataset.cmd));
}

$('#btn-back').addEventListener('click', () => {
  saveNow();
  document.body.dataset.view = 'tree';
});

mq.addEventListener('change', () => { if (current) editor.setEditable(!isMobile()); });

// ---------- Subir versión ----------
$('#btn-version').addEventListener('click', async () => {
  if (!current) return;
  saveNow();
  const c = store.index.capitulos[current];
  if (!confirm(`¿Subir «${c.titulo}» a la versión ${(c.version || 0) + 1}?\nSe guarda una copia fechada y se pide a Claude la revisión básica para esta noche.`)) return;
  const n = await store.newVersion(current, editor.markdown());
  renderTree();
  toast(`Versión ${n} guardada. Revisión básica en cola para esta noche.`);
});

// ---------- Apuntar ----------
let notePassage = '';
function openNote() {
  notePassage = editor ? editor.selectedText() || window.getSelection().toString() : '';
  const c = current ? store.index.capitulos[current] : null;
  const ctx = [];
  if (c) ctx.push(`Capítulo: ${c.titulo}`);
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
  await store.addNote(text, { origen: isMobile() ? 'móvil' : 'escritorio', capitulo: current, pasaje: notePassage });
  toast('Apuntado en la bandeja.');
});

// ---------- Panel lateral: notas del capítulo y estado ----------
$('#btn-panel').addEventListener('click', () => {
  const p = $('#panel');
  p.hidden = !p.hidden;
  if (!p.hidden) renderPanel();
});
$('#panel-close').addEventListener('click', () => { $('#panel').hidden = true; });
for (const t of document.querySelectorAll('#panel .tab')) {
  t.addEventListener('click', () => { $('#panel').dataset.tab = t.dataset.tab; renderPanel(); });
}

function renderPanel() {
  const tab = $('#panel').dataset.tab || 'notas';
  $('#panel').dataset.tab = tab;
  for (const t of document.querySelectorAll('#panel .tab')) t.classList.toggle('on', t.dataset.tab === tab);
  $('#tab-notas').hidden = tab !== 'notas';
  $('#tab-estado').hidden = tab !== 'estado';
  if (tab === 'notas') renderNotes(); else renderState();
}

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

async function renderState() {
  const box = $('#tab-estado');
  const folder = store.backend.folderUrl();
  const labels = { ok: 'Conectado, todo subido', saving: 'Guardando', pending: 'Cambios sin subir', offline: 'Sin conexión', auth: 'Sesión caducada', error: 'Error al guardar', demo: 'Modo demo' };
  box.innerHTML = '';
  box.append(...[
    el('h3', {}, 'Drive'),
    el('p', {}, demo ? 'Modo demo: los datos viven solo en este navegador.' : labels[store.status] + (store.lastSaved ? ` · último guardado ${hhmm(store.lastSaved)}` : '')),
    el('p', { class: 'small' }, `Pendiente de subir: ${store.pending.size} archivo(s)`),
    folder ? el('p', {}, el('a', { href: folder, target: '_blank', rel: 'noopener' }, 'Abrir la carpeta en Drive')) : null,
    el('h3', {}, 'Tareas para Claude esta noche'),
    el('div', { id: 'queue' }, el('p', { class: 'small' }, 'Cargando…')),
    el('h3', {}, 'Última pasada de Claude'),
    el('div', { id: 'lastrun' }, el('p', { class: 'small' }, 'Cargando…')),
    el('h3', {}, 'Bandeja de notas'),
    el('p', { id: 'inbox', class: 'small' }, 'Cargando…'),
    el('h3', {}, 'Aplicación'),
    el('p', { class: 'small' }, `Versión ${CONFIG.appVersion}`),
    el('div', { class: 'row' },
      el('button', { onclick: () => { saveNow(); store.flush(); } }, 'Forzar guardado'),
      demo ? null : el('button', { class: 'ghost', onclick: () => { if (confirm('¿Cerrar la sesión de Google en este navegador?')) { signOut(); location.reload(); } } }, 'Cerrar sesión'),
    ),
  ].filter(Boolean));
  try {
    const q = await store.readQueue();
    const items = q.split('\n').filter((l) => /^- \[( |x)\]/i.test(l));
    const open = items.filter((l) => l.startsWith('- [ ]')).map((l) => l.slice(6));
    const done = items.filter((l) => /^- \[x\]/i.test(l)).slice(-3).map((l) => l.slice(6));
    const qd = $('#queue');
    qd.innerHTML = '';
    if (!open.length) qd.append(el('p', { class: 'small' }, 'Nada pendiente.'));
    else qd.append(el('ul', { class: 'tasks' }, open.map((t) => el('li', {}, t))));
    if (done.length) qd.append(el('p', { class: 'small' }, 'Últimas hechas:'), el('ul', { class: 'tasks done' }, done.map((t) => el('li', {}, t))));
  } catch { $('#queue').textContent = 'No se pudo leer la cola.'; }
  try {
    const last = await store.read('claude/ultima-pasada.md');
    $('#lastrun').innerHTML = '';
    $('#lastrun').append(el('p', { class: 'small' }, last ? last.slice(0, 600) : 'Todavía no ha pasado. La tarea nocturna llega en la fase 1.'));
  } catch { $('#lastrun').textContent = '—'; }
  try {
    const files = await store.backend.list('notas/bandeja');
    $('#inbox').textContent = files.length ? `${files.length} nota(s) sin clasificar.` : 'Vacía.';
  } catch { $('#inbox').textContent = '—'; }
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
