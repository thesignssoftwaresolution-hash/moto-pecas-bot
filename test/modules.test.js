import test from 'node:test';
import assert from 'node:assert/strict';
import { toCents, summarize, validateMovement } from '../src/domain.js';
import { authorize } from '../src/auth.js';
import { createSyncer } from '../src/syncer.js';
import { openDb } from '../src/db.js';
import { localize } from '../src/sheets.js';
import { parseSettingsRows, defaultSettings, settingsToRows } from '../src/settings.js';
import { createInterpreter, InterpretationSchema } from '../src/interpret.js';
import { createTranscriber } from '../src/transcribe.js';

test('precisão: dinheiro em centavos inteiros, sem erro de ponto flutuante', () => {
  assert.equal(toCents(0.1 + 0.2), 30); assert.equal(toCents(1850.5), 185050); assert.equal(toCents(19.99), 1999); assert.equal(toCents(1.005), 101);
  const m = (v, extra = {}) => ({ id: Math.random(), tipo: 'RECEITA', valor_cents: v, meio: 'PIX', categoria: 'x', ...extra });
  const s = summarize([m(toCents(10.1)), m(toCents(20.2)), m(toCents(0.7), { tipo: 'DESPESA_OPERACIONAL' })]);
  assert.equal(s.recebimentos.total, 3030); assert.equal(s.saldoOperacional, 3030 - 70);
});

test('saldo gerado = saldo operacional − retiradas − dívidas + aportes', () => {
  const mk = (tipo, v) => ({ id: v, tipo, valor_cents: v, meio: 'Dinheiro', categoria: 'Outras despesas' });
  const s = summarize([mk('RECEITA', 100000), mk('DESPESA_OPERACIONAL', 30000), mk('RETIRADA_PESSOAL', 10000), mk('PAGAMENTO_DIVIDA', 20000), mk('APORTE_PROPRIETARIO', 5000), mk('TRANSFERENCIA_INTERNA', 99999), mk('CONTAS_A_RECEBER', 77777)]);
  assert.equal(s.saldoOperacional, 70000); assert.equal(s.saldoGerado, 70000 - 10000 - 20000 + 5000);
});

test('validação: nunca assume meio/conta e limita valores', () => {
  const base = { tipo: 'RECEITA', descricao: 'x', categoria: 'Elétrica', valor: 10, data: '2026-12-01' };
  const ok = validateMovement(base, { today: '2026-12-01', minDate: '2026-10-01' });
  assert.equal(ok.mov.meio, 'Não informado'); assert.equal(ok.mov.conta, 'Não informada');
  assert.equal(validateMovement({ ...base, valor: -5 }, { today: '2026-12-01', minDate: '2026-10-01' }).ok, false);
  assert.equal(validateMovement({ ...base, data: '2027-01-01' }, { today: '2026-12-01', minDate: '2026-10-01' }).ok, false);
});

test('usuário não autorizado é ignorado', () => {
  const ownJids = new Set(['5500000000000@s.whatsapp.net']);
  const a = (o) => authorize({ groupJid: 'G@g.us', ownJids, numeroProprietario: '', ...o });
  assert.equal(a({ jid: 'G@g.us', fromMe: false, participant: '5585911111111@s.whatsapp.net' }), 'owner');
  assert.equal(a({ jid: 'G@g.us', fromMe: true }), null); // número do bot no grupo
  assert.equal(a({ jid: 'OUTRO@g.us', fromMe: false }), null); // outro grupo
  assert.equal(a({ jid: '5585922222222@s.whatsapp.net', fromMe: false }), null); // conversa privada de terceiro
  assert.equal(a({ jid: '5500000000000@s.whatsapp.net', fromMe: true }), 'admin');
  assert.equal(a({ jid: '5500000000000:12@s.whatsapp.net', fromMe: true }), 'admin');
  assert.equal(a({ jid: '5585922222222@s.whatsapp.net', fromMe: true }), null);
  assert.equal(a({ jid: 'G@g.us', fromMe: false, participant: '5585933333333@s.whatsapp.net', numeroProprietario: '5585911111111' }), null);
  assert.equal(a({ jid: 'G@g.us', fromMe: false, participant: '5585911111111@s.whatsapp.net', numeroProprietario: '+55 85 91111-1111' }), 'owner');
});

