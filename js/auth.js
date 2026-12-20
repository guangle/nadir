// Inicio de sesión con Google (Google Identity Services, modelo de token).
// El token vive solo en este navegador y caduca a la hora; al caducar,
// la app muestra «Reconectar» y no se pierde nada (todo queda en local).
import { CONFIG } from './config.js';

const KEY = 'nadir.token';
let tokenClient = null;
let pending = null;

function loadScript() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('No se pudo cargar el inicio de sesión de Google'));
    document.head.appendChild(s);
  });
}

export async function initAuth() {
  await loadScript();
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CONFIG.clientId,
    scope: CONFIG.scope,
    callback: (resp) => {
      const p = pending; pending = null;
      if (!p) return;
      if (resp.error) { p.reject(new Error(resp.error)); return; }
      const token = { value: resp.access_token, expires: Date.now() + (resp.expires_in - 60) * 1000 };
      localStorage.setItem(KEY, JSON.stringify(token));
      p.resolve(token.value);
    },
    error_callback: (err) => {
      const p = pending; pending = null;
      if (p) p.reject(new Error(err?.type || 'login_cancelado'));
    },
  });
}

// Debe llamarse desde un clic del usuario (si no, el navegador bloquea la ventana).
export function signIn() {
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    tokenClient.requestAccessToken({ prompt: '' });
  });
}

export function getToken() {
  try {
    const t = JSON.parse(localStorage.getItem(KEY));
    if (t && t.expires > Date.now()) return t.value;
  } catch { /* nada */ }
  return null;
}

export function tokenExpiresAt() {
  try { return JSON.parse(localStorage.getItem(KEY))?.expires || 0; } catch { return 0; }
}

export function signOut() {
  const t = getToken();
  localStorage.removeItem(KEY);
  if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t, () => {});
}
