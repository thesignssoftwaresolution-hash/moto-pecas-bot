// Consultas do administrador/proprietário: SEMPRE calculadas dos dados persistidos, nunca pela IA.
import { summarize, effectiveType, norm, CAT_DESPESA, COMPRAS } from './domain.js';
import { addDays, weekStart, monthStart, monthEnd, brDate } from './dates.js';
import { money, daySummary } from './format.js';

export function periodRange(periodo, today) {
  switch (periodo) {
    case 'hoje': return { from: today, to: today, label: 'hoje' };
    case 'ontem': { const d = addDays(today, -1); return { from: d, to: d, label: 'ontem' }; }
    case 'semana': return { from: weekStart(today), to: today, label: 'esta semana' };
    case 'semana_passada': { const s = addDays(weekStart(today), -7); return { from: s, to: addDays(s, 6), label: 'na semana passada' }; }
    case 'mes_passado': { const e = addDays(monthStart(today), -1); return { from: monthStart(e), to: e, label: 'no mês passado' }; }
    default: return { from: monthStart(today), to: monthEnd(today), label: 'neste mês' };
  }
}

function load(db, from, to) {
  const movs = db.movements({ from, to });
  const byId = new Map(db.movements({}).map((m) => [m.id, m]));
  return { movs, summary: summarize(movs, byId), byId };
}

export function pendingDays(db, today) {
  return db.days().filter((d) => d.status === 'pendente' && d.data < today).map((d) => d.data);
}

export function answerQuery(db, q, today) {
  const { from, to, label } = periodRange(q.periodo, today);
  const { movs, summary: s, byId } = load(db, from, to);
  const r = s.recebimentos;
  switch (q.metrica) {
    case 'recebimentos': {
      if (q.meio) {
        const k = norm(q.meio).includes('din') ? 'dinheiro' : norm(q.meio).includes('pix') ? 'pix' : norm(q.meio).includes('cart') ? 'cartao' : null;
        if (k) return `Entrou ${money(r[k])} ${{ dinheiro: 'em dinheiro', pix: 'no PIX', cartao: 'no cartão' }[k]} ${label}.`;
      }
      return `Recebimentos ${label}: ${money(r.total)}\n💵 Dinheiro: ${money(r.dinheiro)}\n📱 PIX: ${money(r.pix)}\n💳 Cartão: ${money(r.cartao)}${r.nao_informado ? `\n❔ Sem meio informado: ${money(r.nao_informado)}` : ''}`;
    }
    case 'despesas': case 'gastos_categoria': {
      if (q.categoria) {
        const alvo = norm(q.categoria);
        const cats = CAT_DESPESA.filter((c) => norm(c).includes(alvo) || alvo.includes(norm(c)) || (alvo.includes('peca') && COMPRAS.includes(c)));
        const total = cats.reduce((t, c) => t + (s.porCategoria[c] || 0), 0);
        return `Gastos com ${q.categoria} ${label}: ${money(total)}${cats.length > 1 ? ` (${cats.join(' + ')})` : ''}.`;
      }
      const lista = Object.entries(s.porCategoria).filter(([, v]) => v).sort((a, b) => b[1] - a[1]);
      if (!lista.length) return `Não há gastos registrados ${label}.`;
      return `Gastos ${label}: ${money(s.pagamentosOperacionais)}\n` + lista.slice(0, 8).map(([c, v]) => `• ${c}: ${money(v)}`).join('\n');
    }
    case 'retiradas': return `Retiradas pessoais ${label}: ${money(s.retiradas)}.`;
    case 'dividas': return `Pagamentos de dívidas ${label}: ${money(s.dividas)}.`;
    case 'saldo': return `Saldo ${label}:\n• Recebido: ${money(r.total)}\n• Gasto operacional: ${money(s.pagamentosOperacionais)}\n• Saldo operacional: ${money(s.saldoOperacional)}\n• Retiradas: ${money(s.retiradas)} | Dívidas: ${money(s.dividas)} | Aportes: ${money(s.aportes)}\n• Saldo de caixa gerado: ${money(s.saldoGerado)}`;
    case 'pendentes': {
      const p = pendingDays(db, today);
      return p.length ? `Dias sem fechamento: ${p.map(brDate).join(', ')}.` : 'Nenhum dia pendente de fechamento. 👍';
    }
    case 'maiores_gastos': {
      const g = movs.filter((m) => effectiveType(m, byId).tipo === 'DESPESA_OPERACIONAL' && m.tipo !== 'ESTORNO').sort((a, b) => b.valor_cents - a.valor_cents).slice(0, 5);
      return g.length ? `Maiores gastos ${label}:\n` + g.map((m) => `• ${m.descricao}${m.contraparte ? ` (${m.contraparte})` : ''}: ${money(m.valor_cents)} em ${brDate(m.data)}`).join('\n') : `Sem gastos registrados ${label}.`;
    }
    case 'a_receber': {
      const o = db.openReceivables();
      if (!o.length) return 'Não há serviços a receber. 👍';
      return `A receber: ${money(o.reduce((t, x) => t + x.pendente_cents, 0))}\n` + o.slice(0, 10).map((x) => `• ${x.cliente || 'Cliente não informado'} — ${x.servico}: ${money(x.pendente_cents)}`).join('\n');
    }
    case 'comparar_semanas': {
      const a = load(db, weekStart(today), today).summary;
      const ps = addDays(weekStart(today), -7);
      const b = load(db, ps, addDays(ps, 6)).summary;
      const dif = (x, y) => { const d = x - y; return `${d >= 0 ? '+' : '−'}${money(Math.abs(d))}`; };
      return `Esta semana x semana passada:\n• Recebido: ${money(a.recebimentos.total)} x ${money(b.recebimentos.total)} (${dif(a.recebimentos.total, b.recebimentos.total)})\n• Gasto: ${money(a.pagamentosOperacionais)} x ${money(b.pagamentosOperacionais)} (${dif(a.pagamentosOperacionais, b.pagamentosOperacionais)})\n• Saldo: ${money(a.saldoOperacional)} x ${money(b.saldoOperacional)} (${dif(a.saldoOperacional, b.saldoOperacional)})`;
    }
    default: return daySummary(s, label);
  }
}

