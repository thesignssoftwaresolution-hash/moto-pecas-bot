// Valida o layout e as fórmulas na planilha REAL com dados de demonstração e, no fim, limpa tudo.
import { google } from 'googleapis';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.js';
import { config } from '../src/config.js';
import * as sheets from '../src/sheets.js';
import { toCents } from '../src/domain.js';

const created = await sheets.ensureLayout();
console.log('layout criado agora?', created);

const db = openDb(':memory:');
const base = { hora: '10:00', conta: 'Não informada', origem: 'texto', conciliacao: 'Não conferido' };
let n = 0;
const add = (o) => db.insertMovement({ ...base, categoria: 'Não identificada', meio: 'Não informado', message_id: 'd' + ++n, idx: 0, ...o, valor_cents: toCents(o.valor) });
add({ data: '2026-12-01', tipo: 'RECEITA', descricao: 'Elétrica', categoria: 'Elétrica', valor: 150, meio: 'PIX' });
add({ data: '2026-12-01', tipo: 'RECEITA', descricao: 'Troca de óleo', categoria: 'Troca de óleo', valor: 80, meio: 'Dinheiro' });
add({ data: '2026-12-01', tipo: 'RECEITA', descricao: 'Bateria', categoria: 'Venda de peças', valor: 200, meio: 'Cartão de crédito' });
add({ data: '2026-12-01', tipo: 'DESPESA_OPERACIONAL', descricao: 'Peças', categoria: 'Fornecedores de peças', contraparte: 'Roberto', valor: 300 });
add({ data: '2026-12-01', tipo: 'DESPESA_OPERACIONAL', descricao: 'Gasolina', categoria: 'Combustível', valor: 50 });
add({ data: '2026-12-01', tipo: 'RETIRADA_PESSOAL', descricao: 'Retirada', categoria: 'Retiradas pessoais', valor: 100 });
add({ data: '2026-12-01', tipo: 'PAGAMENTO_DIVIDA', descricao: 'Parcela', categoria: 'Dívidas e financiamentos', valor: 400 });
add({ data: '2026-12-01', tipo: 'APORTE_PROPRIETARIO', descricao: 'Aporte', categoria: 'Aporte do proprietário', valor: 50 });
add({ data: '2026-12-01', tipo: 'TRANSFERENCIA_INTERNA', descricao: 'Ton para MP', categoria: 'Transferência interna', valor: 200, conta: 'Ton', conta_destino: 'Mercado Pago' });
const recId = db.insertReceivable({ cliente: 'Zé', servico: 'Revisão', data: '2026-12-01', original_cents: 15000, previsao: 'amanhã' });
add({ data: '2026-12-01', tipo: 'CONTAS_A_RECEBER', descricao: 'Revisão', categoria: 'Revisão', valor: 150, cliente: 'Zé', receivable_id: recId });
add({ data: '2026-12-02', tipo: 'RECEITA', descricao: 'Serviço', categoria: 'Mão de obra', valor: 100, meio: 'PIX' });
db.setDay('2026-12-01', 'fechado', new Date().toISOString());

console.log('sync:', await sheets.syncAll(db));

const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(readFileSync(config.saPath, 'utf8')), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
const api = google.sheets({ version: 'v4', auth });
const get = async (range) => (await api.spreadsheets.values.get({ spreadsheetId: config.sheetId, range, valueRenderOption: 'FORMATTED_VALUE' })).data.values;
console.log('RESUMO B5:B27', JSON.stringify((await get('RESUMO!A5:B27')).map((r) => r.join(' = '))));
console.log('DIARIO 01/12', JSON.stringify((await get("'CONTROLE DIÁRIO'!A2:O3"))));
console.log('A RECEBER', JSON.stringify(await get("'CONTAS A RECEBER'!A2:I3")));
console.log('TRANSF', JSON.stringify(await get("'TRANSFERÊNCIAS'!A2:I3")));
console.log('CONFIG', JSON.stringify((await get("'CONFIGURAÇÕES'!A2:B14")).slice(0, 4)));
console.log('settings lidas:', JSON.stringify(await sheets.readSettings({ abertura: 'x' })).slice(0, 200));

if (process.argv.includes('--keep')) process.exit(0);
console.log('limpando...', await sheets.syncAll(openDb(':memory:')));
console.log('RESUMO B5 depois:', JSON.stringify(await get('RESUMO!B5')), 'ENTRADAS depois:', JSON.stringify(await get('ENTRADAS!A2:B3')));