test('falha do Google Sheets não perde dados: fica sujo e sincroniza depois', async () => {
  const db = openDb(':memory:'); let falha = true; let chamadas = 0;
  const s = createSyncer({ db, syncFn: async () => { chamadas++; if (falha) throw new Error('503'); return { ok: 1 }; }, delayMs: 5 });
  assert.equal(await s.run(), false); assert.equal(db.kvGet('sheets_dirty'), true);
  falha = false; assert.equal(await s.retryIfDirty(), true); assert.equal(db.kvGet('sheets_dirty'), false);
  assert.equal(await s.retryIfDirty(), null); assert.equal(chamadas, 2);
});

test('fórmulas seguem o separador do locale (pt_BR usa ;)', () => {
  assert.equal(localize('=SUMIFS(A:A,B:B,">="&$B$2,\'X, Y\'!C:C)', ';'), '=SUMIFS(A:A;B:B;">="&$B$2;\'X, Y\'!C:C)');
  assert.equal(localize('=SUM(A1,B1)', ','), '=SUM(A1,B1)');
});

test('configurações da planilha: lê, valida e ignora valores inválidos', () => {
  const base = defaultSettings({});
  const rows = [['Horário de abertura (mensagem da manhã)', '8:00'], ['Horário de fechamento (resumo da noite)', 'abc'], ['Dias de funcionamento', 'seg, ter, qua, qui, sex'], ['Minutos entre lembretes', '45'], ['Conta padrão do PIX (vazio = não assumir)', 'Mercado Pago']];
  const s = parseSettingsRows(rows, base);
  assert.equal(s.abertura, '08:00'); assert.equal(s.fechamento, '19:00'); assert.deepEqual(s.diasFuncionamento, [1, 2, 3, 4, 5]); assert.equal(s.lembreteMin, 45); assert.equal(s.contaPix, 'Mercado Pago');
  assert.deepEqual(parseSettingsRows(settingsToRows(base), base), base); // ida e volta
});

test('interpretador valida o schema e tenta de novo quando o JSON vem inválido', async () => {
  const respostas = ['{"intencao":"qualquer"}', JSON.stringify({ intencao: 'registrar', movimentos: [{ tipo: 'RECEITA', descricao: 'Elétrica', categoria: 'Elétrica', valor: 150, meio: 'PIX', data: '2026-12-01' }] })];
  const fetchImpl = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: respostas.shift() } }] }) });
  const r = await createInterpreter({ config: { openrouterKey: 'k', openrouterModel: 'm' }, fetchImpl })('cento e cinquenta', { today: '2026-12-01' });
  assert.equal(r.ok, true); assert.equal(r.value.movimentos[0].valor, 150);
  const ruim = await createInterpreter({ config: { openrouterKey: 'k', openrouterModel: 'm' }, fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'não é json' } }] }) }) })('x', { today: '2026-12-01' });
  assert.equal(ruim.ok, false);
  assert.equal(InterpretationSchema.safeParse({ intencao: 'registrar', movimentos: [{ tipo: 'INVENTADO', valor: 1, data: 'x' }] }).success, false);
});

