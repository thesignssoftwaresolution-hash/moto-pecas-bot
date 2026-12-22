import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, mov, it, at } from './helpers.js';
import { summarize } from '../src/domain.js';

const sum = (db, from = '2026-12-01', to = '2026-12-31') => summarize(db.movements({ from, to }), new Map(db.movements({}).map((m) => [m.id, m])));

test('receita por texto: registra, classifica e confirma curto', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ descricao: 'Serviço de elétrica', categoria: 'Elétrica', valor: 150, meio: 'PIX' })] })] });
  await t.say('Recebi 150 de uma elétrica no pix.');
  assert.equal(t.last(), '✅ Anotado! R$ 150,00 recebidos por PIX — Serviço de elétrica.');
  const [m] = t.db.movements();
  assert.deepEqual([m.tipo, m.valor_cents, m.meio, m.categoria, m.origem], ['RECEITA', 15000, 'PIX', 'Elétrica', 'texto']);
  assert.equal(t.syncs(), 1);
});

test('despesa por texto (fornecedor) vira compra de estoque no resumo, fora das despesas operacionais', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ tipo: 'DESPESA_OPERACIONAL', descricao: 'Peças', categoria: 'Fornecedores de peças', contraparte: 'Roberto', valor: 300 })] })] });
  await t.say('Paguei 300 de peças no Roberto.');
  assert.match(t.last(), /Gasto de R\$ 300,00 — Peças \(Roberto\)/);
  const s = sum(t.db);
  assert.equal(s.comprasEstoque, 30000); assert.equal(s.despesasOperacionais, 0); assert.equal(s.pagamentosOperacionais, 30000);
});

test('áudio: transcreve, guarda transcrição e origem, e apaga o arquivo', async () => {
  const t = setup({ transcribe: async () => 'recebi cento e cinquenta de uma elétrica no pix', script: [it({ movimentos: [mov({ descricao: 'Elétrica', categoria: 'Elétrica', valor: 150, meio: 'PIX' })] })] });
  await t.voice();
  const msg = t.db.getMessage('m1');
  assert.equal(msg.transcript, 'recebi cento e cinquenta de uma elétrica no pix');
  assert.equal(t.calls[0].text, 'recebi cento e cinquenta de uma elétrica no pix'); // texto e áudio convergem para o mesmo pipeline
  assert.equal(t.db.movements()[0].origem, 'audio');
  assert.equal(t.files.size, 0);
});

test('áudio com várias movimentações: entradas, saídas e totais', async () => {
  const t = setup({ script: [it({ movimentos: [
    mov({ descricao: 'Elétrica', categoria: 'Elétrica', valor: 150 }), mov({ descricao: 'Troca de óleo', categoria: 'Troca de óleo', valor: 80 }),
    mov({ tipo: 'DESPESA_OPERACIONAL', descricao: 'Compra de peças', categoria: 'Fornecedores de peças', valor: 200 })] })] });
  await t.voice();
  const txt = t.last();
  assert.match(txt, /Anotei tudo!/); assert.match(txt, /Elétrica: R\$ 150,00/); assert.match(txt, /Troca de óleo: R\$ 80,00/);
  assert.match(txt, /Compra de peças: R\$ 200,00/); assert.match(txt, /Total recebido: R\$ 230,00/); assert.match(txt, /Total gasto: R\$ 200,00/);
  assert.equal(t.db.movements().length, 3);
});

test('áudio incompreensível: pede de novo e não registra nada', async () => {
  const t = setup({ transcribe: async () => { throw new Error('áudio inaudível'); } });
  await t.voice();
  assert.match(t.last(), /Não consegui entender o áudio/);
  assert.equal(t.db.movements().length, 0);
  assert.equal(t.db.getMessage('m1').status, 'falha_transcricao');
  assert.equal(t.files.size, 0);
});

test('valor ambíguo: pergunta antes de registrar e usa a resposta', async () => {
  const t = setup({ script: [
    it({ esclarecimento: 'Não consegui entender se foram R$ 50 ou R$ 150. Pode me confirmar?' }),
    it({ movimentos: [mov({ tipo: 'DESPESA_OPERACIONAL', descricao: 'Gasolina', categoria: 'Combustível', valor: 150 })] })] });
  await t.say('botei sei lá, cinquenta ou cento e cinquenta de gasolina'); // sem dígitos: quem pergunta é a IA
  assert.match(t.last(), /50 ou R\$ 150/);
  assert.equal(t.db.movements().length, 0);
  await t.say('foi 150');
  assert.match(t.calls[1].text, /Resposta do usuário: foi 150/); assert.match(t.calls[1].text, /gasolina/);
  assert.equal(t.db.movements()[0].valor_cents, 15000);
});

