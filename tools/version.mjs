// Calcule la version de l'app à partir du contenu de docs/. `node tools/version.mjs` l'écrit dans docs/sw.js.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const DOCS = new URL('../docs/', import.meta.url);
const SW = new URL('sw.js', DOCS);
const LINE = /const VERSION = '([^']*)';/;

export function versions() {
  const sw = readFileSync(SW, 'utf8');
  const files = [...sw.match(/const APP_SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const hash = createHash('sha256');
  // Fins de ligne normalisées : même version sous Windows et sur GitHub.
  const add = (text) => hash.update(text.replace(/\r\n/g, '\n'));
  add(sw.replace(LINE, ''));
  for (const f of files) add(f + readFileSync(new URL(f, DOCS), 'latin1'));
  return { sw, written: sw.match(LINE)[1], expected: hash.digest('hex').slice(0, 12) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { sw, expected } = versions();
  writeFileSync(SW, sw.replace(LINE, `const VERSION = '${expected}';`));
  console.log(`Version ${expected}`);
}
