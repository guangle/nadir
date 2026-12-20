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

export function emptyIndex() {
  return {
    formato: 1,
    titulo: 'Nadir',
    siguienteCapitulo: 1,
    siguienteParte: 1,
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

  async flush() {
    if (this.flushing) { this.again = true; return; }
    if (!this.pending.size) { if (this.status !== Status.AUTH) this.setStatus(Status.OK); return; }
    this.flushing = true;
    this.setStatus(Status.SAVING);
    try {
      for (const path of [...this.pending]) {
        await this.backend.write(path, this.cacheGet(path) ?? '');
        this.pending.delete(path);
        this.savePending();
      }
      this.lastSaved = new Date();
      this.setStatus(Status.OK);
    } catch (e) {
      console.error(e);
      if (e instanceof AuthError) this.setStatus(Status.AUTH);
      else if (e instanceof NetError) {
        this.setStatus(Status.OFFLINE);
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), 15000);
      } else this.setStatus(Status.ERROR);
    } finally {
      this.flushing = false;
      if (this.again) { this.again = false; this.flush(); }
    }
  }

  // ---------- Índice ----------
  async loadIndex() {
    const text = await this.read('indice.json');
    this.index = text ? { ...emptyIndex(), ...JSON.parse(text) } : emptyIndex();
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
    ix.capitulos[id] = { titulo, trama: '', tiempo: '', estado: 'borrador', version: 0, creado: now, actualizado: now, palabras: 0 };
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
    return frontMatter({ id, titulo: c.titulo, trama: c.trama, tiempo: c.tiempo, estado: c.estado, version: c.version, actualizado: c.actualizado }, body);
  }

  async loadChapter(id) {
    const text = await this.read(`capitulos/${id}.md`);
    return stripFrontMatter(text || '');
  }

  saveChapter(id, body, words) {
    const c = this.index.capitulos[id];
    c.actualizado = stampTime();
    c.palabras = words;
    this.index.ultimoCapitulo = id;
    this.write(`capitulos/${id}.md`, this.chapterFile(id, body));
    this.saveIndex();
  }

  // «Subir versión»: instantánea fechada + revisión básica en la cola de Claude.
  async newVersion(id, body) {
    const c = this.index.capitulos[id];
    c.version = (c.version || 0) + 1;
    c.versionFecha = stampTime();
    const n = c.version;
    this.write(`versiones/${id}/v${n}_${fileStamp()}.md`, this.chapterFile(id, body));
    this.write(`capitulos/${id}.md`, this.chapterFile(id, body));
    await this.addTask(`revisión básica · ${id} «${c.titulo}» · v${n}`);
    await this.saveIndex({ now: true });
    return n;
  }

  // ---------- Cola de Claude ----------
  async readQueue() {
    const text = (await this.read('claude/cola.md')) || '';
    return text;
  }

  async addTask(desc) {
    let text = (await this.read('claude/cola.md')) ||
      '# Cola de tareas para Claude\n\nClaude procesa cada noche las tareas sin marcar y las marca con [x] al terminar.\n\n';
    if (!text.endsWith('\n')) text += '\n';
    text += `- [ ] ${stampTime()} · ${desc}\n`;
    this.write('claude/cola.md', text);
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
