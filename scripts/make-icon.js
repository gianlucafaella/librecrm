'use strict';
// Genera le icone dell'app senza librerie esterne: desktop (PNG 256) e Android (mipmap legacy + adaptive).
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

// shape: 'rounded' (quadrato arrotondato con gradiente), 'circle' (cerchio con gradiente), 'none' (solo la "C", sfondo trasparente)
// ring: scala della "C" rispetto al lato (1 = come l'icona desktop)
function render(S, { shape = 'rounded', ring = 1 } = {}) {
  const px = Buffer.alloc(S * (S * 4 + 1));
  const k = S / 256, c = S / 2;
  const mix = (a, b, t) => Math.round(a + (b - a) * t);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const o = y * (S * 4 + 1) + 1 + x * 4;
      let inside = true;
      if (shape === 'rounded') {
        const r = 56 * k, cx = Math.min(Math.max(x, r), S - 1 - r), cy = Math.min(Math.max(y, r), S - 1 - r);
        inside = Math.hypot(x - cx, y - cy) <= r;
      } else if (shape === 'circle') inside = Math.hypot(x - c + 0.5, y - c + 0.5) <= c;
      const t = (x + y) / (2 * S);
      let rgba = shape === 'none' ? [0, 0, 0, 0] : inside ? [mix(0x63, 0x8b, t), mix(0x66, 0x5c, t), mix(0xf1, 0xf6, t), 255] : [0, 0, 0, 0];
      const d = Math.hypot(x - c + 0.5, y - c + 0.5) / (k * ring), ang = Math.atan2(y - c + 0.5, x - c + 0.5);
      if (inside && d > 52 && d < 86 && Math.abs(ang) > 0.75) rgba = [255, 255, 255, 255];
      px.set(rgba, o);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let v = n; for (let i = 0; i < 8; i++) v = v & 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1; return v >>> 0; });
  const crc = (b) => { let v = 0xffffffff; for (const x of b) v = crcTable[(v ^ x) & 0xff] ^ (v >>> 8); return (v ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const cc = Buffer.alloc(4); cc.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(px)), chunk('IEND', Buffer.alloc(0))]);
}

const write = (rel, buf) => { const f = path.join(ROOT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); };

// Desktop
for (const out of ['build/icon.png', 'electron/icon.png']) write(out, render(256));

// Android (solo se il progetto esiste): legacy 48dp, adaptive foreground 108dp (la "C" resta nella zona sicura)
const RES = 'android/app/src/main/res';
if (fs.existsSync(path.join(ROOT, RES))) {
  const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [d, m] of Object.entries(dens)) {
    write(`${RES}/mipmap-${d}/ic_launcher.png`, render(Math.round(48 * m), { shape: 'rounded' }));
    write(`${RES}/mipmap-${d}/ic_launcher_round.png`, render(Math.round(48 * m), { shape: 'circle' }));
    write(`${RES}/mipmap-${d}/ic_launcher_foreground.png`, render(Math.round(108 * m), { shape: 'none', ring: 0.62 }));
  }
  write(`${RES}/values/ic_launcher_background.xml`, '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#6E60F3</color>\n</resources>\n');
}
console.log('Icone generate');
