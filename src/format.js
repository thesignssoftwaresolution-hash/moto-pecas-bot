import { brl } from './dates.js';
import { ENTRADA_TIPOS } from './domain.js';

const money = (cents) => brl(cents / 100);
const MEIO_FRASE = { Dinheiro: 'em dinheiro', PIX: 'por PIX', 'Cartão de crédito': 'no cartão de crédito', 'Cartão de débito': 'no cartão de débito', Transferência: 'por transferência' };
const meioTxt = (m) => (MEIO_FRASE[m.meio] ? ` ${MEIO_FRASE[m.meio]}` : '');
export { money };

export function lineOf(m) {
  switch (m.tipo) {
    case 'RECEITA': case 'AJUSTE': return `${m.descricao}: ${money(m.valor_cents)}${m.meio !== 'Não informado' ? ` (${m.meio})` : ''}`;
    case 'RECEBIMENTO_PENDENCIA': return `Recebimento de fiado${m.cliente ? ` — ${m.cliente}` : ''}: ${money(m.valor_cents)}`;
    case 'CONTAS_A_RECEBER': return `A receber${m.cliente ? ` (${m.cliente})` : ''} — ${m.descricao}: ${money(m.valor_cents)}`;
    case 'DESPESA_OPERACIONAL': return `${m.descricao}${m.contraparte ? ` (${m.contraparte})` : ''}: ${money(m.valor_cents)}`;
    case 'RETIRADA_PESSOAL': return `Retirada pessoal: ${money(m.valor_cents)}`;
    case 'PAGAMENTO_DIVIDA': return `Dívida — ${m.descricao}: ${money(m.valor_cents)}`;
    case 'TRANSFERENCIA_INTERNA': return `Transferência ${m.conta} → ${m.conta_destino}: ${money(m.valor_cents)}`;
    case 'APORTE_PROPRIETARIO': return `Aporte do proprietário: ${money(m.valor_cents)}`;
    case 'ESTORNO': return `Estorno — ${m.descricao}: ${money(m.valor_cents)}`;
    default: return `${m.descricao}: ${money(m.valor_cents)}`;
  }
}

export function confirmation(movs, notas = []) {
  const extra = notas.length ? `\n${notas.join('\n')}` : '';
  if (movs.length === 1) {
    const m = movs[0];
    const t = {
      RECEITA: () => `✅ Anotado! ${money(m.valor_cents)} recebidos${meioTxt(m)} — ${m.descricao}.`,
      AJUSTE: () => `✅ Anotado! Ajuste de ${money(m.valor_cents)}${meioTxt(m)}.`,
      RECEBIMENTO_PENDENCIA: () => `✅ Anotado! ${money(m.valor_cents)} recebidos${meioTxt(m)}${m.cliente ? ` de ${m.cliente}` : ''} (fiado).`,
      CONTAS_A_RECEBER: () => `✅ Anotado! ${money(m.valor_cents)} a receber${m.cliente ? ` de ${m.cliente}` : ''} — ${m.descricao}. Ainda não conta como dinheiro recebido.`,
      DESPESA_OPERACIONAL: () => `✅ Anotado! Gasto de ${money(m.valor_cents)} — ${m.descricao}${m.contraparte ? ` (${m.contraparte})` : ''}.`,
      RETIRADA_PESSOAL: () => `✅ Anotado! Retirada pessoal de ${money(m.valor_cents)}.`,
      PAGAMENTO_DIVIDA: () => `✅ Anotado! Pagamento de dívida de ${money(m.valor_cents)} — ${m.descricao}.`,
      TRANSFERENCIA_INTERNA: () => `✅ Anotado! Transferência de ${money(m.valor_cents)} de ${m.conta} para ${m.conta_destino}. Não conta como entrada nem gasto.`,
      APORTE_PROPRIETARIO: () => `✅ Anotado! Você colocou ${money(m.valor_cents)} na oficina. Não conta como faturamento.`,
      ESTORNO: () => `✅ Anotado! Estorno de ${money(m.valor_cents)} — ${m.descricao}.`,
    }[m.tipo];
    return (t ? t() : `✅ Anotado! ${lineOf(m)}`) + extra;
  }
  const entradas = movs.filter((m) => ENTRADA_TIPOS.includes(m.tipo) && m.tipo !== 'APORTE_PROPRIETARIO');
  const outros = movs.filter((m) => !entradas.includes(m));
  const gastos = outros.filter((m) => ['DESPESA_OPERACIONAL', 'RETIRADA_PESSOAL', 'PAGAMENTO_DIVIDA'].includes(m.tipo));
  const neutros = outros.filter((m) => !gastos.includes(m));
  const out = ['✅ Anotei tudo!'];
  if (entradas.length) out.push('', 'Entradas:', ...entradas.map((m) => `• ${lineOf(m)}`));
  if (gastos.length) out.push('', 'Saídas:', ...gastos.map((m) => `• ${lineOf(m)}`));
  if (neutros.length) out.push('', 'Outros:', ...neutros.map((m) => `• ${lineOf(m)}`));
  const rec = entradas.reduce((s, m) => s + m.valor_cents, 0);
  const gas = gastos.reduce((s, m) => s + m.valor_cents, 0);
  out.push('');
  if (entradas.length) out.push(`Total recebido: ${money(rec)}`);
  if (gastos.length) out.push(`Total gasto: ${money(gas)}`);
  return out.join('\n') + extra;
}

export function daySummary(s, dataBr, { fechado = false } = {}) {
  const r = s.recebimentos;
  const nada = r.total === 0 && s.pagamentosOperacionais === 0 && s.retiradas === 0 && s.dividas === 0 && s.aportes === 0;
  if (nada) return `Ainda não tenho nenhum lançamento de ${dataBr}.`;
  const L = [`📅 Movimento de ${dataBr}:`];
  if (r.dinheiro) L.push(`💵 Dinheiro: ${money(r.dinheiro)}`);
  if (r.pix) L.push(`📱 PIX: ${money(r.pix)}`);
  if (r.cartao) L.push(`💳 Cartão: ${money(r.cartao)}`);
  if (r.transferencia) L.push(`🏦 Transferência: ${money(r.transferencia)}`);
  if (r.nao_informado) L.push(`❔ Sem meio informado: ${money(r.nao_informado)}`);
  L.push(`Total recebido: ${money(r.total)}`, `Total gasto: ${money(s.pagamentosOperacionais)}`, `Saldo do dia: ${money(s.saldoOperacional)}`);
  if (s.retiradas) L.push(`Retiradas pessoais: ${money(s.retiradas)}`);
  if (s.dividas) L.push(`Dívidas pagas: ${money(s.dividas)}`);
  if (s.retiradas || s.dividas || s.aportes) L.push(`Saldo após retiradas e dívidas: ${money(s.saldoGerado)}`);
  return L.join('\n');
}
