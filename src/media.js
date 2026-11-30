import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Áudio fica em disco só até ser processado (permite retomar após falha); depois é apagado.
export function createMediaStore(dir) {
  mkdirSync(dir, { recursive: true });
  const f = (id) => join(dir, String(id).replace(/[^\w.-]/g, '_') + '.bin');
  return {
    save: (id, buf) => writeFileSync(f(id), buf),
    load: (id) => (existsSync(f(id)) ? readFileSync(f(id)) : null),
    remove: (id) => { try { rmSync(f(id), { force: true }); } catch { /* ignora */ } },
  };
}
