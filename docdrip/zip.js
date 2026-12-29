// Writes and reads .zip files.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(bytes) { let c = ~0; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; }

const squeeze = async (data, how) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(how)).arrayBuffer());

// Entries are [name, blob], or [name, entry from unzip] to pass a file on as it was packed.
// Most formats here are already compressed, so blobs are only packed smaller when asked.
export async function zip(entries, smaller = false) {
  const parts = [], index = [];
  let offset = 0, indexSize = 0;
  for (const [name, item] of entries) {
    const path = new TextEncoder().encode(name);
    let { method = 0, crc, size, packed: data } = item;
    if (item instanceof Blob) {
      data = new Uint8Array(await item.arrayBuffer());
      [crc, size] = [crc32(data), data.length];
      if (smaller) { data = await squeeze(data, new CompressionStream('deflate-raw')); method = 8; }
    }
    const shared = new DataView(new ArrayBuffer(26)); // the fields that both headers hold
    shared.setUint16(0, 20, true);
    shared.setUint16(2, 0x0800, true); // names are UTF-8
    shared.setUint16(4, method, true);
    shared.setUint16(8, 0x21, true);   // 1 January 1980, as no date is known
    shared.setUint32(10, crc, true);
    shared.setUint32(14, data.length, true);
    shared.setUint32(18, size, true);
    shared.setUint16(22, path.length, true);
    parts.push(new Uint8Array([0x50, 0x4b, 3, 4]), shared, path, data);
    const tail = new DataView(new ArrayBuffer(14));
    tail.setUint32(10, offset, true);
    index.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), shared, tail, path);
    offset += 30 + path.length + data.length;
    indexSize += 46 + path.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, indexSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...index, end], { type: 'application/zip' });
}

// Lists the files in a .zip. Each one is unpacked only when its bytes() are asked for.
export async function unzip(file) {
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer), out = [];
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left; left--) {
    if (view.getUint32(at, true) !== 0x02014b50 || view.getUint16(at + 8, true) & 1) throw new Error('not a readable zip');
    const method = view.getUint16(at + 10, true), length = view.getUint16(at + 28, true), from = view.getUint32(at + 42, true);
    if (method !== 0 && method !== 8) throw new Error('unknown packing');
    const start = from + 30 + view.getUint16(from + 26, true) + view.getUint16(from + 28, true);
    const packed = bytes.subarray(start, start + view.getUint32(at + 20, true));
    out.push({
      name: new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + length)), method, packed,
      crc: view.getUint32(at + 16, true), size: view.getUint32(at + 24, true),
      bytes: async () => (method ? squeeze(packed, new DecompressionStream('deflate-raw')) : packed),
    });
    at += 46 + length + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return out;
}