test('transcrição: converte OGG só quando preciso e monta a requisição de áudio', async () => {
  let corpo; let convertido = 0;
  const fetchImpl = async (_u, o) => { corpo = JSON.parse(o.body); return { ok: true, json: async () => ({ choices: [{ message: { content: ' recebi cento e cinquenta ' } }] }) }; };
  const tr = createTranscriber({ config: { openrouterKey: 'k', transcribeModel: 'google/gemini-3.5-flash-lite' }, fetchImpl, convert: async (b) => { convertido++; return Buffer.from('mp3:' + b); } });
  assert.equal(await tr(Buffer.from('ogg'), 'audio/ogg; codecs=opus'), 'recebi cento e cinquenta');
  assert.equal(convertido, 1); assert.equal(corpo.messages[0].content[1].input_audio.format, 'mp3');
  await tr(Buffer.from('mp3'), 'audio/mpeg'); assert.equal(convertido, 1); // mp3 não converte
  const inaudivel = createTranscriber({ config: { openrouterKey: 'k', transcribeModel: 'm' }, fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '[inaudível]' } }] }) }), convert: async (b) => b });
  await assert.rejects(() => inaudivel(Buffer.from('x'), 'audio/ogg'), /inaudível/);
  const http = createTranscriber({ config: { openrouterKey: 'k', transcribeModel: 'm' }, fetchImpl: async () => ({ ok: false, status: 503 }), convert: async (b) => b });
  await assert.rejects(() => http(Buffer.from('x'), 'audio/ogg'), /503/);
});

test('banco: lançamento é único por mensagem+índice e nada é apagado', () => {
  const db = openDb(':memory:');
  const m = { data: '2026-12-01', hora: '10:00', tipo: 'RECEITA', descricao: 'x', categoria: 'Elétrica', valor_cents: 100, meio: 'PIX', conta: 'Não informada', origem: 'texto', message_id: 'a', idx: 0 };
  assert.ok(db.insertMovement(m)); assert.equal(db.insertMovement(m), null);
  assert.throws(() => db.insertMovement({ ...m, idx: 1, valor_cents: 0 })); // CHECK valor > 0
  db.cancelMovement(1, 'teste'); assert.equal(db.movements().length, 0); assert.equal(db.movements({ includeCancelled: true }).length, 1);
});

test('vigia: avisa ao voltar de queda longa, ignora queda curta e avisa silêncio com conexão aberta', async () => {
  const { createWatchdog } = await import('../src/watchdog.js');
  const msgs = []; const w = createWatchdog({ notify: (t) => msgs.push(t), tz: 'America/Fortaleza' });
  const at = (h, m) => new Date(Date.UTC(2026, 11, 14, h + 3, m)); // horário local = UTC-3
  w.onOpen(at(8, 0)); w.onClose(at(8, 5)); w.onOpen(at(8, 10));
  assert.equal(msgs.length, 0); // queda de 5 min: sem aviso
  w.onClose(at(9, 0)); w.onOpen(at(9, 40));
  assert.equal(msgs.length, 1); assert.match(msgs[0], /desconectado do WhatsApp por 40 min \(das 09:00 às 09:40\)/);
  w.onEvent(at(10, 0)); w.tick(at(12, 0)); assert.equal(msgs.length, 1); // 2 h de silêncio: ainda normal
  w.tick(at(13, 1)); assert.equal(msgs.length, 2); assert.match(msgs[1], /não chega nenhuma mensagem/);
  w.tick(at(14, 0)); assert.equal(msgs.length, 2); // não repete em seguida
  w.onEvent(at(22, 0)); w.tick(at(23, 30)); assert.equal(msgs.length, 2); // fora do horário comercial não avisa
});

test('agente: tenta de novo em 429 e cai no modelo reserva; 403 não insiste', async () => {
  const { createAgent } = await import('../src/agent.js');
  const cfg = { openrouterKey: 'k', agentModel: 'a', agentFallbackModel: 'b' };
  const usados = [];
  const ok = createAgent({ config: cfg, retryDelays: [1, 1], fetchImpl: async (u, o) => { const m = JSON.parse(o.body).model; usados.push(m); return m === 'b' ? { ok: true, json: async () => ({ choices: [{ message: { content: 'pronto' } }] }) } : { ok: false, status: 429 }; } });
  assert.deepEqual(await ok('oi', () => ({})), { ok: true, text: 'pronto' });
  assert.deepEqual(usados, ['a', 'a', 'b']);
  let n = 0;
  const no = createAgent({ config: cfg, retryDelays: [1], fetchImpl: async () => { n++; return { ok: false, status: 403 }; } });
  assert.equal((await no('oi', () => ({}))).ok, false); assert.equal(n, 1);
});
