// App icon drawn in code (blue rounded square with a white magnifier), so there are no binary assets to maintain.
// rgba(size) -> Uint8Array RGBA; png(size) -> Buffer; ico() -> Buffer (PNG-compressed .ico for Windows).
import { deflateSync, crc32 } from "node:zlib";

export function rgba(size) {
  const out = new Uint8Array(size * size * 4), S = 4; // 4x4 supersampling
  const inRounded = (x, y) => { const r = 0.22, cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r); return (x - cx) ** 2 + (y - cy) ** 2 <= r * r; };
  const distSeg = (x, y, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - ax - t * dx, y - ay - t * dy); };
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let bg = 0, fg = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const x = (px + (sx + 0.5) / S) / size, y = (py + (sy + 0.5) / S) / size;
      if (!inRounded(x, y)) continue;
      bg++;
      const ring = Math.abs(Math.hypot(x - 0.44, y - 0.44) - 0.19) <= 0.045;
      const handle = distSeg(x, y, 0.59, 0.59, 0.75, 0.75) <= 0.055;
      if (ring || handle) fg++;
    }
    const a = bg / (S * S), f = bg ? fg / bg : 0, i = (py * size + px) * 4;
    out[i] = Math.round(0x0b + (255 - 0x0b) * f); out[i + 1] = Math.round(0x57 + (255 - 0x57) * f); out[i + 2] = Math.round(0xd0 + (255 - 0xd0) * f); out[i + 3] = Math.round(a * 255);
  }
  return out;
}

export function png(size) {
  const px = rgba(size), raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; Buffer.from(px.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export function ico(sizes = [16, 32, 48, 256]) {
  const images = sizes.map(png), head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((s, i) => {
    const e = 6 + 16 * i;
    head[e] = s >= 256 ? 0 : s; head[e + 1] = s >= 256 ? 0 : s; head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(images[i].length, e + 8); head.writeUInt32LE(offset, e + 12); offset += images[i].length;
  });
  return Buffer.concat([head, ...images]);
}
