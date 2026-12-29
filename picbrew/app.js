// The page: opening, the tools, undo and saving. draw.js does the drawing.
import { bounds, canvas, clamp, dims, fresh, kept, matrix, render } from './draw.js';

const $ = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
const MOST = 16e6; // pixels; iPhones can't draw on more than this
const INKS = [['#fdf6f0', 'Cream'], ['#2c1a0e', 'Espresso'], ['#c87941', 'Caramel'], ['#d8322a', 'Red'], ['#1f7a4d', 'Green'], ['#1f5fbf', 'Blue'], ['#f6c945', 'Yellow']];
const LOOKS = { Original: [0, 0, 0, 0], Latte: [18, -12, -10, 35], 'Dark roast': [-14, 20, -6, 14], Iced: [8, 10, -12, -45], Decaf: [0, 12, -100, 0], Sepia: [6, 6, -100, 65] };
const SHAPES = [['Free', 0], ['Square', 1], ['4:5', 4 / 5], ['9:16', 9 / 16], ['3:2', 3 / 2], ['16:9', 16 / 9]];

let src = null;        // the original picture, as a canvas
let name = '';
let s = fresh();       // its edits
let past = [], at = -1, savedAt = 0; // undo steps, as text; and the one last saved
let tool = 'crop', ratio = 0, ink = '#d8322a', thick = 10, cover = 'blocks', chosen = -1, before = false;
let live = null;       // the line or cover being drawn
let drag = null;
let scale = 1;         // screen pixels for each picture pixel

let quiet = 0;
function say(text, { stay, link } = {}) {
  clearTimeout(quiet);
  $('say').replaceChildren(text, ...(link ? [' ', el('a', { href: link[1], textContent: link[0] })] : []));
  if (text && !stay) quiet = setTimeout(() => say(''), 7000);
}

/* ── Undo ── */
function commit() {
  const now = JSON.stringify(s);
  if (past[at] === now) return;
  past = [...past.slice(Math.max(0, at - 99), at + 1), now];
  if (savedAt > at) savedAt = -1;
  at = past.length - 1;
  changed();
}
function step(by) {
  if (!past[at + by]) return;
  at += by;
  s = JSON.parse(past[at]);
  chosen = -1;
  changed();
  panel();
}
function changed() {
  $('undo').disabled = at < 1;
  $('redo').disabled = at >= past.length - 1;
  paint();
  weigh();
}
$('undo').onclick = () => step(-1);
$('redo').onclick = () => step(1);
$('before').onclick = () => { showBefore(!before); paint(); };
function showBefore(on) { before = on; $('before').setAttribute('aria-pressed', on); }
$('reset').onclick = () => { s = fresh(); ratio = 0; chosen = -1; showBefore(false); commit(); panel(); say('Back to the original. Undo brings your changes back.'); };
addEventListener('keydown', (e) => {
  if (!src || !(e.ctrlKey || e.metaKey) || /^(text|number)$/.test(e.target.type)) return;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  e.preventDefault();
  step(key === 'y' || e.shiftKey ? 1 : -1);
});
addEventListener('beforeunload', (e) => { if (src && at !== savedAt) e.preventDefault(); });

/* ── Showing the picture ── */
const box = () => kept(src, s);
// Cropping shows the whole picture; the other tools show what is kept.
const seen = () => { if (tool !== 'crop') return box(); const [w, h] = dims(src, s); return { x: 0, y: 0, w, h }; };
const put = (node, b, from) => Object.assign(node.style, { left: (b.x - from.x) * scale + 'px', top: (b.y - from.y) * scale + 'px', width: b.w * scale + 'px', height: b.h * scale + 'px' });
function paint() {
  if (!src) return;
  const b = seen(), keep = box(), view = $('view');
  const high = innerWidth <= 900 ? Math.max(240, innerHeight * 0.46) : Math.max(320, innerHeight - 190);
  scale = Math.min(($('stage').clientWidth - 26) / b.w, high / b.h);
  const drawn = render(src, s, b, Math.min(1, scale * Math.min(devicePixelRatio || 1, 2)), { live, plain: before });
  view.width = drawn.width;
  view.height = drawn.height;
  view.getContext('2d').drawImage(drawn, 0, 0);
  Object.assign(view.style, { width: b.w * scale + 'px', height: b.h * scale + 'px' });
  view.dataset.tool = tool;

  $('crop').hidden = $('shade').hidden = tool !== 'crop';
  put($('crop'), keep, b);
  put($('shade').firstElementChild, keep, b);
  const words = tool === 'text' && s.marks[chosen];
  $('picked').hidden = !words;
  if (words) put($('picked'), bounds(src, s, words), b);
  if (document.activeElement !== $('width')) $('width').value = Math.round(keep.w * s.k);
  if (document.activeElement !== $('height')) $('height').value = Math.round(keep.h * s.k);
}
let waiting = 0;
const soon = () => { waiting ||= requestAnimationFrame(() => { waiting = 0; paint(); }); };
addEventListener('resize', soon);

