// Puts files into a .zip without compressing them again (most formats here are already compressed).
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(bytes) { let c = ~0; for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; }

export async function zip(entries) {
  const parts = [], index = [];
  let offset = 0, indexSize = 0;
  for (const [name, blob] of entries) {
    const path = new TextEncoder().encode(name), data = new Uint8Array(await blob.arrayBuffer());
    const shared = new DataView(new ArrayBuffer(26)); // the fields that both headers hold
    shared.setUint16(0, 20, true);
    shared.setUint16(2, 0x0800, true); // names are UTF-8
    shared.setUint16(8, 0x21, true);   // 1 January 1980, as no date is known
    shared.setUint32(10, crc32(data), true);
    shared.setUint32(14, data.length, true);
    shared.setUint32(18, data.length, true);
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
