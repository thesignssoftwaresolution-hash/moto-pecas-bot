import { google } from 'googleapis';
import { readFileSync } from 'node:fs';
import { config } from './config.js';
import { serialFromIso, addDays, monthStart, monthEnd, localParts } from './dates.js';
import { ENTRADA_TIPOS, SAIDA_TIPOS, effectiveType, CAT_DESPESA } from './domain.js';
import { defaultSettings, settingsToRows, parseSettingsRows } from './settings.js';

// A planilha é só VISUALIZAÇÃO: o banco SQLite é a fonte. syncAll regrava as abas de dados a partir dele (idempotente).
export const TABS = { resumo: 'RESUMO', entradas: 'ENTRADAS', saidas: 'SAÍDAS', diario: 'CONTROLE DIÁRIO', receber: 'CONTAS A RECEBER', transf: 'TRANSFERÊNCIAS', config: 'CONFIGURAÇÕES' };
const MAXROW = 5000;
const q = (t) => `'${t}'`;

let _api;
function api() {
  if (!_api) {
    const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(readFileSync(config.saPath, 'utf8')), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
    _api = google.sheets({ version: 'v4', auth });
  }
  return _api;
}
const spreadsheetId = () => config.sheetId;

let _sep;
async function sep() {
  if (_sep) return _sep;
  const r = await api().spreadsheets.get({ spreadsheetId: spreadsheetId(), fields: 'properties.locale' });
  _sep = /^(en|ja|zh|ko|he|th)(_|$)/i.test(r.data.properties.locale || 'en_US') ? ',' : ';';
  return _sep;
}
// Escreve fórmulas com vírgulas (inglês) e troca o separador de argumentos conforme o locale da planilha.
export function localize(f, S) {
  if (S === ',') return f;
  let out = ''; let quote = null;
  for (const ch of f) {
    if (quote) { if (ch === quote) quote = null; out += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; out += ch; }
    else out += ch === ',' ? S : ch;
  }
  return out;
}

async function meta() {
  const r = await api().spreadsheets.get({ spreadsheetId: spreadsheetId(), fields: 'sheets.properties(sheetId,title)' });
  return r.data.sheets.map((s) => s.properties);
}

const ENT_H = ['ID', 'Data', 'Hora', 'Descrição', 'Categoria', 'Valor', 'Meio de pagamento', 'Conta financeira', 'Tipo de movimentação', 'Origem', 'Status de conciliação', 'ID da mensagem', 'Tipo base (cálculo)'];
const SAI_H = ['ID', 'Data', 'Hora', 'Descrição', 'Categoria', 'Fornecedor / destinatário', 'Valor', 'Meio de pagamento', 'Conta financeira', 'Tipo de movimentação', 'Origem', 'Status de conciliação', 'ID da mensagem', 'Tipo base (cálculo)'];
const REC_H = ['ID', 'Cliente', 'Serviço', 'Data', 'Valor original', 'Valor recebido', 'Valor pendente', 'Previsão de pagamento', 'Status'];
const TRF_H = ['ID', 'Data', 'Hora', 'Conta de origem', 'Conta de destino', 'Valor', 'Descrição', 'Origem', 'ID da mensagem'];
const DIA_H = ['Data', 'Dia', 'Recebido em dinheiro', 'Recebido em PIX', 'Recebido em cartão', 'Recebido sem meio identificado', 'Total de recebimentos', 'Despesas operacionais', 'Retiradas pessoais', 'Pagamentos de dívidas', 'Aportes', 'Saldo operacional', 'Saldo gerado', 'Status do fechamento', 'Confirmado em'];
const ORIGEM = { texto: 'Texto', audio: 'Áudio', ajuste: 'Ajuste', sistema: 'Sistema' };
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

