import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import zlib from 'node:zlib';

const root = process.cwd();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function ensureAppIcon(iconPath) {
  fs.mkdirSync(path.dirname(iconPath), { recursive: true });
  const size = 256;
  const raw = Buffer.alloc((size * 4 + 1) * size);

  const setPx = (x, y, r, g, b, a = 255) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const row = y * (size * 4 + 1) + 1;
    const idx = row + x * 4;
    const alpha = a / 255;
    const inv = 1 - alpha;
    raw[idx] = Math.round(r * alpha + raw[idx] * inv);
    raw[idx + 1] = Math.round(g * alpha + raw[idx + 1] * inv);
    raw[idx + 2] = Math.round(b * alpha + raw[idx + 2] * inv);
    raw[idx + 3] = Math.min(255, Math.round(a + raw[idx + 3] * inv));
  };

  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      // Rounded square mask (radius 52)
      const rx = Math.max(0, Math.abs(x - 127.5) - 75.5);
      const ry = Math.max(0, Math.abs(y - 127.5) - 75.5);
      const dist = Math.hypot(rx, ry);
      if (dist <= 52) {
        const edgeA = dist > 50.5 ? Math.max(0, Math.round((52 - dist) * 170)) : 255;
        const grad = (x + y) / (size * 2);
        const bgR = Math.round(11 + grad * 10);
        const bgG = Math.round(15 + grad * 14);
        const bgB = Math.round(26 + grad * 22);
        setPx(x, y, bgR, bgG, bgB, edgeA);
      }
    }
  }

  // Cyan & Violet rhythm lane bars inside icon
  const bars = [
    { x0: 46, x1: 72, y0: 96, y1: 184, color: [81, 222, 209] },
    { x0: 92, x1: 118, y0: 64, y1: 184, color: [168, 141, 255] },
    { x0: 138, x1: 164, y0: 80, y1: 184, color: [105, 178, 255] },
    { x0: 184, x1: 210, y0: 110, y1: 184, color: [255, 205, 111] },
  ];

  for (const bar of bars) {
    for (let y = bar.y0; y <= bar.y1; y++) {
      for (let x = bar.x0; x <= bar.x1; x++) {
        setPx(x, y, bar.color[0], bar.color[1], bar.color[2], 245);
      }
    }
  }

  // Crisp judgment line across bottom
  for (let y = 194; y <= 204; y++) {
    for (let x = 38; x <= 218; x++) {
      setPx(x, y, 235, 241, 253, 240);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 9 });
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(iconPath, png);
}

function run(cmd) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd: root, stdio: 'inherit' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const iconPath = path.join(root, 'electron', 'assets', 'icon.png');
  if (!fs.existsSync(iconPath)) {
    ensureAppIcon(iconPath);
  }

  run('npm run build');

  const distHtml = path.join(root, 'dist', 'index.html');
  if (!fs.existsSync(distHtml)) {
    throw new Error('dist/index.html was not generated.');
  }
  const html = fs.readFileSync(distHtml, 'utf8');
  if (/src="\/assets\//.test(html) || /href="\/assets\//.test(html)) {
    throw new Error('dist/index.html contains absolute /assets/ paths; check vite.config.ts base: "./"');
  }

  const hasElectron = fs.existsSync(path.join(root, 'node_modules', 'electron'));
  const hasBuilder = fs.existsSync(path.join(root, 'node_modules', 'electron-builder'));
  if (!hasElectron || !hasBuilder) {
    run('npm install --no-save electron electron-builder');
  }

  run('npx electron-builder --config electron-builder.json --win --x64');
  console.log('\nГотово! Исполняемые файлы .exe собраны в папке release/.');
}
