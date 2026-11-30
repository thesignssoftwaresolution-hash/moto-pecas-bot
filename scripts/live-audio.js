// Teste manual do áudio: converte cada arquivo para OGG/Opus (como o WhatsApp envia), transcreve e interpreta.
// Uso (no container): node scripts/live-audio.js /caminho/a.aiff /caminho/b.aiff
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { config } from '../src/config.js';
import { createTranscriber } from '../src/transcribe.js';
import { createInterpreter } from '../src/interpret.js';

const transcribe = createTranscriber({ config });
const interpret = createInterpreter({ config });
const ctx = { today: '2026-12-02', weekday: 'quarta-feira', state: 'livre', openReceivables: [], recent: [] };

for (const f of process.argv.slice(2)) {
  const ogg = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', f, '-c:a', 'libopus', '-b:a', '24k', '-f', 'ogg', 'pipe:1'], { maxBuffer: 50 * 1024 * 1024 });
  if (ogg.status !== 0) { console.log('✗ ffmpeg', f, String(ogg.stderr).slice(0, 200)); continue; }
  const t0 = Date.now();
  try {
    const texto = await transcribe(ogg.stdout, 'audio/ogg; codecs=opus');
    const ms = Date.now() - t0;
    const r = await interpret(texto, ctx);
    console.log(`• ${f} (${(ogg.stdout.length / 1024).toFixed(1)} KB ogg, transcrição ${ms} ms)\n   transcrição: ${texto}`);
    if (!r.ok) { console.log('   interpretação falhou:', r.error); continue; }
    for (const m of r.value.movimentos) console.log(`   → ${m.tipo} | ${m.categoria} | R$ ${m.valor} | ${m.meio} | ${m.conta}${m.conta_destino ? ' → ' + m.conta_destino : ''}${m.contraparte ? ' | ' + m.contraparte : ''}`);
    if (r.value.esclarecimento) console.log('   PERGUNTA:', r.value.esclarecimento);
  } catch (e) { console.log('✗', f, e.message); }
}
