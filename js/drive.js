// Acceso a Google Drive por rutas ("capitulos/c-0001.md").
// La carpeta raíz se identifica por una marca propia (appProperties),
// así no se confunde con otras carpetas que se llamen parecido.
import { CONFIG } from './config.js';
import { getToken } from './auth.js';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';

export class AuthError extends Error {}
export class NetError extends Error {}

function q(s) { return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }

async function call(url, opts = {}) {
  const token = getToken();
  if (!token) throw new AuthError('sin sesión');
  let res;
  try {
    res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` } });
  } catch (e) {
    throw new NetError(e.message);
  }
  if (res.status === 401) throw new AuthError('sesión caducada');
  if (!res.ok) throw new Error(`Drive ${res.status}: ${await res.text()}`);
  return res;
}

export class DriveBackend {
  constructor() {
    this.ids = new Map(); // ruta -> id
    this.rootId = null;
  }

  get kind() { return 'drive'; }

  folderUrl() { return this.rootId ? `https://drive.google.com/drive/folders/${this.rootId}` : null; }

  async init() {
    const res = await call(`${API}/files?` + new URLSearchParams({
      q: `appProperties has { key='nadirApp' and value='root' } and mimeType='${FOLDER}' and trashed=false`,
      fields: 'files(id,name)', spaces: 'drive',
    }));
    const { files } = await res.json();
    if (files.length) {
      this.rootId = files[0].id;
    } else {
      const r = await call(`${API}/files?fields=id`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: CONFIG.rootFolderName, mimeType: FOLDER, appProperties: { nadirApp: 'root' } }),
      });
      this.rootId = (await r.json()).id;
    }
    this.ids.set('', this.rootId);
  }

  async ready() { if (!this.rootId) await this.init(); }

  async findChild(parentId, name, folder) {
    const res = await call(`${API}/files?` + new URLSearchParams({
      q: `'${parentId}' in parents and name='${q(name)}' and trashed=false` + (folder ? ` and mimeType='${FOLDER}'` : ''),
      fields: 'files(id)', spaces: 'drive',
    }));
    const { files } = await res.json();
    return files[0]?.id || null;
  }

  async dir(path, create = true) {
    if (this.ids.has(path)) return this.ids.get(path);
    const parts = path.split('/').filter(Boolean);
    let cur = '';
    let id = this.rootId;
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (this.ids.has(cur)) { id = this.ids.get(cur); continue; }
      let child = await this.findChild(id, part, true);
      if (!child) {
        if (!create) return null;
        const r = await call(`${API}/files?fields=id`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: part, mimeType: FOLDER, parents: [id] }),
        });
        child = (await r.json()).id;
      }
      this.ids.set(cur, child);
      id = child;
    }
    return id;
  }

  split(path) {
    const i = path.lastIndexOf('/');
    return i < 0 ? ['', path] : [path.slice(0, i), path.slice(i + 1)];
  }

  async fileId(path, create = false) {
    if (this.ids.has(path)) return this.ids.get(path);
    const [d, name] = this.split(path);
    const dirId = await this.dir(d, create);
    if (!dirId) return null;
    const id = await this.findChild(dirId, name, false);
    if (id) this.ids.set(path, id);
    return id;
  }

  async read(path) {
    await this.ready();
    const id = await this.fileId(path);
    if (!id) return null;
    const res = await call(`${API}/files/${id}?alt=media`);
    return res.text();
  }

  async write(path, content) {
    await this.ready();
    const mime = path.endsWith('.json') ? 'application/json' : 'text/markdown';
    const id = await this.fileId(path, true);
    if (id) {
      await call(`${UPLOAD}/files/${id}?uploadType=media`, {
        method: 'PATCH', headers: { 'Content-Type': `${mime}; charset=UTF-8` }, body: content,
      });
      return id;
    }
    const [d, name] = this.split(path);
    const dirId = await this.dir(d, true);
    const boundary = 'nadir' + Math.random().toString(36).slice(2);
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      JSON.stringify({ name, parents: [dirId], mimeType: mime }) +
      `\r\n--${boundary}\r\nContent-Type: ${mime}; charset=UTF-8\r\n\r\n` +
      content + `\r\n--${boundary}--`;
    const r = await call(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
      method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
    });
    const newId = (await r.json()).id;
    this.ids.set(path, newId);
    return newId;
  }

  // Crea un Google Doc (convertido desde HTML) en una carpeta. Devuelve su enlace.
  async createDoc(dirPath, name, html) {
    await this.ready();
    const dirId = await this.dir(dirPath, true);
    const boundary = 'nadir' + Math.random().toString(36).slice(2);
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      JSON.stringify({ name, parents: [dirId], mimeType: 'application/vnd.google-apps.document' }) +
      `\r\n--${boundary}\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n` +
      html + `\r\n--${boundary}--`;
    const r = await call(`${UPLOAD}/files?uploadType=multipart&fields=id,webViewLink`, {
      method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
    });
    return (await r.json()).webViewLink;
  }

  async list(path) {
    await this.ready();
    const dirId = await this.dir(path, false);
    if (!dirId) return [];
    const out = [];
    let pageToken;
    do {
      const params = { q: `'${dirId}' in parents and trashed=false`, fields: 'nextPageToken,files(id,name,modifiedTime,mimeType)', pageSize: '200', orderBy: 'name' };
      if (pageToken) params.pageToken = pageToken;
      const res = await call(`${API}/files?` + new URLSearchParams(params));
      const j = await res.json();
      out.push(...j.files);
      pageToken = j.nextPageToken;
    } while (pageToken);
    return out;
  }
}

// Modo demo (?demo): todo en este navegador, sin Google. Para probar la interfaz.
export class DemoBackend {
  get kind() { return 'demo'; }
  folderUrl() { return null; }
  async init() {}
  key(p) { return 'nadir.demo.' + p; }
  async read(path) { return localStorage.getItem(this.key(path)); }
  async createDoc(dirPath, name, html) {
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url; a.download = name + '.html'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return null;
  }
  async write(path, content) { localStorage.setItem(this.key(path), content); return path; }
  async list(path) {
    const pre = this.key(path.endsWith('/') ? path : path + '/');
    const out = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(pre) && !k.slice(pre.length).includes('/')) out.push({ id: k, name: k.slice(pre.length) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
}