/* ── Drawing, moving words and covering things ── */
function pointed(e) {
  const r = $('view').getBoundingClientRect(), b = seen();
  return new DOMPoint((e.clientX - r.left) / scale + b.x, (e.clientY - r.top) / scale + b.y);
}
const original = (e) => matrix(src, s).inverse().transformPoint(pointed(e));
$('view').onpointerdown = (e) => {
  if (e.button || drag || !['draw', 'text', 'hide'].includes(tool)) return;
  const p = original(e);
  $('view').setPointerCapture(e.pointerId);
  showBefore(false);
  if (tool === 'draw') { live = { t: 'pen', ink, size: thick / 1000 * Math.max(src.width, src.height), p: [[p.x, p.y]] }; drag = {}; }
  if (tool === 'hide') { drag = { x: clamp(p.x, 0, src.width), y: clamp(p.y, 0, src.height) }; live = { t: 'hide', style: cover, ...drag, w: 0, h: 0 }; }
  if (tool === 'text') {
    const spot = pointed(e), near = 8 / scale;
    chosen = s.marks.findLastIndex((m) => {
      if (m.t !== 'text') return false;
      const b = bounds(src, s, m);
      return spot.x > b.x - near && spot.x < b.x + b.w + near && spot.y > b.y - near && spot.y < b.y + b.h + near;
    });
    const m = s.marks[chosen];
    if (m) drag = { x: p.x - m.x, y: p.y - m.y };
    panel();
  }
  if (drag) drag.pointer = e.pointerId;
  soon();
};
$('view').onpointermove = (e) => {
  if (drag?.pointer !== e.pointerId) return;
  const p = original(e);
  if (tool === 'draw') live.p.push([p.x, p.y]);
  if (tool === 'hide') {
    const x = clamp(p.x, 0, src.width), y = clamp(p.y, 0, src.height);
    Object.assign(live, { x: Math.min(drag.x, x), y: Math.min(drag.y, y), w: Math.abs(x - drag.x), h: Math.abs(y - drag.y) });
  }
  if (tool === 'text') Object.assign(s.marks[chosen], { x: p.x - drag.x, y: p.y - drag.y });
  soon();
};
$('view').onpointerup = $('view').onpointercancel = (e) => {
  if (drag?.pointer !== e.pointerId) return;
  if (live && (live.t === 'pen' || (live.w * scale > 4 && live.h * scale > 4))) s.marks.push(live);
  live = drag = null;
  commit();
  paint();
};