// ---------- criação do layout (uma vez; idempotente) ----------
export async function ensureLayout() {
  await api().spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests: [{ updateSpreadsheetProperties: { properties: { timeZone: config.tz }, fields: 'timeZone' } }] } });
  let tabs = await meta();
  const have = (t) => tabs.some((x) => x.title === t);
  const req = [];
  // abas do modelo antigo (abertura/fechamento) são preservadas com outro nome
  for (const [old, novo] of [['Resumo', 'Resumo (antigo)'], ['Saídas', 'Saídas (antigo)']]) {
    const t = tabs.find((x) => x.title === old);
    if (t) req.push({ updateSheetProperties: { properties: { sheetId: t.sheetId, title: novo }, fields: 'title' } });
  }
  if (req.length) { await api().spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests: req } }); tabs = await meta(); }
  const S0 = await sep();
  const created = [];
  const add = [];
  for (const t of Object.values(TABS)) if (!tabs.some((x) => x.title === t)) { add.push({ addSheet: { properties: { title: t } } }); created.push(t); }
  if (add.length) { await api().spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests: add } }); tabs = await meta(); }
  if (!created.length) {
    // abas já existem: regrava só o bloco auxiliar dos gráficos (nomes das categorias), para se auto-corrigir
    const aux = resumoCells((f) => localize(f, S0), config.startDate || '2026-12-01')[1];
    await api().spreadsheets.values.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { valueInputOption: 'USER_ENTERED', data: [aux] } });
    return false;
  }
  const id = (t) => tabs.find((x) => x.title === t).sheetId;
  const S = await sep();
  const L = (f) => localize(f, S);

  const hdr = (tab, h) => ({ range: `${q(tab)}!A1`, values: [h] });
  const data = [hdr(TABS.entradas, ENT_H), hdr(TABS.saidas, SAI_H), hdr(TABS.receber, REC_H), hdr(TABS.transf, TRF_H)];
  if (created.includes(TABS.config)) {
    data.push({ range: `${q(TABS.config)}!A1:B1`, values: [['Configuração', 'Valor']] });
    data.push({ range: `${q(TABS.config)}!A2`, values: settingsToRows(defaultSettings(config)) });
  }
  if (created.includes(TABS.resumo)) data.push(...resumoCells(L, config.startDate || '2026-12-01'));
  await api().spreadsheets.values.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { valueInputOption: 'USER_ENTERED', data } });
  await formatAll(id, created);
  if (created.includes(TABS.resumo)) await addCharts(id);
  return true;
}