test('valor inválido (zero/negativo/alto demais) nunca é registrado', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ valor: 0 })] }), it({ movimentos: [mov({ valor: 500000 })] })] });
  await t.say('recebi nada'); assert.equal(t.db.movements().length, 0);
  await t.say('recebi 500 mil'); assert.match(t.last(), /Confirmando/); assert.equal(t.db.movements().length, 0);
});

test('mensagem duplicada (reentrega do webhook) não duplica lançamento nem resposta', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ valor: 80, descricao: 'Óleo' })] })] });
  const m = { msgId: 'dup1', role: 'owner', sender: 'x', kind: 'text', text: 'entrou 80' };
  await t.a.ingest(m); await t.a.ingest(m);
  assert.equal(t.db.movements().length, 1); assert.equal(t.sent.length, 1);
});

test('reprocessamento após falha: mensagem pendente é recuperada sem duplicar', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ valor: 80, descricao: 'Óleo' })] }), it({ movimentos: [mov({ valor: 80, descricao: 'Óleo' })] })] });
  t.db.registerMessage({ msgId: 'x1', chat: 'owner', sender: 'x', kind: 'text', text: 'entrou 80' }); // chegou, mas o processo caiu antes de tratar
  await t.a.recover();
  assert.equal(t.db.movements().length, 1);
  t.db.updateMessage('x1', { status: 'recebida' }); // simula queda DEPOIS de gravar e ANTES de marcar como processada
  await t.a.recover();
  assert.equal(t.db.movements().length, 1); // idempotência por mensagem + índice
});

test('erro ao gravar: avisa que nada foi registrado e não confirma', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ valor: 10 })] })] });
  const orig = t.db.insertMovement; t.db.insertMovement = () => { throw new Error('disco cheio'); };
  await t.say('entrou 10');
  t.db.insertMovement = orig;
  assert.match(t.last(), /Nada foi registrado/); assert.equal(t.db.movements().length, 0); assert.equal(t.db.getMessage('m1').status, 'erro');
});

test('correção de valor, com histórico de auditoria', async () => {
  const t = setup({ script: [
    it({ movimentos: [mov({ valor: 100, descricao: 'Óleo', meio: 'PIX' })] }),
    it({ intencao: 'corrigir', alvo: { ordem: 'ultimo' }, novos: { valor: 150 } })] });
  await t.say('recebi 100'); await t.say('na verdade foram 150, não 100');
  const m = t.db.movements()[0];
  assert.equal(m.valor_cents, 15000);
  assert.match(t.last(), /Corrigido/);
  const aud = t.db.all("SELECT * FROM audit WHERE action = 'corrigir'");
  assert.equal(aud.length, 1); assert.equal(JSON.parse(aud[0].before_json).valor_cents, 10000);
});

test('correção de meio de pagamento e retroativa ao dia fechado fica marcada', async () => {
  const t = setup({ script: [
    it({ movimentos: [mov({ valor: 100, descricao: 'Óleo', meio: 'PIX' })] }),
    it({ intencao: 'corrigir', alvo: { ordem: 'ultimo' }, novos: { meio: 'Cartão de crédito' } })] });
  await t.say('recebi 100 no pix');
  t.db.setDay('2026-12-01', 'fechado');
  await t.say('foi no cartão, não no pix');
  const m = t.db.movements()[0];
  assert.equal(m.meio, 'Cartão de crédito'); assert.equal(m.conciliacao, 'Corrigido após o fechamento');
});

test('"aquele dinheiro que tirei era pra mim": muda o tipo para retirada pessoal', async () => {
  const t = setup({ script: [
    it({ movimentos: [mov({ tipo: 'DESPESA_OPERACIONAL', descricao: 'Dinheiro tirado', categoria: 'Outras despesas', valor: 100 })] }),
    it({ intencao: 'corrigir', alvo: { descricao: 'tirado' }, novos: { tipo: 'RETIRADA_PESSOAL' } })] });
  await t.say('tirei 100'); await t.say('aquele dinheiro que tirei era pra mim');
  const s = sum(t.db);
  assert.equal(s.retiradas, 10000); assert.equal(s.pagamentosOperacionais, 0);
});

