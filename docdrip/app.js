// The page: the list of documents and its buttons. worker.js does the converting.
import { zip } from './zip.js';

const $ = (id) => document.getElementById(id);
const MAX = 50 * 1024 * 1024;
const FROM = { docx: 'docx', odt: 'odt', md: 'md', markdown: 'md', html: 'html', htm: 'html', epub: 'epub', rtf: 'rtf', txt: 'txt', pdf: 'pdf' };
const TO = [['pdf', 'PDF'], ['docx', 'Word'], ['md', 'Markdown'], ['html', 'Web page'], ['epub', 'EPUB'], ['odt', 'OpenDocument'], ['rtf', 'Rich text'], ['txt', 'Plain text']];
const label = (to) => TO.find(([key]) => key === to)[1];

let files = [];      // { id, file, from, to, state: 'waiting' | 'working' | 'done' | 'failed', note, name, blob, url }
let stage = 'order'; // order, working, ready
let nextId = 1;
let worker = null;
let pending = new Map();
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
const plural = (n) => n + (n === 1 ? ' document' : ' documents');
const status = (text) => { if ($('total').textContent !== text) $('total').textContent = text; };
const button = (text, onclick, light) => el('button', { type: 'button', className: light ? 'btn light' : 'btn', textContent: text, onclick });
const problem = (text) => { $('problem').textContent = text; $('problem').hidden = !text; };
function bar(part) { $('bar').hidden = part == null; $('bar').firstElementChild.style.width = Math.round((part || 0) * 100) + '%'; }

function draw() {
  $('files').replaceChildren(...files.map((f) => {
    const note = f.note || (f.state === 'working' ? 'Converting…' : f.state === 'waiting' && stage === 'working' ? 'Waiting' : size(f.file.size));
    const li = el('li', {}, el('div', {}, el('b', { textContent: f.name || f.file.name }), el('small', { textContent: note, className: f.state === 'failed' ? 'bad' : '' })));
    if (stage === 'order') {
      const select = el('select', { onchange: () => { f.to = select.value; } }, ...TO.filter(([key]) => key !== f.from).map(([key, text]) => el('option', { value: key, textContent: text })));
      select.value = f.to;
      select.setAttribute('aria-label', `Convert ${f.file.name} to`);
      const remove = el('button', { type: 'button', className: 'remove', textContent: '×', onclick: () => { files = files.filter((x) => x !== f); draw(); $('file').focus(); } });
      remove.setAttribute('aria-label', `Remove ${f.file.name}`);
      li.append(el('label', {}, 'to', select), remove);
    } else if (f.state === 'done') {
      li.append(el('a', { className: 'save', href: f.url, download: f.name, textContent: `Save ${label(f.to)}` }));
    }
    return li;
  }));

  const done = files.filter((f) => f.state === 'done');
  $('drop').hidden = stage !== 'order';
  if (stage === 'order') {
    status(files.length ? plural(files.length) : 'No documents yet');
    $('actions').replaceChildren(...(files.length ? [button(files.length === 1 ? 'Convert it' : 'Convert them', convert)] : []));
  } else if (stage === 'working') {
    $('actions').replaceChildren(button('Stop', () => stopWorker('Stopped'), true));
  } else {
    status(done.length === files.length ? 'Order ready' : done.length ? `${done.length} of ${plural(files.length)} ready` : 'Nothing was converted');
    $('actions').replaceChildren(...(done.length > 1 ? [button('Save all', saveAll)] : []), button('New order', clear, done.length > 1));
  }
}

/* ── Choosing ── */
function add(list) {
  if (stage !== 'order') return;
  const refused = [];
  for (const file of list) {
    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
    const from = Object.hasOwn(FROM, ext) ? FROM[ext] : null;
    if (ext === 'doc') refused.push(`${file.name} is an old Word file. Open it in Word and save it as .docx first.`);
    else if (!from) refused.push(`DocDrip can't read ${file.name}.`);
    else if (file.size > MAX) refused.push(`${file.name} is over 50 MB, which is too big to convert in a browser.`);
    else if (!file.size) refused.push(`${file.name} is empty.`);
    else files.push({ id: nextId++, file, from, to: from === 'pdf' ? 'docx' : 'pdf', state: 'waiting' });
  }
  problem(refused.join(' '));
  draw();
}
$('file').onchange = (e) => { add(e.target.files); e.target.value = ''; };
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('over'); });
addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('over'); add(e.dataTransfer.files); });

/* ── Converting ── */
const fetching = ({ loaded, total }) => { status(`Getting the converter, ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB. Only needed once.`); bar(loaded / total); };

async function convert() {
  stage = 'working';
  problem('');
  draw();
  const names = new Set();
  for (const [i, f] of files.entries()) {
    const count = () => { status(`Converting ${i + 1} of ${files.length}`); bar(i / files.length); };
    f.state = 'working';
    draw();
    count();
    try {
      const out = await ask({ type: 'convert', file: f.file, from: f.from, to: f.to }, (p) => (p.loaded < p.total ? fetching(p) : count()));
      f.blob = out.blob;
      f.url = URL.createObjectURL(out.blob);
      f.note = out.note || `Was ${f.file.name}`;
      const stem = f.file.name.replace(/\.[^.]+$/, '');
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
