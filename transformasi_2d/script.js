/* ===== 2D Transformation Simulator ===== */
const $ = id => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");

const COLOR = { ink: "#200017", plum: "#561D47", mauve: "#AD6B98", rose: "#EAA5BA", cream: "#FAF2EB" };
const FONT = "'Segoe UI', Arial, sans-serif";
const MAX_PTS = 20;

// Koordinat awal tiap objek (satuan Kartesius)
const SHAPES = {
  triangle:  [ {x:1, y:1}, {x:3, y:1}, {x:2, y:3} ],
  square:    [ {x:1, y:1}, {x:3, y:1}, {x:3, y:3}, {x:1, y:3} ],
  rectangle: [ {x:1, y:1}, {x:5, y:1}, {x:5, y:3}, {x:1, y:3} ]
};
const AXIS_NAME = { x: "Sumbu X", y: "Sumbu Y", yx: "Garis y = x", origin: "Titik P" };

// ---------- UTILITAS ----------
const clone = pts => pts.map(p => ({ x: p.x, y: p.y }));
const clean = n => Math.round(n * 1e10) / 1e10;           // buang error floating point
const fmt = n => (Math.round(n * 100) / 100).toString();   // pembulatan tampilan
const lbl = v => String(parseFloat(v.toFixed(6)));
const num = (id, def) => {
  const v = parseFloat($(id).value);
  return Number.isFinite(v) ? v : def;
};
const nameOf = i => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : "");
const axisVal = () => (document.querySelector('input[name="axis"]:checked') || { value: "x" }).value;

// notifikasi singkat (toast)
let toastTimer = 0;
const say = t => {
  const el = $("msg");
  el.textContent = t;
  el.classList.toggle("show", !!t);
  clearTimeout(toastTimer);
  if (t) toastTimer = setTimeout(() => el.classList.remove("show"), 4000);
};

// luas poligon (rumus shoelace), 0 berarti titik segaris
const area = pts => Math.abs(pts.reduce((a, p, i) => {
  const q = pts[(i + 1) % pts.length];
  return a + p.x * q.y - q.x * p.y;
}, 0)) / 2;

// ---------- STATE ----------
let preset = "triangle";   // objek awal yang dipilih
let customPts = null;      // objek kustom (hasil gambar/ketik)
let base = clone(SHAPES.triangle); // titik objek awal (bisa di-drag)
let steps = [];            // transformasi yang sedang diterapkan (selalu dihitung dari objek awal)
let hist = [];             // riwayat kondisi (snapshot) untuk Undo
let dragSnap = null;       // snapshot sebelum titik diseret
let cursorPt = null;       // posisi kursor (sudah di-snap) pada canvas
let anim = null, rafId = 0;
let drawing = false, drawPts = [];
let dragIdx = -1, hoverIdx = -1, pan = null, press = null;
const ptrs = new Map();    // pointer aktif (untuk pinch)
let pinchD = 0;
const view = { s: 36, ox: 0, oy: 0 }; // skala (px/satuan) dan posisi titik asal
let W = 0, H = 0;

// ---------- FUNGSI TRANSFORMASI ----------
function translate(pts, tx, ty) {
  return pts.map(p => ({ x: p.x + tx, y: p.y + ty }));
}

// cx, cy = titik pusat P (awal 0,0 sesuai jobsheet)
function rotate(pts, deg, cx = 0, cy = 0) {
  const r = deg * Math.PI / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return pts.map(p => {
    const dx = p.x - cx, dy = p.y - cy;
    return { x: clean(cx + dx * c - dy * s), y: clean(cy + dx * s + dy * c) };
  });
}

function reflect(pts, axis, cx = 0, cy = 0) {
  switch (axis) {
    case "x":      return pts.map(p => ({ x:  p.x, y: -p.y }));
    case "y":      return pts.map(p => ({ x: -p.x, y:  p.y }));
    case "yx":     return pts.map(p => ({ x:  p.y, y:  p.x }));
    case "origin": return pts.map(p => ({ x: clean(2 * cx - p.x), y: clean(2 * cy - p.y) }));
    default:       return clone(pts);
  }
}

function dilate(pts, k, cx = 0, cy = 0) {
  return pts.map(p => ({ x: clean(cx + k * (p.x - cx)), y: clean(cy + k * (p.y - cy)) }));
}

