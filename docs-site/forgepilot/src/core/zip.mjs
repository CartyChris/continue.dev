const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_END = 0x06054b50;
const ZIP_LIMITS = { maxEntries: 5000, maxTotal: 50e6, maxEntry: 10e6 };
const ZIP_STEP = 16384;

const zipCrcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

const zipCrc = (bytes) => {
  let crc = -1;
  for (const b of bytes) crc = zipCrcTable[(crc ^ b) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
};

const zipDamaged = (what) =>
  new Error(`This zip file is damaged (${what}). Try downloading it again.`);
const zipTooLarge = () =>
  new Error("This zip file is too large to unpack safely here.");

const zipJoin = (chunks, size) => {
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

// Input goes in small steps so that a zip bomb is noticed before the browser
// has inflated all of it.
async function zipPump(stream, bytes, max) {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const feed = (async () => {
    for (let i = 0; i < bytes.length; i += ZIP_STEP)
      await writer.write(bytes.subarray(i, i + ZIP_STEP));
    await writer.close();
  })();
  feed.catch(() => {}); // the reader reports the same failure
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      reader.cancel().catch(() => {});
      throw zipTooLarge();
    }
    chunks.push(value);
  }
  await feed;
  return zipJoin(chunks, size);
}

const zipDeflater = () => {
  try {
    new CompressionStream("deflate-raw");
  } catch {
    return null;
  }
  return (data) =>
    zipPump(new CompressionStream("deflate-raw"), data, Infinity);
};

// Times are written in UTC, so one `now` gives the same bytes everywhere.
const zipDosTime = (now) => {
  const d = new Date(now);
  const year = Math.min(Math.max(d.getUTCFullYear(), 1980), 2107);
  return (
    (((year - 1980) << 25) |
      ((d.getUTCMonth() + 1) << 21) |
      (d.getUTCDate() << 16) |
      (d.getUTCHours() << 11) |
      (d.getUTCMinutes() << 5) |
      (d.getUTCSeconds() >> 1)) >>>
    0
  );
};

/** `deflate`: async bytes -> bytes; null stores everything uncompressed. */
export async function zipFiles(
  entries,
  { now = Date.now(), deflate = zipDeflater() } = {},
) {
  if (entries.length >= 0xffff) throw new Error("Too many files for one zip.");
  const encoder = new TextEncoder();
  const time = zipDosTime(now);
  const parts = [];
  const central = [];
  let offset = 0;
  let centralSize = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.path);
    if (name.length > 0xffff) throw new Error("A file name is too long.");
    const data =
      typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    const packed = deflate && data.length ? await deflate(data) : data;
    const smaller = packed.length < data.length;
    const body = smaller ? packed : data;

    // Bytes 4-29 of a local header are bytes 6-31 of its central record.
    const shared = new DataView(new ArrayBuffer(26));
    shared.setUint16(0, 20, true);
    shared.setUint16(2, 0x800, true); // names are UTF-8
    shared.setUint16(4, smaller ? 8 : 0, true);
    shared.setUint32(6, time, true);
    shared.setUint32(10, zipCrc(data), true);
    shared.setUint32(14, body.length, true);
    shared.setUint32(18, data.length, true);
    shared.setUint16(22, name.length, true);
    const sharedBytes = new Uint8Array(shared.buffer);

    const local = new Uint8Array(30);
    new DataView(local.buffer).setUint32(0, ZIP_LOCAL, true);
    local.set(sharedBytes, 4);
    parts.push(local, name, body);

    const record = new Uint8Array(46);
    const view = new DataView(record.buffer);
    view.setUint32(0, ZIP_CENTRAL, true);
    view.setUint16(4, 20, true);
    record.set(sharedBytes, 6);
    view.setUint32(42, offset, true);
    central.push(record, name);

    offset += 30 + name.length + body.length;
    centralSize += 46 + name.length;
    if (offset + centralSize >= 0xffffffff)
      throw new Error("These files are too large for one zip.");
  }
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, ZIP_END, true);
  view.setUint16(8, entries.length, true);
  view.setUint16(10, entries.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, offset, true);
  return zipJoin([...parts, ...central, end], offset + centralSize + 22);
}

const zipFindEnd = (view) => {
  const last = view.byteLength - 22;
  for (let at = last; at >= 0 && at >= last - 0xffff; at--)
    if (
      view.getUint32(at, true) === ZIP_END &&
      at + 22 + view.getUint16(at + 20, true) <= view.byteLength
    )
      return at;
  throw new Error("This is not a zip file, or its end is missing.");
};

const zipName = (bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
};

export async function unzipFiles(bytes, limits) {
  const { maxEntries, maxTotal, maxEntry } = { ...ZIP_LIMITS, ...limits };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = zipFindEnd(view);
  const count = view.getUint16(end + 10, true);
  const zip64 = () => new Error("ZIP64 archives are not supported here.");
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) throw zip64();
  if (count > maxEntries)
    throw new Error(`This zip has too many files (${count}).`);

  const out = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || view.getUint32(at, true) !== ZIP_CENTRAL)
      throw zipDamaged("bad file list");
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameEnd = at + 46 + view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const next =
      nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > end) throw zipDamaged("bad file list");
    if ([packedSize, size, local].includes(0xffffffff)) throw zip64();
    const path = zipName(bytes.subarray(at + 46, nameEnd));
    at = next;
    if (path.endsWith("/") || path.startsWith("__MACOSX/")) continue;
    if (flags & 1)
      throw new Error("This zip is encrypted. Unpack it with its password.");
    if (method !== 0 && method !== 8)
      throw new Error(`"${path}" uses an unsupported zip method (${method}).`);

    if (local + 30 > end || view.getUint32(local, true) !== ZIP_LOCAL)
      throw zipDamaged("bad file header");
    const start =
      local +
      30 +
      view.getUint16(local + 26, true) +
      view.getUint16(local + 28, true);
    if (start + packedSize > end) throw zipDamaged("a file is cut off");
    const packed = bytes.subarray(start, start + packedSize);
    const max = Math.min(maxEntry, maxTotal - total);
    let data;
    if (method === 0) {
      if (packedSize > max) throw zipTooLarge();
      data = packed.slice();
    } else {
      const tooLarge = zipTooLarge().message;
      try {
        data = await zipPump(
          new DecompressionStream("deflate-raw"),
          packed,
          max,
        );
      } catch (e) {
        if (e?.message === tooLarge) throw e;
        throw zipDamaged("a file cannot be unpacked");
      }
    }
    if (data.length !== size || zipCrc(data) !== crc)
      throw zipDamaged("a checksum does not match");
    total += data.length;
    out.push({ path, data });
  }
  return out;
}

export function isProbablyText(bytes) {
  const head = bytes.subarray(0, 8000);
  if (head.includes(0)) return false;
  try {
    // `stream` allows a character that is cut in two at the end of the sample.
    new TextDecoder("utf-8", { fatal: true }).decode(head, {
      stream: bytes.length > head.length,
    });
    return true;
  } catch {
    return false;
  }
}

export function decodeText(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
