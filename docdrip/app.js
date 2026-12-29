// The page: the list of files and its buttons. worker.js does the converting.
import { zip } from './zip.js';
import { FROM, NEWER, PICTURES, choices } from './formats.js';

const $ = (id) => document.getElementById(id);
const MAX = 50 * 1024 * 1024;
const label = (f) => choices(f.from).flatMap(([, list]) => list).find(([key]) => key === f.to && !['clean', 'search', 'pick', 'split', 'right', 'left', 'over'].includes(key))?.[1].replace(/ \(.*/, '') ?? f.name.split('.').pop().toUpperCase();

let files = [];      // { id, file, from, to, pages, count, state: 'waiting' | 'working' | 'done' | 'failed', note, name, blob, url }
let stage = 'order'; // order, working, ready
let nextId = 1;
let worker = null;
let pending = new Map();
let extra = null;      // the bytes still to download before old Office files can be read, once known
let stops = 0;        // how often the converter was stopped

/* ── Worker ── */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// The converter's own files only work offline once the service worker looks after this page.
async function controlled() {
  if (!('serviceWorker' in navigator) || navigator.serviceWorker.controller) return;
  await Promise.race([
    new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done, { once: true })),
    new Promise((done) => setTimeout(done, 3000)),
  ]);
}

async function ask(message, onProgress) {
  const before = stops;
  await controlled();
  if (stops !== before) throw new Error('Stopped'); // Stop was pressed before the converter had the document
  if (!worker) {
    worker = new Worker('worker.js', { type: 'module' });
    worker.onmessage = ({ data }) => {
      const job = pending.get(data.id);
      if (!job) return;
      if (data.progress) return job.onProgress?.(data.progress);
      pending.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data);
    };
    worker.onerror = (e) => { e.preventDefault?.(); stopWorker('The converter could not start. Check your connection and try again.'); };
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ ...message, id });
  });
}
function stopWorker(why) {
  stops++;
  worker?.terminate();
  worker = null;
  const jobs = [...pending.values()];
  pending = new Map();
  jobs.forEach((job) => job.reject(new Error(why)));
}