test('cancelar nunca apaga: fica cancelado e no histórico', async () => {
  const t = setup({ script: [
    it({ movimentos: [mov({ tipo: 'DESPESA_OPERACIONAL', descricao: 'Gasolina', categoria: 'Combustível', valor: 50 })] }),
    it({ intencao: 'cancelar', alvo: { descricao: 'gasolina' } })] });
  await t.say('botei 50 de gasolina'); await t.say('apaga aquele gasto de gasolina');
  assert.equal(t.db.movements().length, 0);
  const todos = t.db.movements({ includeCancelled: true });
  assert.equal(todos.length, 1); assert.equal(todos[0].status, 'cancelado');
  assert.equal(t.db.all("SELECT * FROM audit WHERE action = 'cancelar'").length, 1);
});

test('mais de um candidato: pergunta qual e aplica a escolha numérica', async () => {
  const g = (v) => it({ movimentos: [mov({ tipo: 'DESPESA_OPERACIONAL', descricao: 'Gasolina', categoria: 'Combustível', valor: v })] });
  const t = setup({ script: [g(50), g(30), it({ intencao: 'cancelar', alvo: { descricao: 'gasolina' } })] });
  await t.say('gasolina 50'); await t.say('gasolina 30'); await t.say('apaga o gasto de gasolina');
  assert.match(t.last(), /Qual deles/);
  await t.say('2'); // 2º da lista = o mais antigo (R$ 50)
  assert.equal(t.db.movements().length, 1); assert.equal(t.db.movements()[0].valor_cents, 3000);
});

test('transferência entre contas é neutra: não é receita nem despesa', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ tipo: 'TRANSFERENCIA_INTERNA', descricao: 'Ton para Mercado Pago', categoria: 'x', valor: 200, conta: 'Ton', conta_destino: 'Mercado Pago' })] })] });
  await t.say('Passei 200 da Ton pro Mercado Pago');
  assert.match(t.last(), /Não conta como entrada nem gasto/);
  const s = sum(t.db);
  assert.equal(s.recebimentos.total, 0); assert.equal(s.pagamentosOperacionais, 0); assert.equal(s.saldoGerado, 0);
});

test('transferência sem as duas contas pergunta antes', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ tipo: 'TRANSFERENCIA_INTERNA', descricao: 'Transferência', valor: 200, conta: 'Ton' })] })] });
  await t.say('passei 200 da Ton');
  assert.match(t.last(), /De qual conta para qual conta/); assert.equal(t.db.movements().length, 0);
});

test('retirada pessoal e pagamento de dívida ficam fora das despesas operacionais', async () => {
  const t = setup({ script: [it({ movimentos: [
    mov({ tipo: 'RETIRADA_PESSOAL', descricao: 'Retirada', valor: 100 }),
    mov({ tipo: 'PAGAMENTO_DIVIDA', descricao: 'Parcela da moto', valor: 400 }),
    mov({ tipo: 'APORTE_PROPRIETARIO', descricao: 'Aporte', valor: 50 }),
    mov({ valor: 1000, descricao: 'Serviço' })] })] });
  await t.say('tirei 100, paguei 400 da parcela, botei 50 do bolso e recebi 1000');
  const s = sum(t.db);
  assert.equal(s.retiradas, 10000); assert.equal(s.dividas, 40000); assert.equal(s.aportes, 5000);
  assert.equal(s.pagamentosOperacionais, 0); assert.equal(s.recebimentos.total, 100000); // aporte não é faturamento
  assert.equal(s.saldoOperacional, 100000); assert.equal(s.saldoGerado, 100000 - 10000 - 40000 + 5000);
});

test('serviço fiado não é dinheiro recebido e vira conta a receber', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ tipo: 'CONTAS_A_RECEBER', descricao: 'Revisão', categoria: 'Revisão', valor: 150, cliente: 'Zé', previsao: 'amanhã' })] })] });
  await t.say('fiz um serviço de 150, mas o cliente vai pagar amanhã');
  assert.match(t.last(), /a receber/);
  assert.equal(sum(t.db).recebimentos.total, 0);
  const [r] = t.db.openReceivables(); assert.equal(r.pendente_cents, 15000);
});

