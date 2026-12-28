#!/bin/sh
# Rebuilds docdrip/engine/1 from published packages. Run it from docdrip/, only to update a version.
# After an update, use a new folder number here, in worker.js and in vercel.json, because browsers keep the old one.
set -e
OUT="$PWD/engine/1"; WORK=$(mktemp -d); mkdir -p "$OUT"
cd "$WORK"
npm init -y >/dev/null
npm i --silent --ignore-scripts pandoc-wasm@1.2.0 @bjorn3/browser_wasi_shim @myriaddreamin/typst-ts-web-compiler@0.7.0 pdfjs-dist@6.5.438 esbuild@0.25.12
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
# Packed by hand and unpacked in the page, so the download is small on any host.
gzip -9nc node_modules/pandoc-wasm/src/pandoc.wasm > "$OUT/pandoc.wasm.gz.bin"
gzip -9nc node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm > "$OUT/typst.wasm.gz.bin"
NOTO=https://raw.githubusercontent.com/notofonts/notofonts.github.io/main/fonts
TYPST=https://raw.githubusercontent.com/typst/typst-assets/main/files/fonts
for f in NotoSans/hinted/ttf/NotoSans-Regular.ttf NotoSans/hinted/ttf/NotoSans-Bold.ttf NotoSans/hinted/ttf/NotoSans-Italic.ttf NotoSans/hinted/ttf/NotoSans-BoldItalic.ttf \
  NotoSansDevanagari/hinted/ttf/NotoSansDevanagari-Regular.ttf NotoSansDevanagari/hinted/ttf/NotoSansDevanagari-Bold.ttf; do curl -sSfO "$NOTO/$f"; done
curl -sSfO "$TYPST/DejaVuSansMono.ttf"; curl -sSfO "$TYPST/NewCMMath-Regular.otf"
for f in *.ttf *.otf; do gzip -9nc "$f" > "$OUT/$f.gz.bin"; done
rm -rf "$WORK"; ls -l "$OUT"
