/* 동네방네 당진편 · 살아 있는 판 (임시 시연판)
 * 규칙은 저장소 규칙 엔진(engine.js = dmlwjd85/dongne src/engine 묶음)이 정하고,
 * 이 파일은 판 위에 말·건물 조각을 놓고 움직이는 화면만 맡는다. */
(() => {
'use strict';
const { E, R, botAction, pack, FX, seatColor, esc, charById } = window.DN;
const GEO = window.GEO, PIECES = window.PIECES;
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
// 4분면: 0 뒤왼쪽 · 1 뒤오른쪽 · 2 앞왼쪽 · 3 앞오른쪽
const QS = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
const quadPos = (i, q) => {
  const t = TILES[i], [sx, sy] = QS[q];
  const kx = sy < 0 ? 0.43 : 0.27; return [t.c[0] + sx * kx * t.u[0] + sy * 0.25 * t.v[0], t.c[1] + sx * kx * t.u[1] + sy * 0.25 * t.v[1]];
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
    sc = s * (small ? 3.4 : 3.0);
    [cx, cy] = TILES[camZ.tile].c;
    cy -= 30;
    fy = small ? 0.34 : 0.36;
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

// ---------------------------------------------------------------- 건물 조각
/** 칸 그림 단계: 동네는 땅값 단계 그대로(0 빈 땅·1 주택·2 아파트·3 호텔·4 랜드마크=호텔+금빛), 명소는 주인이 가진 명소 수(1~3) */
function look(s, i) {
  const o = s.owners[i];
  if (!o) return null;
  const t = pack.tiles[i];
  if (t.kind === 'spot') {
    const st = Math.min(3, E.spotCount(s, o.owner));
    return { img: `spot${st - 1}`, owner: o.owner, rank: st - 1, lm: false, key: `s${st}-${o.owner}` };
  }
  return { img: `town${Math.min(3, o.level)}`, owner: o.owner, rank: o.level, lm: o.level === 4, key: `t${o.level}-${o.owner}` };
}
function pieceBox(i, lk) {
  const t = TILES[i], m = PIECES[lk.img];
  const grow = lk.img.startsWith('spot') ? [1, 1.07, 1.14][lk.rank] : [1, 1.03, 1.07, 1.12, 1.2][lk.rank];
  const w = (t.w * 1.62 / m.bw) * grow;
  const h = w * m.H / m.W;
  return { w, h, ax: m.ax * w, ay: m.ay * h, skew: t.ang };
}
function pieceHtml(i, lk) {
  const b = pieceBox(i, lk);
  const t = TILES[i];
  return `<div class="shadow" style="left:${(-t.w * .78).toFixed(1)}px;top:${(-t.d * .42).toFixed(1)}px;width:${(t.w * 1.56).toFixed(1)}px;height:${(t.d * 1.2).toFixed(1)}px"></div>` +
    (lk.lm ? `<div class="halo" style="left:${(-b.w * .7).toFixed(1)}px;top:${(-b.ay * 1.05).toFixed(1)}px;width:${(b.w * 1.4).toFixed(1)}px;height:${(b.ay * 1.25).toFixed(1)}px"></div>` : '') +
    `<div class="sk" style="transform:skewY(${(b.skew * 180 / Math.PI).toFixed(2)}deg)"><img src="img/${lk.img}.webp" alt="" style="left:${(-b.ax).toFixed(1)}px;top:${(-b.ay).toFixed(1)}px;width:${b.w.toFixed(1)}px;height:${b.h.toFixed(1)}px;transform-origin:${b.ax.toFixed(1)}px ${b.ay.toFixed(1)}px"></div>`;
}
function flagHtml(i, owner) {
  const t = TILES[i], [x, y] = t.q[2];
  return `<div class="flag" style="left:${(x - 8).toFixed(1)}px;top:${(y - 2).toFixed(1)}px;--c:${colorOf(owner)};z-index:${Math.round(y) + 2}"><i></i><b></b></div>`;
}
const ents = $('ents');
/** 화면의 건물을 판 상태에 맞춘다. how: 칸별 연출 이름 */
async function syncPieces(s, how = {}) {
  const jobs = [];
  for (let i = 0; i < N; i += 1) {
    const lk = look(s, i);
    const cur = pieces.get(i);
    if (!lk && cur) { jobs.push(sinkPiece(i, cur)); pieces.delete(i); continue; }
    if (!lk) continue;
    if (cur && cur.key === lk.key) continue;
    const el = document.createElement('div');
    el.className = 'piece' + (lk.lm ? ' lm' : '');
    el.dataset.tile = String(i);
    el.style.left = `${TILES[i].c[0]}px`; el.style.top = `${TILES[i].c[1]}px`;
    el.style.zIndex = String(Math.round(TILES[i].c[1]));
    el.innerHTML = pieceHtml(i, lk) + '';
    const fl = document.createElement('div'); fl.innerHTML = flagHtml(i, lk.owner); const flag = fl.firstChild;
    ents.appendChild(el); ents.appendChild(flag);
    const kind = how[i] ?? (cur ? (lk.rank > cur.rank ? 'up' : lk.rank < cur.rank ? 'down' : 'swap') : 'rise');
    const old = cur;
    pieces.set(i, { el, flag, key: lk.key, rank: lk.rank, owner: lk.owner });
    jobs.push(animatePiece(i, el, kind, old, lk));
  }
  drawMarks(s);
  await Promise.all(jobs);
}
function animatePiece(i, el, kind, old, lk) {
  const img = el.querySelector('img'), sh = el.querySelector('.shadow');
  const fast = speed >= 4;
  const dur = D(kind === 'rise' ? 900 : 750);
  const done = [];
  if (old) {
    const oi = old.el.querySelector('img');
    const a = oi.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: kind === 'down' ? 'scale(.96)' : 'scale(1.06)' }], { duration: D(320), fill: 'forwards' });
    done.push(a.finished.then(() => { old.el.remove(); old.flag.remove(); }));
  }
  if (kind === 'rise') {
    done.push(img.animate([
      { transform: 'translateY(26%) scale(.55,.02)', opacity: 0 },
      { transform: 'translateY(-7%) scale(1.04,1.12)', opacity: 1, offset: 0.55 },
      { transform: 'translateY(1.5%) scale(1.02,.94)', offset: 0.75 },
      { transform: 'translateY(-1%) scale(1,1.02)', offset: 0.88 },
      { transform: 'none', opacity: 1 },
    ], { duration: dur, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'backwards' }).finished);
    sh.animate([{ opacity: 0, transform: 'scale(.3)' }, { opacity: 1, transform: 'none' }], { duration: dur, fill: 'backwards' });
    if (!fast) dust(i, 10, D(1000));
  } else if (kind === 'up' || kind === 'swap') {
    done.push(img.animate([
      { transform: 'scale(.9,.25)', opacity: 0 },
      { transform: 'translateY(-6%) scale(1.03,1.12)', opacity: 1, offset: 0.55 },
      { transform: 'scale(1,.95)', offset: 0.78 },
      { transform: 'none', opacity: 1 },
    ], { duration: dur, delay: D(120), easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'backwards' }).finished);
    if (!fast) dust(i, 7 + lk.rank * 2, D(900));
  } else if (kind === 'down') {
    done.push(img.animate([{ transform: 'scale(1.05,.8)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: dur, fill: 'backwards' }).finished);
  }
  return Promise.all(done);
}
function sinkPiece(i, cur) {
  const img = cur.el.querySelector('img');
  return img.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(20%) scale(.7,.05)', opacity: 0 }], { duration: D(650), fill: 'forwards', easing: 'ease-in' })
    .finished.then(() => { cur.el.remove(); cur.flag.remove(); });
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
/** 칸에 서 있는 말 자리: 건물이 있으면 앞쪽 분면부터, 없으면 자기 분면 */
function slotsFor(s, tile, seats) {
  const built = !!pieces.get(tile) || !!(s && s.owners[tile]);
  const out = new Map();
  if (!built) { seats.forEach((k) => out.set(k, HOME[k])); return out; }
  const order = [2, 3, 0, 1];
  // 이미 앞쪽이 집인 사람은 그대로, 나머지는 빈 앞쪽부터
  const used = new Set();
  const sorted = [...seats].sort((a, b) => (HOME[a] >= 2 ? 0 : 1) - (HOME[b] >= 2 ? 0 : 1) || a - b);
  for (const k of sorted) {
    const pref = HOME[k] >= 2 && !used.has(HOME[k]) ? HOME[k] : order.find((q) => !used.has(q));
    used.add(pref); out.set(k, pref);
  }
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
      const [x, y] = quadPos(t, sl.get(k));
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
  let cur = view.pawnXY[k] ?? quadPos(from, q);
  const per = opt.jump ? D(700) : D(Math.max(150, 300 - steps.length * 8));
  for (const st of steps) {
    const target = quadPos(st, q);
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
  dock.innerHTML = faceFix(FX.bubbleHtml(c.char, c.name, c.text, color), CHARS[plan.seat]) + card;
}
function hideDock() { dock.innerHTML = ''; }
function burst(s, plan) {
  const t = TILES[plan.tile];
  const color = colorOf(plan.seat);
  const it = FX.intensity(plan.level);
  const sparks = FX.sparkSpecs(plan.seq + plan.tile, plan.level, color).map((p) =>
    `<i class="fx-spark ${p.shape}" style="--dx:${(p.dx * .55).toFixed(2)}cqw;--dy:${(p.dy * .55).toFixed(2)}cqw;--sz:${(p.size * .7).toFixed(2)}cqw;--r:${p.rot}deg;--t:${p.delay.toFixed(2)}s;--k:${p.color}"></i>`).join('');
  const lk = look(s, plan.tile);
  const top = lk ? pieceBox(plan.tile, lk).ay : 80;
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
    const lay = burst(next, plan);
    showPurchase(next, plan);
    renderSide(next);
    delta(plan.seat, next.players[plan.seat].cash - prev.players[plan.seat].cash);
    if (plan.level >= 2 && speed < 4) stage.animate([{ transform: 'none' }, { transform: 'translate(-3px,2px)' }, { transform: 'translate(3px,-2px)' }, { transform: 'none' }], { duration: 260, iterations: 2 });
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
  const reason = { bankrupt: '다른 사람이 모두 파산', monopoly: '같은 색 땅 3묶음', spots: '명소 6곳', turns: '정해진 턴이 끝나 재산이 가장 많음' }[s.winner.reason];
  const names = s.winner.seats.map((k) => s.players[k].name).join(', ');
  $('win').innerHTML = `<div class="box"><h2>🎉 ${esc(names)}님 승리!</h2><p>${esc(reason)} · ${s.round}번째 턴</p><button class="primary" id="again">새 게임</button></div>`;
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
    caption('<em>①</em> 주인 없는 땅은 판에 그려진 그대로 평평해요');
    await zoomTo(11); await pause(1600); await zoomOut();
    caption('<em>②</em> 땅을 사면 땅 조각이 쑥 솟아올라요');
    await rollTo(0, 8, [1, 2]); if (my !== gen) return;
    await go(0, { kind: 'buy', tile: 11 }, { type: 'buy', option: 'land' }); if (my !== gen) return;
    const steps = ['<em>③</em> 투자 1단계: 주택', '<em>④</em> 투자 2단계: 아파트', '<em>⑤</em> 투자 3단계: 5성급 호텔', '<em>⑥</em> 엔진에는 한 단계 더: 랜드마크(호텔이 금빛으로)'];
    for (let k = 0; k < 4; k += 1) {
      caption(steps[k]); await pause(500);
      S.players[0].laps = Math.max(1, S.players[0].laps);
      await go(0, { kind: 'build', tile: 11 }, { type: 'build', yes: true }); if (my !== gen) return;
      await pause(500);
    }
    caption('끝! 메뉴에서 다른 장면이나 새 게임을 골라요', 4000);
  } else if (name === 'spot') {
    caption('<em>①</em> 명소 장고항을 사면 등대 섬이 솟아올라요');
    await rollTo(0, 8, [2, 3]); if (my !== gen) return;
    await go(0, { kind: 'buy', tile: 13 }, { type: 'buy', option: 'land' }); if (my !== gen) return;
    caption('<em>②</em> 명소를 2곳 가지면 내 명소가 모두 한 단계 커져요 (통행료 = 명소 수 × 5만 원)');
    await pause(400);
    await rollTo(0, 13, [1, 1]); if (my !== gen) return;
    S.again = false;
    await go(0, { kind: 'buy', tile: 15 }, { type: 'buy', option: 'land' }); if (my !== gen) return;
    caption('<em>③</em> 3곳이면 축제 조명이 켜진 3단계 등대');
    await pause(400);
    await rollTo(0, 7, [1, 2]); if (my !== gen) return;
    await go(0, { kind: 'buy', tile: 10 }, { type: 'buy', option: 'land' }); if (my !== gen) return;
    await zoomTo(13);
    caption('지금은 등대 그림 한 벌만 있어서 모든 명소에 같은 그림을 써요', 5000);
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
    caption('<em>②</em> 건물이 있는 칸에선 앞쪽 분면부터 서고, 뒤쪽 말은 건물 뒤에 서요 (호텔처럼 큰 건물엔 가려져요)', 6000);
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

window.__dn = { errors, runScene, newGame, setSpeed: (v) => { speed = v; }, zoomTo, zoomOut, view, TILES };
segOn($('modeSeg'), 'mode', mode); segOn($('speedSeg'), 'speed', [1, 2, 4].includes(speed) ? speed : -1);
const scene = qs.get('scene');
if (scene) runScene(scene); else newGame(qs.has('seed') ? Number(qs.get('seed')) : undefined);
})();
