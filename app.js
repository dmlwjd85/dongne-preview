/* 동네방네 당진편 · 살아 있는 판 (임시 시연판)
 * 규칙은 저장소 규칙 엔진(engine.js = dmlwjd85/dongne src/engine 묶음)이 정하고,
 * 이 파일은 판 위에 말·건물 조각을 놓고 움직이는 화면만 맡는다. */
(() => {
'use strict';
const { E, R, botAction, pack, FX, seatColor, esc, charById } = window.DN;
const GEO = window.GEO;
const $ = (id) => document.getElementById(id);
const won = E.won;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lerp = (a, b, u) => a + (b - a) * u;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------- 칸 모양 (판 그림 위에서 찍은 칸 윗면 네 꼭짓점)
const TILES = GEO.tiles.map((t) => {
  const [tl, tr, br, bl] = t.q;
  const u = [(tr[0] - tl[0] + br[0] - bl[0]) / 2, (tr[1] - tl[1] + br[1] - bl[1]) / 2]; // 칸 가로(판 x축)
  const v = [(bl[0] - tl[0] + br[0] - tr[0]) / 2, (bl[1] - tl[1] + br[1] - tr[1]) / 2]; // 칸 세로(판 y축, 앞쪽 +)
  return { c: t.c, q: t.q, u, v, w: Math.hypot(u[0], u[1]), d: Math.hypot(v[0], v[1]), ang: Math.atan2(u[1], u[0]) };
});
const N = TILES.length; // 32
const quadPts = (i, grow = 0) => {
  const t = TILES[i];
  return t.q.map(([x, y]) => {
    const dx = x - t.c[0], dy = y - t.c[1], l = Math.hypot(dx, dy) || 1;
    return `${(x + (dx / l) * grow).toFixed(1)},${(y + (dy / l) * grow).toFixed(1)}`;
  }).join(' ');
};
// 4분면: 0 뒤왼쪽 · 1 뒤오른쪽 · 2 앞왼쪽 · 3 앞오른쪽 (자리마다 자기 분면이 정해져 있어 서로 겹치지 않는다)
// 건물이 선 칸에서는 그 칸 그림의 건물 모양을 피해 미리 계산한 자리(ART slots)에 선다.
const QS = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
const quadPos = (i, q, built = false) => {
  const t = TILES[i], [sx, sy] = QS[q];
  const a = window.ART.tiles[String(i)];
  const [ka, kb] = built && a && a.slots ? a.slots[q] : [0.3, 0.27];
  return [t.c[0] + sx * ka * t.u[0] + sy * kb * t.v[0], t.c[1] + sx * ka * t.u[1] + sy * kb * t.v[1]];
};
const HOME = [2, 3, 0, 1]; // 자리마다 늘 쓰는 분면

// ---------------------------------------------------------------- 사람
const CHARS = ['sejong', 'sunsin', 'yeongsil', 'heojun'];
const NAMES = ['하준', '서윤', '도윤', '지아'];
const colorOf = (seat) => seatColor(CHARS[seat], seat);

// ---------------------------------------------------------------- 상태
const qs = new URLSearchParams(location.search);
let S = null;
let mode = qs.get('mode') === 'direct' ? 'direct' : 'auto';
let speed = Number(qs.get('speed')) || 1;
let gen = 0; // 새 게임·장면마다 올려서 이전 흐름을 멈춘다
let running = false;
let humanResolve = null;
const view = { pos: [0, 0, 0, 0], moving: new Set(), pawnXY: [null, null, null, null] };
const pieces = new Map(); // tile -> {el, key, owner}
const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));

const D = (ms) => ms / speed; // 속도 반영

// ---------------------------------------------------------------- 카메라
const stage = $('stage'), world = $('world');
const VB = { x: 40, y: 70, w: 1975, h: 1950 };
let camZ = null; // null이면 판 전체
function camFit() {
  const W = stage.clientWidth, H = stage.clientHeight;
  return { W, H, s: Math.min(W / VB.w, H / VB.h) };
}
function camApply(ms = 0) {
  const { W, H, s } = camFit();
  let cx = VB.x + VB.w / 2, cy = VB.y + VB.h / 2, sc = s, fy = 0.5;
  if (camZ) {
    const small = W < 700;
    sc = s * (camZ.k ?? (small ? 3.4 : 3.0));
    if (camZ.pt) { [cx, cy] = camZ.pt; fy = small ? 0.42 : 0.46; } else {
      [cx, cy] = TILES[camZ.tile].c;
      cy -= 30;
      fy = small ? 0.34 : 0.36;
    }
  }
  world.style.transition = ms ? `transform ${ms}ms cubic-bezier(.45,.05,.25,1)` : 'none';
  world.style.transform = `translate(${(W / 2 - cx * sc).toFixed(1)}px,${(H * fy - cy * sc).toFixed(1)}px) scale(${sc.toFixed(4)})`;
}
async function zoomTo(tile) {
  if (speed >= 4) return;
  if (camZ && camZ.tile === tile) return;
  camZ = { tile };
  camApply(D(600));
  await sleep(D(600));
}
async function zoomOut() {
  if (!camZ) return;
  camZ = null;
  camApply(D(450));
  await sleep(D(450));
}
window.addEventListener('resize', () => camApply(0));

