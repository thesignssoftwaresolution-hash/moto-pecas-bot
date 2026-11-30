// Teste manual (gasta centavos): roda as frases do mecânico na IA real e mostra a interpretação.
import { createInterpreter } from '../src/interpret.js';
import { config } from '../src/config.js';

const interpret = createInterpreter({ config });
const ctx = {
  today: '2026-12-02', weekday: 'quarta-feira', state: 'livre',
  openReceivables: [{ id: 1, cliente: 'Zé', servico: 'Revisão', pendente_cents: 15000 }],
  recent: [{ id: 7, data: '2026-12-02', tipo: 'RECEITA', descricao: 'Elétrica', valor_cents: 10000, meio: 'PIX' }],
};
const frases = process.argv.slice(2).length ? process.argv.slice(2) : [
  'Recebi 150 de uma elétrica no pix.', 'Entrou 80 em dinheiro.', 'Vendi uma bateria de 200 no cartão.', 'Paguei 300 de peças no Roberto.', 'Botei 50 de gasolina.',
  'Tirei 100 pra mim.', 'Paguei 1500 do aluguel.', 'Passei 200 da Ton pro Mercado Pago.', 'Fiz um serviço de 150, mas o cliente vai pagar amanhã.',
  'Hoje eu recebi cento e cinquenta de uma elétrica, oitenta de uma troca de óleo e paguei duzentos de peças.',
  'Fiz um serviço de 150, o cara me deu 100 no pix e o resto fica pra depois', 'O Zé pagou os 150 que devia no dinheiro',
  'Na verdade foram 150, não 100.', 'Apaga aquele gasto de gasolina.', 'Aquela compra foi ontem.', 'O pagamento foi no cartão, não no PIX.', 'Aquele dinheiro que tirei era pra mim.',
  'Reabre o fechamento de ontem.', 'Hoje entrou 850, sendo 300 em dinheiro, 350 no pix e 200 no cartão.', 'Hoje a oficina não abriu', 'botei sei lá, 50 ou 150 de gasolina',
  'paguei a parcela da moto 400 conto', 'coloquei 500 do meu bolso no caixa', 'ontem entrou mil e duzentos de uma injeção eletrônica no débito', 'quanto gastamos com peças este mês?', 'compare esta semana com a anterior',
];
for (const f of frases) {
  const r = await interpret(f, ctx);
  if (!r.ok) { console.log('✗', f, '→', r.error); continue; }
  const v = r.value;
  const movs = v.movimentos.map((m) => `${m.tipo}|${m.categoria}|R$${m.valor}|${m.meio}|${m.conta}${m.conta_destino ? '→' + m.conta_destino : ''}|${m.data}${m.cliente ? '|' + m.cliente : ''}${m.contraparte ? '|' + m.contraparte : ''}`);
  console.log('•', f, '\n   →', v.intencao, movs.join(' ; '), v.totais ? JSON.stringify(v.totais) : '', v.alvo ? 'alvo=' + JSON.stringify(v.alvo) : '', v.novos ? 'novos=' + JSON.stringify(v.novos) : '', v.consulta ? JSON.stringify(v.consulta) : '', v.dia ? 'dia=' + v.dia : '', v.esclarecimento ? 'PERGUNTA: ' + v.esclarecimento : '');
}