const lerpPts = (a, b, t) => a.map((p, i) => ({
  x: p.x + (b[i].x - p.x) * t,
  y: p.y + (b[i].y - p.y) * t
}));

// t = 0..1 (progres animasi satu langkah)
function applyStep(pts, s, t = 1) {
  switch (s.type) {
    case "T": return translate(pts, s.tx * t, s.ty * t);
    case "R": return rotate(pts, s.angle * t, s.cx, s.cy);
    case "F": return t >= 1 ? reflect(pts, s.axis, s.cx, s.cy) : lerpPts(pts, reflect(pts, s.axis, s.cx, s.cy), t);
    case "D": return dilate(pts, 1 + (s.k - 1) * t, s.cx, s.cy);
    default:  return pts;
  }
}
const runSteps = (pts, list) => list.reduce((acc, s) => applyStep(acc, s), clone(pts));

// ---------- RIWAYAT (UNDO) ----------
const snapshot = () => JSON.stringify({ preset, custom: customPts, base, steps });

function restore(str) {
  const s = JSON.parse(str);
  preset = s.preset; customPts = s.custom; base = s.base; steps = s.steps;
  $("shape").value = preset;
}

function pushHist(str) {
  hist.push(str);
  if (hist.length > 50) hist.shift();
}

// jalankan perubahan; jika kondisi berubah, simpan kondisi lama ke riwayat
function mutate(fn) {
  const before = snapshot();
  fn();
  if (before !== snapshot()) pushHist(before);
}

function doUndo() {
  if (drawing) { // saat menggambar: hapus titik terakhir, jika kosong batalkan menggambar
    if (drawPts.length) { drawPts.pop(); say(""); }
    else { stopDraw(); say("Penggambaran dibatalkan."); }
    updateButtons(); render();
    return;
  }
  if (!hist.length) { say("Tidak ada langkah untuk dibatalkan."); return; }
  stopAnim();
  restore(hist.pop());
  say("");
  refreshUI();
}

// ---------- STATE TURUNAN ----------
const stateAfter = () => runSteps(base, steps);

function stateShown() {
  if (!anim || !steps.length) return stateAfter();
  let p = Math.min(1, (performance.now() - anim.start) / anim.dur);
  p = p * p * (3 - 2 * p); // easing
  const x = p * steps.length;
  const i = Math.min(steps.length - 1, Math.floor(x));
  let pts = clone(base);
  for (let k = 0; k < i; k++) pts = applyStep(pts, steps[k]);
  return applyStep(pts, steps[i], x - i);
}

// ---------- KOORDINAT & VIEW ----------
const toScreen = p => ({ x: view.ox + p.x * view.s, y: view.oy - p.y * view.s });
const toWorld = (px, py) => ({ x: (px - view.ox) / view.s, y: (view.oy - py) / view.s });
const snapV = v => ($("snap").checked ? Math.round(v) : Math.round(v * 100) / 100);