test('recebimento parcial de pendência liquida o fiado sem duplicar faturamento', async () => {
  const pag = (v) => it({ movimentos: [mov({ tipo: 'RECEBIMENTO_PENDENCIA', descricao: 'Pagamento', valor: v, cliente: 'Zé', meio: 'PIX' })] });
  const t = setup({ script: [
    it({ movimentos: [mov({ tipo: 'CONTAS_A_RECEBER', descricao: 'Revisão', categoria: 'Revisão', valor: 150, cliente: 'Zé' })] }), pag(50), pag(100)] });
  await t.say('serviço fiado 150 do Zé');
  await t.say('o Zé pagou 50'); assert.equal(t.db.openReceivables()[0].pendente_cents, 10000); assert.equal(t.db.receivables()[0].status, 'aberto');
  await t.say('o Zé pagou o resto');
  assert.equal(t.db.openReceivables().length, 0);
  assert.equal(sum(t.db).recebimentos.total, 15000); // 150 no total, uma vez só
});

test('recebimento sem fiado correspondente vira recebimento comum, com aviso', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ tipo: 'RECEBIMENTO_PENDENCIA', descricao: 'Pagamento', valor: 70, cliente: 'Maria', meio: 'Dinheiro' })] })] });
  await t.say('a Maria pagou 70');
  assert.match(t.last(), /Não achei um fiado/); assert.equal(t.db.movements()[0].tipo, 'RECEITA');
});

test('estorno é associado ao lançamento original e abate o recebimento', async () => {
  const t = setup({ script: [
    it({ movimentos: [mov({ valor: 100, descricao: 'Troca de óleo', categoria: 'Troca de óleo', meio: 'PIX' })] }),
    it({ movimentos: [mov({ tipo: 'ESTORNO', descricao: 'Devolução', valor: 100 })], alvo: { descricao: 'óleo' } })] });
  await t.say('recebi 100 de óleo no pix'); await t.say('devolvi 100 do óleo');
  const est = t.db.movements().find((m) => m.tipo === 'ESTORNO');
  assert.equal(est.estorna_id, 1);
  assert.equal(sum(t.db).recebimentos.total, 0); assert.equal(sum(t.db).recebimentos.pix, 0);
});

test('conta: PIX/cartão só viram conta se houver configuração; dinheiro vai para o caixa físico', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ valor: 10, meio: 'PIX' }), mov({ valor: 20, meio: 'Dinheiro' }), mov({ valor: 30, meio: 'Cartão de crédito' })] })] });
  await t.say('x');
  const c = Object.fromEntries(t.db.movements().map((m) => [m.meio, m.conta]));
  assert.deepEqual(c, { PIX: 'Não informada', Dinheiro: 'Caixa físico', 'Cartão de crédito': 'Não informada' });
});

test('data retroativa ("ontem") e data futura rejeitada', async () => {
  const t = setup({ now: at('2026-12-03'), script: [it({ movimentos: [mov({ valor: 50, data: '2026-12-02' })] }), it({ movimentos: [mov({ valor: 50, data: '2026-12-10' })] })] });
  await t.say('ontem entrou 50'); assert.equal(t.db.movements()[0].data, '2026-12-02');
  await t.say('entrou 50 dia 10'); assert.match(t.last(), /data/i); assert.equal(t.db.movements().length, 1);
});

// ---------- fechamento ----------
const entradas = (valores) => it({ movimentos: valores.map(([v, meio]) => mov({ valor: v, meio, descricao: 'Serviço' })) });

test('fechamento diário: resumo às 19h, confirmação fecha o dia e concilia os lançamentos', async () => {
  const t = setup({ now: at('2026-12-01', '18:00'), script: [
    it({ movimentos: [mov({ valor: 180, meio: 'Dinheiro' }), mov({ valor: 350, meio: 'PIX' }), mov({ valor: 220, meio: 'Cartão de crédito' }), mov({ tipo: 'DESPESA_OPERACIONAL', categoria: 'Combustível', descricao: 'Gasolina', valor: 280 })] }),
    it({ intencao: 'confirmar' })] });
  await t.say('lançamentos do dia');
  t.setNow(at('2026-12-01', '19:00')); await t.a.tick();
  const msg = t.sent.at(-1);
  assert.equal(msg.role, 'owner');
  for (const s of ['Boa noite, chefe!', '💵 Dinheiro: R$ 180,00', '📱 PIX: R$ 350,00', '💳 Cartão: R$ 220,00', 'Total recebido: R$ 750,00', 'Total gasto: R$ 280,00', 'Saldo do dia: R$ 470,00', 'posso fechar o dia?']) assert.ok(msg.text.includes(s), s);
  await t.say('pode fechar');
  assert.equal(t.db.getDay('2026-12-01').status, 'fechado'); assert.ok(t.db.getDay('2026-12-01').confirmed_at);
  assert.match(t.last(), /fechado.*Saldo do dia: R\$ 470,00/);
  assert.ok(t.db.movements().every((m) => m.conciliacao === 'Conferido'));
});

