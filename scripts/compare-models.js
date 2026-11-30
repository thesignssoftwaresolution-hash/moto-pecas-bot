// Compara modelos na interpretação de frases difíceis. Uso: node --env-file=.env scripts/compare-models.js modeloA modeloB ...
import { createInterpreter } from '../src/interpret.js';
import { config } from '../src/config.js';

const ctx = { today: '2026-12-02', weekday: 'quarta-feira', state: 'livre', openReceivables: [], recent: [] };
const frases = [
  'Fiz um serviço de injeção eletrônica de trezentos e vinte. O cliente pagou cem no Pix e o resto fica pra semana que vem.',
  'Fiz um serviço de 150, o cara me deu 100 no pix e o resto fica pra depois',
  'Fiz um serviço de 150, mas o cliente vai pagar amanhã.',
  'Troquei óleo de uma moto, 40 reais, dinheiro. Vendi um pneu de 180 no débito. Paguei 25 de almoço.',
  'Tirei cem para mim e passei duzentos da Tontro Mercado pago.',
  'Rapaz, botei 50 conto de gasolina e paguei 1500 do aluguel.',
  'gastei uns 50 de gasolina mais ou menos',
  'Recebi 150 de uma elétrica no pix.',
];
const modelos = process.argv.slice(2);
for (const modelo of modelos) {
  console.log(`\n=== ${modelo}`);
  const interpret = createInterpreter({ config: { ...config, openrouterModel: modelo } });
  for (const f of frases) {
    const t0 = Date.now();
    const r = await interpret(f, ctx);
    const ms = Date.now() - t0;
    if (!r.ok) { console.log(`✗ ${f.slice(0, 50)} → ${r.error}`); continue; }
    const v = r.value;
    console.log(`• ${f.slice(0, 60)} (${ms} ms)\n   ${v.movimentos.map((m) => `${m.tipo}:${m.categoria}:${m.valor}:${m.meio}`).join(' ; ') || '-'}${v.esclarecimento ? ' PERGUNTA: ' + v.esclarecimento : ''}`);
  }
}
