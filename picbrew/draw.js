// Draws a picture with its edits. The original is never changed: every edit is kept in a list and applied again each time.
//
// An edit list: { rot: quarter turns, flip, ang: degrees, crop: null | { x, y, w, h }, adj: [brightness, contrast, colour, warmth], marks, k: size it is saved at }
// Marks (pen, text, hide) are placed on the original picture, so they stay put when it is turned or cropped.

export const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
export const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
export const fresh = () => ({ rot: 0, flip: false, ang: 0, crop: null, adj: [0, 0, 0, 0], marks: [], k: 1 });

const INK = '#2c1a0e', PAPER = '#fdf6f0';
const PALE = [PAPER, '#f6c945'];

// The size after quarter turns, and the part that is kept.
export const dims = (src, s) => (s.rot % 2 ? [src.height, src.width] : [src.width, src.height]);
export function kept(src, s) {
  if (s.crop) return s.crop;
  const [w, h] = dims(src, s);
  return { x: 0, y: 0, w, h };
}

// From a place on the original to the same place after turning. Straightening also zooms in, so no empty corners show.
export function matrix(src, s) {
  const [w, h] = dims(src, s);
  const a = Math.abs(s.ang) * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const zoom = Math.max((w * cos + h * sin) / w, (w * sin + h * cos) / h);
  return new DOMMatrix().translate(w / 2, h / 2).rotate(s.ang).scale(zoom, zoom).scale(s.flip ? -1 : 1, 1).rotate(90 * s.rot).translate(-src.width / 2, -src.height / 2);
}

function tone(c, [bright, contrast, colour, warm]) {
  if (!bright && !contrast && !colour && !warm) return;
  const x = c.getContext('2d'), image = x.getImageData(0, 0, c.width, c.height), d = image.data;
  const gamma = 2 ** (-bright / 70), slope = contrast < 0 ? 1 + contrast / 140 : 1 + contrast / 70, strength = 1 + colour / 100;
  const table = (gain) => Uint8ClampedArray.from({ length: 256 }, (_, i) => (((i / 255) ** gamma - 0.5) * slope + 0.5) * 255 * gain);
  const tables = [table(1 + warm / 450), table(1), table(1 - warm / 350)];
  for (let i = 0; i < d.length; i += 4) {
    const grey = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    for (let j = 0; j < 3; j++) d[i + j] = tables[j][clamp(grey + (d[i + j] - grey) * strength + 0.5 | 0, 0, 255)];
  }
  x.putImageData(image, 0, 0);
}

// One average colour for each block, so the hidden detail is not in the saved file.
const made = new WeakMap();
function blocks(src, m, keep) {
  if (made.has(m)) return made.get(m);
  const across = Math.min(60, Math.max(1, Math.round(5 * Math.max(1, m.w / m.h)))), down = Math.min(60, Math.max(1, Math.round(5 * Math.max(1, m.h / m.w))));
  const big = canvas(across * 8, down * 8), x = big.getContext('2d', { willReadFrequently: true });
  x.drawImage(src, m.x, m.y, m.w, m.h, 0, 0, big.width, big.height);
  const from = x.getImageData(0, 0, big.width, big.height).data;
  const out = canvas(across, down), y = out.getContext('2d'), image = y.createImageData(across, down);
  for (let i = 0; i < across * down * 4; i++) {
    const cell = i >> 2, col = cell % across, row = Math.floor(cell / across);
    let sum = 0;
    for (let b = 0; b < 8; b++) for (let a = 0; a < 8; a++) sum += from[((row * 8 + b) * big.width + col * 8 + a) * 4 + i % 4];
    image.data[i] = sum / 64;
  }
  y.putImageData(image, 0, 0);
  if (keep) made.set(m, out);
  return out;
}

// The space words take up, around their middle.
const ruler = canvas(1, 1).getContext('2d');
function around(m) {
  ruler.font = font(m);
  const pad = m.size * 0.3, w = ruler.measureText(m.text).width;
  return { x: -w / 2 - pad, y: -m.size * 0.78, w: w + 2 * pad, h: m.size * 1.56 };
}
const font = (m) => `800 ${m.size}px 'Inter Tight', 'Helvetica Neue', Helvetica, Arial, sans-serif`;
// The box around some words, on the turned picture.
export function bounds(src, s, m) {
  const b = around(m), to = matrix(src, s).multiply(new DOMMatrix([...m.m, m.x, m.y]));
  const points = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]].map(([x, y]) => to.transformPoint(new DOMPoint(x, y)));
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y), x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function hide(x, src, m, keep) {
  if (m.w < 1 || m.h < 1) return;
  if (m.style === 'solid') { x.fillStyle = INK; x.fillRect(m.x, m.y, m.w, m.h); return; }
  x.imageSmoothingEnabled = false;
  x.drawImage(blocks(src, m, keep), m.x, m.y, m.w, m.h);
  x.imageSmoothingEnabled = true;
}
function pen(x, m) {
  const p = m.p, last = p.at(-1);
  x.strokeStyle = x.fillStyle = m.ink;
  x.lineWidth = m.size;
  x.lineCap = x.lineJoin = 'round';
  x.beginPath();
  if (p.length < 3) { x.arc(...last, m.size / 2, 0, 7); x.fill(); return; }
  x.moveTo(...p[0]);
  for (let i = 1; i < p.length - 1; i++) x.quadraticCurveTo(...p[i], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
  x.lineTo(...last);
  x.stroke();
}
function words(x, m) {
  x.save();
  x.transform(...m.m, m.x, m.y);
  if (m.back) { const b = around(m); x.fillStyle = PALE.includes(m.ink) ? INK : PAPER; x.fillRect(b.x, b.y, b.w, b.h); }
  x.font = font(m);
  x.fillStyle = m.ink;
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(m.text, 0, m.size * 0.04);
  x.restore();
}

// Draws the part `b` of the turned picture, `k` times its size. `live` is a mark still being made.
export function render(src, s, b, k, { live, plain } = {}) {
  const c = canvas(b.w * k, b.h * k), x = c.getContext('2d', { willReadFrequently: true });
  const place = new DOMMatrix([k, 0, 0, k, -b.x * k, -b.y * k]).multiply(matrix(src, s));
  x.imageSmoothingQuality = 'high';
  x.setTransform(place);
  x.drawImage(src, 0, 0);
  if (plain) return c;
  const marks = live ? [...s.marks, live] : s.marks;
  for (const m of marks) if (m.t === 'hide') hide(x, src, m, m !== live);
  x.setTransform(1, 0, 0, 1, 0, 0);
  tone(c, s.adj);
  x.setTransform(place);
  for (const m of marks) if (m.t === 'pen') pen(x, m); else if (m.t === 'text' && m.text) words(x, m);
  return c;
}
