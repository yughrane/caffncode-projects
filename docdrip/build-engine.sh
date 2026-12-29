#!/bin/sh
# Rebuilds docdrip/engine/1 from published packages. Run it from docdrip/, only to update a version.
# After an update, use a new folder number here, in engine.js and in vercel.json, because browsers keep the old one.
set -e
HERE="$PWD"; OUT="$PWD/engine/1"; WORK=$(mktemp -d); mkdir -p "$OUT"
cd "$WORK"
npm init -y >/dev/null
npm i --silent --ignore-scripts pandoc-wasm@1.2.0 @bjorn3/browser_wasi_shim @myriaddreamin/typst-ts-web-compiler@0.7.0 pdfjs-dist@6.5.438 esbuild@0.25.12 \
  @cantoo/pdf-lib@2.11.1 libheif-js@1.23.7 utif@3.1.0 pako@1.0.11 \
  tesseract.js-core@7.0.0 @tesseract.js-data/eng@1.0.0 @tesseract.js-data/hin@1.0.0 \
  @matbee/libreoffice-converter@2.7.2
echo "export { createPandocInstance } from 'pandoc-wasm/core';" > pandoc-entry.js
node_modules/.bin/esbuild pandoc-entry.js --bundle --format=esm --outfile="$OUT/pandoc.js"
# Typst asks for four tiny functions as text. DocDrip's security policy forbids running text as code, so hand it real ones.
sed 's/new Function(getStringFromWasm0(arg0, arg1));/fixedFunction(getStringFromWasm0(arg0, arg1));/; s/new Function(getStringFromWasm0(arg0, arg1), getStringFromWasm0(arg2, arg3));/fixedFunction(getStringFromWasm0(arg2, arg3));/' \
  node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler.mjs > "$OUT/typst.js"
cat >> "$OUT/typst.js" <<'JS'

// Added by DocDrip's build-engine.sh: no text is run as code.
function fixedFunction(text) {
    if (text === 'return 0') return () => 0;
    if (text === 'return true') return () => true;
    return () => { throw new Error(text); };
}
JS
cp node_modules/pdfjs-dist/legacy/build/pdf.min.mjs "$OUT/pdf.js"
cp node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs "$OUT/pdf.worker.js"
cp node_modules/@cantoo/pdf-lib/dist/pdf-lib.esm.min.js "$OUT/pdf-tools.js"
echo "export { default } from 'utif';" > tiff-entry.js
node_modules/.bin/esbuild tiff-entry.js --bundle --minify --format=esm --outfile="$OUT/tiff.js"
# libheif stays a separate, unchanged file inside its wrapper, as its licence (LGPL) asks.
echo "export { default } from './node_modules/libheif-js/libheif-wasm/libheif.js';" > heic-entry.js
node_modules/.bin/esbuild heic-entry.js --bundle --platform=browser --format=esm --external:fs --external:path --external:crypto --external:ws --outfile="$OUT/heic.js"
gzip -9nc node_modules/libheif-js/libheif-wasm/libheif.wasm > "$OUT/heic.wasm.gz.bin"
# Tesseract reads the words in scans. Its language files are the accurate ones, packed small.
echo "export { default } from './node_modules/tesseract.js-core/tesseract-core-simd-lstm.js';" > reader-entry.js
node_modules/.bin/esbuild reader-entry.js --bundle --platform=browser --format=esm --external:fs --external:path --external:crypto --external:url --outfile="$OUT/reader.js"
gzip -9nc node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm > "$OUT/reader.wasm.gz.bin"
for l in eng hin; do gzip -dc "node_modules/@tesseract.js-data/$l/4.0.0_best_int/$l.traineddata.gz" | gzip -9n > "$OUT/$l.traineddata.gz.bin"; done
# What PDF.js needs to draw pages: letter tables, the standard fonts, and readers for scanned pictures.
# One file: the length of the list (4 bytes), the list (name: [start, length]), then the files.
node -e '
const fs = require("fs"), base = "node_modules/pdfjs-dist/", list = {}, parts = []; let at = 0;
for (const [folder, wanted] of [["cmaps", /bcmap$/], ["standard_fonts", /(pfb|ttf)$/], ["wasm", /^(jbig2|openjpeg|qcms_bg)\.wasm$/], ["iccs", /icc$/]])
  for (const name of fs.readdirSync(base + folder).sort()) if (wanted.test(name)) { const data = fs.readFileSync(base + folder + "/" + name); list[name] = [at, data.length]; parts.push(data); at += data.length; }
const head = Buffer.from(JSON.stringify(list)), size = Buffer.alloc(4); size.writeUInt32LE(head.length);
fs.writeFileSync("pdf-data", Buffer.concat([size, head, ...parts]));'
gzip -9nc pdf-data > "$OUT/pdf-data.gz.bin"
# Packed by hand and unpacked in the page, so the download is small on any host.
gzip -9nc node_modules/pandoc-wasm/src/pandoc.wasm > "$OUT/pandoc.wasm.gz.bin"
gzip -9nc node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm > "$OUT/typst.wasm.gz.bin"
# LibreOffice reads old Office files. It is optional: DocDrip asks before it downloads this part.
node "$HERE/build-office.cjs" node_modules/@matbee/libreoffice-converter/wasm .
cp office.js "$OUT/office.js"
gzip -9nc office.wasm > "$OUT/office.wasm.gz.bin"; gzip -9nc office.data > "$OUT/office.data.gz.bin"
NOTO=https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts
TYPST=https://raw.githubusercontent.com/typst/typst-assets/main/files/fonts
for f in NotoSans/hinted/ttf/NotoSans-Regular.ttf NotoSans/hinted/ttf/NotoSans-Bold.ttf NotoSans/hinted/ttf/NotoSans-Italic.ttf NotoSans/hinted/ttf/NotoSans-BoldItalic.ttf \
  NotoSansDevanagari/hinted/ttf/NotoSansDevanagari-Regular.ttf NotoSansDevanagari/hinted/ttf/NotoSansDevanagari-Bold.ttf; do curl -sSfO "$NOTO/$f"; done
curl -sSfO "$TYPST/DejaVuSansMono.ttf"; curl -sSfO "$TYPST/NewCMMath-Regular.otf"
for f in *.ttf *.otf; do gzip -9nc "$f" > "$OUT/$f.gz.bin"; done
rm -rf "$WORK"; ls -l "$OUT"