/* ── Cropping ── */
function setCrop({ x, y, w, h }) {
  const [W, H] = dims(src, s);
  w = clamp(w, Math.min(16, W), W);
  h = clamp(h, Math.min(16, H), H);
  s.crop = w > W - 1 && h > H - 1 ? null : { x: clamp(x, 0, W - w), y: clamp(y, 0, H - h), w, h };
}
function shape(r) {
  ratio = r;
  if (r) {
    const [W, H] = dims(src, s), b = box(), w = Math.min(W, H * r), h = w / r;
    setCrop({ x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h });
  }
  commit();
  panel();
}
$('crop').onpointerdown = (e) => {
  if (e.button || drag) return;
  e.preventDefault();
  $('crop').focus({ preventScroll: true });
  $('crop').setPointerCapture(e.pointerId);
  drag = { pointer: e.pointerId, corner: e.target.dataset.corner, x: e.clientX, y: e.clientY, b: { ...box() } };
};
$('crop').onpointermove = (e) => {
  if (drag?.pointer !== e.pointerId) return;
  const { corner, b } = drag, dx = (e.clientX - drag.x) / scale, dy = (e.clientY - drag.y) / scale;
  if (!corner) setCrop({ ...b, x: b.x + dx, y: b.y + dy });
  else {
    // The opposite corner stays where it is.
    const [W, H] = dims(src, s), left = corner[1] === 'w', top = corner[0] === 'n';
    const fixedX = left ? b.x + b.w : b.x, fixedY = top ? b.y + b.h : b.y, mostW = left ? fixedX : W - fixedX, mostH = top ? fixedY : H - fixedY;
    let w = clamp(b.w + (left ? -dx : dx), 16, mostW), h = clamp(b.h + (top ? -dy : dy), 16, mostH);
    if (ratio) { w = Math.min(Math.max(w, h * ratio), mostW, mostH * ratio); h = w / ratio; }
    setCrop({ x: left ? fixedX - w : fixedX, y: top ? fixedY - h : fixedY, w, h });
  }
  soon();
};
$('crop').onpointerup = $('crop').onpointercancel = (e) => { if (drag?.pointer === e.pointerId) { drag = null; commit(); } };
$('crop').onkeydown = (e) => {
  const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!way) return;
  e.preventDefault();
  const [W, H] = dims(src, s), by = Math.max(W, H) / 60, b = { ...box() };
  if (!e.shiftKey) { b.x += way[0] * by; b.y += way[1] * by; }
  else if (ratio) { b.w = clamp(b.w + (way[0] + way[1]) * by, 16, Math.min(W, H * ratio)); b.h = b.w / ratio; }
  else { b.w += way[0] * by; b.h += way[1] * by; }
  setCrop(b);
  commit();
};

/* ── Turning ── */
function turn(by) {
  const [w, h] = dims(src, s), c = s.crop;
  if (c) s.crop = by > 0 ? { x: h - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: w - c.x - c.w, w: c.h, h: c.w };
  s.rot = (s.rot + (s.flip ? -by : by) + 4) % 4;
  ratio = 0;
  commit();
  panel();
}
function flip(upright) {
  const [w, h] = dims(src, s), c = s.crop;
  if (c) s.crop = upright ? { ...c, y: h - c.y - c.h } : { ...c, x: w - c.x - c.w };
  s.flip = !s.flip;
  if (upright) s.rot = (s.rot + 2) % 4;
  s.ang = -s.ang;
  // Added words stay readable.
  for (const m of s.marks) if (m.t === 'text') m.m = upright ? [m.m[0], m.m[1], -m.m[2], -m.m[3]] : [-m.m[0], -m.m[1], m.m[2], m.m[3]];
  commit();
  panel();
}

