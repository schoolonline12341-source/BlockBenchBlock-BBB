// Regenerate examples/*.geo.json from the presets in web/core.js.
// Run: node tools/gen_examples.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESETS, exportGeometry } from '../web/core.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'examples'), { recursive: true });
const names = { full: 'full_cube', slab: 'slab', pillar: 'pillar', crate: 'crate', stairs: 'stairs' };
for (const [preset, file] of Object.entries(names)) {
  const geo = exportGeometry(PRESETS[preset]());
  const path = join(root, 'examples', `${file}.geo.json`);
  writeFileSync(path, JSON.stringify(geo, null, 2) + '\n');
  console.log('wrote', path);
}