// ---------------------------------------------------------------- 칸 그림 (판 그림에서 오려 낸 그 칸의 건물 그림)
// 주인 없는 칸: 판 바탕(base.webp)에 건물 그림이 칸 바닥에 눕듯 평면으로 찍혀 있다.
// 땅을 사면: 같은 그림이 칸 앞쪽 바닥선을 축으로 일어서서, 판을 그린 각도 그대로의 입체 건물이 된다.
// 판 그림과 같은 구도로 그린 단계 그림(ART.stages)이 있으면 단계마다 그 그림으로 바뀐다.
const ART = window.ART;
const artOf = (i) => ART.tiles[String(i)] || null;
/** 칸 그림 단계: 동네 0 땅·1 주택·2 아파트·3 호텔·4 랜드마크, 명소는 주인이 가진 명소 수(1~3) */
function look(s, i) {
  const o = s.owners[i];
  if (!o) return null;
  const t = pack.tiles[i];
  if (t.kind === 'spot') {
    const st = Math.min(3, E.spotCount(s, o.owner));
    return { owner: o.owner, rank: st - 1, lm: false, stage: `spot${st}`, pips: st, key: `s${st}-${o.owner}` };
  }
  return { owner: o.owner, rank: o.level, lm: o.level === 4, stage: `lv${Math.min(4, o.level)}`, pips: o.level, key: `t${o.level}-${o.owner}` };
}
/** 단계 그림: 같은 구도 단계 그림이 있으면 그 그림과 자리(box), 없으면 그 칸의 원래 그림 */
function stageOf(i, lk) {
  const st = ART.stages && ART.stages[lk.stage];
  const box = st && st[String(i)];
  return box ? { src: `img/t/${lk.stage}-${i}.webp`, box } : { src: `img/t/o${i}.webp`, box: null };
}
const frontY = (i) => Math.max(...TILES[i].q.map((p) => p[1]));
const backY = (i) => Math.min(...TILES[i].q.map((p) => p[1]));
/** 일어서는 정도 k(0 평면 ~ 1 선 모습)를 판 기울기에 맞춘 변환으로: 바닥선은 그대로 두고 세로만 접었다 편다 */
function standMatrix(a, k) {
  const s = a.s + (1 - a.s) * k;
  return `matrix(1,${((1 - s) * a.tn).toFixed(4)},0,${s.toFixed(4)},0,0)`;
}
function pieceHtml(i, lk) {
  const a = artOf(i);
  const pips = lk.pips > 0 ? `<span class="pips" style="left:${(TILES[i].q[3][0] - a.x + 6).toFixed(1)}px;top:${(TILES[i].q[3][1] - a.y - 4).toFixed(1)}px;--c:${colorOf(lk.owner)}">${'<i></i>'.repeat(Math.min(4, lk.pips))}</span>` : '';
  const g = stageOf(i, lk);
  const [bx, by, bw, bh] = g.box ? [g.box[0] - a.x, g.box[1] - a.y, g.box[2], g.box[3]] : [0, 0, a.w, a.h];
  return `<img class="st" src="${g.src}" alt="" width="${bw}" height="${bh}" style="left:${bx}px;top:${by}px;width:${bw}px;height:${bh}px;transform-origin:${(a.ox - bx).toFixed(1)}px ${(a.oy - by).toFixed(1)}px">${pips}`;
}
function flagHtml(i, owner) {
  const t = TILES[i], [x, y] = t.q[1];
  return `<div class="flag" style="left:${(x - 10).toFixed(1)}px;top:${(y + 6).toFixed(1)}px;--c:${colorOf(owner)};z-index:${Math.round(frontY(i)) + 3}"><i></i><b></b></div>`;
}
const ents = $('ents');
/** 화면의 건물을 판 상태에 맞춘다. how: 칸별 연출 이름 */
async function syncPieces(s, how = {}) {
  const jobs = [];
  for (let i = 0; i < N; i += 1) {
    const lk = look(s, i);
    const cur = pieces.get(i);
    if (!lk && cur) { jobs.push(sinkPiece(i, cur)); pieces.delete(i); continue; }
    if (!lk || !artOf(i)) continue;
    if (cur && cur.key === lk.key) continue;
    const a = artOf(i);
    const el = document.createElement('div');
    el.className = 'piece' + (lk.lm ? ' lm' : '');
    el.dataset.tile = String(i);
    el.style.cssText = `left:${a.x}px;top:${a.y}px;width:${a.w}px;height:${a.h}px;z-index:${Math.round(backY(i)) - 2}`; // 칸 그림은 그 칸에 선 말보다 아래
    el.innerHTML = pieceHtml(i, lk);
    const fl = document.createElement('div'); fl.innerHTML = flagHtml(i, lk.owner); const flag = fl.firstChild;
    ents.appendChild(el); ents.appendChild(flag);
    const kind = how[i] ?? (cur ? (lk.rank > cur.rank ? 'up' : lk.rank < cur.rank ? 'down' : 'swap') : 'rise');
    pieces.set(i, { el, flag, key: lk.key, rank: lk.rank, owner: lk.owner });
    jobs.push(animatePiece(i, el, kind, cur, lk));
  }
  drawMarks(s);
  await Promise.all(jobs);
}
/** 일어서기 연출: 깨끗한 칸을 깔고(평면 그림 가리기), 그림이 바닥선을 축으로 일어선다 */
function riseFrames(a) {
  return [
    { transform: standMatrix(a, 0), filter: 'saturate(.8) brightness(1.04)', offset: 0 },
    { transform: standMatrix(a, 1.1), filter: 'none', offset: 0.55 },
    { transform: standMatrix(a, 0.95), offset: 0.74 },
    { transform: standMatrix(a, 1.02), offset: 0.88 },
    { transform: standMatrix(a, 1), filter: 'none', offset: 1 },
  ];
}
function cleanUnder(i, el) {
  const a = artOf(i);
  const c = document.createElement('img');
  c.className = 'clean'; c.src = `img/t/c${i}.webp`; c.alt = ''; c.width = a.w; c.height = a.h;
  el.prepend(c);
  return c;
}
function animatePiece(i, el, kind, old, lk) {
  const a = artOf(i);
  const img = el.querySelector('img.st');
  const fast = speed >= 4;
  const dur = D(kind === 'rise' ? 950 : 750);
  const done = [];
  if (old) done.push(old.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: D(260), delay: D(180), fill: 'forwards' }).finished.then(() => { old.el.remove(); old.flag.remove(); }));
  if (kind === 'rise') {
    const c = cleanUnder(i, el);
    c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: D(140), fill: 'backwards' });
    done.push(img.animate(riseFrames(a), { duration: dur, easing: 'cubic-bezier(.25,.7,.3,1)', fill: 'backwards' }).finished.then(() => c.remove()));
    if (!fast) dust(i, 10, D(1000));
  } else if (kind === 'up' || kind === 'swap') {
    const c = cleanUnder(i, el);
    done.push(img.animate([
      { transform: standMatrix(a, 0.72), opacity: 0.2 },
      { transform: standMatrix(a, 1.08), opacity: 1, offset: 0.55 },
      { transform: standMatrix(a, 0.97), offset: 0.78 },
      { transform: standMatrix(a, 1), opacity: 1 },
    ], { duration: dur, delay: D(120), easing: 'cubic-bezier(.25,.7,.3,1)', fill: 'backwards' }).finished.then(() => c.remove()));
    if (!fast) dust(i, 7 + lk.rank * 2, D(900));
  } else if (kind === 'down') {
    done.push(img.animate([{ transform: standMatrix(a, 0.85), opacity: 0.3 }, { transform: standMatrix(a, 1), opacity: 1 }], { duration: dur, fill: 'backwards' }).finished);
  }
  return Promise.all(done);
}
/** 땅을 잃으면 그림이 다시 칸 바닥에 눕는다 */
function sinkPiece(i, cur) {
  const a = artOf(i);
  const img = cur.el.querySelector('img.st');
  const c = cleanUnder(i, cur.el);
  cur.flag.remove();
  cur.el.querySelectorAll('.pips').forEach((p) => p.remove());
  return img.animate([{ transform: standMatrix(a, 1), opacity: 1 }, { transform: standMatrix(a, 0), opacity: 0.85 }], { duration: D(650), fill: 'forwards', easing: 'ease-in' })
    .finished.then(() => c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: D(220), fill: 'forwards' }).finished).then(() => cur.el.remove());
}
/** 먼지·흙 연기 (칸 테두리에서 바깥으로 번진다) */
function dust(i, n, dur) {
  const t = TILES[i];
  const d = document.createElement('div');
  d.className = 'dust';
  d.style.left = `${t.c[0]}px`; d.style.top = `${t.c[1]}px`; d.style.zIndex = String(Math.round(t.c[1] + t.d));
  let h = '';
  for (let k = 0; k < n; k += 1) {
    const a = (k / n) * Math.PI * 2 + 0.3;
    const x = Math.cos(a) * t.w * 0.5, y = Math.sin(a) * t.d * 0.5;
    const sz = 26 + ((k * 37) % 20);
    h += `<i style="width:${sz}px;height:${sz}px;left:${x.toFixed(1)}px;top:${y.toFixed(1)}px" data-a="${a.toFixed(3)}"></i>`;
  }
  d.innerHTML = h;
  ents.appendChild(d);
  d.querySelectorAll('i').forEach((el) => {
    const a = Number(el.dataset.a);
    el.animate([
      { transform: 'translate(-50%,-50%) scale(.3)', opacity: 0.95 },
      { transform: `translate(calc(-50% + ${(Math.cos(a) * 46).toFixed(1)}px),calc(-50% + ${(Math.sin(a) * 26 - 18).toFixed(1)}px)) scale(1.5)`, opacity: 0 },
    ], { duration: dur, easing: 'cubic-bezier(.1,.6,.3,1)', fill: 'forwards' });
  });
  setTimeout(() => d.remove(), dur + 60);
}
function drawMarks(s, pulse = null) {
  let h = '';
  for (let i = 0; i < N; i += 1) {
    const o = s.owners[i];
    if (!o) continue;
    const c = colorOf(o.owner);
    h += `<polygon class="ownfill" points="${quadPts(i, 8)}" fill="${c}"/><polygon class="own" points="${quadPts(i, 8)}" stroke="${c}"/>`;
  }
  if (pulse !== null) h += `<polygon class="pulse" points="${quadPts(pulse, 6)}"/>`;
  $('marks').innerHTML = h;
}
let pulseTile = null;