test('fechamento: adicionar lançamento esquecido recalcula e pergunta de novo', async () => {
  const t = setup({ now: at('2026-12-01', '19:00'), script: [entradas([[100, 'Dinheiro']]), it({ movimentos: [mov({ valor: 100, meio: 'Dinheiro' }), mov({ tipo: 'DESPESA_OPERACIONAL', categoria: 'Combustível', descricao: 'Gasolina', valor: 30 })] })] });
  await t.say('recebi 100 em dinheiro'); await t.a.tick();
  await t.say('faltou cem que recebi em dinheiro e trinta de gasolina');
  const msgs = t.sent.slice(-2).map((s) => s.text);
  assert.match(msgs[1], /Dinheiro: R\$ 200,00/); assert.match(msgs[1], /Total gasto: R\$ 30,00/); assert.match(msgs[1], /posso fechar/);
});

test('fechamento com totais consolidados: só registra a DIFERENÇA, depois de confirmar', async () => {
  const t = setup({ now: at('2026-12-01', '19:00'), script: [
    entradas([[300, 'PIX'], [100, 'Dinheiro']]),
    it({ intencao: 'totais_fechamento', totais: { dinheiro: 300, pix: 350, cartao: 200, total: 850 } }),
    it({ intencao: 'confirmar' }), it({ intencao: 'confirmar' })] });
  await t.say('x'); await t.a.tick();
  await t.say('hoje entrou 850, 300 em dinheiro, 350 no pix e 200 no cartão');
  assert.match(t.last(), /PIX: eu tinha R\$ 300,00, você disse R\$ 350,00 → faltam R\$ 50,00/);
  assert.match(t.last(), /Dinheiro: eu tinha R\$ 100,00, você disse R\$ 300,00 → faltam R\$ 200,00/);
  assert.equal(t.db.movements().length, 2); // nada gravado antes do sim
  await t.say('sim');
  const aj = t.db.movements().filter((m) => m.tipo === 'AJUSTE');
  assert.equal(aj.length, 3); assert.ok(aj.every((m) => m.origem === 'ajuste'));
  const r = sum(t.db).recebimentos;
  assert.deepEqual([r.pix, r.dinheiro, r.cartao, r.total], [35000, 30000, 20000, 85000]); // 850 no total, sem duplicar
  await t.say('pode fechar'); assert.equal(t.db.getDay('2026-12-01').status, 'fechado');
});

test('fechamento consolidado idêntico ao já registrado não cria nada (sem duplicidade)', async () => {
  const t = setup({ now: at('2026-12-01', '19:00'), script: [entradas([[300, 'PIX']]), it({ intencao: 'totais_fechamento', totais: { pix: 300, dinheiro: null, cartao: null, total: null } })] });
  await t.say('x'); await t.a.tick(); await t.say('entrou 300 no pix');
  assert.match(t.last(), /bateu certinho/); assert.equal(t.db.movements().length, 1);
});

test('totais menores que o já registrado: mantém os lançamentos e avisa', async () => {
  const t = setup({ now: at('2026-12-01', '19:00'), script: [entradas([[500, 'PIX']]), it({ intencao: 'totais_fechamento', totais: { pix: 300, dinheiro: null, cartao: null, total: null } })] });
  await t.say('x'); await t.a.tick(); await t.say('entrou 300 no pix');
  assert.match(t.last(), /Mantive o que já estava/); assert.equal(sum(t.db).recebimentos.pix, 50000);
});

test('totais que não fecham com o total informado: pergunta', async () => {
  const t = setup({ now: at('2026-12-01', '19:00'), script: [it({ intencao: 'totais_fechamento', totais: { pix: 300, dinheiro: 100, cartao: 100, total: 900 } })] });
  await t.a.tick(); await t.say('total 900');
  assert.match(t.last(), /não fecham/);
});

test('só o total do dia: ajuste sem meio identificado', async () => {
  const t = setup({ now: at('2026-12-01', '19:00'), script: [it({ intencao: 'totais_fechamento', totais: { total: 850, pix: null, dinheiro: null, cartao: null } }), it({ intencao: 'confirmar' })] });
  await t.a.tick(); await t.say('hoje entrou 850'); await t.say('sim');
  const [aj] = t.db.movements(); assert.equal(aj.meio, 'Não informado'); assert.equal(aj.valor_cents, 85000);
});

