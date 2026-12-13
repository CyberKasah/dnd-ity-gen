#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const DEFAULT_SRC = 'C:\\Users\\bulba\\Downloads\\Textures';
const srcDir = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_SRC;
const outCustomDir = path.join(projectRoot, 'public', 'textures', 'custom');
const manifestPath = path.join(projectRoot, 'public', 'textures', 'manifest.json');

const CATALOG_KEYS = [
  'Grass_normal', 'Grass_lighted', 'Grass_darked', 'Grass_desatured', 'Grass_bluetint',
  'Grass_swamp_normal', 'Grass_swamp_lighted', 'Grass_swamp_dark', 'Grass_corrupted', 'Grass_overcorrupted',
  'dirt_normal', 'dirt_lighted', 'dirt_lighted_rocks', 'dirt_desatured', 'dirt_desatured_rocks',
  'dirt_overdesatured', 'dirt_clay', 'dirt_claydarked', 'dirt_corrupted', 'dirt_corrupted_lighted', 'dirt_overcorrupted',
  'snow_normal', 'snow_dark', 'snow_super_dark',
  'floor_19', 'floor_13',
];

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

if (!fs.existsSync(srcDir)) {
  console.error(`[sync-textures] Папка не найдена: ${srcDir}`);
  console.error(`Передай путь аргументом: node scripts/sync-textures.mjs "C:\\путь\\к\\Textures"`);
  process.exit(1);
}

const allFiles = walkFiles(srcDir);
const matched = new Map();

for (const filePath of allFiles) {
  const base = path.basename(filePath);
  const lower = base.toLowerCase();
  if (!/\.(png|webp|jpe?g)$/i.test(lower)) continue;
  if (lower.includes('_step_') || lower.includes('_nrm') || lower.endsWith('.meta')) continue;

  const noExt = lower.replace(/\.(png|webp|jpe?g)$/i, '');
  for (const id of CATALOG_KEYS) {
    const key = id.toLowerCase();
    const keySpaced = key.replace(/_/g, ' ');
    if (noExt === key || noExt === keySpaced || noExt === `${key}_up`) {
      matched.set(id, filePath);
      break;
    } else if (
      (noExt === `${key}_down` || noExt === `${key}_left` || noExt === `${key}_right`) &&
      !matched.has(id)
    ) {
      matched.set(id, filePath);
      break;
    }
  }
}

fs.mkdirSync(outCustomDir, { recursive: true });
const manifest = {};

for (const [id, srcFile] of matched.entries()) {
  const ext = path.extname(srcFile).toLowerCase();
  const destName = `${id}${ext}`;
  const destPath = path.join(outCustomDir, destName);
  fs.copyFileSync(srcFile, destPath);
  manifest[id] = `textures/custom/${destName}`;
  console.log(`  ✓ ${id.padEnd(24)} <- ${path.relative(srcDir, srcFile)}`);
}

fs.writeFileSync(
  manifestPath,
  JSON.stringify({ syncedAt: new Date().toISOString(), source: srcDir, files: manifest }, null, 2),
  'utf8'
);
console.log(`\n[sync-textures] Готово! Подтянуто ${matched.size}/${CATALOG_KEYS.length} текстур (файлы _step_ и .meta пропущены).`);
console.log(`[sync-textures] Манифест записан: ${manifestPath}`);