// ---------------------------------------------------------------- 말
const pawnEls = [];
function makePawns() {
  ents.querySelectorAll('.pawn').forEach((e) => e.remove());
  pawnEls.length = 0;
  for (let k = 0; k < 4; k += 1) {
    const el = document.createElement('div');
    el.className = 'pawn';
    el.dataset.seat = String(k);
    el.innerHTML = `<div class="sh"></div><img src="img/${CHARS[k]}-front.webp" alt="${NAMES[k]}">`;
    ents.appendChild(el);
    pawnEls.push(el);
  }
}
function setPawn(k, x, y, lift = 0) {
  const el = pawnEls[k];
  view.pawnXY[k] = [x, y];
  el.style.left = `${x.toFixed(1)}px`;
  el.style.top = `${y.toFixed(1)}px`;
  el.style.zIndex = String(Math.round(y) + 1);
  el.querySelector('img').style.transform = `translate(-50%,${(-lift).toFixed(1)}px)`;
}
/** 칸에 서 있는 말 자리: 사람마다 자기 분면 */
const isBuilt = (s, tile) => !!pieces.get(tile) || !!(s && s.owners[tile]);
function slotsFor(s, tile, seats) {
  const out = new Map();
  seats.forEach((k) => out.set(k, HOME[k]));
  return out;
}
function layoutPawns(s, animate = true) {
  const by = new Map();
  for (let k = 0; k < 4; k += 1) {
    if (view.moving.has(k)) continue;
    const t = view.pos[k];
    if (!by.has(t)) by.set(t, []);
    by.get(t).push(k);
  }
  for (const [t, seats] of by) {
    const sl = slotsFor(s, t, seats);
    for (const k of seats) {
      const [x, y] = quadPos(t, sl.get(k), isBuilt(s, t));
      const el = pawnEls[k];
      if (animate && view.pawnXY[k]) {
        el.style.transition = `left ${D(260)}ms ease, top ${D(260)}ms ease`;
        setTimeout(() => { el.style.transition = ''; }, D(300));
      }
      setPawn(k, x, y);
    }
  }
  for (let k = 0; k < 4; k += 1) {
    pawnEls[k].classList.toggle('out', !!s && !s.players[k].alive);
    pawnEls[k].classList.toggle('turn', !!s && s.turn === k && !s.winner);
  }
}
function animFrames(ms, fn) {
  return new Promise((res) => {
    const t0 = performance.now();
    const tick = (now) => {
      const u = clamp((now - t0) / ms);
      fn(u);
      if (u < 1) requestAnimationFrame(tick); else res();
    };
    requestAnimationFrame(tick);
  });
}
async function movePawn(s, k, from, to, opt = {}) {
  view.moving.add(k);
  layoutPawns(s, true); // 남은 사람들 자리 정리
  const q = HOME[k];
  const steps = [];
  if (opt.jump) steps.push(to);
  else if (opt.back) { let i = from; while (i !== to) { i = (i - 1 + N) % N; steps.push(i); } }
  else { let i = from; while (i !== to) { i = (i + 1) % N; steps.push(i); } }
  let cur = view.pawnXY[k] ?? quadPos(from, q, isBuilt(s, from));
  const per = opt.jump ? D(700) : D(Math.max(150, 300 - steps.length * 8));
  for (const st of steps) {
    const target = quadPos(st, q, isBuilt(s, st));
    const a = cur;
    const H = opt.jump ? 140 : 22;
    await animFrames(per, (u) => {
      const e = u < .5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
      setPawn(k, lerp(a[0], target[0], e), lerp(a[1], target[1], e), 4 * H * u * (1 - u));
    });
    cur = target;
    view.pos[k] = st;
  }
  view.moving.delete(k);
  view.pos[k] = to;
  layoutPawns(s, true);
  await sleep(D(120));
}

