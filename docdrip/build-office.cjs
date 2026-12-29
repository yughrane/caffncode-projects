// Makes the optional part that reads old Word, Excel and PowerPoint files, from the published LibreOffice package.
// build-engine.sh runs it: node build-office.cjs <the package's wasm folder> <output folder>
const fs = require('fs'), vm = require('vm');
const [, , from, out] = process.argv;
let js = fs.readFileSync(`${from}/soffice.js`, 'utf8');
const swap = (old, now) => {
  if (js.split(old).length !== 2) throw new Error(`Expected this once: ${String(old).slice(0, 80)}`);
  js = js.replace(old, () => now);
};

// Leaves out windows, icons and rarer fonts, which converting never uses.
const FONTS = /\/(Liberation|Carlito|Caladea|NotoSans-|DejaVuSans(-Bold)?\.ttf|opens___|fc_local)/;
const DROP = /\/soffice\.cfg\/(cui\/|.*notebookbar)|images_colibre|^\/android\/|\/presets\/|\/program\/(intro|shell)|\/gallery\/|\/config\/wizard\//;
const data = fs.readFileSync(`${from}/soffice.data`), parts = [];
const [call, list] = js.match(/loadPackage\((\{.*?\})\)/s);
let at = 0;
const files = vm.runInNewContext(`(${list})`).files.filter(({ filename }) => !DROP.test(filename) && (!filename.includes('/share/fonts/') || FONTS.test(filename)))
  .map(({ filename, start, end }) => { parts.push(data.subarray(start, end)); return { filename, start: at, end: (at += end - start) }; });
swap(call, `loadPackage(${JSON.stringify({ files, remote_package_size: at })})`);
fs.writeFileSync(`${out}/office.data`, Buffer.concat(parts));

// DocDrip's security policy forbids running text as code. Only LibreOffice's script interface does that, and DocDrip doesn't use it.
swap('newFunc(Function,args)(...closureArgs)', '()=>{throw new Error("Left out by DocDrip")}');
swap('newFunc(Function,params)(...args)', '()=>{throw new Error("Left out by DocDrip")}');
// A thread can't be started while a file converts, so there must be enough from the start. The most seen in use is 6.
swap('pthreadPoolSize=4;', 'pthreadPoolSize=8;');
fs.writeFileSync(`${out}/office.js`, `// LibreOffice for the web, changed by DocDrip: see build-office.cjs. Mozilla Public License 2.0.\n${js}`);

// The program asks for 1 GB of memory at the start, which phones refuse. It grows by itself, so 256 MB will do.
const wasm = fs.readFileSync(`${from}/soffice.wasm`);
const old = Buffer.from([0x03, 0x80, 0x80, 0x01, 0x80, 0x80, 0x04]), name = Buffer.from('\x03env\x06memory\x02'), spot = wasm.indexOf(name) + name.length;
if (spot < name.length || !wasm.subarray(spot, spot + old.length).equals(old)) throw new Error('The memory size is not where it was.');
Buffer.from([0x03, 0x80, 0xa0, 0x00]).copy(wasm, spot); // 4096 pages of 64 KB, instead of 16384
fs.writeFileSync(`${out}/office.wasm`, wasm);