function resumoCells(L, startIso) {
  const R = TABS.resumo;
  const rng = (col, tab) => `${q(tab)}!$${col}:$${col}`;
  const E = TABS.entradas; const SA = TABS.saidas;
  const per = (tab, dcol) => `${rng(dcol, tab)},">="&$B$2,${rng(dcol, tab)},"<="&EOMONTH($B$2,0)`;
  const ent = (extra = '') => `SUMIFS(${rng('F', E)},${per(E, 'B')},${rng('M', E)},"<>APORTE_PROPRIETARIO"${extra})`;
  const sai = (extra) => `SUMIFS(${rng('G', SA)},${per(SA, 'B')}${extra})`;
  const meio = (m) => `,${rng('G', E)},"${m}"`;
  const dias = (st) => `COUNTIFS(${rng('N', TABS.diario)},"${st}",${rng('A', TABS.diario)},">="&$B$2,${rng('A', TABS.diario)},"<="&EOMONTH($B$2,0))`;
  const mediaDias = (col) => `SUMIFS(${rng(col, TABS.diario)},${rng('N', TABS.diario)},"Fechado",${rng('A', TABS.diario)},">="&$B$2,${rng('A', TABS.diario)},"<="&EOMONTH($B$2,0))`;
  const cats = CAT_DESPESA.filter((c) => !['Retiradas pessoais', 'Dívidas e financiamentos'].includes(c));
  const rows = [
    ['CONTROLE FINANCEIRO — MOTO PEÇAS O IRMÃO'],
    ['Mês de referência (altere para ver outro mês)', serialFromIso(monthStart(startIso))],
    [''],
    ['RECEBIMENTOS COMERCIAIS', ''],
    ['Total de recebimentos comerciais', `=${ent()}`],
    ['   Em dinheiro', `=${ent(meio('Dinheiro'))}`],
    ['   Em PIX', `=${ent(meio('PIX'))}`],
    ['   No cartão', `=${ent(meio('Cartão de crédito'))}+${ent(meio('Cartão de débito'))}`],
    ['   Sem meio identificado', `=${ent(meio('Não informado'))}+${ent(meio('Transferência'))}`],
    [''],
    ['SAÍDAS', ''],
    ['Despesas operacionais (sem compras de estoque)', `=${sai(`,${rng('N', SA)},"DESPESA_OPERACIONAL",${rng('E', SA)},"<>Compra de estoque",${rng('E', SA)},"<>Fornecedores de peças"`)}`],
    ['Compras de estoque e fornecedores de peças', `=${sai(`,${rng('N', SA)},"DESPESA_OPERACIONAL",${rng('E', SA)},"Compra de estoque"`)}+${sai(`,${rng('N', SA)},"DESPESA_OPERACIONAL",${rng('E', SA)},"Fornecedores de peças"`)}`],
    ['Retiradas pessoais', `=${sai(`,${rng('N', SA)},"RETIRADA_PESSOAL"`)}`],
    ['Pagamentos de dívidas', `=${sai(`,${rng('N', SA)},"PAGAMENTO_DIVIDA"`)}`],
    ['Aportes do proprietário', `=SUMIFS(${rng('F', E)},${per(E, 'B')},${rng('M', E)},"APORTE_PROPRIETARIO")`],
    [''],
    ['RESULTADO', ''],
    ['Saldo operacional de caixa (recebido − pagamentos operacionais)', '=B5-B12-B13'],
    ['Saldo de caixa gerado (após retiradas, dívidas e aportes)', '=B19-B14-B15+B16'],
    ['Total de contas a receber (geral)', `=SUM(${q(TABS.receber)}!$G$2:$G$${MAXROW})`],
    [''],
    ['ACOMPANHAMENTO', ''],
    ['Dias fechados', `=${dias('Fechado')}`],
    ['Dias pendentes', `=${dias('Pendente')}`],
    ['Média diária de recebimentos (só dias fechados)', `=IFERROR(${mediaDias('G')}/B24,0)`],
    ['Média diária de despesas (só dias fechados)', `=IFERROR(${mediaDias('H')}/B24,0)`],
  ];
  const out = [{ range: `${q(R)}!A1:B${rows.length}`, values: rows.map((r) => [r[0], typeof r[1] === 'string' && r[1].startsWith('=') ? L(r[1]) : (r[1] ?? '')]) }];
  // bloco auxiliar dos gráficos: despesas por categoria no mês
  out.push({ range: `${q(R)}!D4:E${4 + cats.length}`, values: [['Despesas por categoria (mês)', 'Valor'], ...cats.map((c) => [c, L(`=${sai(`,${rng('N', SA)},"DESPESA_OPERACIONAL",${rng('E', SA)},"${c}"`)}`)])] });
  return out;
}