/* ── The options for each tool ── */
function el(tag, props = {}, ...children) { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; }
const p = (text) => el('p', { textContent: text });
const chips = (...buttons) => el('div', { className: 'chips' }, ...buttons);
function button(text, onclick, on) {
  const b = el('button', { type: 'button', className: 'btn', textContent: text, onclick });
  if (on !== undefined) b.setAttribute('aria-pressed', !!on);
  return b;
}
function slider(id, text, value, [min, max], move, done = commit) {
  const shown = el('output', { textContent: value }), input = el('input', { type: 'range', id, min, max, value });
  input.oninput = () => { shown.textContent = input.value; move(+input.value); soon(); };
  input.onchange = done;
  return el('label', { className: 'slider' }, el('span', { textContent: text }), input, shown);
}
function inks(now, pick) {
  const row = el('div', { className: 'inks' });
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Ink');
  for (const [colour, title] of INKS) {
    const b = el('button', { type: 'button', title, onclick: () => { pick(colour); panel(); } });
    b.setAttribute('aria-label', title);
    b.setAttribute('aria-pressed', colour === now);
    b.style.setProperty('--ink', colour);
    row.append(b);
  }
  return row;
}
function addWords() {
  const b = box(), back = matrix(src, s).inverse(), middle = back.transformPoint(new DOMPoint(b.x + b.w / 2, b.y + b.h / 2));
  chosen = s.marks.push({ t: 'text', text: 'Your text', x: middle.x, y: middle.y, m: [back.a, back.b, back.c, back.d], size: b.w / 11, ink, back: false }) - 1;
  commit();
  panel();
  $('words').select();
}
const OPTIONS = {
  crop: () => [p('Drag the corners, or pick a shape.'),
    chips(...SHAPES.map(([text, r]) => button(text, () => shape(r), ratio === r))),
    chips(button('Use the whole picture', () => { ratio = 0; s.crop = null; commit(); panel(); }))],
  turn: () => [chips(button('Turn left', () => turn(-1)), button('Turn right', () => turn(1)), button('Mirror', () => flip(false)), button('Flip', () => flip(true))),
    slider('straighten', 'Straighten', s.ang, [-20, 20], (v) => { s.ang = v; })],
  colour: () => [chips(...Object.entries(LOOKS).map(([text, look]) => button(text, () => { s.adj = [...look]; commit(); panel(); }, look.every((v, i) => v === s.adj[i])))),
    ...['Brightness', 'Contrast', 'Colour', 'Warmth'].map((text, i) => slider(`adjust-${i}`, text, s.adj[i], [-100, 100], (v) => { s.adj[i] = v; }, () => { commit(); panel(); $(`adjust-${i}`).focus(); }))],
  draw: () => [p('Draw on the picture with a finger or mouse.'), inks(ink, (c) => { ink = c; }), slider('thick', 'Thickness', thick, [2, 50], (v) => { thick = v; }, () => {})],
  text: () => {
    const m = s.marks[chosen], wide = box().w;
    if (!m) return [chips(button('Add text', addWords)), p('Tap words you added to change or move them.')];
    const input = el('input', { id: 'words', className: 'field', value: m.text, maxLength: 120, oninput: () => { m.text = input.value; soon(); }, onchange: commit });
    input.setAttribute('aria-label', 'The words');
    return [chips(button('Add text', addWords)), input, inks(m.ink, (c) => { m.ink = ink = c; commit(); }),
      slider('words-size', 'Size', Math.round(m.size / wide * 400), [8, 160], (v) => { m.size = v / 400 * wide; }),
      chips(button('Background', () => { m.back = !m.back; commit(); panel(); }, m.back), button('Remove', () => { s.marks.splice(chosen, 1); chosen = -1; commit(); panel(); }))];
  },
  hide: () => [p('Drag over a face, number or address. It’s gone for good in the saved picture.'),
    chips(...[['Blocks', 'blocks'], ['Solid', 'solid']].map(([text, key]) => button(text, () => { cover = key; panel(); }, cover === key))),
    p('For text and numbers, Solid is safer. Blocks can sometimes be guessed.')],
};
function panel() {
  for (const b of all('#tools button')) b.setAttribute('aria-pressed', b.dataset.tool === tool);
  $('options').replaceChildren(...OPTIONS[tool]());
}
$('tools').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  commit(); // words still being typed count as an edit
  tool = b.dataset.tool;
  chosen = tool === 'text' ? s.marks.findLastIndex((m) => m.t === 'text') : -1;
  panel();
  paint();
};