test('abertura 07h30 não pede saldo, só avisa; dia sem funcionamento não recebe cobrança', async () => {
  const t = setup({ now: at('2026-12-01', '07:30'), script: [it({ intencao: 'sem_funcionamento' })] });
  await t.a.tick();
  assert.match(t.last(), /^Bom dia, chefe! 🔧/); assert.ok(!/saldo|abertura/i.test(t.last()));
  await t.say('hoje não abri');
  assert.equal(t.db.getDay('2026-12-01').status, 'sem_funcionamento');
  const n = t.sent.length;
  t.setNow(at('2026-12-01', '19:00')); await t.a.tick();
  assert.equal(t.sent.length, n); // sem pergunta de fechamento
});

test('domingo (fora dos dias de funcionamento): sem mensagens da oficina', async () => {
  const t = setup({ now: at('2026-12-06', '07:30') }); // 06/12/2026 = domingo
  await t.a.tick(); t.setNow(at('2026-12-06', '19:00')); await t.a.tick();
  assert.equal(t.sent.filter((s) => s.role === 'owner').length, 0);
});

test('antes da data de início o bot não pergunta nada', async () => {
  const t = setup({ now: at('2026-11-30', '19:00') });
  await t.a.tick(); assert.equal(t.sent.length, 0);
});

test('ausência de resposta: 1 lembrete após 30 min, depois marca pendente e para', async () => {
  const t = setup({ now: at('2026-12-01', '19:00') });
  await t.a.tick(); assert.equal(t.sent.length, 1);
  t.setNow(at('2026-12-01', '19:15')); await t.a.tick(); assert.equal(t.sent.length, 1);
  t.setNow(at('2026-12-01', '19:31')); await t.a.tick(); assert.equal(t.sent.length, 2); assert.match(t.last(), /Lembrete/);
  t.setNow(at('2026-12-01', '20:02')); await t.a.tick();
  assert.equal(t.db.getDay('2026-12-01').status, 'pendente');
  t.setNow(at('2026-12-01', '23:00')); await t.a.tick(); assert.equal(t.sent.length, 2); // não insiste
  assert.notEqual(t.db.getDay('2026-12-01').status, 'fechado'); // nunca fecha sem confirmação
});

test('dia pendente é oferecido no próximo dia e pode ser completado', async () => {
  const t = setup({ now: at('2026-12-01', '19:00'), script: [it({ intencao: 'confirmar' })] });
  await t.a.tick(); t.setNow(at('2026-12-01', '19:31')); await t.a.tick(); t.setNow(at('2026-12-01', '20:02')); await t.a.tick();
  t.setNow(at('2026-12-02', '07:30')); await t.a.tick();
  assert.match(t.last(), /01\/12\/2026 ficou sem fechar/);
  await t.say('pode fechar'); // fecha o dia pendente (não o de hoje)
  assert.equal(t.db.getDay('2026-12-01').status, 'fechado');
});

test('reabrir fechamento anterior', async () => {
  const t = setup({ now: at('2026-12-02', '10:00'), script: [it({ intencao: 'reabrir_fechamento', dia: '2026-12-01' })] });
  t.db.setDay('2026-12-01', 'fechado');
  await t.say('reabre o fechamento de ontem');
  assert.equal(t.db.getDay('2026-12-01').status, 'aberto'); assert.match(t.last(), /Reabri o dia 01\/12/);
});

test('lembretes são configuráveis (horários e intervalo)', async () => {
  const t = setup({ now: at('2026-12-01', '18:00') });
  t.settings({ fechamento: '18:00', lembreteMin: 10 });
  await t.a.tick(); assert.equal(t.sent.length, 1);
  t.setNow(at('2026-12-01', '18:11')); await t.a.tick(); assert.match(t.last(), /Lembrete/);
});

// ---------- consultas e relatório ----------
async function comDados() {
  const t = setup({ now: at('2026-12-02', '10:00'), script: [it({ movimentos: [
    mov({ valor: 850, meio: 'PIX', descricao: 'Serviços' }), mov({ valor: 400, meio: 'Dinheiro', descricao: 'Serviços' }),
    mov({ tipo: 'DESPESA_OPERACIONAL', descricao: 'Peças', categoria: 'Fornecedores de peças', valor: 300 }),
    mov({ tipo: 'DESPESA_OPERACIONAL', descricao: 'Aluguel', categoria: 'Aluguel', valor: 1500 }),
    mov({ tipo: 'RETIRADA_PESSOAL', valor: 200 }), mov({ tipo: 'PAGAMENTO_DIVIDA', descricao: 'Parcela', valor: 100 })] })] });
  await t.say('tudo'); return t;
}

