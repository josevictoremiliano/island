// The frontend is served as plain files by Tauri, including offline installations.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const dest = path.join(root, 'src/vendor');
fs.mkdirSync(dest, { recursive: true });
for (const [source, target] of [
  ['marked/lib/marked.umd.js', 'marked.js'],
  ['marked/LICENSE', 'marked.LICENSE'],
  ['dompurify/dist/purify.es.mjs', 'purify.es.mjs'],
  ['dompurify/LICENSE', 'dompurify.LICENSE']
]) fs.copyFileSync(path.join(root, 'node_modules', source), path.join(dest, target));
