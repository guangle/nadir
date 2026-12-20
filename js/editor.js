// Editor del capítulo: un área editable con lo justo para una novela
// (párrafos, cursiva, negrita, separador de escena) y corrector del navegador.
// Se guarda en Markdown para que el texto sea legible en Drive sin la app.

const SCENE = '* * *';

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function inlineToHtml(s) {
  let h = esc(s);
  h = h.replace(/\\\*/g, '\u0000');
  h = h.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/\*([^*]+?)\*/g, '<em>$1</em>');
  h = h.replace(/\u0000/g, '*');
  h = h.replace(/\n/g, '<br>');
  return h;
}

export function mdToHtml(md) {
  const blocks = md.replace(/\r/g, '').split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  if (!blocks.length) return '<p><br></p>';
  return blocks.map((b) => {
    if (/^(\*\s*){3,}$/.test(b) || /^-{3,}$/.test(b)) return '<hr>';
    return `<p>${inlineToHtml(b)}</p>`;
  }).join('');
}

function inlineToMd(node) {
  let out = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) {
      out += n.nodeValue.replace(/\*/g, '\\*').replace(/\u00a0/g, ' ');
    } else if (n.nodeType === 1) {
      const tag = n.tagName;
      if (tag === 'BR') out += '\n';
      else if (tag === 'STRONG' || tag === 'B') { const t = inlineToMd(n); out += t.trim() ? `**${t}**` : t; }
      else if (tag === 'EM' || tag === 'I') { const t = inlineToMd(n); out += t.trim() ? `*${t}*` : t; }
      else out += inlineToMd(n);
    }
  }
  return out;
}

export function htmlToMd(root) {
  const blocks = [];
  let loose = '';
  const pushLoose = () => { if (loose.trim()) blocks.push(loose.trim()); loose = ''; };
  for (const n of root.childNodes) {
    if (n.nodeType === 1 && n.tagName === 'HR') { pushLoose(); blocks.push(SCENE); continue; }
    if (n.nodeType === 1 && /^(P|DIV|H\d|BLOCKQUOTE|LI)$/.test(n.tagName)) {
      pushLoose();
      if (n.querySelector('hr')) { blocks.push(SCENE); continue; }
      const t = inlineToMd(n).replace(/\n+$/, '').trim();
      if (t) blocks.push(t);
      continue;
    }
    loose += n.nodeType === 3 ? n.nodeValue : inlineToMd({ childNodes: [n] });
  }
  pushLoose();
  return blocks.join('\n\n') + '\n';
}

export function countWords(text) {
  const m = text.replace(/\*/g, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return m ? m.length : 0;
}

export class ChapterEditor {
  constructor(el, { onChange }) {
    this.el = el;
    this.onChange = onChange;
    el.setAttribute('spellcheck', 'true');
    el.setAttribute('lang', 'es');
    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* nada */ }

    el.addEventListener('input', () => this.changed());
    el.addEventListener('paste', (e) => this.paste(e));
    el.addEventListener('keydown', (e) => this.keys(e));
  }

  setEditable(on) {
    this.el.contentEditable = on ? 'true' : 'false';
  }

  load(md) {
    this.el.innerHTML = mdToHtml(md);
  }

  markdown() { return htmlToMd(this.el); }

  words() { return countWords(this.el.innerText || ''); }

  changed() {
    if (!this.el.firstChild) this.el.innerHTML = '<p><br></p>';
    this.onChange?.();
  }

  cmd(name) {
    this.el.focus();
    if (name === 'scene') {
      document.execCommand('insertHTML', false, '<hr><p><br></p>');
    } else {
      document.execCommand(name);
    }
    this.changed();
  }

  keys(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'i') { e.preventDefault(); this.cmd('italic'); }
    else if (k === 'b') { e.preventDefault(); this.cmd('bold'); }
  }

  // Al pegar, solo texto: nada de estilos ajenos.
  paste(e) {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain');
    if (!text) return;
    const paras = text.replace(/\r/g, '').split(/\n+/).map((p) => p.trim()).filter(Boolean);
    if (paras.length <= 1) document.execCommand('insertText', false, paras[0] || text);
    else document.execCommand('insertHTML', false, paras.map((p) => `<p>${esc(p)}</p>`).join(''));
    this.changed();
  }

  selectedText() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return '';
    if (!this.el.contains(sel.anchorNode)) return '';
    return sel.toString();
  }
}