test('consultas usam só dados persistidos (admin)', async () => {
  const t = await comDados();
  t.queue.push(it({ intencao: 'consultar', consulta: { metrica: 'recebimentos', periodo: 'mes', categoria: null, meio: 'dinheiro' } }));
  await t.say('quanto entrou em dinheiro?', 'admin'); assert.match(t.last(), /R\$ 400,00 em dinheiro/); assert.equal(t.sent.at(-1).role, 'admin');
  t.queue.push(it({ intencao: 'consultar', consulta: { metrica: 'gastos_categoria', periodo: 'mes', categoria: 'peças', meio: null } }));
  await t.say('quanto gastamos com peças?', 'admin'); assert.match(t.last(), /R\$ 300,00/);
  t.queue.push(it({ intencao: 'consultar', consulta: { metrica: 'retiradas', periodo: 'mes', categoria: null, meio: null } }));
  await t.say('quanto meu pai retirou?', 'admin'); assert.match(t.last(), /R\$ 200,00/);
  t.queue.push(it({ intencao: 'consultar', consulta: { metrica: 'maiores_gastos', periodo: 'mes', categoria: null, meio: null } }));
  await t.say('maiores gastos', 'admin'); assert.match(t.last(), /Aluguel[\s\S]*Peças/);
  t.queue.push(it({ intencao: 'consultar', consulta: { metrica: 'saldo', periodo: 'mes', categoria: null, meio: null } }));
  await t.say('quanto sobrou?', 'admin'); assert.match(t.last(), /Saldo operacional: -?R\$ -?/.test(t.last()) ? /Saldo operacional/ : /Saldo operacional/);
});

test('comparar semanas e dias pendentes', async () => {
  const t = await comDados();
  t.queue.push(it({ intencao: 'consultar', consulta: { metrica: 'comparar_semanas', periodo: 'semana', categoria: null, meio: null } }));
  await t.say('compare esta semana com a anterior', 'admin'); assert.match(t.last(), /Esta semana x semana passada/); assert.match(t.last(), /Recebido: R\$ 1\.250,00 x R\$ 0,00/);
  t.db.setDay('2026-12-01', 'pendente');
  t.queue.push(it({ intencao: 'consultar', consulta: { metrica: 'pendentes', periodo: 'mes', categoria: null, meio: null } }));
  await t.say('quais dias estão pendentes?', 'admin'); assert.match(t.last(), /01\/12/);
});

test('relatório semanal aos domingos vai para o administrador, com atenção e link', async () => {
  const t = setup({ now: at('2026-12-06', '09:00'), script: [it({ movimentos: [mov({ valor: 850, meio: 'PIX', descricao: 'X' }), mov({ tipo: 'DESPESA_OPERACIONAL', categoria: 'Não identificada', valor: 100 }), mov({ tipo: 'CONTAS_A_RECEBER', descricao: 'Revisão', valor: 350, cliente: 'Zé' })] })] });
  await t.say('tudo'); t.db.setDay('2026-12-03', 'pendente');
  t.setNow(at('2026-12-06', '09:00')); await t.a.tick();
  const rep = t.sent.at(-1);
  assert.equal(rep.role, 'admin'); assert.match(rep.text, /Relatório semanal — Moto Peças O Irmão/); assert.match(rep.text, /Período: 30\/11 a 06\/12/);
  assert.match(rep.text, /Entradas: R\$ 850,00/); assert.match(rep.text, /1 dia\(s\) pendente/); assert.match(rep.text, /1 despesa\(s\) sem identificação/); assert.match(rep.text, /R\$ 350,00 em serviços a receber/);
  const n = t.sent.length; await t.a.tick(); assert.equal(t.sent.length, n); // só uma vez
});

test('conversa solta do administrador no chat privado recebe orientação (nunca fica mudo)', async () => {
  const t = setup({ script: [it({ intencao: 'conversa' })] });
  await t.say('lembrar de comprar pão', 'admin'); assert.match(t.last(), /Não entendi/); assert.equal(t.db.movements().length, 0);
});

test('falha da IA: avisa e não registra', async () => {
  const t = setup({ script: [() => ({ ok: false, error: 'timeout' })] });
  await t.say('recebi 10'); assert.match(t.last(), /Não consegui entender direito/); assert.equal(t.db.movements().length, 0);
});

