import { localParts, brDate, addDays, dow, hhmm, minutesOf } from './dates.js';
import { validateMovement, toCents, TIPOS, MEIOS, CAT_RECEITA, CAT_DESPESA, CONTAS, summarize, fuzzyIncludes, norm, ENTRADA_TIPOS } from './domain.js';
import { confirmation, daySummary, lineOf, money } from './format.js';
import { answerQuery, weeklyReport, pendingDays } from './queries.js';

const DIA_LONGO = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const MEIO_AJUSTE = { dinheiro: 'Dinheiro', pix: 'PIX', cartao: 'Cartão de crédito', nao_informado: 'Não informado' };
const FECHAMENTO_PERGUNTA = 'Faltou anotar alguma coisa ou posso fechar o dia?';

export function createAssistant({ db, agent, onAiError = () => {}, interpret, transcribe, media, send, requestSync = () => {}, getSettings, config, nowFn = () => new Date(), log = () => {} }) {
  const todayIso = () => localParts(nowFn(), config.tz).iso;
  // histórico curto da conversa (dono e bot), para a IA entender "como mandei lá em cima"
  const remember = (role, who, text) => db.kvSet('hist:' + role, [...db.kvGet('hist:' + role, []), { quem: who, hora: `${todayIso().slice(5)} ${hhmm(nowFn(), config.tz)}`, texto: String(text).slice(0, 600) }].slice(-30));
  const reply = (role, text) => { remember(role, 'assistente', text); return send(role, text); };
  const actorOf = (row) => (row.chat === 'admin' ? 'admin' : 'proprietario');

  // ---------- helpers de contexto ----------
  const activeClose = () => { const c = db.kvGet('close'); return c && ['asking', 'completing'].includes(c.state) ? c : null; };
  function buildCtx(role) {
    const today = todayIso(); const c = activeClose(); const conv = db.kvGet('conv:' + role);
    return {
      today, weekday: DIA_LONGO[dow(today)], state: c ? 'fechamento_do_dia' : 'livre', pendingDay: c?.date || null,
      lastQuestion: conv?.question || null, openReceivables: db.openReceivables(), recent: db.recentMovements(12),
    };
  }
  const dayMovs = (date) => db.movements({ from: date, to: date });
  const daySum = (date) => summarize(dayMovs(date), new Map(db.movements({}).map((m) => [m.id, m])));
  const closingPrompt = (date, greet = '') => {
    const s = daySum(date);
    const body = daySummary(s, brDate(date));
    const vazio = body.startsWith('Ainda não');
    return vazio
      ? `${greet}Ainda não tenho nenhum lançamento de ${brDate(date)}. Me manda o que recebeu e gastou — pode ser só o total, tipo "entrou 850, 300 em dinheiro, 350 no pix e 200 no cartão". Se a oficina não abriu, é só avisar.`
      : `${greet}${body}\n\n${FECHAMENTO_PERGUNTA}`;
  };

  function withAccount(m) {
    const s = getSettings();
    if (m.conta !== 'Não informada') return m;
    const pick = m.meio === 'Dinheiro' ? s.contaDinheiro : m.meio === 'PIX' ? s.contaPix : m.meio.startsWith('Cartão') ? s.contaCartao : '';
    return CONTAS.includes(pick) ? { ...m, conta: pick } : m;
  }

  // Localiza lançamentos ativos por descrição/valor/tipo/data; "ultimo" = o mais recente.
  function findTargets(alvo = {}, { entradasOnly = false } = {}) {
    const from = addDays(todayIso(), -30);
    let c = db.movements({ from }).filter((m) => m.tipo !== 'ESTORNO').reverse(); // mais recentes primeiro
    if (entradasOnly) c = c.filter((m) => ENTRADA_TIPOS.includes(m.tipo));
    c = c.sort((a, b) => b.id - a.id);
    const filtros = [];
    if (alvo.valor != null) { c = c.filter((m) => m.valor_cents === toCents(alvo.valor)); filtros.push('valor'); }
    if (alvo.descricao) { c = c.filter((m) => [m.descricao, m.categoria, m.contraparte, m.cliente].some((x) => x && fuzzyIncludes(x, alvo.descricao))); filtros.push('desc'); }
    if (alvo.tipo && TIPOS.includes(alvo.tipo)) { c = c.filter((m) => m.tipo === alvo.tipo); filtros.push('tipo'); }
    if (alvo.data && /^\d{4}-\d{2}-\d{2}$/.test(alvo.data)) { c = c.filter((m) => m.data === alvo.data); filtros.push('data'); }
    const ultimo = alvo.ordem === 'ultimo' || filtros.length === 0;
    return { cands: ultimo ? c.slice(0, 1) : c.slice(0, 5), ultimo };
  }

  const listCands = (cands) => cands.map((m, i) => `${i + 1}) ${lineOf(m)} — ${brDate(m.data)}`).join('\n');
  async function askChoice(role, action, cands, novos, verbo) {
    db.kvSet('conv:' + role, { type: 'choose', action, candidates: cands.map((m) => m.id), novos: novos || null, question: `Qual deles? ${verbo}` });
    await reply(role, `Encontrei mais de um. Qual deles?\n${listCands(cands)}\nResponda com o número.`);
  }
  async function clarify(role, original, question) {
    db.kvSet('conv:' + role, { type: 'clarify', original, question });
    await reply(role, question);
  }

  // ---------- registrar ----------
  async function doRegistrar(role, it, row, effectiveText) {
    const today = todayIso(); const minDate = addDays(today, -60); const c = activeClose();
    if (!it.movimentos.length) return reply(role, 'Não achei nenhum valor nessa mensagem. Pode me dizer quanto foi e o que foi?');
    const items = [];
    for (const raw of it.movimentos) {
      const r = { ...raw, data: /^\d{4}-\d{2}-\d{2}$/.test(raw.data || '') ? raw.data : (c?.date || today) };
      const v = validateMovement(r, { today, minDate });
      if (!v.ok) return clarify(role, effectiveText, v.pergunta);
      items.push({ mov: v.mov, raw });
    }
    const notas = [];
    for (const { mov, raw } of items) {
      if (mov.tipo === 'RECEBIMENTO_PENDENCIA') {
        const abertos = db.openReceivables();
        let cand = mov.cliente ? abertos.filter((x) => x.cliente && fuzzyIncludes(x.cliente, mov.cliente)) : abertos.filter((x) => fuzzyIncludes(x.servico, mov.descricao));
        if (!mov.cliente && !cand.length && abertos.length === 1) cand = abertos;
        if (cand.length > 1) return clarify(role, effectiveText, `Qual fiado foi pago?\n${cand.map((x, i) => `${i + 1}) ${x.cliente || 'sem nome'} — ${x.servico}: ${money(x.pendente_cents)}`).join('\n')}\nDiga o nome do cliente.`);
        if (cand.length === 1) { mov.receivable_id = cand[0].id; if (mov.valor_cents > cand[0].pendente_cents) notas.push(`⚠️ O fiado de ${cand[0].cliente || 'cliente'} tinha ${money(cand[0].pendente_cents)} pendentes; você informou ${money(mov.valor_cents)}.`); }
        else { mov.tipo = 'RECEITA'; notas.push('Não achei um fiado correspondente, então anotei como recebimento comum.'); }
      }
      if (mov.tipo === 'ESTORNO') {
        const { cands } = findTargets(it.alvo || { descricao: raw.descricao, valor: raw.valor }, { entradasOnly: true });
        if (cands.length !== 1) return clarify(role, effectiveText, cands.length ? `Qual lançamento foi devolvido?\n${listCands(cands)}\nMe diga o valor ou a descrição.` : 'Não achei o lançamento que foi devolvido. Qual foi (valor ou descrição)?');
        mov.estorna_id = cands[0].id; mov.descricao = `Estorno: ${cands[0].descricao}`; mov.categoria = cands[0].categoria; mov.meio = cands[0].meio;
      }
    }
    const hora = hhmm(nowFn(), config.tz); const origem = row.kind === 'audio' ? 'audio' : 'texto';
    db.tx(() => {
      items.forEach(({ mov }, i) => {
        const m = withAccount(mov);
        let receivable_id = m.receivable_id ?? null;
        const exists = db.get('SELECT id FROM movements WHERE message_id = ? AND idx = ?', row.msg_id, i);
        if (exists) return; // reprocessamento: já gravado
        if (m.tipo === 'CONTAS_A_RECEBER') receivable_id = db.insertReceivable({ cliente: m.cliente, servico: m.descricao, data: m.data, original_cents: m.valor_cents, previsao: m.previsao });
        db.insertMovement({ ...m, hora, origem, message_id: row.msg_id, idx: i, receivable_id }, actorOf(row));
      });
    });
    const rows = db.all('SELECT * FROM movements WHERE message_id = ? ORDER BY idx', row.msg_id);
    requestSync();
    await reply(role, confirmation(rows, notas));
    if (c && rows.some((m) => m.data === c.date)) await reply(role, closingPrompt(c.date));
  }

  // ---------- corrigir / cancelar ----------
  const fmtChange = (a, b) => `Antes: ${lineOf(a)}\nAgora: ${lineOf(b)}`;
  async function applyCorrection(role, m, novos, row) {
    const f = {}; const today = todayIso();
    if (novos.valor != null) { const c = toCents(novos.valor); if (c > 0) f.valor_cents = c; }
    if (novos.meio && MEIOS.includes(novos.meio)) f.meio = novos.meio;
    if (novos.conta && CONTAS.includes(novos.conta)) f.conta = novos.conta;
    if (novos.descricao) f.descricao = String(novos.descricao).slice(0, 120);
    if (novos.categoria && (CAT_RECEITA.includes(novos.categoria) || CAT_DESPESA.includes(novos.categoria))) f.categoria = novos.categoria;
    if (novos.data && /^\d{4}-\d{2}-\d{2}$/.test(novos.data) && novos.data <= today && novos.data >= addDays(today, -60)) f.data = novos.data;
    if (novos.tipo && TIPOS.includes(novos.tipo) && novos.tipo !== m.tipo) {
      if (m.receivable_id || ['CONTAS_A_RECEBER', 'RECEBIMENTO_PENDENCIA', 'TRANSFERENCIA_INTERNA', 'ESTORNO'].includes(m.tipo) || ['CONTAS_A_RECEBER', 'RECEBIMENTO_PENDENCIA', 'TRANSFERENCIA_INTERNA', 'ESTORNO'].includes(novos.tipo)) {
        return reply(role, 'Esse tipo de lançamento eu prefiro não trocar. Me peça para apagar e lance de novo do jeito certo.');
      }
      const entrada = (t) => ENTRADA_TIPOS.includes(t) && t !== 'APORTE_PROPRIETARIO';
      if (entrada(m.tipo) !== entrada(novos.tipo)) return reply(role, `Esse lançamento é ${entrada(m.tipo) ? 'uma entrada' : 'uma saída'} (${lineOf(m)}). Não vou transformar em ${entrada(novos.tipo) ? 'entrada' : 'saída'}. Qual lançamento você quis dizer?`);
      f.tipo = novos.tipo;
      if (novos.tipo === 'RETIRADA_PESSOAL') f.categoria = 'Retiradas pessoais';
      if (novos.tipo === 'PAGAMENTO_DIVIDA') f.categoria = 'Dívidas e financiamentos';
      if (novos.tipo === 'APORTE_PROPRIETARIO') f.categoria = 'Aporte do proprietário';
    }
    if (!Object.keys(f).length) return reply(role, 'O que devo mudar nesse lançamento? (valor, meio de pagamento, data...)');
    const dia = db.getDay(m.data);
    if (dia?.status === 'fechado') f.conciliacao = 'Corrigido após o fechamento';
    const before = db.getMovement(m.id);
    db.tx(() => {
      db.updateMovement(m.id, f, actorOf(row), row.msg_id);
      if (m.tipo === 'CONTAS_A_RECEBER' && f.valor_cents && m.receivable_id) db.run('UPDATE receivables SET original_cents = ? WHERE id = ?', f.valor_cents, m.receivable_id);
    });
    requestSync();
    await reply(role, `✏️ Corrigido!\n${fmtChange(before, db.getMovement(m.id))}`);
  }
  async function applyCancel(role, m, row) {
    if (m.tipo === 'CONTAS_A_RECEBER' && m.receivable_id) {
      const rec = db.receivables().find((r) => r.id === m.receivable_id);
      if (rec && rec.recebido_cents > 0) return reply(role, 'Esse fiado já teve pagamento. Cancele primeiro o recebimento, ou me peça uma correção.');
      db.setReceivableStatus(m.receivable_id, 'cancelado');
    }
    db.cancelMovement(m.id, actorOf(row), 'pedido do usuário', row.msg_id);
    requestSync();
    await reply(role, `🗑️ Cancelei: ${lineOf(m)}. (Fica no histórico, nada some de verdade.)`);
  }

  // ---------- fechamento ----------
  async function closeDay(role, date, row) {
    db.tx(() => {
      db.setDay(date, 'fechado', nowFn().toISOString());
      db.run("UPDATE movements SET conciliacao = 'Conferido' WHERE data = ? AND status = 'ativo' AND conciliacao = 'Não conferido'", date);
      db.audit(actorOf(row), 'fechar_dia', 'day', date, null, { date }, row.msg_id);
    });
    db.kvDel('close'); db.kvDel('conv:' + role);
    requestSync();
    const s = daySum(date);
    await reply(role, `✅ Dia ${brDate(date)} fechado, chefe! Saldo do dia: ${money(s.saldoOperacional)}.${s.recebimentos.total === 0 && s.pagamentosOperacionais === 0 ? '' : ' Bom descanso! 🌙'}`);
  }

  async function doTotais(role, it, row, effectiveText) {
    const c = activeClose(); const date = c?.date || (it.dia && /^\d{4}-\d{2}-\d{2}$/.test(it.dia) ? it.dia : todayIso());
    const t = it.totais;
    if (!t || [t.dinheiro, t.pix, t.cartao, t.total].every((x) => x == null)) return reply(role, 'Não peguei os valores do dia. Pode dizer quanto entrou em dinheiro, PIX e cartão?');
    const r = daySum(date).recebimentos;
    const meios = [['dinheiro', 'Dinheiro'], ['pix', 'PIX'], ['cartao', 'Cartão']].filter(([k]) => t[k] != null);
    const diffs = []; const lines = [];
    if (meios.length) {
      if (t.total != null && toCents(t.total) !== meios.reduce((s, [k]) => s + toCents(t[k]), 0) && meios.length === 3) {
        return clarify(role, effectiveText, `Os valores não fecham: ${money(meios.reduce((s, [k]) => s + toCents(t[k]), 0))} somando os meios, mas você falou ${money(toCents(t.total))} no total. Qual está certo?`);
      }
      for (const [k, nome] of meios) diffs.push({ k, nome, atual: r[k], dito: toCents(t[k]) });
    } else diffs.push({ k: 'nao_informado', nome: 'Total do dia', atual: r.total, dito: toCents(t.total) });
    const ajustes = [];
    for (const d of diffs) {
      const dif = d.dito - d.atual;
      if (dif > 0) { ajustes.push({ meio: d.k, cents: dif }); lines.push(`• ${d.nome}: eu tinha ${money(d.atual)}, você disse ${money(d.dito)} → faltam ${money(dif)}.`); }
      else if (dif < 0) lines.push(`• ${d.nome}: já tenho ${money(d.atual)}, mais do que os ${money(d.dito)} que você falou. Mantive o que já estava anotado; se algum lançamento estiver errado, me diga qual corrigir.`);
      else lines.push(`• ${d.nome}: ${money(d.dito)} — bateu certinho.`);
    }
    if (!ajustes.length) return reply(role, `Conferindo o dia ${brDate(date)}:\n${lines.join('\n')}\n\n${FECHAMENTO_PERGUNTA}`);
    db.kvSet('conv:' + role, { type: 'adjust', date, ajustes, question: 'Registro essas diferenças como ajuste do dia?' });
    await reply(role, `Conferindo o dia ${brDate(date)}:\n${lines.join('\n')}\n\nRegistro as diferenças como ajuste de fechamento? (sim ou não)`);
  }
  async function applyAdjust(role, conv, row) {
    const hora = hhmm(nowFn(), config.tz);
    db.tx(() => conv.ajustes.forEach((a, i) => {
      if (db.get('SELECT id FROM movements WHERE message_id = ? AND idx = ?', row.msg_id, i)) return;
      db.insertMovement({ data: conv.date, hora, tipo: 'AJUSTE', descricao: 'Ajuste de fechamento', categoria: 'Não identificada', valor_cents: a.cents, meio: MEIO_AJUSTE[a.meio], conta: 'Não informada', origem: 'ajuste', message_id: row.msg_id, idx: i }, actorOf(row));
    }));
    db.kvDel('conv:' + role); requestSync();
    await reply(role, `✅ Ajustei! Total de ajustes: ${money(conv.ajustes.reduce((s, a) => s + a.cents, 0))}.\n\n${closingPrompt(conv.date)}`);
  }

  // ---------- agente de IA (ferramentas) ----------
  const view = (m) => ({ id: m.id, data: m.data, hora: m.hora, tipo: m.tipo, descricao: m.descricao, categoria: m.categoria, valor: m.valor_cents / 100, meio: m.meio });
  const dayView = (date) => {
    const t = daySum(date);
    return { data: date, situacao: db.getDay(date)?.status || 'aberto', lancamentos: dayMovs(date).map(view),
      totais: { entradas: money(t.recebimentos.total), saidas_da_oficina: money(t.pagamentosOperacionais), retiradas_pessoais: money(t.retiradas), dividas: money(t.dividas), saldo_do_dia: money(t.saldoOperacional) } };
  };
  // caixa = dinheiro que já existia no começo + tudo que entrou e saiu desde então (só quando o dono informou o inicial)
  const cashView = () => {
    const ini = db.kvGet('caixa_inicial');
    if (ini == null) return null;
    const movs = db.movements({ from: config.startDate || undefined });
    const t = summarize(movs, new Map(db.movements({}).map((m) => [m.id, m])));
    return { caixa_inicial: money(ini), em_caixa: money(ini + t.saldoGerado) };
  };
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && d <= todayIso() && d >= addDays(todayIso(), -60);

  function createExecutor(role, row, touched) {
    let idx = 0;
    const actor = actorOf(row);
    const origem = row.kind === 'audio' ? 'audio' : 'texto';
    const active = (id) => { const m = db.getMovement(Number(id)); return m && m.status === 'ativo' ? m : null; };
    const changed = (dates) => { dates.forEach((d) => touched.add(d)); requestSync(); return { dias: [...new Set(dates)].map(dayView), ...cashView() }; };
    const tools = {
      registrar({ itens = [] }) {
        const today = todayIso(); const c = activeClose(); const movs = [];
        for (const raw of itens) {
          const v = validateMovement({ ...raw, data: raw.data || c?.date || today }, { today, minDate: addDays(today, -60) });
          if (!v.ok) return { erro: v.pergunta, nada_foi_gravado: true };
          movs.push(withAccount(v.mov));
        }
        if (!movs.length) return { erro: 'nenhum item' };
        db.tx(() => movs.forEach((m) => {
          const i = idx++;
          if (db.get('SELECT id FROM movements WHERE message_id = ? AND idx = ?', row.msg_id, i)) return;
          const receivable_id = m.tipo === 'CONTAS_A_RECEBER' ? db.insertReceivable({ cliente: m.cliente, servico: m.descricao, data: m.data, original_cents: m.valor_cents, previsao: m.previsao }) : null;
          db.insertMovement({ ...m, hora: hhmm(nowFn(), config.tz), origem, message_id: row.msg_id, idx: i, receivable_id }, actor);
        }));
        return changed(movs.map((m) => m.data));
      },
      corrigir({ id, ...novos }) {
        const m = active(id);
        if (!m) return { erro: 'lançamento não encontrado' };
        const today = todayIso();
        if (m.receivable_id || m.tipo === 'ESTORNO' || m.tipo === 'TRANSFERENCIA_INTERNA') return { erro: 'esse tipo de lançamento não pode ser alterado; apague e registre de novo' };
        const merged = { ...m, ...novos, valor: novos.valor ?? m.valor_cents / 100, data: novos.data || m.data };
        // se mudou entre entrada e saída, a categoria antiga não vale mais
        if (novos.tipo && novos.tipo !== m.tipo && !novos.categoria) merged.categoria = novos.tipo === 'RECEITA' ? 'Outros serviços' : 'Outras despesas';
        const v = validateMovement(merged, { today, minDate: addDays(today, -60) < m.data ? addDays(today, -60) : m.data });
        if (!v.ok) return { erro: v.pergunta };
        const f = {};
        for (const k of ['data', 'tipo', 'descricao', 'categoria', 'contraparte', 'valor_cents', 'meio', 'conta', 'cliente']) if (v.mov[k] !== m[k]) f[k] = v.mov[k];
        if (!Object.keys(f).length) return { erro: 'nada mudou' };
        if (db.getDay(m.data)?.status === 'fechado') f.conciliacao = 'Corrigido após o fechamento';
        db.updateMovement(m.id, f, actor, row.msg_id);
        return changed([m.data, v.mov.data]);
      },
      apagar({ id, motivo }) {
        const m = active(id);
        if (!m) return { erro: 'lançamento não encontrado' };
        if (m.receivable_id && m.tipo === 'CONTAS_A_RECEBER') {
          if (db.receivables().find((r) => r.id === m.receivable_id)?.recebido_cents > 0) return { erro: 'esse fiado já teve pagamento' };
          db.setReceivableStatus(m.receivable_id, 'cancelado');
        }
        db.cancelMovement(m.id, actor, motivo || 'pedido do usuário', row.msg_id);
        return changed([m.data]);
      },
      ver_dia: ({ data }) => (isDate(data) ? dayView(data) : { erro: 'data inválida' }),
      consultar: (q) => ({ texto: answerQuery(db, { periodo: 'mes', ...q }, todayIso()), ...cashView() }),
      definir_caixa_inicial({ valor }) {
        const cents = toCents(valor);
        if (!Number.isFinite(cents) || cents < 0) return { erro: 'valor inválido' };
        const antes = db.kvGet('caixa_inicial');
        db.kvSet('caixa_inicial', cents);
        db.audit(actor, 'caixa_inicial', 'kv', 'caixa_inicial', antes == null ? null : { cents: antes }, { cents }, row.msg_id);
        requestSync();
        return cashView();
      },
      fechar_dia({ data }) {
        if (!isDate(data)) return { erro: 'data inválida' };
        db.tx(() => {
          db.setDay(data, 'fechado', nowFn().toISOString());
          db.run("UPDATE movements SET conciliacao = 'Conferido' WHERE data = ? AND status = 'ativo' AND conciliacao = 'Não conferido'", data);
          db.audit(actor, 'fechar_dia', 'day', data, null, { date: data }, row.msg_id);
        });
        if (db.kvGet('close')?.date === data) db.kvDel('close');
        return changed([data]);
      },
      reabrir_dia({ data }) {
        if (!isDate(data)) return { erro: 'data inválida' };
        db.setDay(data, 'aberto'); db.kvSet('close', { date: data, state: 'completing', askedAt: nowFn().toISOString(), reminders: 0 });
        db.audit(actor, 'reabrir_dia', 'day', data, null, { date: data }, row.msg_id);
        return changed([data]);
      },
      dia_sem_funcionamento({ data }) {
        if (!isDate(data)) return { erro: 'data inválida' };
        db.setDay(data, 'sem_funcionamento', nowFn().toISOString());
        if (db.kvGet('close')?.date === data) db.kvDel('close');
        db.audit(actor, 'sem_funcionamento', 'day', data, null, { date: data }, row.msg_id);
        return changed([data]);
      },
    };
    return (name, args) => (Object.hasOwn(tools, name) ? tools[name](args || {}) : { erro: 'ferramenta desconhecida' });
  }

  async function agentRoute(role, text, row) {
    const today = todayIso(); const c = activeClose();
    const from = addDays(today, -10);
    const context = {
      hoje: today, dia_da_semana: DIA_LONGO[dow(today)], agora: hhmm(nowFn(), config.tz),
      quem_fala: role === 'admin' ? 'administrador (filho do dono)' : 'dono da oficina',
      dia_aguardando_fechamento: c?.date || null,
      dias: db.days().filter((d) => d.data >= from).map((d) => ({ data: d.data, situacao: d.status })),
      lancamentos: db.movements({ from }).map(view),
      fiados_em_aberto: db.openReceivables().map((r) => ({ id: r.id, cliente: r.cliente, servico: r.servico, pendente: r.pendente_cents / 100 })),
      caixa: cashView() || 'caixa inicial não informado',
      conversa_recente: db.kvGet('hist:' + role, []),
    };
    remember(role, role === 'admin' ? 'administrador' : 'dono', text);
    const touched = new Set();
    const r = await agent(`${JSON.stringify(context)}\n\nMENSAGEM ATUAL: ${text}`, createExecutor(role, row, touched));
    if (r.ok) return reply(role, r.text);
    db.updateMessage(row.msg_id, { status: 'falha_ia', error: String(r.error).slice(0, 300), processed_at: nowFn().toISOString() });
    onAiError(String(r.error));
    if (touched.size) return reply(role, `Fiz parte do que pediu, mas travei no meio 😕 Confira como ficou:\n\n${[...touched].map((d) => daySummary(daySum(d), brDate(d))).join('\n\n')}`);
    return reply(role, 'Não consegui processar agora 😕 Nada foi mudado. Pode mandar de novo daqui a pouco?');
  }

  // ---------- roteamento ----------
  async function route(role, text, row) {
    if (agent) return agentRoute(role, text, row);
    const conv = db.kvGet('conv:' + role);
    if (conv?.type === 'choose') {
      const m = /^\s*([1-9])\s*[.)]?\s*$/.exec(text);
      if (m) {
        const id = conv.candidates[Number(m[1]) - 1];
        db.kvDel('conv:' + role);
        const mov = id && db.getMovement(id);
        if (!mov || mov.status !== 'ativo') return reply(role, 'Não achei essa opção. Pode repetir o pedido?');
        return conv.action === 'cancelar' ? applyCancel(role, mov, row) : applyCorrection(role, mov, conv.novos || {}, row);
      }
    }
    const effective = conv?.type === 'clarify' ? `${conv.original}\n[Pergunta do assistente: ${conv.question}]\n[Resposta do usuário: ${text}]` : text;
    if (conv?.type === 'clarify' || conv?.type === 'choose') db.kvDel('conv:' + role);
    const amb = /\b(\d[\d.,]*)\s*(?:reais\s*)?(?:ou|ou então)\s*(?:uns\s*)?(\d[\d.,]*)\b/i.exec(text);
    if (amb && conv?.type !== 'clarify') return clarify(role, effective, `Não consegui entender se foram R$ ${amb[1]} ou R$ ${amb[2]}. Pode me confirmar?`);
    const r = await interpret(effective, buildCtx(role));
    if (!r.ok) {
      db.updateMessage(row.msg_id, { status: 'falha_ia', error: String(r.error).slice(0, 300), processed_at: nowFn().toISOString() });
      return reply(role, 'Não consegui entender direito agora 😕 Pode escrever de novo ou mandar outro áudio?');
    }
    const it = r.value;
    if (conv?.type === 'adjust' && !['confirmar', 'negar'].includes(it.intencao)) db.kvDel('conv:' + role);
    if (it.esclarecimento && !['consultar', 'confirmar', 'negar'].includes(it.intencao)) return clarify(role, effective, it.esclarecimento);
    switch (it.intencao) {
      case 'registrar': return doRegistrar(role, it, row, effective);
      case 'corrigir': {
        const { cands, ultimo } = findTargets(it.alvo || { ordem: 'ultimo' });
        if (!cands.length) return reply(role, 'Não achei esse lançamento. Qual foi? Me diga o valor ou a descrição.');
        if (cands.length > 1 && !ultimo) return askChoice(role, 'corrigir', cands, it.novos, 'Qual corrigir?');
        return applyCorrection(role, cands[0], it.novos || {}, row);
      }
      case 'cancelar': {
        const { cands, ultimo } = findTargets(it.alvo || { ordem: 'ultimo' });
        if (!cands.length) return reply(role, 'Não achei esse lançamento. Qual foi? Me diga o valor ou a descrição.');
        if (cands.length > 1 && !ultimo) return askChoice(role, 'cancelar', cands, null, 'Qual apagar?');
        return applyCancel(role, cands[0], row);
      }
      case 'totais_fechamento': return doTotais(role, it, row, effective);
      case 'confirmar': {
        if (conv?.type === 'adjust') return applyAdjust(role, conv, row);
        const c = activeClose();
        if (c) return closeDay(role, c.date, row);
        // pedido explícito de fechar ("pode fechar de hoje") antes da pergunta das 19h: fecha o dia de hoje em vez de só responder 👍
        if (role === 'owner' && /\bfech/i.test(effective)) {
          const hoje = todayIso();
          if (db.getDay(hoje)?.status !== 'fechado') return closeDay(role, hoje, row);
        }
        return reply(role, '👍');
      }
      case 'negar': {
        if (conv?.type === 'adjust') { db.kvDel('conv:' + role); return reply(role, 'Tudo bem, não mexi em nada. O que está diferente?'); }
        return reply(role, activeClose() ? 'Ok! O que faltou anotar?' : '👍');
      }
      case 'sem_funcionamento': {
        const date = it.dia && /^\d{4}-\d{2}-\d{2}$/.test(it.dia) ? it.dia : (activeClose()?.date || todayIso());
        db.setDay(date, 'sem_funcionamento', nowFn().toISOString());
        const c = db.kvGet('close'); if (c?.date === date) db.kvDel('close');
        db.audit(actorOf(row), 'sem_funcionamento', 'day', date, null, { date }, row.msg_id); requestSync();
        return reply(role, `Anotado: ${brDate(date)} a oficina não funcionou. 👍`);
      }
      case 'reabrir_fechamento': {
        const date = it.dia && /^\d{4}-\d{2}-\d{2}$/.test(it.dia) ? it.dia : null;
        if (!date) return reply(role, 'Qual dia você quer reabrir?');
        db.setDay(date, 'aberto'); db.kvSet('close', { date, state: 'completing', askedAt: nowFn().toISOString(), reminders: 0 });
        db.audit(actorOf(row), 'reabrir_dia', 'day', date, null, { date }, row.msg_id); requestSync();
        return reply(role, `Reabri o dia ${brDate(date)}.\n\n${closingPrompt(date)}`);
      }
      case 'consultar':
        if (it.consulta) return reply(role, answerQuery(db, it.consulta, todayIso()));
        return reply(role, 'O que você quer saber? Por exemplo: quanto entrou este mês, quanto gastamos com peças.');
      default:
        if (role === 'admin') return reply(role, 'Não entendi 🤔 Pergunte por exemplo: "quanto entrou este mês?", "quanto gastamos esta semana?", "maiores gastos", "dias pendentes" ou "resumo do mês".');
        return reply(role, 'Pode me mandar por texto ou áudio o que recebeu ou gastou. Exemplo: "recebi 150 no pix da elétrica" ou "paguei 300 de peças no Roberto".');
    }
  }

  async function processMessage(msgId) {
    const row = db.getMessage(msgId);
    if (!row || row.status !== 'recebida') return;
    const role = row.chat; let text = row.text;
    if (row.kind === 'audio') {
      if (row.transcript) text = row.transcript;
      else {
        try {
          const buf = media.load(msgId);
          if (!buf) throw new Error('áudio indisponível');
          const info = row.media_json ? JSON.parse(row.media_json) : {};
          text = await transcribe(buf, info.mimetype || '');
          db.updateMessage(msgId, { transcript: text });
        } catch (e) {
          log('transcricao_falhou', { msgId, erro: e.message });
          db.updateMessage(msgId, { status: 'falha_transcricao', error: e.message, processed_at: nowFn().toISOString() });
          media.remove(msgId);
          return reply(role, 'Não consegui entender o áudio 😕 Pode mandar de novo ou escrever?');
        }
      }
    }
    try {
      await route(role, text, row);
      const cur = db.getMessage(msgId);
      if (cur.status === 'recebida') db.updateMessage(msgId, { status: 'processada', processed_at: nowFn().toISOString() });
    } catch (e) {
      log('erro_processando', { msgId, erro: e.message });
      db.updateMessage(msgId, { status: 'erro', error: String(e.message).slice(0, 300), processed_at: nowFn().toISOString() });
      await reply(role, 'Tive um problema para anotar isso. Pode mandar de novo? Nada foi registrado.').catch(() => {});
    } finally { media.remove(msgId); }
  }

  async function ingest({ msgId, role, sender, kind, text, buffer, mimetype }) {
    if (kind === 'audio' && buffer) media.save(msgId, buffer);
    const novo = db.registerMessage({ msgId, chat: role, sender, kind, text, media: kind === 'audio' ? { mimetype } : null });
    if (!novo) { log('mensagem_duplicada', { msgId }); media.remove(msgId); return; }
    await processMessage(msgId);
  }
  async function recover() { for (const m of db.pendingMessages()) await processMessage(m.msg_id); }

  // ---------- agenda (chamado a cada minuto) ----------
  async function tick() {
    const now = nowFn(); const lp = localParts(now, config.tz); const today = lp.iso;
    if (config.startDate && today < config.startDate) return;
    const s = getSettings(); const min = lp.hh * 60 + lp.mm;
    for (const d of db.days()) if (d.data < today && d.status === 'aguardando') db.setDay(d.data, 'pendente');
    const cOld = db.kvGet('close');
    if (cOld?.state === 'asking' && cOld.date < today) { db.setDay(cOld.date, 'pendente'); db.kvDel('close'); }
    const day = db.getDay(today);
    const works = s.diasFuncionamento.includes(dow(today));
    if (works && day?.status !== 'sem_funcionamento') {
      const openMin = minutesOf(s.abertura);
      if (min >= openMin && min < openMin + 180 && !db.kvGet('open_sent:' + today)) {
        db.kvSet('open_sent:' + today, true);
        let msg = `Bom dia, chefe! 🔧 Quando receber ou gastar algum dinheiro hoje, é só me mandar uma mensagem ou áudio que eu anoto tudo.`;
        const pend = pendingDays(db, today);
        if (pend.length && !activeClose()) {
          const last = pend[pend.length - 1];
          msg += `\n\nAh, o dia ${brDate(last)} ficou sem fechar. Se quiser completar, me diga o que faltou ou os totais de lá.`;
          db.kvSet('close', { date: last, state: 'completing', askedAt: now.toISOString(), reminders: 0 });
        }
        await reply('owner', msg);
      }
      const closeMin = minutesOf(s.fechamento);
      if (min >= closeMin && day?.status !== 'fechado') {
        const c = db.kvGet('close');
        if (!db.kvGet('close_asked:' + today)) {
          db.kvSet('close_asked:' + today, true);
          db.setDay(today, 'aguardando');
          db.kvSet('close', { date: today, state: 'asking', askedAt: now.toISOString(), lastAt: now.toISOString(), reminders: 0 });
          requestSync();
          await reply('owner', closingPrompt(today, 'Boa noite, chefe! '));
        } else if (c?.state === 'asking' && c.date === today) {
          const since = (now - new Date(c.lastAt || c.askedAt)) / 60000;
          if (since >= s.lembreteMin) {
            if (c.reminders < 1) {
              db.kvSet('close', { ...c, reminders: c.reminders + 1, lastAt: now.toISOString() });
              await reply('owner', `⏰ Lembrete, chefe: ainda falta fechar o dia de hoje. ${FECHAMENTO_PERGUNTA}`);
            } else {
              db.setDay(today, 'pendente'); db.kvDel('close'); requestSync();
              log('dia_pendente', { date: today });
            }
          }
        }
      }
    }
    const rMin = minutesOf(s.relatorioHora);
    if (dow(today) === s.relatorioDow && min >= rMin && min < rMin + 240 && db.kvGet('report_sent') !== today) {
      db.kvSet('report_sent', today);
      await reply('admin', weeklyReport(db, today, { nome: s.nomeOficina, link: s.link }));
    }
  }

  return { ingest, recover, tick, processMessage, closingPrompt };
}