// ---------------------------------------------------------------- 도착 연출: 지도 구역 → 칸 (규칙 계산은 기다리기만 하고 건드리지 않는다)
const REGIONS = window.REGIONS || {};
const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const fxl = $('fxl');
/** 판 그림 일부를 오려 낸 조각 (지도 구역·빈 칸을 솟게 할 때 쓴다) */
function baseCut(x0, y0, w, h, clip) {
  const el = document.createElement('div');
  el.className = 'cut';
  el.style.cssText = `left:${x0.toFixed(1)}px;top:${y0.toFixed(1)}px;width:${w.toFixed(1)}px;height:${h.toFixed(1)}px;background-position:${(-x0).toFixed(1)}px ${(-y0).toFixed(1)}px;clip-path:${clip}`;
  return el;
}
function mapHighlight(reg) {
  const [x, y] = reg.c, r = reg.r;
  const g = document.createElement('div');
  g.className = 'mapfx';
  g.innerHTML = `<svg viewBox="0 0 2048 2048" aria-hidden="true"><defs><filter id="mglow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter></defs>
    <path class="mdim" fill-rule="evenodd" d="M0 0H2048V2048H0Z M${x - r * 1.25} ${y}a${r * 1.25} ${r * 1.18} 0 1 0 ${r * 2.5} 0a${r * 1.25} ${r * 1.18} 0 1 0 ${-r * 2.5} 0Z"/>
    <ellipse class="mglow" cx="${x}" cy="${y}" rx="${r * 1.25}" ry="${r * 1.18}" filter="url(#mglow)"/>
    <ellipse class="mring" cx="${x}" cy="${y}" rx="${r * 1.25}" ry="${r * 1.18}"/>
    <ellipse class="mring2" cx="${x}" cy="${y}" rx="${r * 1.36}" ry="${r * 1.29}"/></svg>`;
  const R = r * 1.12;
  const shadow = document.createElement('div');
  shadow.className = 'mshadow';
  shadow.style.cssText = `left:${(x - R).toFixed(1)}px;top:${(y - R * 0.95).toFixed(1)}px;width:${(2 * R).toFixed(1)}px;height:${(1.9 * R).toFixed(1)}px`;
  const cut = baseCut(x - R, y - R, 2 * R, 2 * R, 'ellipse(50% 47% at 50% 50%)');
  cut.classList.add('mpop');
  cut.style.transformOrigin = '50% 100%';
  const lab = document.createElement('div');
  lab.className = 'mlabel';
  lab.style.cssText = `left:${x}px;top:${(y - R * 1.15).toFixed(1)}px`;
  lab.textContent = (reg.name || '').replace(/\(.*\)/, '');
  g.append(shadow, cut, lab);
  fxl.appendChild(g);
  return { g, cut, shadow, lab, R };
}
async function arriveFx(s, tile) {
  const reg = REGIONS[String(tile)];
  const reduce = reduceMotion();
  const small = stage.clientWidth < 700;
  let hl = null;
  if (reg) {
    if (!reduce && speed < 4) { camZ = { pt: reg.c, k: small ? 2.5 : 2.2 }; camApply(D(480)); await sleep(D(480)); }
    hl = mapHighlight(reg);
    hl.g.animate([{ opacity: 0 }, { opacity: 1 }], { duration: D(reduce ? 120 : 200), fill: 'backwards' });
    if (!reduce) {
      const up = -hl.R * 0.22;
      hl.cut.animate([
        { transform: 'translateY(0) scale(1)', filter: 'drop-shadow(0 0 0 rgba(0,0,0,0))' },
        { transform: `translateY(${(up * 1.5).toFixed(1)}px) scale(1.2)`, filter: 'drop-shadow(0 22px 14px rgba(0,0,0,.55))', offset: 0.5 },
        { transform: `translateY(${(up * 0.8).toFixed(1)}px) scale(1.1)`, offset: 0.75 },
        { transform: `translateY(${up.toFixed(1)}px) scale(1.13)`, filter: 'drop-shadow(0 16px 10px rgba(0,0,0,.5))' },
      ], { duration: D(560), easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' });
      hl.shadow.animate([{ opacity: 0, transform: 'scale(.7)' }, { opacity: 1, transform: 'none' }], { duration: D(460), fill: 'forwards' });
      hl.lab.animate([{ opacity: 0, transform: 'translate(-50%,-60%)' }, { opacity: 1, transform: 'translate(-50%,-100%)' }], { duration: D(380), delay: D(200), fill: 'both' });
    }
    await sleep(D(reduce ? 260 : 640));
    if (!reduce && speed < 4) {
      hl.cut.animate([{ transform: `translateY(${(-hl.R * 0.22).toFixed(1)}px) scale(1.13)` }, { transform: 'none' }], { duration: D(260), fill: 'forwards', easing: 'ease-in' });
    }
  }
  if (!reduce) await zoomTo(tile);
  if (hl) { const g = hl.g; g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: D(260), fill: 'forwards' }).finished.then(() => g.remove()); }
  await tilePop(tile, reduce);
}
/** 도착한 칸이 톡 솟았다가 통통 자리 잡는다 */
async function tilePop(i, reduce) {
  const t = TILES[i];
  const dur = D(reduce ? 200 : 540);
  const glow = document.createElement('div');
  glow.className = 'tfx';
  glow.innerHTML = `<svg viewBox="0 0 2048 2048" aria-hidden="true"><polygon class="tring" points="${quadPts(i, 10)}"/></svg>`;
  fxl.appendChild(glow);
  glow.animate([{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }], { duration: dur * 1.6, fill: 'forwards' }).finished.then(() => glow.remove());
  if (reduce) { await sleep(dur); return; }
  const cur = pieces.get(i);
  const corner = cornerEls.get(i);
  const bounce = (lift) => [
    { translate: '0 0', scale: '1' },
    { translate: `0 ${-lift}px`, scale: '1.12', offset: 0.42 },
    { translate: `0 ${(lift * 0.12).toFixed(1)}px`, scale: '.97', offset: 0.7 },
    { translate: `0 ${(-lift * 0.15).toFixed(1)}px`, scale: '1.02', offset: 0.86 },
    { translate: '0 0', scale: '1' },
  ];
  if (cur) {
    await cur.el.animate(bounce(14), { duration: dur, easing: 'cubic-bezier(.3,.7,.3,1)' }).finished;
    return;
  }
  const xs = t.q.map((p) => p[0]), ys = t.q.map((p) => p[1]);
  const pad = 14, x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad, w = Math.max(...xs) - x0 + pad, h = Math.max(...ys) - y0 + pad + 10;
  const poly = t.q.map(([x, y]) => { const dx = x - t.c[0], dy = y - t.c[1], l = Math.hypot(dx, dy); return `${(x + dx / l * 9 - x0).toFixed(1)}px ${(y + dy / l * 9 + 6 - y0).toFixed(1)}px`; }).join(',');
  const cut = baseCut(x0, y0, w, h, `polygon(${poly})`);
  cut.style.zIndex = String(Math.round(Math.min(...ys)) - 1);
  cut.style.transformOrigin = '50% 85%';
  const holder = document.createElement('div'); holder.className = 'tpop'; holder.style.zIndex = cut.style.zIndex;
  holder.appendChild(cut);
  if (corner) holder.appendChild(corner.cloneNode(true)).style.cssText += ';position:absolute';
  ents.appendChild(holder);
  if (corner) corner.style.visibility = 'hidden';
  const kids = [...holder.children];
  await Promise.all(kids.map((k) => k.animate(bounce(12), { duration: dur, easing: 'cubic-bezier(.3,.7,.3,1)' }).finished));
  holder.remove();
  if (corner) corner.style.visibility = '';
}