test('"50 ou 150" é travado no código mesmo se a IA escolher um valor', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ tipo: 'DESPESA_OPERACIONAL', categoria: 'Combustível', descricao: 'Gasolina', valor: 150 })] })] });
  await t.say('botei 50 ou 150 de gasolina');
  assert.match(t.last(), /R\$ 50 ou R\$ 150/); assert.equal(t.db.movements().length, 0); assert.equal(t.calls.length, 0);
});

test('correção não transforma entrada em saída', async () => {
  const t = setup({ script: [it({ movimentos: [mov({ valor: 100, descricao: 'Elétrica' })] }), it({ intencao: 'corrigir', alvo: { ordem: 'ultimo' }, novos: { tipo: 'RETIRADA_PESSOAL' } })] });
  await t.say('recebi 100'); await t.say('aquele dinheiro que tirei era pra mim');
  assert.match(t.last(), /uma entrada/); assert.equal(t.db.movements()[0].tipo, 'RECEITA');
});

test('"pode fechar de hoje" antes da pergunta das 19h fecha o dia de hoje (não responde só 👍)', async () => {
  const t = setup({ now: at('2026-12-05', '18:54'), script: [entradas([[318, 'PIX']]), it({ intencao: 'confirmar' })] });
  await t.say('entrou 318 sucata');
  await t.say('Pode fechar de hj');
  assert.equal(t.db.getDay('2026-12-05').status, 'fechado');
  assert.match(t.last(), /fechado/);
});

test('agente: ajusta saída para entrada, apaga duplicado e fecha o dia pelas ferramentas', async () => {
  const { openDb } = await import('../src/db.js');
  const { createAssistant } = await import('../src/assistant.js');
  const { createAgent } = await import('../src/agent.js');
  const db = openDb(':memory:'); const sent = [];
  const base = { data: '2026-12-15', hora: '19:18', categoria: 'Não identificada', meio: 'Não informado', conta: 'Não informada', origem: 'texto' };
  const errada = db.insertMovement({ ...base, tipo: 'DESPESA_OPERACIONAL', descricao: 'Estalacao', valor_cents: 3000, message_id: 'x', idx: 0 });
  const dupla = db.insertMovement({ ...base, tipo: 'RECEITA', descricao: 'Serviço', valor_cents: 3000, message_id: 'x', idx: 1 });
  const call = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const script = [call('corrigir', { id: errada, tipo: 'RECEITA', descricao: 'Instalação' }), call('apagar', { id: dupla }), call('fechar_dia', { data: '2026-12-15' }), { role: 'assistant', content: 'Corrigi e fechei, chefe.' }];
  const agent = createAgent({ config: { openrouterKey: 'k', agentModel: 'm' }, fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: script.shift() }] }) }) });
  const a = createAssistant({ db, agent, media: { remove() {} }, send: async (r, t) => sent.push(t), getSettings: () => ({}), config: { tz: 'America/Fortaleza' }, nowFn: () => new Date('2026-12-15T22:30:00Z') });
  await a.ingest({ msgId: 'm1', role: 'owner', kind: 'text', text: 'Corrigir estalacao foi entrada, pode fechar' });
  assert.deepEqual(db.movements().map((m) => [m.descricao, m.tipo, m.categoria]), [['Instalação', 'RECEITA', 'Outros serviços']]);
  assert.equal(db.getDay('2026-12-15').status, 'fechado');
  assert.equal(sent.at(-1), 'Corrigi e fechei, chefe.');
  assert.equal(db.kvGet('hist:owner').length, 2);
});

test('agente: caixa inicial não vira lançamento e entra no "em caixa"', async () => {
  const { openDb } = await import('../src/db.js');
  const { createAssistant } = await import('../src/assistant.js');
  const db = openDb(':memory:'); let seen;
  db.insertMovement({ data: '2026-12-02', hora: '18:00', tipo: 'DESPESA_OPERACIONAL', descricao: 'x', categoria: 'Outras despesas', valor_cents: 124200, meio: 'Não informado', conta: 'Não informada', origem: 'texto', message_id: 'x', idx: 0 });
  const agent = async (ctx, execute) => { seen = await execute('definir_caixa_inicial', { valor: 2000 }); return { ok: true, text: 'ok' }; };
  const a = createAssistant({ db, agent, media: { remove() {} }, send: async () => {}, getSettings: () => ({}), config: { tz: 'America/Fortaleza', startDate: '2026-12-01' }, nowFn: () => new Date('2026-12-22T15:00:00Z') });
  await a.ingest({ msgId: 'm1', role: 'owner', kind: 'text', text: 'comecei com 2000' });
  assert.equal(db.movements().length, 1);
  assert.match(seen.em_caixa, /758,00/);
});