async function formatAll(id, created) {
  const rr = (sid, r0, r1, c0, c1) => ({ sheetId: sid, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
  const fmt = (range, cell, fields) => ({ repeatCell: { range, cell: { userEnteredFormat: cell }, fields: `userEnteredFormat(${fields})` } });
  const head = { backgroundColor: { red: 0.13, green: 0.29, blue: 0.49 }, textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } }, horizontalAlignment: 'CENTER', wrapStrategy: 'WRAP' };
  const money = { numberFormat: { type: 'CURRENCY', pattern: '"R$" #,##0.00' } };
  const date = { numberFormat: { type: 'DATE', pattern: 'dd/mm/yyyy' } };
  const w = (sid, c, px) => ({ updateDimensionProperties: { range: { sheetId: sid, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: px }, fields: 'pixelSize' } });
  const frozen = (sid, n) => ({ updateSheetProperties: { properties: { sheetId: sid, gridProperties: { frozenRowCount: n } }, fields: 'gridProperties.frozenRowCount' } });
  const r = [];
  const E = id(TABS.entradas); const SA = id(TABS.saidas); const RC = id(TABS.receber); const TR = id(TABS.transf); const DI = id(TABS.diario); const RS = id(TABS.resumo); const CF = id(TABS.config);
  if (created.includes(TABS.entradas)) r.push(fmt(rr(E, 0, 1, 0, 13), head, 'backgroundColor,textFormat,horizontalAlignment,wrapStrategy'), fmt(rr(E, 1, MAXROW, 1, 2), date, 'numberFormat'), fmt(rr(E, 1, MAXROW, 5, 6), money, 'numberFormat'), frozen(E, 1), w(E, 3, 240), w(E, 4, 150), w(E, 6, 130), w(E, 8, 160), w(E, 10, 160));
  if (created.includes(TABS.saidas)) r.push(fmt(rr(SA, 0, 1, 0, 14), head, 'backgroundColor,textFormat,horizontalAlignment,wrapStrategy'), fmt(rr(SA, 1, MAXROW, 1, 2), date, 'numberFormat'), fmt(rr(SA, 1, MAXROW, 6, 7), money, 'numberFormat'), frozen(SA, 1), w(SA, 3, 240), w(SA, 4, 150), w(SA, 5, 170), w(SA, 7, 130), w(SA, 9, 160), w(SA, 11, 160));
  if (created.includes(TABS.receber)) r.push(fmt(rr(RC, 0, 1, 0, 9), head, 'backgroundColor,textFormat,horizontalAlignment,wrapStrategy'), fmt(rr(RC, 1, MAXROW, 3, 4), date, 'numberFormat'), fmt(rr(RC, 1, MAXROW, 4, 7), money, 'numberFormat'), frozen(RC, 1), w(RC, 1, 180), w(RC, 2, 240));
  if (created.includes(TABS.transf)) r.push(fmt(rr(TR, 0, 1, 0, 9), head, 'backgroundColor,textFormat,horizontalAlignment,wrapStrategy'), fmt(rr(TR, 1, MAXROW, 1, 2), date, 'numberFormat'), fmt(rr(TR, 1, MAXROW, 5, 6), money, 'numberFormat'), frozen(TR, 1), w(TR, 3, 150), w(TR, 4, 150), w(TR, 6, 240));
  if (created.includes(TABS.diario)) r.push(fmt(rr(DI, 0, 1, 0, 15), head, 'backgroundColor,textFormat,horizontalAlignment,wrapStrategy'), fmt(rr(DI, 1, MAXROW, 0, 1), date, 'numberFormat'), fmt(rr(DI, 1, MAXROW, 2, 13), money, 'numberFormat'), frozen(DI, 1), w(DI, 1, 50), w(DI, 13, 150), w(DI, 14, 150));
  if (created.includes(TABS.config)) r.push(fmt(rr(CF, 0, 1, 0, 2), head, 'backgroundColor,textFormat,horizontalAlignment,wrapStrategy'), w(CF, 0, 340), w(CF, 1, 320));
  if (created.includes(TABS.resumo)) r.push(
    fmt(rr(RS, 0, 1, 0, 2), { textFormat: { bold: true, fontSize: 14 } }, 'textFormat'),
    fmt(rr(RS, 1, 2, 1, 2), date, 'numberFormat'),
    fmt(rr(RS, 4, 27, 1, 2), money, 'numberFormat'),
    ...[3, 10, 17, 22].map((row) => fmt(rr(RS, row, row + 1, 0, 2), { backgroundColor: { red: 0.88, green: 0.92, blue: 0.97 }, textFormat: { bold: true } }, 'backgroundColor,textFormat')),
    fmt(rr(RS, 3, 4, 3, 5), { backgroundColor: { red: 0.88, green: 0.92, blue: 0.97 }, textFormat: { bold: true } }, 'backgroundColor,textFormat'),
    fmt(rr(RS, 4, 20, 4, 5), money, 'numberFormat'),
    fmt(rr(RS, 23, 25, 1, 2), { numberFormat: { type: 'NUMBER', pattern: '0' } }, 'numberFormat'),
    fmt(rr(RS, 4, 5, 0, 2), { textFormat: { bold: true } }, 'textFormat'), fmt(rr(RS, 18, 20, 0, 2), { textFormat: { bold: true } }, 'textFormat'),
    w(RS, 0, 380), w(RS, 1, 140), w(RS, 2, 30), w(RS, 3, 230), w(RS, 4, 110));
  if (r.length) await api().spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests: r } });
}