// ---------------------------------------------------------------- 네 귀퉁이 칸 (그림이 들어오기 전까지 금선 문양)
const CORNERS = { 0: ['출발', '월급 받는 곳'], 8: ['무인도', '난지도'], 16: ['축제', '기지시줄다리기'], 24: ['여행', '서해대교'] };
const cornerEls = new Map();
function makeCorners() {
  for (const [k, [name, sub]] of Object.entries(CORNERS)) {
    const i = Number(k), t = TILES[i];
    const img = ART.corners && ART.corners[k];
    const el = document.createElement('div');
    el.className = 'corner' + (img ? ' art' : '');
    el.dataset.tile = k;
    el.style.cssText = `left:${t.c[0]}px;top:${t.c[1]}px;width:${t.w.toFixed(1)}px;height:${t.d.toFixed(1)}px;transform:translate(-50%,-50%) rotate(${(t.ang * 180 / Math.PI).toFixed(2)}deg);z-index:${Math.round(backY(i))}`;
    el.innerHTML = img ? '' : `<i class="c1"></i><i class="c2"></i><b>${esc(name)}</b><small>${esc(sub)}</small>`;
    $('corners').appendChild(el);
    cornerEls.set(i, el);
  }
}

// ---------------------------------------------------------------- 땅 문서 + 계약 완료 도장 (산 뒤에 칸 그림이 일어선다)
async function deedFx(s, plan, prev) {
  const t = pack.tiles[plan.tile];
  const p = s.players[plan.seat];
  const paid = Math.max(0, prev.players[plan.seat].cash - p.cash);
  const reduce = reduceMotion();
  const d = document.createElement('div');
  d.className = 'deed';
  d.innerHTML = `<div class="paper"><small class="hd">토 지 문 서</small><h3>${esc(t.name)}</h3>
    <dl><div><dt>값</dt><dd>${won(paid || t.price || 0)}</dd></div><div><dt>산 사람</dt><dd>${esc(p.name)} · ${esc(charById(CHARS[plan.seat])?.name ?? '')}</dd></div><div><dt>때</dt><dd>${s.round}번째 턴</dd></div></dl>
    <p class="foot">위 땅을 사고팔기로 서로 약속함</p>
    <span class="bleed"></span><span class="seal"><em>계약</em><em>완료</em></span></div>`;
  stage.appendChild(d);
  const paper = d.querySelector('.paper'), seal = d.querySelector('.seal'), bleed = d.querySelector('.bleed');
  const f = (ms) => D(reduce ? Math.min(ms, 160) : ms);
  paper.animate([{ opacity: 0, transform: 'translateY(18px) scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: f(260), fill: 'backwards', easing: 'ease-out' });
  await sleep(f(300));
  if (reduce) { seal.style.opacity = '1'; bleed.style.opacity = '.32'; }
  else {
    await seal.animate([
      { opacity: 0, transform: 'rotate(-12deg) translateY(-90px) scale(2.4)' },
      { opacity: 1, transform: 'rotate(-8deg) scale(.9)', offset: 0.82 },
      { opacity: 1, transform: 'rotate(-8deg) scale(1)' },
    ], { duration: f(240), easing: 'cubic-bezier(.6,0,.9,.6)', fill: 'forwards' }).finished;
    paper.animate([{ transform: 'none' }, { transform: 'translate(-4px,3px) rotate(-.4deg)' }, { transform: 'translate(3px,-2px) rotate(.3deg)' }, { transform: 'translate(-1px,1px)' }, { transform: 'none' }], { duration: f(260) });
    stage.animate([{ transform: 'none' }, { transform: 'translate(-2px,2px)' }, { transform: 'none' }], { duration: f(160) });
    bleed.animate([{ opacity: 0, transform: 'rotate(-8deg) scale(.7)' }, { opacity: 0.34, transform: 'rotate(-8deg) scale(1.12)' }], { duration: f(520), fill: 'forwards', easing: 'ease-out' });
  }
  await sleep(f(720));
  await d.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(40px) scale(.6)' }], { duration: f(320), fill: 'forwards', easing: 'ease-in' }).finished;
  d.remove();
}

// ---------------------------------------------------------------- 옆 패널
function playersHtml(s) {
  return s.players.map((p, k) => {
    const n = E.ownedBy(s, k).length;
    const st = !p.alive ? '파산' : p.island ? `무인도 ${p.island}` : `${pack.tiles[p.pos].name}`;
    return `<div class="pc${s.turn === k && !s.winner ? ' on' : ''}${p.alive ? '' : ' dead'}" style="--c:${colorOf(k)}" data-seat="${k}">
      <div class="ph"><img src="img/${CHARS[k]}-front.webp" alt=""></div>
      <div class="tx"><b>${esc(p.name)}${mode === 'direct' && k === 0 ? ' (나)' : ''}</b><small>${esc(charById(CHARS[k])?.name ?? '')} · 땅 ${n}곳 · ${esc(st)}</small><span class="cash">${won(p.cash)}</span></div></div>`;
  }).join('');
}
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const dieHtml = (v, roll = false) => { let i = ''; for (let k = 0; k < 9; k += 1) i += `<i class="${v && PIPS[v].includes(k) ? 'on' : ''}${v === 1 ? ' red' : ''}"></i>`; return `<div class="die${roll ? ' roll' : ''}">${i}</div>`; };
let lastDice = null;
function turnHtml(s, rolling = null) {
  const k = s.winner ? s.winner.seats[0] : s.turn;
  const p = s.players[k];
  const d = rolling ?? lastDice;
  const dice = d ? d.map((v) => dieHtml(v, !!rolling)).join('') : dieHtml(0) + dieHtml(0);
  const sum = d && !rolling ? `${d.reduce((a, b) => a + b, 0)}칸` : '';
  return `<div class="who"><small>${s.round}번째 턴 / ${s.turnLimit}턴 · 이번 차례</small>${esc(p.name)} · ${esc(charById(CHARS[k])?.name ?? '')}</div><div class="dice">${dice}</div><b>${sum}</b>`;
}
function renderSide(s) {
  $('players').innerHTML = playersHtml(s);
  $('turn').innerHTML = turnHtml(s);
  $('log').innerHTML = s.log.slice(-6).reverse().map((l) => `<li>${esc(l)}</li>`).join('');
}
function delta(seat, amount) {
  if (!amount) return;
  const card = $('players').querySelector(`.pc[data-seat="${seat}"]`);
  if (!card) return;
  const b = document.createElement('span');
  b.className = `delta ${amount < 0 ? 'm' : 'p'}`;
  b.textContent = `${amount < 0 ? '−' : '+'}${won(Math.abs(amount))}`;
  card.appendChild(b);
  setTimeout(() => b.remove(), 1700);
}
function caption(html, ms = 0) {
  const c = $('cap');
  if (!html) { c.hidden = true; return; }
  c.innerHTML = html; c.hidden = false;
  if (ms) setTimeout(() => { if (c.innerHTML === html) c.hidden = true; }, ms);
}

// ---------------------------------------------------------------- 소개 카드·구매 연출 (저장소 연출 코드 fx.ts 그대로)
const dock = $('dock');
const faceFix = (html, char) => html.replace(/<b class="fx-face">[^<]*<\/b>/, `<b class="fx-face pt" style="background-image:url(img/${char}-cheer.webp)"></b>`);
function showArrive(s, tile, seat) {
  dock.innerHTML = FX.cardHtml(FX.cardInfo(pack, s, tile), { arrivedName: s.players[seat].name, closable: false });
}
function showPurchase(s, plan) {
  const color = colorOf(plan.seat);
  const c = FX.cheerOf(s, plan);
  const card = FX.cardHtml(FX.cardInfo(pack, s, plan.tile), { banner: esc(FX.purchaseBanner(plan, s.players[plan.seat].name)), gold: true, closable: false });
  dock.innerHTML = (faceFix(FX.bubbleHtml(c.char, c.name, c.text, color), CHARS[plan.seat]) + card).replace(/🎉\s*/g, '');
}
function hideDock() { dock.innerHTML = ''; }
function burst(s, plan) {
  const t = TILES[plan.tile];
  const color = colorOf(plan.seat);
  const it = FX.intensity(plan.level);
  const sparks = FX.sparkSpecs(plan.seq + plan.tile, plan.level, color).map((p) =>
    `<i class="fx-spark ${p.shape}" style="--dx:${(p.dx * .55).toFixed(2)}cqw;--dy:${(p.dy * .55).toFixed(2)}cqw;--sz:${(p.size * .7).toFixed(2)}cqw;--r:${p.rot}deg;--t:${p.delay.toFixed(2)}s;--k:${p.color}"></i>`).join('');
  const lk = look(s, plan.tile);
  const top = lk && artOf(plan.tile) ? t.c[1] - artOf(plan.tile).y : 80;
  const lay = document.createElement('div');
  lay.className = `fx-layer buy lv${plan.level}`;
  lay.style.cssText = `--el:0s;animation-duration:${D(1000)}ms`;
  lay.innerHTML = `<svg viewBox="0 0 2048 2048"><polygon class="fx-ring" points="${quadPts(plan.tile, 8)}"/><polygon class="fx-gold" points="${quadPts(plan.tile, 8)}" style="stroke-width:7"/><polygon class="fx-gold2" points="${quadPts(plan.tile, 16)}" style="stroke-width:3"/></svg>
    <div class="fx-at" style="left:${t.c[0]}px;top:${t.c[1] - 20}px">${sparks}</div>
    <div class="fx-at" style="left:${t.c[0]}px;top:${(t.c[1] - top - 6).toFixed(1)}px"><span class="fx-stamp" style="--c:${color};--z:${(it.stampSize * 1.25).toFixed(2)}">${esc(it.stamp)}</span></div>`;
  if (speed > 1) lay.querySelectorAll('*').forEach((e) => { e.style.animationDuration = ''; });
  $('fxl').appendChild(lay);
  return lay;
}
function chanceHtml(id) {
  const c = pack.chance.find((x) => x.id === id);
  if (!c) return '';
  return `<div class="chance${c.good ? '' : ' bad'}"><b>찬스 카드 ${c.id}번</b><h4>${esc(c.title)}</h4><p>${esc(c.effect)}</p></div>`;
}

// ---------------------------------------------------------------- 한 행동 적용 + 화면 연출
async function apply(actor, action, myGen) {
  let r = E.act(S, actor, action);
  if (!r.ok) {
    const t = E.timeoutAction(S);
    r = t ? E.act(S, actor, t) : r;
    if (!r.ok) { errors.push(`엔진 거절: ${r.error}`); console.error(r.error); return false; }
  }
  const prev = S, next = r.state;
  S = next;
  await playEvents(prev, next, myGen);
  return true;
}
async function playEvents(prev, next, myGen) {
  const evs = next.events;
  const plan = FX.planFx(pack, next, evs);
  const lastMove = [...evs].reverse().find((x) => x.type === 'move');
  const how = {};
  for (const e of evs) {
    if (myGen !== gen) return;
    switch (e.type) {
      case 'dice': {
        $('turn').innerHTML = turnHtml(next, [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)].slice(0, e.dice.length));
        await sleep(D(speed >= 4 ? 120 : 420));
        lastDice = e.dice;
        $('turn').innerHTML = turnHtml(next);
        await sleep(D(160));
        break;
      }
      case 'move':
        await movePawn(next, e.seat, view.pos[e.seat], e.to, { back: e.back, jump: e.jump });
        if (e === lastMove && myGen === gen) await arriveFx(next, e.to);
        break;
      case 'salary': renderSide(next); delta(e.seat, e.amount); break;
      case 'toll': renderSide(next); delta(e.seat, -e.amount); delta(e.owner, e.amount); caption(`${esc(next.players[e.seat].name)} → ${esc(next.players[e.owner].name)} 통행료 <em>${won(e.amount)}</em>`, D(1400)); await sleep(D(500)); break;
      case 'pay': renderSide(next); delta(e.seat, -e.amount); break;
      case 'taxPool': renderSide(next); delta(e.seat, e.amount); break;
      case 'chance':
        dock.innerHTML = chanceHtml(e.card);
        await sleep(D(speed >= 4 ? 500 : 1500));
        hideDock();
        break;
      case 'festival': caption(`축제가 <em>${esc(pack.tiles[e.tile].name)}</em>에서 열려요 (통행료 2배)`, D(1500)); break;
      case 'sell': renderSide(next); delta(e.seat, e.amount); break;
      case 'tradeDone': how[e.tile] = 'swap'; break;
      case 'bankrupt': caption(`${esc(next.players[e.seat].name)}님 파산!`, D(1600)); break;
      default: break;
    }
  }
  if (myGen !== gen) return;
  // 도착: 확대 + 소개 카드
  if (plan && plan.kind === 'arrive') {
    pulseTile = plan.tile;
    drawMarks(next, pulseTile);
    await zoomTo(plan.tile);
    showArrive(next, plan.tile, plan.seat);
    renderSide(next);
    if (!FX.holdsFor(next, plan.tile)) {
      await sleep(D(FX.arriveMs(!(mode === 'direct' && plan.seat === 0))));
      hideDock(); pulseTile = null; drawMarks(next);
      await zoomOut();
    }
  }
  // 구매·짓기: 땅 조각이 솟고 건물이 자란다
  if (plan && plan.kind === 'purchase') {
    pulseTile = null;
    await zoomTo(plan.tile);
    const isDeal = plan.how === 'buy' || plan.how === 'trade';
    if (isDeal) await deedFx(next, plan, prev);
    if (myGen !== gen) return;
    const lay = burst(next, plan);
    if (isDeal) lay.classList.add('deal');
    showPurchase(next, plan);
    renderSide(next);
    delta(plan.seat, next.players[plan.seat].cash - prev.players[plan.seat].cash);
    if (plan.level >= 2 && speed < 4 && !reduceMotion()) stage.animate([{ transform: 'none' }, { transform: 'translate(-3px,2px)' }, { transform: 'translate(3px,-2px)' }, { transform: 'none' }], { duration: 260, iterations: 2 });
    await syncPieces(next, how);
    layoutPawns(next, true);
    await sleep(D(Math.max(600, FX.purchaseMs(plan.level) - 900)));
    lay.remove();
    hideDock();
    await zoomOut();
  } else {
    if (!(plan && plan.kind === 'arrive' && FX.holdsFor(next, plan.tile))) { hideDock(); pulseTile = null; await zoomOut(); }
    await syncPieces(next, how);
    layoutPawns(next, true);
  }
  drawMarks(next, pulseTile);
  renderSide(next);
}

// ---------------------------------------------------------------- 사람 차례 단추
function humanButtons(s) {
  const pend = s.pending, p = s.players[pend.actor];
  const t = pend.tile !== undefined ? pack.tiles[pend.tile] : null;
  const B = (label, act, cls = '', dis = false) => `<button class="${cls}" data-a='${JSON.stringify(act)}' ${dis ? 'disabled' : ''}>${label}</button>`;
  switch (pend.kind) {
    case 'roll': return `<p>내 차례예요.</p><div class="btns">${B(`주사위 굴리기${p.oneDie ? ' (1개)' : ''}`, { type: 'roll' }, 'primary')}</div>`;
    case 'island': return `<p>무인도에 갇혔어요. 더블이 나오면 바로 나가요.</p><div class="btns">${p.ticket ? B('탈출권 쓰기', { type: 'ticket' }) : ''}${B(`뱃삯 ${won(R.ISLAND_FARE)} 내기`, { type: 'payIsland' }, '', p.cash < R.ISLAND_FARE)}${B('굴리기', { type: 'roll' }, 'primary')}</div>`;
    case 'buy': {
      const price = t.price ?? 0;
      return `<p><b>${esc(t.name)}</b>을(를) 살까요?</p><div class="btns">${B(`${t.kind === 'spot' ? '명소' : '땅만'} 사기 ${won(price)}`, { type: 'buy', option: 'land' }, 'primary', p.cash < price)}${t.kind === 'land' ? B(`땅+주택 ${won(price * 1.5)}`, { type: 'buy', option: 'house' }, '', p.cash < price * 1.5) : ''}${B('안 사기', { type: 'buy', option: 'skip' }, 'ghost')}</div>`;
    }
    case 'build': {
      const o = s.owners[pend.tile], next = o.level + 1;
      return `<p><b>${esc(t.name)}</b>에 투자할까요?</p><div class="btns">${B(`${R.LEVEL_NAMES[next]} 짓기 ${won(E.buildCost(s, pend.tile, next))}`, { type: 'build', yes: true }, 'primary')}${B('그만두기', { type: 'build', yes: false }, 'ghost')}</div>`;
    }
    case 'tradeOffer': return `<p><b>${esc(t.name)}</b>을(를) 흥정해 볼까요? (최소 ${won(E.tileValue(s, pend.tile))})</p><div class="btns">${B(`${won(E.tileValue(s, pend.tile))}에 사자고 하기`, { type: 'trade', price: E.tileValue(s, pend.tile) }, '', p.cash < E.tileValue(s, pend.tile))}${B('안 할래요', { type: 'noTrade' }, 'primary')}</div>`;
    case 'tradeOwner': return `<p>${esc(s.players[pend.buyer].name)}님이 내 땅 <b>${esc(t.name)}</b>을(를) ${won(pend.price)}에 사고 싶대요.</p><div class="btns">${B('팔기', { type: 'answer', reply: 'accept' })}${B('거절', { type: 'answer', reply: 'reject' }, 'primary')}</div>`;
    case 'tradeBuyer': return `<p>${esc(s.players[pend.owner].name)}님이 ${won(pend.price)}을(를) 불렀어요.</p><div class="btns">${B('그 값에 사기', { type: 'answer', reply: 'accept' })}${B('안 사기', { type: 'answer', reply: 'reject' }, 'primary')}</div>`;
    default: return `<p>${({ travel: '여행 칸이에요.', festival: '축제를 열 내 땅을 골라요.', pickSpot: '갈 명소를 골라요.', raise: '돈이 모자라 땅을 팔아야 해요.' })[pend.kind] ?? ''}</p><div class="btns">${B('추천대로 하기', botAction(s, pend.actor), 'primary')}</div>`;
  }
}
function askHuman() {
  return new Promise((res) => {
    $('act').innerHTML = humanButtons(S);
    humanResolve = res;
  });
}
$('act').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-a]');
  if (!b || !humanResolve) return;
  const r = humanResolve; humanResolve = null;
  $('act').innerHTML = '<p class="muted">…</p>';
  r(JSON.parse(b.dataset.a));
});