function resize() {
  const r = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const nw = Math.max(1, Math.round(r.width));
  const nh = Math.max(1, Math.round(r.height));
  if (W === 0) { view.ox = nw / 2; view.oy = nh / 2; }
  else { view.ox += (nw - W) / 2; view.oy += (nh - H) / 2; }
  W = nw; H = nh;
  canvas.width = Math.round(nw * dpr);
  canvas.height = Math.round(nh * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  render();
}

function zoomAt(px, py, f) {
  const w = toWorld(px, py);
  view.s = Math.min(400, Math.max(8, view.s * f));
  view.ox = px - w.x * view.s;
  view.oy = py + w.y * view.s;
  render();
}

function homeView() {
  view.s = 36; view.ox = W / 2; view.oy = H / 2;
  render();
}

// atur tampilan agar semua titik (dan titik asal) terlihat
function fitView(pts) {
  const xs = pts.map(p => p.x).concat(0), ys = pts.map(p => p.y).concat(0);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const w = maxX - minX + 4, h = maxY - minY + 4;
  view.s = Math.min(400, Math.max(8, Math.min(W / w, H / h, 60)));
  view.ox = W / 2 - ((minX + maxX) / 2) * view.s;
  view.oy = H / 2 + ((minY + maxY) / 2) * view.s;
}

// ---------- MENGGAMBAR ----------
function niceStep() {
  const target = 60 / view.s;
  const pow = Math.pow(10, Math.floor(Math.log10(target)));
  for (const m of [1, 2, 5, 10]) if (m * pow >= target) return m * pow;
  return 10 * pow;
}

function gridLines(st, color, xmin, xmax, ymin, ymax) {
  ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath();
  for (let k = Math.ceil(xmin / st); k <= Math.floor(xmax / st); k++) {
    const sx = Math.round(view.ox + k * st * view.s) + 0.5;
    ctx.moveTo(sx, 0); ctx.lineTo(sx, H);
  }
  for (let k = Math.ceil(ymin / st); k <= Math.floor(ymax / st); k++) {
    const sy = Math.round(view.oy - k * st * view.s) + 0.5;
    ctx.moveTo(0, sy); ctx.lineTo(W, sy);
  }
  ctx.stroke();
}

function drawGrid() {
  const step = niceStep();
  const xmin = -view.ox / view.s, xmax = (W - view.ox) / view.s;
  const ymax = view.oy / view.s,  ymin = (view.oy - H) / view.s;

  gridLines(step / 5, "rgba(173,107,152,0.12)", xmin, xmax, ymin, ymax);
  gridLines(step,     "rgba(173,107,152,0.30)", xmin, xmax, ymin, ymax);

  // sumbu X dan Y
  ctx.strokeStyle = COLOR.ink; ctx.lineWidth = 1.5; ctx.beginPath();
  if (view.oy >= 0 && view.oy <= H) { ctx.moveTo(0, view.oy); ctx.lineTo(W, view.oy); }
  if (view.ox >= 0 && view.ox <= W) { ctx.moveTo(view.ox, 0); ctx.lineTo(view.ox, H); }
  ctx.stroke();

  // angka pada sumbu
  const ay = Math.min(Math.max(view.oy, 0), H - 20);
  const ax = Math.max(Math.min(view.ox, W), 34);
  ctx.fillStyle = COLOR.plum;
  ctx.font = "12px " + FONT;
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  for (let k = Math.ceil(xmin / step); k <= Math.floor(xmax / step); k++) {
    if (k !== 0) ctx.fillText(lbl(k * step), view.ox + k * step * view.s, ay + 5);
  }
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  for (let k = Math.ceil(ymin / step); k <= Math.floor(ymax / step); k++) {
    if (k !== 0) ctx.fillText(lbl(k * step), ax - 6, view.oy - k * step * view.s);
  }
  if (view.ox >= 0 && view.ox <= W && view.oy >= 0 && view.oy <= H) {
    ctx.textAlign = "right"; ctx.textBaseline = "top";
    ctx.fillText("0", ax - 6, ay + 5);
  }
}

// garis bantu refleksi (hanya y = x dan titik asal; sumbu X/Y sudah terlihat)
function drawMirror() {
  const f = steps.filter(s => s.type === "F").pop();
  if (!f) return;
  if (f.axis === "yx") {
    const a = toScreen({ x: -1000, y: -1000 }), b = toScreen({ x: 1000, y: 1000 });
    ctx.save();
    ctx.setLineDash([8, 6]); ctx.strokeStyle = COLOR.mauve; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.restore();
  } else if (f.axis === "origin") {
    const o = toScreen({ x: f.cx || 0, y: f.cy || 0 });
    ctx.beginPath(); ctx.arc(o.x, o.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = COLOR.mauve; ctx.fill();
  }
}

// penanda titik pusat P (hanya jika bukan (0,0) dan dipakai oleh transformasi aktif)
function drawPivot() {
  const cx = num("px", 0), cy = num("py", 0);
  if (!cx && !cy) return;
  if (!($("useR").checked || $("useD").checked || ($("useF").checked && axisVal() === "origin"))) return;
  const c = toScreen({ x: cx, y: cy });
  ctx.strokeStyle = COLOR.mauve; ctx.lineWidth = 2; ctx.beginPath();
  ctx.moveTo(c.x - 7, c.y); ctx.lineTo(c.x + 7, c.y);
  ctx.moveTo(c.x, c.y - 7); ctx.lineTo(c.x, c.y + 7);
  ctx.stroke();
  ctx.fillStyle = COLOR.mauve; ctx.font = "600 13px " + FONT;
  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
  ctx.fillText("P", c.x + 9, c.y + 16);
}

// cincin kecil di posisi grid terdekat saat menggambar atau menyeret titik
function drawCursor() {
  if (!cursorPt || !(drawing || dragIdx >= 0)) return;
  const c = toScreen(cursorPt);
  ctx.beginPath(); ctx.arc(c.x, c.y, 9, 0, Math.PI * 2);
  ctx.strokeStyle = COLOR.mauve; ctx.lineWidth = 2; ctx.stroke();
}

function drawPolygon(pts, stroke, fill, alpha) {
  if (pts.length < 2) return;
  ctx.beginPath();
  pts.forEach((p, i) => {
    const c = toScreen(p);
    if (i === 0) ctx.moveTo(c.x, c.y); else ctx.lineTo(c.x, c.y);
  });
  ctx.closePath();
  ctx.globalAlpha = alpha; ctx.fillStyle = fill; ctx.fill(); ctx.globalAlpha = 1;
  ctx.strokeStyle = stroke; ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.stroke();
}

function drawPoints(pts, color, suffix, hi) {
  ctx.font = "600 14px " + FONT;
  pts.forEach((p, i) => {
    const c = toScreen(p);
    ctx.beginPath();
    ctx.arc(c.x, c.y, i === hi ? 7.5 : 5.5, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = COLOR.cream; ctx.stroke();
    ctx.fillStyle = COLOR.ink; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillText(nameOf(i) + suffix, c.x + 9, c.y - 9);
  });
}

function render() {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
  drawGrid();

  if (drawing) {
    if (drawPts.length > 1) {
      ctx.beginPath();
      drawPts.forEach((p, i) => {
        const c = toScreen(p);
        if (i === 0) ctx.moveTo(c.x, c.y); else ctx.lineTo(c.x, c.y);
      });
      ctx.strokeStyle = COLOR.plum; ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.stroke();
    }
    drawPoints(drawPts, COLOR.plum, "", drawPts.length >= 3 ? 0 : -1);
    ctx.fillStyle = COLOR.plum; ctx.font = "13px " + FONT;
    ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
    ctx.fillText("Klik = tambah titik, seret = geser. Klik titik A untuk menutup.", 12, 22);
    ctx.fillText("Undo / Backspace = hapus titik terakhir, Esc = batal.", 12, 40);
    drawCursor();
    return;
  }

  drawPivot();
  drawMirror();
  const shown = stateShown();
  if (steps.length) drawPolygon(shown, COLOR.mauve, COLOR.rose, 0.55);
  drawPolygon(base, COLOR.plum, COLOR.plum, 0.12);
  if (steps.length) drawPoints(shown, COLOR.mauve, "'", -1);
  drawPoints(base, COLOR.plum, "", dragIdx >= 0 ? dragIdx : hoverIdx);
  drawCursor();
}

// ---------- INFORMASI ----------
function updateInfo() {
  const a = stateAfter();
  let html = "";
  a.forEach((p, i) => {
    html += "<tr><td>" + nameOf(i) + "</td>" +
            "<td>(" + fmt(base[i].x) + ", " + fmt(base[i].y) + ")</td>" +
            "<td>(" + fmt(p.x) + ", " + fmt(p.y) + ")</td></tr>";
  });
  document.querySelector("#infoTable tbody").innerHTML = html;
}

const atP = s => ((s.cx || s.cy) ? " di P(" + fmt(s.cx) + ", " + fmt(s.cy) + ")" : "");

function stepText(s) {
  switch (s.type) {
    case "T": return "Translasi (" + fmt(s.tx) + ", " + fmt(s.ty) + ")";
    case "R": return "Rotasi " + fmt(s.angle) + "°" + atP(s);
    case "F": return "Refleksi " + AXIS_NAME[s.axis] + (s.axis === "origin" ? atP(s) : "");
    case "D": return "Dilatasi k = " + fmt(s.k) + atP(s);
    default:  return "";
  }
}

function updateSummary() {
  $("summary").textContent = steps.length
    ? "Hasil: " + steps.map(stepText).join("  →  ")
    : "Belum ada transformasi. Aktifkan transformasi, lalu klik Transformasi.";
}

const updateButtons = () => { $("btnUndo").disabled = !(drawing || hist.length); };

function refreshUI() { updateInfo(); updateSummary(); updateButtons(); render(); }

// kartu transformasi yang tidak aktif ditampilkan redup dan inputnya dinonaktifkan
function syncCards() {
  [["useT", ["tx", "ty"]], ["useR", ["angle", "angleRange"]], ["useF", []], ["useD", ["scale"]]]
    .forEach(([id, inputs]) => {
      const on = $(id).checked;
      $(id).closest(".grp").classList.toggle("off", !on);
      inputs.forEach(i => { $(i).disabled = !on; });
    });
  document.querySelectorAll('input[name="axis"]').forEach(r => { r.disabled = !$("useF").checked; });
}

// ---------- ANIMASI ----------
function stopAnim() { anim = null; cancelAnimationFrame(rafId); }

function startAnim() {
  cancelAnimationFrame(rafId);
  anim = { start: performance.now(), dur: 900 };
  const loop = () => {
    if (!anim) return;
    if (performance.now() - anim.start >= anim.dur) { anim = null; render(); return; }
    render();
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);
}

// ---------- OBJEK KUSTOM: GAMBAR (KLIK) ----------
function startDraw() {
  stopAnim();
  drawing = true; drawPts = []; hoverIdx = -1;
  $("btnDraw").textContent = "Selesai Gambar";
  canvas.style.cursor = "crosshair";
  say("Klik canvas untuk menambah titik (minimal 3).");
  updateButtons();
  render();
}

function stopDraw() {
  drawing = false; drawPts = []; press = null;
  $("btnDraw").textContent = "Gambar di Canvas";
  canvas.style.cursor = "default";
  updateButtons();
}

function addDrawPoint(m) {
  if (drawPts.length >= 3 && hit([drawPts[0]], m) === 0) { finishDraw(); return; }
  if (drawPts.length >= MAX_PTS) { say("Maksimal " + MAX_PTS + " titik."); return; }
  const w = toWorld(m.x, m.y);
  const p = { x: snapV(w.x), y: snapV(w.y) };
  if (drawPts.some(q => q.x === p.x && q.y === p.y)) { say("Sudah ada titik di posisi itu."); return; }
  drawPts.push(p);
  say("");
  updateButtons();
  render();
}

function useCustom(pts) {
  mutate(() => { customPts = clone(pts); preset = "custom"; base = clone(pts); steps = []; });
  $("shape").value = "custom";
  say("");
}

function finishDraw() {
  if (drawPts.length < 3) { say("Minimal 3 titik untuk membentuk objek."); return; }
  if (area(drawPts) < 1e-9) { say("Titik segaris, belum membentuk bidang."); return; }
  const pts = clone(drawPts);
  stopDraw();
  useCustom(pts);
  refreshUI();
}

// ---------- OBJEK KUSTOM: KETIK KOORDINAT ----------
function buildFromText() {
  stopAnim();
  const nums = ($("ptsInput").value.match(/[-+]?(?:\d+\.?\d*|\.\d+)/g) || []).map(Number);
  if (nums.length < 6 || nums.length % 2 !== 0) {
    say("Isi pasangan x,y minimal 3 titik. Contoh: (1,1) (4,1) (3,4)");
    return;
  }
  const pts = [];
  for (let i = 0; i < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  if (pts.length > MAX_PTS) { say("Maksimal " + MAX_PTS + " titik."); return; }
  if (area(pts) < 1e-9) { say("Titik segaris, belum membentuk bidang."); return; }
  stopDraw();
  useCustom(pts);
  fitView(pts);
  refreshUI();
}

// ---------- TRANSFORMASI ----------
// Setiap klik dihitung ulang dari objek awal, tidak menumpuk dengan klik sebelumnya.
function applyTransforms() {
  if (drawing) { say("Selesaikan dulu penggambaran objek."); return; }
  const list = [];
  if ($("useT").checked) list.push({ type: "T", tx: num("tx", 0), ty: num("ty", 0) });
  const cx = num("px", 0), cy = num("py", 0); // titik pusat P (awal 0,0)
  if ($("useR").checked) list.push({ type: "R", angle: num("angle", 0), cx: cx, cy: cy });
  if ($("useF").checked) list.push({ type: "F", axis: axisVal(), cx: cx, cy: cy });
  if ($("useD").checked) list.push({ type: "D", k: num("scale", 1), cx: cx, cy: cy });

  if (!list.length) { say("Aktifkan minimal satu transformasi."); return; }
  if (list.some(s => s.type === "D" && s.k === 0)) { say("Faktor skala tidak boleh 0."); return; }

  say("");
  mutate(() => { steps = list; });
  if ($("useAnim").checked) startAnim(); else stopAnim();
  updateInfo(); updateSummary(); updateButtons(); render();
}

// ---------- INTERAKSI MOUSE & SENTUH ----------
const mouse = e => {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

function hit(pts, m) {
  for (let i = pts.length - 1; i >= 0; i--) {
    const c = toScreen(pts[i]);
    if (Math.hypot(c.x - m.x, c.y - m.y) <= 11) return i;
  }
  return -1;
}

canvas.addEventListener("pointerdown", e => {
  const m = mouse(e);
  ptrs.set(e.pointerId, m);
  canvas.setPointerCapture(e.pointerId);

  if (ptrs.size === 2) { // dua jari = pinch zoom
    const [a, b] = [...ptrs.values()];
    pinchD = Math.hypot(a.x - b.x, a.y - b.y);
    dragIdx = -1; pan = null; press = null;
    return;
  }

  stopAnim();
  if (drawing) { // klik = tambah titik, seret = geser
    press = { mx: m.x, my: m.y, ox: view.ox, oy: view.oy, moved: false };
    return;
  }
  const i = hit(base, m);
  if (i >= 0) { dragIdx = i; dragSnap = snapshot(); canvas.style.cursor = "grabbing"; }
  else { pan = { mx: m.x, my: m.y, ox: view.ox, oy: view.oy }; canvas.style.cursor = "move"; }
  render();
});

canvas.addEventListener("pointermove", e => {
  const m = mouse(e), w = toWorld(m.x, m.y);
  if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, m);
  cursorPt = { x: snapV(w.x), y: snapV(w.y) };
  $("cursorInfo").textContent = "x = " + fmt(cursorPt.x) + ",  y = " + fmt(cursorPt.y);

  if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchD > 0 && d > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinchD);
    pinchD = d;
    return;
  }

  if (dragIdx >= 0) {
    const np = { x: snapV(w.x), y: snapV(w.y) };
    if (np.x !== base[dragIdx].x || np.y !== base[dragIdx].y) {
      if (dragSnap) { pushHist(dragSnap); dragSnap = null; updateButtons(); }
      base[dragIdx] = np;
    }
    updateInfo(); render();
  } else if (pan) {
    view.ox = pan.ox + (m.x - pan.mx);
    view.oy = pan.oy + (m.y - pan.my);
    render();
  } else if (press) {
    if (!press.moved && Math.hypot(m.x - press.mx, m.y - press.my) > 5) press.moved = true;
    if (press.moved) {
      view.ox = press.ox + (m.x - press.mx);
      view.oy = press.oy + (m.y - press.my);
      render();
    }
  } else {
    const h = drawing ? -1 : hit(base, m);
    canvas.style.cursor = drawing ? "crosshair" : (h >= 0 ? "grab" : "default");
    if (h !== hoverIdx || drawing) { hoverIdx = h; render(); }
  }
});

function endPointer(e) {
  const wasPinch = ptrs.size >= 2;
  ptrs.delete(e.pointerId);
  pinchD = 0;
  if (press && !press.moved && !wasPinch && e.type === "pointerup") addDrawPoint(mouse(e));
  press = null; dragIdx = -1; pan = null; dragSnap = null;
  canvas.style.cursor = drawing ? "crosshair" : "default";
  render();
}
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);
canvas.addEventListener("pointerleave", () => {
  if (hoverIdx !== -1 || cursorPt) { hoverIdx = -1; cursorPt = null; render(); }
});

// ---------- ZOOM HANYA UNTUK CANVAS ----------
// Scroll di atas canvas = zoom canvas. Ctrl+scroll / pinch trackpad di mana pun
// = zoom canvas juga (zoom halaman diblokir). Scroll di luar canvas = scroll halaman biasa.
window.addEventListener("wheel", e => {
  const r = canvas.getBoundingClientRect();
  const inside = e.clientX >= r.left && e.clientX <= r.right &&
                 e.clientY >= r.top && e.clientY <= r.bottom;
  if (!inside && !e.ctrlKey) return;
  e.preventDefault();
  let dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  dy = Math.max(-100, Math.min(100, dy));
  const k = e.ctrlKey ? 0.004 : 0.0015;
  zoomAt(inside ? e.clientX - r.left : W / 2, inside ? e.clientY - r.top : H / 2, Math.exp(-dy * k));
}, { passive: false });

// cegah pinch-zoom halaman di Safari/iOS
["gesturestart", "gesturechange", "gestureend"].forEach(t =>
  document.addEventListener(t, e => e.preventDefault()));

window.addEventListener("keydown", e => {
  const key = e.key || "";
  // Ctrl/Cmd + (+, -, 0) = zoom canvas, bukan zoom halaman
  if ((e.ctrlKey || e.metaKey) && ["+", "=", "-", "_", "0"].includes(key)) {
    e.preventDefault();
    if (key === "0") homeView();
    else zoomAt(W / 2, H / 2, (key === "-" || key === "_") ? 0.8 : 1.25);
    return;
  }
  // Ctrl/Cmd + Z = Undo (kecuali saat mengetik di kolom isian)
  const tg = e.target.tagName;
  if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === "z" && tg !== "INPUT" && tg !== "TEXTAREA" && tg !== "SELECT") {
    e.preventDefault(); doUndo(); return;
  }
  // Enter di kolom angka = klik Transformasi
  if (key === "Enter" && e.target.tagName === "INPUT" && e.target.type === "number") {
    e.preventDefault(); applyTransforms(); return;
  }
  const tag = e.target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (drawing && (key === "Backspace" || key === "Delete")) {
    e.preventDefault(); doUndo();
  } else if (drawing && key === "Escape") {
    stopDraw(); say(""); render();
  }
});