async function addCharts(id) {
  const RS = id(TABS.resumo); const DI = id(TABS.diario);
  const src = (sid, r0, r1, c0, c1) => ({ sourceRange: { sources: [{ sheetId: sid, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 }] } });
  const anchor = (row, col) => ({ overlayPosition: { anchorCell: { sheetId: RS, rowIndex: row, columnIndex: col }, widthPixels: 520, heightPixels: 300 } });
  const nCats = CAT_DESPESA.length - 2;
  const charts = [
    { spec: { title: 'Entradas x saídas por dia', basicChart: { chartType: 'COLUMN', legendPosition: 'BOTTOM_LEGEND', headerCount: 1,
      domains: [{ domain: src(DI, 0, 62, 0, 1) }], series: [{ series: src(DI, 0, 62, 6, 7) }, { series: src(DI, 0, 62, 7, 8) }] } }, position: anchor(2, 6) },
    { spec: { title: 'Despesas por categoria (mês)', pieChart: { legendPosition: 'RIGHT_LEGEND', domain: src(RS, 3, 4 + nCats, 3, 4), series: src(RS, 3, 4 + nCats, 4, 5) } }, position: anchor(23, 6) },
    { spec: { title: 'Recebimentos por meio de pagamento', pieChart: { legendPosition: 'RIGHT_LEGEND', domain: src(RS, 5, 9, 0, 1), series: src(RS, 5, 9, 1, 2) } }, position: anchor(44, 6) },
  ];
  try { await api().spreadsheets.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { requests: charts.map((chart) => ({ addChart: { chart } })) } }); }
  catch (e) { console.error('[sheets] gráficos não criados:', e.message); }
}