// ---------------------------------------------------------------- 진행
async function loop() {
  const my = gen;
  if (running) return;
  running = true;
  try {
    let n = 0;
    while (my === gen && S && !S.winner && S.pending) {
      const actor = S.pending.actor;
      let action;
      if (mode === 'direct' && actor === 0) {
        action = await askHuman();
        if (my !== gen) break;
      } else {
        $('act').innerHTML = `<p class="muted">${esc(S.players[actor].name)}님(AI)이 생각 중…</p>`;
        await sleep(D(S.pending.kind === 'roll' ? 350 : 500));
        if (my !== gen) break;
        action = botAction(S, actor);
      }
      const ok = await apply(actor, action, my);
      if (!ok) break;
      n += 1;
      window.__dn.actions = (window.__dn.actions || 0) + 1;
    }
    if (my === gen && S && S.winner) showWin(S);
  } finally {
    if (my === gen) running = false;
  }
}
function showWin(s) {
  const reason = { bankrupt: '다른 사람이 모두 파산', monopoly: '같은 색 땅 3묶음', spots: `명소 ${R.WIN_SPOTS}곳`, turns: '정해진 턴이 끝나 재산이 가장 많음' }[s.winner.reason];
  const names = s.winner.seats.map((k) => s.players[k].name).join(', ');
  $('win').innerHTML = `<div class="box"><small>대 국 종 료</small><h2>${esc(names)}님 승리</h2><p>${esc(reason)} · ${s.round}번째 턴</p><button class="primary" id="again">새 게임</button></div>`;
  $('win').hidden = false;
  $('again').onclick = () => { $('win').hidden = true; newGame(); };
  $('act').innerHTML = '<p class="muted">판이 끝났어요.</p>';
  window.__dn.finished = true;
}
function reset(seed) {
  gen += 1; running = false;
  if (humanResolve) { humanResolve = null; }
  $('win').hidden = true;
  ents.innerHTML = ''; $('fxl').innerHTML = ''; pieces.clear(); hideDock(); caption('');
  camZ = null; camApply(0); pulseTile = null; lastDice = null;
  const seats = NAMES.map((name, k) => ({ id: `p${k}`, name, bot: !(mode === 'direct' && k === 0), char: CHARS[k] }));
  S = E.createGame(seats, { seed: seed ?? (Date.now() & 0x7fffffff), turnLimit: 20 });
  view.pos = S.players.map((p) => p.pos); view.moving.clear(); view.pawnXY = [null, null, null, null];
  makePawns(); layoutPawns(S, false); drawMarks(S); renderSide(S);
  window.__dn.state = () => S; window.__dn.finished = false; window.__dn.actions = 0;
}
function newGame(seed) { reset(seed); loop(); }