export function weeklyReport(db, today, { nome, link }) {
  const from = weekStart(today);
  const { summary: s } = load(db, from, today);
  const r = s.recebimentos;
  const pend = pendingDays(db, today);
  const aReceber = db.openReceivables().reduce((t, x) => t + x.pendente_cents, 0);
  const atencao = [];
  if (pend.length) atencao.push(`${pend.length} dia(s) pendente(s) de fechamento (${pend.map(brDate).join(', ')}).`);
  if (s.semCategoria) atencao.push(`${s.semCategoria} despesa(s) sem identificação.`);
  if (aReceber) atencao.push(`${money(aReceber)} em serviços a receber.`);
  return [`📊 Relatório semanal — ${nome}`, `Período: ${brDate(from).slice(0, 5)} a ${brDate(today).slice(0, 5)}`, '',
    `Entradas: ${money(r.total)}`, `Despesas operacionais: ${money(s.pagamentosOperacionais)}${s.comprasEstoque ? ` (inclui ${money(s.comprasEstoque)} de peças/estoque)` : ''}`,
    `Retiradas pessoais: ${money(s.retiradas)}`, `Dívidas pagas: ${money(s.dividas)}`, `Saldo gerado: ${money(s.saldoGerado)}`, '',
    'Recebimentos:', `• Dinheiro: ${money(r.dinheiro)}`, `• PIX: ${money(r.pix)}`, `• Cartão: ${money(r.cartao)}`,
    ...(atencao.length ? ['', 'Atenção:', ...atencao.map((a) => `• ${a}`)] : []), ...(link ? ['', `Planilha: ${link}`] : [])].join('\n');
}