/* ── Drawing ── */
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const size = (n) => (n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB');
const plural = (n) => n + (n === 1 ? ' file' : ' files');
const status = (text) => { if ($('total').textContent !== text) $('total').textContent = text; };
const button = (text, onclick, light) => el('button', { type: 'button', className: light ? 'btn light' : 'btn', textContent: text, onclick });
const problem = (text) => { $('problem').textContent = text; $('problem').hidden = !text; };
function bar(part) { $('bar').hidden = part == null; $('bar').firstElementChild.style.width = Math.round((part || 0) * 100) + '%'; }

// '1-3, 5, 8-' as page numbers counted from 0, in the order asked for. Gives a message if it makes no sense.
function readPages(f) {
  const out = [];
  if (!f.pages?.trim()) return `Which pages of ${f.file.name}? For example 1-3, 5.`;
  for (const part of f.pages.split(',').map((p) => p.trim()).filter(Boolean)) {
    const [, a, dash, b] = part.match(/^(\d+)\s*(?:([-–])\s*(\d*))?$/) ?? [];
    const from = +a, to = dash ? +(b || f.count) : from;
    if (!a || !from || !to) return `“${part}” in the pages of ${f.file.name} is not a page number. Write them like 1-3, 5.`;
    if (Math.max(from, to) > f.count) return `${f.file.name} has ${f.count === 1 ? '1 page' : `${f.count} pages`}, so there is no page ${Math.max(from, to)}.`;
    for (let n = from; from <= to ? n <= to : n >= to; n += from <= to ? 1 : -1) out.push(n - 1);
  }
  return out;
}
function pagesInput(f) {
  const input = el('input', { type: 'text', inputMode: 'text', autocomplete: 'off', className: 'pages', placeholder: '1-3, 5', value: f.pages ?? '', oninput: () => { f.pages = input.value; } });
  input.setAttribute('aria-label', `Pages of ${f.file.name}`);
  return el('label', { className: 'which' }, 'Pages', input, el('span', { textContent: f.count ? `of ${f.count}` : '' }));
}
// Asks how many pages a PDF has, so that the page can say when a number is too high.
async function count(f) {
  if (f.count) return;
  try { f.count = (await ask({ type: 'count', file: f.file })).pages; } catch (e) { if (files.includes(f)) problem(`${f.file.name}: ${e.message}`); }
  const place = document.querySelector(`[data-id="${f.id}"] .which span`);
  if (place && f.count) place.textContent = `of ${f.count}`;
}
const small = (sign, text, onclick) => { const b = el('button', { type: 'button', className: 'remove', textContent: sign, onclick }); b.setAttribute('aria-label', text); return b; };
function move(f, by) {
  const at = files.indexOf(f);
  files.splice(at, 1);
  files.splice(at + by, 0, f);
  draw();
  const buttons = document.querySelectorAll(`[data-id="${f.id}"] .remove`);
  (buttons[by < 0 ? 0 : 1].disabled ? buttons[by < 0 ? 1 : 0] : buttons[by < 0 ? 0 : 1]).focus();
}

const options = (list) => list.map(([key, text]) => el('option', { value: key, textContent: text }));
const menu = (groups) => (groups.length > 1 ? groups.map(([name, list]) => el('optgroup', { label: name }, ...options(list))) : options(groups[0][1]));
const keys = (f) => choices(f.from).flatMap(([, list]) => list.map(([key]) => key));

// One choice for the whole order. Only what every file can become is offered; a file that is that kind already doesn't count.
function drawAll(joining) {
  const able = (key) => files.every((f) => f.from === key || keys(f).includes(key)) && files.some((f) => f.from !== key);
  const groups = files.length < 2 ? [] : [...new Map(files.flatMap((f) => choices(f.from)).flatMap(([name, list]) => list.map((o) => [o[0], [name, o]]))).values()].filter(([, [key]]) => key !== 'pick' && able(key));
  $('all').hidden = stage !== 'order' || joining || !groups.length;
  const names = [...new Set(groups.map(([name]) => name))];
  $('every').replaceChildren(el('option', { value: '', textContent: 'Choose' }), ...names.map((name) => el('optgroup', { label: name }, ...options(groups.filter(([g]) => g === name).map(([, o]) => o)))));
  const same = files[0]?.to;
  $('every').value = files.every((f) => f.to === same) && groups.some(([, [key]]) => key === same) ? same : '';
}
$('every').onchange = () => {
  const to = $('every').value;
  if (!to) return;
  files.forEach((f) => { if (keys(f).includes(to)) f.to = to; });
  problem('');
  draw();
};

function draw() {
  const joining = stage !== 'ready' && files.length > 1 && $('joined').checked;
  $('files').replaceChildren(...files.map((f) => {
    const note = f.note || (f.state === 'working' ? 'Converting…' : f.state === 'waiting' && stage === 'working' ? 'Waiting' : size(f.file.size));
    const li = el('li', {}, el('div', {}, el('b', { textContent: f.name || f.file.name }), el('small', { textContent: note, className: f.state === 'failed' ? 'bad' : '' })));
    li.dataset.id = f.id;
    if (stage === 'order') {
            const select = el('select', { onchange: () => { f.to = select.value; problem(''); if (f.to === 'pick') count(f); draw(); document.querySelector(`[data-id="${f.id}"] ${f.to === 'pick' ? '.pages' : 'select'}`).focus(); } },
        ...menu(choices(f.from)));
      select.value = f.to;
      select.setAttribute('aria-label', `Convert ${f.file.name} to`);
      const remove = small('×', `Remove ${f.file.name}`, () => { files = files.filter((x) => x !== f); draw(); $('file').focus(); });
      if (joining) {
        const up = small('↑', `Move ${f.file.name} up`, () => move(f, -1)), down = small('↓', `Move ${f.file.name} down`, () => move(f, 1));
        up.disabled = f === files[0];
        down.disabled = f === files.at(-1);
        li.append(el('div', { className: 'order' }, up, down, remove));
      } else li.append(el('label', {}, 'to', select), remove, ...(f.to === 'pick' ? [pagesInput(f)] : []));
    } else if (f.state === 'done') {
      li.append(el('a', { className: 'save', href: f.url, download: f.name, textContent: `Save ${label(f)}` }));
    }
    return li;
  }));

  const done = files.filter((f) => f.state === 'done');
  $('drop').hidden = stage !== 'order';
  drawAll(joining);
  const old = stage === 'order' && extra ? files.filter((f) => NEWER[f.from]) : [];
  $('extra').hidden = !old.length;
  $('picbrew').hidden = stage !== 'order' || !files.some((f) => PICTURES.includes(f.from));
  if (old.length) {
    const size = `${Math.round(extra / 1e6)} MB`;
    $('extra-text').textContent = `To read ${old.length === 1 ? old[0].file.name : `${old.length} of these files`}, DocDrip needs one more part. It is a ${size} download, needed only once. Your files still stay on this device.`;
    $('extra-actions').replaceChildren(button(`Download it (${size})`, getExtra), button(old.length === 1 ? 'Leave this file out' : 'Leave them out', () => { files = files.filter((f) => !old.includes(f)); draw(); $('file').focus(); }, true));
  }
  $('join').hidden = stage !== 'order' || files.length < 2;
  if (stage === 'order') {
    status(files.length ? plural(files.length) : 'No files yet');
    $('actions').replaceChildren(...(files.length && !old.length ? [joining ? button('Join them', joinAll) : button(files.length === 1 ? 'Convert it' : 'Convert them', convert)] : []));
  } else if (stage === 'working') {
    $('actions').replaceChildren(button('Stop', () => stopWorker('Stopped'), true));
  } else {
    status(done.length === files.length ? 'Order ready' : done.length ? `${done.length} of ${plural(files.length)} ready` : 'Nothing was converted');
    $('actions').replaceChildren(...(done.length > 1 ? [button('Save all', saveAll)] : []), button('New order', clear, done.length > 1));
  }
}

/* ── Choosing ── */
// Files with an old Office name are often something else inside, such as a web page that a bank calls .xls. Those need no extra part.
async function insideOld(file, from) {
  const text = new TextDecoder('latin1').decode(await file.slice(0, 4096).arrayBuffer()).replace(/^\xef\xbb\xbf|^\s+/g, '');
  if (text.startsWith('PK')) return NEWER[from];
  if (text.startsWith('{\\rtf')) return 'rtf';
  if (/^<(!doctype html|html|head|body|table|meta|style|div)\b/i.test(text) && !/schemas-microsoft-com:office:spreadsheet/.test(text)) return 'html';
  if (text.startsWith('<') || /[\0-\x08\x0e-\x1f]/.test(text)) return from;
  return from === 'xls' ? (text.includes('\t') ? 'tsv' : 'csv') : from === 'doc' ? 'txt' : from;
}
// The part that reads old Office files. It is only downloaded when someone has such a file and says yes.
async function getExtra() {
  stage = 'working';
  problem('');
  draw();
  let failed = '';
  try { extra = (await ask({ type: 'office', get: true }, fetching)).size; } catch (e) { if (e.message !== 'Stopped') failed = e.message; }
  if (extra) try { extra = (await ask({ type: 'office' })).size; } catch { /* the size stays as it was */ }
  stage = 'order';
  bar(null);
  problem(failed);
  draw();
}
async function add(list) {
  if (stage !== 'order') return;
  const refused = [];
  for (const file of [...list]) { // a copy, as the page empties the list
    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
    let from = Object.hasOwn(FROM, ext) ? FROM[ext] : null;
    if (['doc', 'xls', 'ppt'].includes(from) && file.size) from = await insideOld(file, from);
    const old = NEWER[from] && file.size && file.size <= MAX;
    // Without this the browser has no threads, which the extra part runs on.
    if (old && !self.crossOriginIsolated) { refused.push(`This browser can't read ${file.name}. Save it as .${NEWER[from]} first, or try a newer browser.`); continue; }
    if (old && extra === null) try { extra = (await ask({ type: 'office' })).size; } catch (e) { refused.push(e.message); continue; }
    if (!from) refused.push(`DocDrip can't read ${file.name}.`);
    else if (file.size > MAX) refused.push(`${file.name} is over 50 MB, which is too big to convert in a browser.`);
    else if (!file.size) refused.push(`${file.name} is empty.`);
    else files.push({ id: nextId++, file, from, to: from === 'pdf' ? 'docx' : from === 'heic' ? 'jpg' : 'pdf', state: 'waiting' });
  }
  if (stage !== 'order') return;
  problem(refused.join(' '));
  draw();
}
$('file').onchange = (e) => { add(e.target.files); e.target.value = ''; };
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('over'); });
addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('over'); add(e.dataTransfer.files); });