// ---------------------------------------------------------------- 장면 바로 보기 (발표용 지름길: 기다리는 바퀴만 건너뛰고 사고·짓는 건 규칙 엔진으로)
async function runScene(name) {
  const keepMode = mode;
  reset(7);
  const my = gen;
  const go = async (seat, pend, action) => {
    S.turn = seat; S.pending = { ...pend, actor: seat };
    return apply(seat, action, my);
  };
  const rollTo = async (seat, from, dice) => { S.players[seat].pos = from; view.pos[seat] = from; layoutPawns(S, false); S.forced = [dice]; return go(seat, { kind: 'roll' }, { type: 'roll' }); };
  const pause = (ms) => sleep(D(ms));
  $('act').innerHTML = '<p class="muted">장면 보기 중… (메뉴에서 새 게임을 고르면 다시 시작해요)</p>';
  if (name === 'build') {
    caption('<em>①</em> 주인 없는 땅은 칸 바닥에 그림이 평면으로 찍혀 있어요');
    await zoomTo(11); await pause(1600); await zoomOut();
    caption('<em>②</em> 땅을 사면 그 그림이 칸 앞쪽 바닥선을 축으로 일어서요');
    await rollTo(0, 8, [1, 2]); if (my !== gen) return;
    await go(0, { kind: 'buy', tile: 11 }, { type: 'buy', option: 'land' }); if (my !== gen) return;
    const steps = ['<em>③</em> 투자 1단계: 주택', '<em>④</em> 투자 2단계: 아파트', '<em>⑤</em> 투자 3단계: 5성급 호텔', '<em>⑥</em> 마지막 단계: 랜드마크'];
    for (let k = 0; k < 4; k += 1) {
      caption(steps[k]); await pause(500);
      S.players[0].laps = Math.max(1, S.players[0].laps);
      await go(0, { kind: 'build', tile: 11 }, { type: 'build', yes: true }); if (my !== gen) return;
      await pause(500);
    }
    caption('끝! 메뉴에서 다른 장면이나 새 게임을 골라요', 4000);
  } else if (name === 'spot') {
    caption('<em>①</em> 명소 장고항을 사면 칸의 등대 그림이 일어서요');
    await rollTo(0, 8, [2, 3]); if (my !== gen) return;
    await go(0, { kind: 'buy', tile: 13 }, { type: 'buy', option: 'land' }); if (my !== gen) return;
    caption('<em>②</em> 명소를 2곳 가지면 명소 표시가 한 칸 늘어요 (통행료 = 명소 수 × 5만 원)');
    await pause(400);
    await rollTo(0, 13, [1, 1]); if (my !== gen) return;
    S.again = false;
    await go(0, { kind: 'buy', tile: 15 }, { type: 'buy', option: 'land' }); if (my !== gen) return;
    caption('<em>③</em> 3곳이면 명소 표시가 세 칸까지 차요');
    await pause(400);
    await rollTo(0, 7, [1, 2]); if (my !== gen) return;
    await go(0, { kind: 'buy', tile: 10 }, { type: 'buy', option: 'land' }); if (my !== gen) return;
    await zoomTo(13);
    caption('명소마다 그 칸에 그려져 있던 그림이 그대로 일어서요', 5000);
  } else if (name === 'corner') {
    caption('<em>①</em> 귀퉁이 칸 축제에 도착하면 지도의 기지시 줄다리기 자리가 먼저 빛나요');
    await rollTo(0, 13, [1, 2]); if (my !== gen) return;
    await pause(800);
  } else if (name === 'four') {
    // 고대면에 주택을 미리 지어 두고 네 명이 차례로 들어온다
    S.owners[11] = { owner: 0, level: 1 };
    await syncPieces(S, { 11: 'rise' });
    caption('<em>①</em> 네 명이 한 칸에 서도 칸을 4분면으로 나눠 겹치지 않아요');
    await zoomTo(11);
    for (const k of [0, 1, 2, 3]) {
      await rollTo(k, 8, [1, 2]); if (my !== gen) return;
      while (S.pending && S.pending.actor === k && S.pending.kind !== 'roll') {
        const a = S.pending.kind === 'tradeOffer' ? { type: 'noTrade' } : botAction(S, k);
        await apply(k, a, my); if (my !== gen) return;
      }
      await zoomTo(11);
      await pause(300);
    }
    caption('<em>②</em> 건물이 선 칸에서도 네 명이 각자 자기 분면에서 건물을 비켜 서요', 6000);
  }
  window.__dn.sceneDone = name;
  mode = keepMode;
}

