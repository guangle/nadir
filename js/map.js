// Mapa de tramas: un plano de metro.
// Horizontal: orden de lectura (capítulos). Carriles: tiempos o tramas.
// La línea gris une los capítulos en el orden en que se leen: se ven los saltos.
const NS = 'http://www.w3.org/2000/svg';

function s(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) e.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return e;
}

function cut(t, n) { return t.length > n ? t.slice(0, n - 1) + '…' : t; }

export const UNASSIGNED = { id: '', nombre: 'Sin asignar', color: '#b9b1a4', resumen: '' };

export function laneInfo(store, group) {
  const ix = store.index;
  const order = store.order();
  const lanes = [...(group === 'tramas' ? ix.tramas : ix.tiempos)];
  const ids = new Set(lanes.map((l) => l.id));
  const primary = (id) => {
    const c = ix.capitulos[id];
    const v = group === 'tramas' ? (c.tramas || []).find((t) => ids.has(t)) : c.tiempo;
    return v && ids.has(v) ? v : '';
  };
  const member = (id, lid) => {
    const c = ix.capitulos[id];
    if (lid === '') return primary(id) === '';
    return group === 'tramas' ? (c.tramas || []).includes(lid) : c.tiempo === lid;
  };
  if (order.some((id) => primary(id) === '')) lanes.push(UNASSIGNED);
  return { order, lanes, primary, member };
}

export function renderMap(wrap, store, { group, current, onStation, onLane }) {
  const ix = store.index;
  const { order, lanes, primary, member } = laneInfo(store, group);
  if (!order.length) { wrap.innerHTML = '<p class="small">Aún no hay capítulos.</p>'; return; }

  const LEFT = 176; const COL = 46; const TOP = 58; const LANE = 54; const R = 8; const RIGHT = 96;
  const W = LEFT + order.length * COL + RIGHT;
  const H = TOP + lanes.length * LANE + 12;
  const laneY = (lid) => TOP + lanes.findIndex((l) => l.id === lid) * LANE + LANE / 2;
  const colX = (i) => LEFT + i * COL + COL / 2;
  const colorOf = (id) => {
    const c = ix.capitulos[id];
    if (group === 'tiempos') return ix.tramas.find((t) => t.id === (c.tramas || [])[0])?.color;
    return ix.tiempos.find((t) => t.id === c.tiempo)?.color;
  };

  const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'map-svg', role: 'img', 'aria-label': 'Mapa de tramas' });

  // Partes
  let i0 = 0;
  for (const p of ix.partes) {
    if (p.capitulos.length) {
      const x = LEFT + i0 * COL;
      svg.append(s('line', { x1: x, x2: x, y1: 12, y2: H - 6, class: 'map-part' }),
        s('text', { x: x + 6, y: 22, class: 'map-part-label' }, cut(p.titulo, Math.max(6, Math.floor((p.capitulos.length * COL) / 7)))));
    }
    i0 += p.capitulos.length;
  }
  order.forEach((id, i) => svg.append(s('text', { x: colX(i), y: 44, class: 'map-num', 'text-anchor': 'middle' }, String(i + 1))));

  // Carriles
  for (const l of lanes) {
    const y = laneY(l.id);
    const idxs = order.map((id, i) => (member(id, l.id) ? i : -1)).filter((i) => i >= 0);
    const last = idxs.length ? idxs[idxs.length - 1] : -1;
    const gap = order.length - 1 - last;
    const g = s('g', { class: 'map-lane', onclick: () => onLane(l) },
      s('rect', { x: 0, y: y - LANE / 2 + 2, width: LEFT - 8, height: LANE - 4, class: 'map-lane-hit' }),
      s('line', { x1: LEFT, x2: W - RIGHT + 8, y1: y, y2: y, stroke: l.color, class: 'map-track' }),
      s('circle', { cx: 18, cy: y, r: 6, fill: l.color }),
      s('text', { x: 32, y: y + 4, class: 'map-lane-label' }, cut(l.nombre, 19)),
      s('text', { x: W - RIGHT + 16, y: y + 4, class: 'map-gap' }, !idxs.length ? '—' : gap === 0 ? 'en el último' : `hace ${gap} cap.`),
      s('title', {}, `${l.nombre}: ${idxs.length} capítulo(s)`),
    );
    svg.append(g);
  }

  // Recorrido de lectura
  if (order.length > 1) {
    svg.append(s('polyline', { points: order.map((id, i) => `${colX(i)},${laneY(primary(id))}`).join(' '), class: 'map-path' }));
  }

  // Estaciones
  order.forEach((id, i) => {
    const c = ix.capitulos[id];
    const x = colX(i);
    const y = laneY(primary(id));
    if (group === 'tramas') {
      for (const t of (c.tramas || []).slice(1)) {
        if (!lanes.find((l) => l.id === t)) continue;
        const y2 = laneY(t);
        svg.append(s('line', { x1: x, x2: x, y1: y, y2, class: 'map-link' }), s('circle', { cx: x, cy: y2, r: 4, class: 'map-secondary' }));
      }
    }
    const col = colorOf(id);
    const g = s('g', { class: 'map-station' + (id === current ? ' current' : ''), onclick: () => onStation(id), 'data-id': id },
      s('title', {}, `${i + 1}. ${c.titulo}`));
    if (id === current) g.append(s('circle', { cx: x, cy: y, r: R + 6, class: 'map-halo' }));
    g.append(s('circle', { cx: x, cy: y, r: R, fill: col || 'var(--paper)', stroke: col ? 'var(--paper)' : '#8a8275', 'stroke-width': 2 }));
    if (c.estado === 'cerrado') g.append(s('circle', { cx: x, cy: y, r: 3, fill: 'var(--paper)' }));
    svg.append(g);
  });

  wrap.innerHTML = '';
  wrap.append(svg);
  const ci = order.indexOf(current);
  if (ci >= 0) wrap.scrollLeft = Math.max(0, colX(ci) - wrap.clientWidth / 2);
}