$('joined').onchange = draw;

/* ── Converting ── */
const reading = ({ page, pages }) => status(pages > 1 ? `Reading page ${page} of ${pages}` : 'Reading the words');
const fetching = ({ loaded, total }) => { status(`Getting the converter, ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB. Only needed once.`); bar(loaded / total); };

// Several files as one PDF. If one can't be used, the order comes back, so it can be taken out.
async function joinAll() {
  stage = 'working';
  problem('');
  files.forEach((f) => { f.state = 'working'; });
  draw();
  const count = () => { status(`Joining ${plural(files.length)}`); bar(null); };
  count();
  try {
    const out = await ask({ type: 'join', files: files.map(({ file, from }) => ({ file, from })) }, (p) => (p.page ? reading(p) : p.loaded < p.total ? fetching(p) : count()));
    const name = files[0].file.name.replace(/\.[^.]+$/, '') + out.suffix + '.pdf';
    files = [{ id: nextId++, file: files[0].file, from: 'pdf', to: 'pdf', state: 'done', name, note: out.note, blob: out.blob, url: URL.createObjectURL(out.blob) }];
    stage = 'ready';
  } catch (e) {
    files.forEach((f) => { f.state = 'waiting'; });
    stage = 'order';
    if (e.message !== 'Stopped') problem(e.message);
  }
  bar(null);
  draw();
}

