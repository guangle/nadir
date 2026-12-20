// Modelo del proyecto y sincronización.
// Regla: todo se guarda primero en este navegador y después se sube a Drive.
// Si Drive falla (sin red, sesión caducada), lo pendiente se sube al reconectar.
import { CONFIG } from './config.js';
import { AuthError, NetError } from './drive.js';

const CACHE = 'nadir.cache.';
const PENDING = 'nadir.pending';

export const Status = {
  OK: 'ok', SAVING: 'saving', PENDING: 'pending', OFFLINE: 'offline', AUTH: 'auth', ERROR: 'error',
};

function pad(n, w = 2) { return String(n).padStart(w, '0'); }
export function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function stampTime(d = new Date()) {
  return `${stamp(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fileStamp(d = new Date()) {
  return `${stamp(d)}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export const PALETTE = ['#2f5d62', '#a5672a', '#7a4e8a', '#4f7a3a', '#a33b30', '#3c5a9a', '#8a7a2a', '#5f6b70'];

export function norm(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function slugify(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'personaje';
}

function countOf(hay, needle) {
  let n = 0; let i = 0;
  while (needle && (i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

// Aplica un cambio propuesto. Devuelve el texto nuevo o null si ya no se encuentra.
export function applyChange(md, change) {
  const { antes, despues, contexto } = change;
  if (!antes) return null;
  const n = countOf(md, antes);
  if (n === 0) return null;
  if (n > 1 && contexto && contexto.includes(antes) && countOf(md, contexto) === 1) {
    const at = md.indexOf(contexto);
    return md.slice(0, at) + contexto.replace(antes, despues) + md.slice(at + contexto.length);
  }
  const at = md.indexOf(antes);
  return md.slice(0, at) + despues + md.slice(at + antes.length);
}

export function emptyIndex() {
  return {
    formato: 1,
    titulo: 'Nadir',
    siguienteCapitulo: 1,
    siguienteParte: 1,
    siguienteTrama: 1,
    siguienteTiempo: 1,
    partes: [],
    capitulos: {},
    tramas: [],
    tiempos: [],
    ultimoCapitulo: null,
  };
}

export function frontMatter(meta, body) {
  const lines = Object.entries(meta).map(([k, v]) => `${k}: ${String(v ?? '').replace(/\n/g, ' ')}`);
  return `---\n${lines.join('\n')}\n---\n\n${body}`;
}

export function stripFrontMatter(text) {
  if (!text) return '';
  const m = text.match(/^---\n[\s\S]*?\n---\n\n?/);
  return m ? text.slice(m[0].length) : text;
}

export class Store {
  constructor(backend) {
    this.backend = backend;
    this.index = null;
    this.status = Status.OK;
    this.lastSaved = null;
    this.listeners = new Set();
    this.timer = null;
    this.flushing = false;
    this.pending = new Set(JSON.parse(localStorage.getItem(this.k(PENDING)) || '[]'));
  }

  k(s) { return (this.backend.kind === 'demo' ? 'demo.' : '') + s; }

  on(fn) { this.listeners.add(fn); }
  emit() { for (const fn of this.listeners) fn(this); }
  setStatus(s) { this.status = s; this.emit(); }

  savePending() { localStorage.setItem(this.k(PENDING), JSON.stringify([...this.pending])); }

  cacheGet(path) { return localStorage.getItem(this.k(CACHE) + path); }
  cacheSet(path, content) {
    try { localStorage.setItem(this.k(CACHE) + path, content); } catch { /* almacenamiento lleno: Drive sigue siendo la referencia */ }
  }

  // Lee de Drive; si hay cambios locales sin subir, manda lo local.
  async read(path) {
    if (this.pending.has(path)) return this.cacheGet(path);
    try {
      const text = await this.backend.read(path);
      if (text != null) this.cacheSet(path, text);
      return text;
    } catch (e) {
      if (e instanceof AuthError) this.setStatus(Status.AUTH);
      else if (e instanceof NetError) this.setStatus(Status.OFFLINE);
      const cached = this.cacheGet(path);
      if (cached != null) return cached;
      throw e;
    }
  }

  // Guarda en local al instante y programa la subida.
  write(path, content, { now = false } = {}) {
    this.cacheSet(path, content);
    this.pending.add(path);
    this.savePending();
    if (this.status === Status.OK) this.setStatus(Status.PENDING);
    clearTimeout(this.timer);
    if (now) return this.flush();
    this.timer = setTimeout(() => this.flush(), CONFIG.autosaveMs);
    return Promise.resolve();
  }

  // Sube a Drive lo pendiente. Devuelve una promesa que se resuelve cuando todo está subido
  // (o cuando falla), también si ya había una subida en marcha.
  flush() {
    if (this.flushing) { this.again = true; return this.flushPromise; }
    if (!this.pending.size) { if (this.status !== Status.AUTH) this.setStatus(Status.OK); return Promise.resolve(true); }
    this.flushing = true;
    this.flushPromise = (async () => {
      this.setStatus(Status.SAVING);
      let ok = true;
      try {
        for (const path of [...this.pending]) {
          await this.backend.write(path, this.cacheGet(path) ?? '');
          this.pending.delete(path);
          this.savePending();
          // Las instantáneas no se vuelven a leer: no ocupan sitio en el navegador.
          if (path.startsWith('versiones/') && this.backend.kind !== 'demo') localStorage.removeItem(this.k(CACHE) + path);
        }
        this.lastSaved = new Date();
        this.setStatus(Status.OK);
      } catch (e) {
        ok = false;
        console.error(e);
        if (e instanceof AuthError) this.setStatus(Status.AUTH);
        else if (e instanceof NetError) {
          this.setStatus(Status.OFFLINE);
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.flush(), 15000);
        } else this.setStatus(Status.ERROR);
      } finally {
        this.flushing = false;
      }
      if (ok && this.again) { this.again = false; return this.flush(); }
      this.again = false;
      return ok;
    })();
    return this.flushPromise;
  }

  // ---------- Índice ----------
  async loadIndex() {
    const text = await this.read('indice.json');
    this.index = text ? { ...emptyIndex(), ...JSON.parse(text) } : emptyIndex();
    for (const c of Object.values(this.index.capitulos)) {
      if (!Array.isArray(c.tramas)) c.tramas = c.trama ? [c.trama] : [];
      delete c.trama;
      if (!c.contexto) c.contexto = {};
    }
    if (!this.index.iniciada) {
      const fechas = Object.values(this.index.capitulos).map((c) => c.creado).filter(Boolean).sort();
      this.index.iniciada = fechas[0] || stampTime();
      if (text) this.saveIndex();
    }
    if (!text) this.saveIndex();
    return this.index;
  }

  saveIndex(opts) {
    return this.write('indice.json', JSON.stringify(this.index, null, 2), opts);
  }

  addPart(titulo) {
    const ix = this.index;
    const id = `p-${pad(ix.siguienteParte++)}`;
    ix.partes.push({ id, titulo, capitulos: [] });
    this.saveIndex();
    return id;
  }

  renamePart(id, titulo) {
    const p = this.index.partes.find((x) => x.id === id);
    if (p) { p.titulo = titulo; this.saveIndex(); }
  }

  movePart(id, delta) {
    const arr = this.index.partes;
    const i = arr.findIndex((x) => x.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    this.saveIndex();
  }

  partOf(chId) { return this.index.partes.find((p) => p.capitulos.includes(chId)); }

  addChapter(partId, titulo) {
    const ix = this.index;
    const id = `c-${pad(ix.siguienteCapitulo++, 4)}`;
    const now = stampTime();
    ix.capitulos[id] = { titulo, tramas: [], tiempo: '', estado: 'borrador', version: 0, creado: now, actualizado: now, palabras: 0, contexto: {} };
    ix.partes.find((p) => p.id === partId).capitulos.push(id);
    this.saveIndex();
    this.write(`capitulos/${id}.md`, this.chapterFile(id, ''));
    return id;
  }

  renameChapter(id, titulo) {
    this.index.capitulos[id].titulo = titulo;
    this.saveIndex();
  }

  setChapterMeta(id, meta) {
    Object.assign(this.index.capitulos[id], meta);
    this.saveIndex();
  }

  moveChapter(id, delta) {
    const parts = this.index.partes;
    const pi = parts.findIndex((p) => p.capitulos.includes(id));
    const arr = parts[pi].capitulos;
    const i = arr.indexOf(id);
    const j = i + delta;
    if (j >= 0 && j < arr.length) {
      [arr[i], arr[j]] = [arr[j], arr[i]];
    } else if (j < 0 && pi > 0) {
      arr.splice(i, 1); parts[pi - 1].capitulos.push(id);
    } else if (j >= arr.length && pi < parts.length - 1) {
      arr.splice(i, 1); parts[pi + 1].capitulos.unshift(id);
    } else return;
    this.saveIndex();
  }

  chapterFile(id, body) {
    const c = this.index.capitulos[id];
    const tn = (c.tramas || []).map((t) => this.index.tramas.find((x) => x.id === t)?.nombre || t).join(', ');
    const ti = this.index.tiempos.find((x) => x.id === c.tiempo)?.nombre || '';
    return frontMatter({ id, titulo: c.titulo, tramas: tn, tiempo: ti, estado: c.estado, version: c.version, actualizado: c.actualizado }, body);
  }

  async loadChapter(id) {
    const text = await this.read(`capitulos/${id}.md`);
    return stripFrontMatter(text || '');
  }

  saveChapter(id, body, words, { touchLast = true } = {}) {
    const c = this.index.capitulos[id];
    c.actualizado = stampTime();
    if (words != null) c.palabras = words;
    if (touchLast) this.index.ultimoCapitulo = id;
    this.logProgress();
    this.write(`capitulos/${id}.md`, this.chapterFile(id, body));
    this.saveIndex();
  }

  // «Subir versión»: instantánea fechada + revisión básica en la cola de Claude.
  async newVersion(id, body, { tarea = 'revision-basica' } = {}) {
    const c = this.index.capitulos[id];
    c.version = (c.version || 0) + 1;
    c.versionFecha = stampTime();
    const n = c.version;
    this.write(`versiones/${id}/v${n}_${fileStamp()}.md`, this.chapterFile(id, body));
    this.write(`capitulos/${id}.md`, this.chapterFile(id, body));
    await this.addTask(tarea, { capitulo: id, version: n, titulo: c.titulo, detalle: '' });
    await this.saveIndex({ now: true });
    return n;
  }

  // Palabras totales por día, para ver el ritmo.
  totalWords() { return Object.values(this.index.capitulos).reduce((a, c) => a + (c.palabras || 0), 0); }

  logProgress() {
    const ix = this.index;
    ix.progreso = ix.progreso || {};
    ix.progreso[stamp()] = this.totalWords();
  }

  // ---------- Manuscrito ----------
  async manuscriptHtml() {
    const ix = this.index;
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const inline = (s) => esc(s).replace(/\\\*/g, '\u0000').replace(/\*\*([^*]+?)\*\*/g, '<b>$1</b>').replace(/\*([^*]+?)\*/g, '<i>$1</i>').replace(/\u0000/g, '*').replace(/\n/g, '<br>');
    const total = this.totalWords();
    let html = `<html><head><meta charset="utf-8"></head><body style="font-family:Georgia,serif;font-size:12pt;line-height:1.5">`;
    html += `<h1 style="text-align:center">${esc(ix.titulo || 'Nadir')}</h1>`;
    html += `<p style="text-align:center"><i>Manuscrito en curso · ${stampTime()} · ${total.toLocaleString('es-ES')} palabras</i></p>`;
    let n = 0;
    for (const p of ix.partes) {
      if (!p.capitulos.length) continue;
      html += `<h1 style="page-break-before:always;text-align:center">${esc(p.titulo)}</h1>`;
      for (const id of p.capitulos) {
        n++;
        const c = ix.capitulos[id];
        const md = await this.loadChapter(id);
        html += `<h2>${n}. ${esc(c.titulo || 'Sin título')}</h2>`;
        for (const b of md.replace(/\r/g, '').split(/\n{2,}/).map((x) => x.trim()).filter(Boolean)) {
          if (/^(\*\s*){3,}$/.test(b)) html += '<p style="text-align:center">* * *</p>';
          else html += `<p style="text-indent:1.2em;margin:0">${inline(b)}</p>`;
        }
      }
    }
    return html + '</body></html>';
  }

  async exportManuscript() {
    const html = await this.manuscriptHtml();
    const d = new Date();
    const name = `${this.index.titulo || 'Nadir'} · manuscrito ${stamp(d)} ${pad(d.getHours())}${pad(d.getMinutes())} (${this.totalWords().toLocaleString('es-ES')} palabras)`;
    return this.backend.createDoc('exportaciones', name, html);
  }

  // ---------- Tramas y tiempos (nada esculpido en piedra) ----------
  lanes(kind) { return kind === 'tramas' ? this.index.tramas : this.index.tiempos; }

  addLane(kind, nombre) {
    const ix = this.index;
    const arr = this.lanes(kind);
    const id = kind === 'tramas' ? `tr-${ix.siguienteTrama++}` : `ti-${ix.siguienteTiempo++}`;
    arr.push({ id, nombre, color: PALETTE[arr.length % PALETTE.length], resumen: '' });
    this.saveIndex();
    return id;
  }

  updateLane(kind, id, patch) {
    const l = this.lanes(kind).find((x) => x.id === id);
    if (l) { Object.assign(l, patch); this.saveIndex(); }
  }

  moveLane(kind, id, delta) {
    const arr = this.lanes(kind);
    const i = arr.findIndex((x) => x.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    this.saveIndex();
  }

  // Fusiona «from» en «into»: los capítulos de una pasan a la otra.
  mergeLane(kind, from, into) {
    const ix = this.index;
    for (const c of Object.values(ix.capitulos)) {
      if (kind === 'tramas') {
        c.tramas = [...new Set((c.tramas || []).map((t) => (t === from ? into : t)))];
      } else if (c.tiempo === from) c.tiempo = into;
    }
    const target = this.lanes(kind).find((x) => x.id === into);
    const src = this.lanes(kind).find((x) => x.id === from);
    if (target && src?.resumen) target.resumen = [target.resumen, src.resumen].filter(Boolean).join('\n\n');
    this.removeLane(kind, from);
  }

  removeLane(kind, id) {
    const ix = this.index;
    for (const c of Object.values(ix.capitulos)) {
      if (kind === 'tramas') c.tramas = (c.tramas || []).filter((t) => t !== id);
      else if (c.tiempo === id) c.tiempo = '';
    }
    if (kind === 'tramas') ix.tramas = ix.tramas.filter((x) => x.id !== id);
    else ix.tiempos = ix.tiempos.filter((x) => x.id !== id);
    this.saveIndex();
  }

  order() { return this.index.partes.flatMap((p) => p.capitulos); }

  // ---------- Notas de estructura ----------
  async loadStructureNotes() {
    return stripFrontMatter((await this.read('notas/estructura.md')) || '');
  }

  async addStructureNote(texto, ask) {
    const prev = await this.loadStructureNotes();
    const entry = `## ${stampTime()}\n\n${texto.trim()}\n`;
    const body = entry + (prev.trim() ? '\n' + prev.trim() + '\n' : '');
    await this.write('notas/estructura.md', frontMatter({ actualizado: stampTime() }, body), { now: true });
    if (ask) await this.addTask('estructura', { detalle: texto.trim() });
  }

  async loadStructureSuggestions() {
    return (await this.listNames('claude/estructura')).filter((n) => n.endsWith('.md')).sort().reverse();
  }

  // ---------- Documentación ----------
  async listDocs() {
    const names = (await this.listNames('claude/documentacion')).filter((n) => n.endsWith('.md'));
    const estados = (await this.readJSON('claude/docs-estado.json')) || {};
    const out = [];
    for (const n of names) {
      const t = (await this.readImmutable(`claude/documentacion/${n}`)) || '';
      const titulo = (t.match(/^#\s+(.+)$/m) || [])[1] || n.replace(/\.md$/, '');
      const tipoRaw = ((t.match(/^Tipo:\s*(.+)$/mi) || [])[1] || '').toLowerCase();
      const tipo = tipoRaw.includes('real') ? 'real' : tipoRaw.includes('inven') || tipoRaw.includes('universo') ? 'universo' : 'otro';
      const fecha = (t.match(/^Fecha:\s*(.+)$/mi) || [])[1] || '';
      const cuerpo = t.replace(/^#\s+.+$/m, '').replace(/^(Tipo|Fecha|Pedido):.*$/gmi, '').trim();
      out.push({ archivo: n, titulo: titulo.trim(), tipo, fecha: fecha.trim(), cuerpo, estado: estados[n] || 'pendiente' });
    }
    return out.sort((a, b) => (b.fecha || '').localeCompare(a.fecha || '') || a.titulo.localeCompare(b.titulo, 'es'));
  }

  async setDocState(archivo, estado) {
    const estados = (await this.readJSON('claude/docs-estado.json')) || {};
    if (estado === 'pendiente') delete estados[archivo]; else estados[archivo] = estado;
    await this.write('claude/docs-estado.json', JSON.stringify(estados, null, 2), { now: true });
  }

  // ---------- Sugerencias de documentación ----------
  async loadDocSuggestions() {
    const names = (await this.listNames('claude/sugerencias-docs')).filter((n) => n.endsWith('.json')).sort().reverse();
    const estados = (await this.readJSON('claude/sugerencias-estado.json')) || {};
    const out = [];
    for (const n of names) {
      let f;
      try { f = JSON.parse(await this.readImmutable(`claude/sugerencias-docs/${n}`)); } catch { continue; }
      if (!f?.sugerencias) continue;
      for (const sg of f.sugerencias) {
        out.push({ ...sg, grupo: f.id || n, fecha: f.fecha, capitulos: f.capitulos || [], estado: estados[f.id || n]?.[sg.id] || 'pendiente' });
      }
    }
    return out;
  }

  async resolveDocSuggestion(sg, decision) {
    const estados = (await this.readJSON('claude/sugerencias-estado.json')) || {};
    estados[sg.grupo] = estados[sg.grupo] || {};
    estados[sg.grupo][sg.id] = decision;
    await this.write('claude/sugerencias-estado.json', JSON.stringify(estados, null, 2));
    if (decision === 'aceptada') {
      await this.addTask('documentacion', { detalle: sg.pedido || sg.titulo, modo: sg.tipo === 'universo' ? 'universo' : sg.tipo === 'real' ? 'real' : 'auto', origen: sg.grupo });
    }
    sg.estado = decision;
  }

  // ---------- Búsqueda en la novela ----------
  async searchChapters(q) {
    const needle = norm(q);
    const out = [];
    for (const id of this.order()) {
      let text;
      try { text = await this.loadChapter(id); } catch { continue; }
      const plain = text.replace(/\\\*/g, '\u0000').replace(/\*/g, '').replace(/\u0000/g, '*');
      const hay = norm(plain);
      let i = hay.indexOf(needle);
      const hits = [];
      while (i !== -1 && hits.length < 5) {
        hits.push(plain.slice(Math.max(0, i - 60), i + needle.length + 60).replace(/\s+/g, ' '));
        i = hay.indexOf(needle, i + needle.length);
      }
      if (hits.length) out.push({ id, hits });
    }
    return out;
  }

  // ---------- Lecturas auxiliares ----------
  async readJSON(path, fallback = null) {
    const t = await this.read(path);
    if (!t) return fallback;
    try { return JSON.parse(t); } catch { return fallback; }
  }

  // Archivos que nunca cambian (los de Claude y las notas): se guardan en local para no releerlos.
  async readImmutable(path) {
    const key = this.k('nadir.imm.') + path;
    const hit = localStorage.getItem(key);
    if (hit != null) return hit;
    const t = await this.read(path);
    if (t != null) { try { localStorage.setItem(key, t); } catch { /* sin espacio */ } }
    return t;
  }

  async listNames(dir) {
    try { return (await this.backend.list(dir)).map((f) => f.name).filter((n) => !n.startsWith('.')); }
    catch { return []; }
  }

  // ---------- Cola de Claude ----------
  async loadQueue() {
    return (await this.readJSON('claude/cola.json')) || { formato: 1, tareas: [] };
  }

  async addTask(tipo, data = {}) {
    const q = await this.loadQueue();
    const d = new Date();
    const id = `t-${stamp(d).replace(/-/g, '')}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Math.random().toString(36).slice(2, 4)}`;
    q.tareas.push({ id, fecha: stampTime(d), tipo, ...data });
    await this.write('claude/cola.json', JSON.stringify(q, null, 2), { now: true });
    return id;
  }

  // Junta todas las pasadas de Claude en un estado único.
  async loadClaude() {
    const names = (await this.listNames('claude/pasadas')).filter((n) => n.endsWith('.json')).sort();
    const st = { pasadas: [], hechas: new Map(), bandeja: new Map(), personajes: new Map(), contextos: new Map(), ultima: null };
    for (const n of names) {
      let p;
      try { p = JSON.parse(await this.readImmutable(`claude/pasadas/${n}`)); } catch { continue; }
      if (!p) continue;
      st.pasadas.push(p);
      for (const t of p.tareas || []) st.hechas.set(t.id, t);
      for (const b of p.bandeja || []) st.bandeja.set(b.archivo, b);
      for (const c of p.personajes || []) st.personajes.set(c.slug, { ...c, fecha: p.fecha });
      for (const c of p.contextos || []) st.contextos.set(c.capitulo, { ...c, fecha: p.fecha });
      st.ultima = p;
    }
    this.claude = st;
    return st;
  }

  async pendingTasks() {
    const [q, st] = [await this.loadQueue(), this.claude || await this.loadClaude()];
    return q.tareas.filter((t) => st.hechas.get(t.id)?.estado !== 'hecha');
  }

  // ---------- Propuestas de corrección ----------
  async loadResolutions() {
    return (await this.readJSON('claude/resoluciones.json')) || {};
  }

  async loadProposals() {
    const names = (await this.listNames('claude/propuestas')).filter((n) => n.endsWith('.json')).sort();
    const res = await this.loadResolutions();
    const out = [];
    for (const n of names) {
      let p;
      try { p = JSON.parse(await this.readImmutable(`claude/propuestas/${n}`)); } catch { continue; }
      if (!p || !p.cambios) continue;
      const r = res[p.id] || {};
      p.cambios = p.cambios.map((c) => ({ ...c, estado: r[c.id] || 'pendiente' }));
      p.pendientes = p.cambios.filter((c) => c.estado === 'pendiente').length;
      out.push(p);
    }
    this.proposals = out;
    return out;
  }

  async resolveChange(prop, change, decision) {
    const res = await this.loadResolutions();
    res[prop.id] = res[prop.id] || {};
    let estado = decision;
    if (decision === 'aceptado') {
      const md = await this.loadChapter(prop.capitulo);
      const next = applyChange(md, change);
      if (next == null) estado = 'no-encontrado';
      else this.saveChapter(prop.capitulo, next, null, { touchLast: false });
    }
    res[prop.id][change.id] = estado;
    await this.write('claude/resoluciones.json', JSON.stringify(res, null, 2), { now: true });
    change.estado = estado;
    prop.pendientes = prop.cambios.filter((c) => c.estado === 'pendiente').length;
    return estado;
  }

  async loadReviews(chId) {
    const names = (await this.listNames('claude/revisiones')).filter((n) => n.startsWith(chId + '_')).sort().reverse();
    return names;
  }

  // ---------- Personajes ----------
  async listCharacters() {
    const names = (await this.listNames('personajes')).filter((n) => n.endsWith('.md'));
    const out = new Map();
    for (const n of names) {
      const slug = n.slice(0, -3);
      const t = await this.read(`personajes/${n}`);
      const m = (t || '').match(/^---\n[\s\S]*?nombre: (.*)\n/);
      out.set(slug, { slug, nombre: m ? m[1].trim() : slug, propio: true });
    }
    const st = this.claude || await this.loadClaude();
    for (const [slug, c] of st.personajes) {
      if (!out.has(slug)) out.set(slug, { slug, nombre: c.nombre || slug, propio: false });
    }
    return [...out.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
  }

  async loadCharacter(slug) {
    return stripFrontMatter((await this.read(`personajes/${slug}.md`)) || '');
  }

  saveCharacter(slug, nombre, text) {
    this.write(`personajes/${slug}.md`, frontMatter({ nombre, actualizado: stampTime() }, text));
  }

  // ---------- Bandeja ----------
  async loadInbox() {
    const names = (await this.listNames('notas/bandeja')).filter((n) => n.endsWith('.md')).sort().reverse();
    const st = this.claude || await this.loadClaude();
    const out = [];
    for (const n of names) {
      const t = (await this.readImmutable(`notas/bandeja/${n}`)) || '';
      const meta = {};
      const m = t.match(/^---\n([\s\S]*?)\n---/);
      if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
      out.push({ archivo: n, meta, texto: stripFrontMatter(t).trim(), clase: st.bandeja.get(n) || null });
    }
    return out;
  }

  // ---------- Notas ----------
  async addNote(texto, extra = {}) {
    const meta = { fecha: stampTime(), origen: extra.origen || 'escritorio' };
    if (extra.capitulo) meta.capitulo = extra.capitulo;
    let body = texto.trim() + '\n';
    if (extra.pasaje) body += `\n> Pasaje seleccionado: ${extra.pasaje.replace(/\s+/g, ' ').trim()}\n`;
    const path = `notas/bandeja/${fileStamp()}.md`;
    await this.write(path, frontMatter(meta, body), { now: true });
    return path;
  }

  async loadChapterNotes(id) {
    return stripFrontMatter((await this.read(`notas/capitulos/${id}.md`)) || '');
  }

  saveChapterNotes(id, text) {
    this.write(`notas/capitulos/${id}.md`, frontMatter({ capitulo: id, actualizado: stampTime() }, text));
  }
}