// ---------------------------------------------------------------- 위쪽 단추
function segOn(seg, attr, val) { seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[attr] === String(val))); }
$('modeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  mode = b.dataset.mode; segOn($('modeSeg'), 'mode', mode); newGame();
});
$('speedSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  speed = Number(b.dataset.speed); segOn($('speedSeg'), 'speed', speed);
});
$('scene').addEventListener('change', (e) => {
  const v = e.target.value; e.target.value = '';
  if (v === 'new') newGame(); else if (v) runScene(v);
});

window.__dn = { errors, runScene, newGame, setSpeed: (v) => { speed = v; }, zoomTo, zoomOut, view, TILES,
  // 검수용: 살 수 있는 칸을 모두 주인 있는 상태로 만들어 그림이 서는지 본다 (게임 규칙과 저장값은 건드리지 않음)
  ownAll: async (lvl = 1) => { gen += 1; pack.tiles.forEach((t, i) => { if (t.kind === 'land' || t.kind === 'spot') S.owners[i] = { owner: i % 4, level: t.kind === 'land' ? lvl : 0 }; }); await syncPieces(S); layoutPawns(S, false); } };
makeCorners();
segOn($('modeSeg'), 'mode', mode); segOn($('speedSeg'), 'speed', [1, 2, 4].includes(speed) ? speed : -1);
const scene = qs.get('scene');
if (scene) runScene(scene); else newGame(qs.has('seed') ? Number(qs.get('seed')) : undefined);
})();