async function convert() {
  const wanted = new Map();
  for (const f of files.filter((x) => x.to === 'pick')) {
    await count(f);
    if (!f.count) return; // count() said why
    const pages = readPages(f);
    if (typeof pages === 'string') return problem(pages);
    wanted.set(f, pages);
  }
  stage = 'working';
  problem('');
  draw();
  const names = new Set();
  for (const [i, f] of files.entries()) {
    const tell = () => { status(`Converting ${i + 1} of ${files.length}`); bar(i / files.length); };
    f.state = 'working';
    draw();
    tell();
    try {
      const out = await ask({ type: 'convert', file: f.file, from: f.from, to: f.to, pages: wanted.get(f) }, (p) => (p.page ? reading(p) : p.loaded < p.total ? fetching(p) : tell()));
      f.blob = out.blob;
      f.url = URL.createObjectURL(out.blob);
      f.note = out.note || `Was ${f.file.name}`;
      const stem = f.file.name.replace(/\.[^.]+$/, '') + (out.suffix ?? '');
      for (let n = 1; !f.name || names.has(f.name); n++) f.name = `${stem}${n > 1 ? ` (${n})` : ''}.${out.ext}`;
      names.add(f.name);
      f.state = 'done';
    } catch (e) {
      f.state = 'failed';
      f.note = e.message;
      if (e.message === 'Stopped') { files.slice(i + 1).forEach((rest) => { rest.state = 'failed'; rest.note = 'Stopped'; }); break; }
    }
  }
  bar(null);
  stage = 'ready';
  draw();
}

async function saveAll() {
  const done = files.filter((f) => f.state === 'done');
  const blob = await zip(done.map((f) => [f.name, f.blob]));
  const url = URL.createObjectURL(blob);
  el('a', { href: url, download: 'docdrip.zip' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function clear() {
  files.forEach((f) => f.url && URL.revokeObjectURL(f.url));
  files = [];
  stage = 'order';
  $('joined').checked = false;
  draw();
  $('file').focus();
}

/* ── Offline ── */
$('offline').onclick = async () => {
  const say = (text) => { $('offline-text').textContent = text; };
  $('offline').disabled = true;
  try {
    const { kept } = await ask({ type: 'prepare' }, ({ loaded, total }) => say(`Getting ready, ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB`));
    if (!kept || !navigator.serviceWorker?.controller) throw new Error('This browser would not keep DocDrip for offline use. Private windows often refuse.');
    say('Ready. Turn off your Wi-Fi and convert something.');
    $('offline').hidden = true;
  } catch (e) {
    say(e.message);
    $('offline').disabled = false;
  }
};

draw();