// ---------- sincronização (banco -> planilha) ----------
export async function syncAll(db, nowFn = () => new Date()) {
  const S = await sep(); const L = (f) => localize(f, S);
  const byId = new Map(db.movements({}).map((m) => [m.id, m]));
  const movs = db.movements({});
  const ent = []; const sai = []; const trf = [];
  for (const m of movs) {
    const { tipo, sign, ref } = effectiveType(m, byId);
    const v = (sign * m.valor_cents) / 100; const dt = serialFromIso(m.data); const origem = ORIGEM[m.origem] || m.origem;
    const base = [m.id, dt, m.hora, m.descricao, m.categoria];
    if (ENTRADA_TIPOS.includes(tipo)) ent.push([...base, v, ref.meio, ref.conta, m.tipo, origem, m.conciliacao, m.message_id || '', tipo]);
    else if (SAIDA_TIPOS.includes(tipo)) sai.push([...base, m.contraparte || '', v, ref.meio, ref.conta, m.tipo, origem, m.conciliacao, m.message_id || '', tipo]);
    else if (m.tipo === 'TRANSFERENCIA_INTERNA') trf.push([m.id, dt, m.hora, m.conta, m.conta_destino, v, m.descricao, origem, m.message_id || '']);
  }
  const rec = db.receivables().map((r) => [r.id, r.cliente || '', r.servico, serialFromIso(r.data), r.original_cents / 100, r.recebido_cents / 100, r.pendente_cents / 100, r.previsao || '', r.pendente_cents === 0 ? 'Quitado' : r.recebido_cents > 0 ? 'Parcial' : 'Aberto']);

  // CONTROLE DIÁRIO: uma linha por data, com fórmulas sobre ENTRADAS/SAÍDAS
  const today = localParts(nowFn(), config.tz).iso;
  const start = config.startDate || today;
  const dates = movs.map((m) => m.data).concat(db.days().map((d) => d.data));
  const from = [start, ...dates].sort()[0];
  const to = [monthEnd(today), ...dates].sort().at(-1);
  const days = new Map(db.days().map((d) => [d.data, d]));
  const E = TABS.entradas; const SA = TABS.saidas;
  const rg = (tab, c) => `${q(tab)}!$${c}$2:$${c}$${MAXROW}`;
  const STATUS = { fechado: 'Fechado', pendente: 'Pendente', aguardando: 'Aguardando', sem_funcionamento: 'Sem funcionamento' };
  const diario = [];
  for (let d = from, r = 2; d <= to && diario.length < 400; d = addDays(d, 1), r++) {
    const a = `$A${r}`;
    const e = (extra) => `SUMIFS(${rg(E, 'F')},${rg(E, 'B')},${a},${rg(E, 'M')},"<>APORTE_PROPRIETARIO"${extra})`;
    const mt = (m) => `,${rg(E, 'G')},"${m}"`;
    const s = (t) => `SUMIFS(${rg(SA, 'G')},${rg(SA, 'B')},${a},${rg(SA, 'N')},"${t}")`;
    const day = days.get(d);
    const conf = day?.confirmed_at ? new Date(day.confirmed_at).toLocaleString('pt-BR', { timeZone: config.tz }) : '';
    diario.push([serialFromIso(d), WEEK[new Date(`${d}T12:00:00Z`).getUTCDay()],
      L(`=${e(mt('Dinheiro'))}`), L(`=${e(mt('PIX'))}`), L(`=${e(mt('Cartão de crédito'))}+${e(mt('Cartão de débito'))}`),
      L(`=${e(mt('Não informado'))}+${e(mt('Transferência'))}`), `=SUM(C${r}:F${r})`, L(`=${s('DESPESA_OPERACIONAL')}`), L(`=${s('RETIRADA_PESSOAL')}`), L(`=${s('PAGAMENTO_DIVIDA')}`),
      L(`=SUMIFS(${rg(E, 'F')},${rg(E, 'B')},${a},${rg(E, 'M')},"APORTE_PROPRIETARIO")`), `=G${r}-H${r}`, `=L${r}-I${r}-J${r}+K${r}`,
      STATUS[day?.status] || 'Em aberto', conf]);
  }

  const clear = [TABS.entradas, TABS.saidas, TABS.receber, TABS.transf, TABS.diario].map((t) => `${q(t)}!A2:Z${MAXROW}`);
  await api().spreadsheets.values.batchClear({ spreadsheetId: spreadsheetId(), requestBody: { ranges: clear } });
  const put = (tab, rows, valueInputOption) => ({ tab, rows, valueInputOption });
  const raw = [put(E, ent), put(SA, sai), put(TABS.receber, rec), put(TABS.transf, trf)].filter((x) => x.rows.length);
  if (raw.length) await api().spreadsheets.values.batchUpdate({ spreadsheetId: spreadsheetId(), requestBody: { valueInputOption: 'RAW', data: raw.map((x) => ({ range: `${q(x.tab)}!A2`, values: x.rows })) } });
  if (diario.length) await api().spreadsheets.values.update({ spreadsheetId: spreadsheetId(), range: `${q(TABS.diario)}!A1`, valueInputOption: 'USER_ENTERED', requestBody: { values: [DIA_H, ...diario] } });
  return { entradas: ent.length, saidas: sai.length, transferencias: trf.length, receber: rec.length, dias: diario.length };
}

export async function readSettings(base) {
  const r = await api().spreadsheets.values.get({ spreadsheetId: spreadsheetId(), range: `${q(TABS.config)}!A2:B60`, valueRenderOption: 'FORMATTED_VALUE' });
  return parseSettingsRows(r.data.values || [], base);
}