/* ── Opening ── */
function begin(picture, title, kind) {
  src = picture;
  name = title;
  s = fresh();
  past = [];
  at = -1;
  savedAt = 0;
  ratio = 0;
  tool = 'crop';
  chosen = -1;
  showBefore(false);
  setKind(kind);
  $('start').hidden = true;
  $('editor').hidden = false;
  panel();
  commit();
}
async function open(file) {
  if (!file) return;
  if (src && at !== savedAt && !confirm('Open another picture? Your changes to this one aren’t saved.')) return;
  say('Opening…', { stay: true });
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const w = image.naturalWidth || 1200, h = image.naturalHeight || 1200, fit = Math.min(1, Math.sqrt(MOST / (w * h)));
    const picture = canvas(w * fit, h * fit), x = picture.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(image, 0, 0, picture.width, picture.height);
    begin(picture, file.name.replace(/\.[^.]*$/, '') || 'picture', /png|webp|gif|svg/.test(file.type) ? 'image/png' : 'image/jpeg');
    say(fit < 1 ? `This picture is very large, so it was opened at ${picture.width} × ${picture.height}.` : '');
  } catch {
    if (/\.hei[cf]$/i.test(file.name)) say('This browser can’t open iPhone (HEIC) photos.', { stay: true, link: ['DocDrip can turn it into a JPG first.', 'https://docdrip.caffncode.com/'] });
    else say('This browser can’t open that file. Try a JPG, PNG or WebP picture.', { stay: true });
  } finally { URL.revokeObjectURL(url); }
}
$('choose').onclick = $('another').onclick = () => $('file').click();
$('file').onchange = (e) => { open(e.target.files[0]); e.target.value = ''; };
$('sample').onclick = async () => {
  const { sample } = await import('./sample.js');
  await fonts;
  begin(sample(), 'sunday-pour', 'image/jpeg');
};
const over = (on) => document.body.classList.toggle('over', on);
addEventListener('dragover', (e) => { e.preventDefault(); over(true); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) over(false); });
addEventListener('drop', (e) => { e.preventDefault(); over(false); open(e.dataTransfer.files[0]); });
addEventListener('paste', (e) => open([...e.clipboardData.files].find((f) => f.type.startsWith('image/'))));

/* ── Saving ── */
const KINDS = [['image/jpeg', 'JPG'], ['image/png', 'PNG'], ['image/webp', 'WebP']];
if (!canvas(1, 1).toDataURL('image/webp').startsWith('data:image/webp')) KINDS.pop(); // Safari can't make WebP
$('kinds').append(...KINDS.map(([type, text]) => Object.assign(button(text, () => { setKind(type); weigh(); }), { value: type })));
let kind = 'image/jpeg', ready = null, latest = 0, timer = 0;
function setKind(type) {
  kind = type;
  for (const b of $('kinds').children) b.setAttribute('aria-pressed', b.value === type);
  $('quality-row').hidden = type === 'image/png';
}
$('quality').oninput = () => { $('quality-text').textContent = $('quality').value; weigh(); };
// The file is made soon after each change, so its real size can be shown.
function weigh() {
  ready = null;
  latest++;
  $('bytes').textContent = 'Working it out';
  clearTimeout(timer);
  timer = setTimeout(() => make().catch(() => { $('bytes').textContent = 'Unknown'; }), 350);
}
async function make() {
  const mine = latest;
  await fonts;
  let c = render(src, s, box(), s.k);
  if (kind === 'image/jpeg') { // JPG has no see-through parts
    const white = canvas(c.width, c.height), x = white.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(c, 0, 0);
    c = white;
  }
  const blob = await new Promise((done) => c.toBlob(done, kind, $('quality').value / 100));
  if (!blob) throw new Error('Too big');
  if (mine === latest) {
    ready = blob;
    $('bytes').textContent = blob.size < 1048576 ? `${Math.max(1, Math.round(blob.size / 1024))} KB` : `${(blob.size / 1048576).toFixed(1)} MB`;
  }
  return blob;
}
for (const [id, side, other, across] of [['width', 'w', 'height', 'h'], ['height', 'h', 'width', 'w']]) {
  $(id).oninput = () => {
    const wanted = +$(id).value, b = box();
    if (!(wanted > 0)) return;
    s.k = clamp(wanted / b[side], 1 / Math.min(b.w, b.h), Math.max(1, Math.sqrt(MOST / (b.w * b.h))));
    $(other).value = Math.round(b[across] * s.k);
    weigh();
  };
  $(id).onblur = () => { commit(); paint(); };
}
$('save').onclick = async () => {
  commit();
  try {
    const blob = ready || await make();
    const link = el('a', { href: URL.createObjectURL(blob), download: `${name}-edited.${blob.type.split('/')[1].replace('jpeg', 'jpg')}` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    savedAt = at;
    say('Saved, without the camera details or location.');
  } catch { say('This picture is too big to save here. Try a smaller size.', { stay: true }); }
};

const fonts = document.fonts.load("800 40px 'Inter Tight'").catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (location.hash === '#from-docdrip') {
  history.replaceState(null, '', location.pathname);
  say('Choose your photo again here. It stayed on your device, so DocDrip couldn’t pass it on.', { stay: true });
}