// ---------- TOMBOL ----------
$("btnZoomIn").addEventListener("click", () => zoomAt(W / 2, H / 2, 1.25));
$("btnZoomOut").addEventListener("click", () => zoomAt(W / 2, H / 2, 0.8));
$("btnHome").addEventListener("click", homeView);

$("btnApply").addEventListener("click", applyTransforms);
$("btnBuild").addEventListener("click", buildFromText);

// Undo: batalkan langkah terakhir (transformasi, titik, objek, geser, reset)
$("btnUndo").addEventListener("click", doUndo);

// Reset: kembalikan objek ke posisi awal
$("btnReset").addEventListener("click", () => {
  stopAnim(); stopDraw(); say("");
  mutate(() => {
    base = clone(preset === "custom" && customPts ? customPts : SHAPES[preset]);
    steps = [];
  });
  refreshUI();
});

$("btnDraw").addEventListener("click", () => {
  if (drawing) finishDraw(); else startDraw();
});

$("shape").addEventListener("change", e => {
  stopAnim(); stopDraw(); say("");
  const v = e.target.value;
  if (v === "custom" && !customPts) {
    e.target.value = preset; // kembali ke pilihan sebelumnya sampai objek kustom dibuat
    startDraw();
    return;
  }
  mutate(() => {
    preset = v;
    base = clone(v === "custom" ? customPts : SHAPES[v]);
    steps = [];
  });
  refreshUI();
});

// sinkron slider dan kolom sudut
$("angleRange").addEventListener("input", () => { $("angle").value = $("angleRange").value; });
$("angle").addEventListener("input", () => {
  const v = parseFloat($("angle").value);
  if (Number.isFinite(v)) $("angleRange").value = Math.max(-360, Math.min(360, v));
});

["useT", "useR", "useF", "useD"].forEach(id => $(id).addEventListener("change", () => { syncCards(); render(); }));
document.querySelectorAll('input[name="axis"]').forEach(r => r.addEventListener("change", render));
["px", "py"].forEach(id => $(id).addEventListener("input", render));
if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(canvas.parentElement);
else window.addEventListener("resize", resize);

// ---------- MULAI ----------
if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
  $("useAnim").checked = false;
}
syncCards();
resize();
refreshUI();