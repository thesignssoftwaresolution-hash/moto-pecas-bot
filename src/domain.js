// Regras financeiras determinísticas. Dinheiro sempre em centavos inteiros; a IA nunca calcula.
export const TIPOS = [
  'RECEITA', 'DESPESA_OPERACIONAL', 'RETIRADA_PESSOAL', 'PAGAMENTO_DIVIDA', 'TRANSFERENCIA_INTERNA',
  'CONTAS_A_RECEBER', 'RECEBIMENTO_PENDENCIA', 'APORTE_PROPRIETARIO', 'ESTORNO', 'AJUSTE',
];
export const CAT_RECEITA = ['Mão de obra', 'Venda de peças', 'Troca de óleo', 'Elétrica', 'Injeção eletrônica', 'Revisão', 'Pneus', 'Outros serviços', 'Não identificada'];
export const CAT_DESPESA = [
  'Fornecedores de peças', 'Compra de estoque', 'Aluguel', 'Energia', 'Água', 'Internet', 'Combustível', 'Ferramentas', 'Equipamentos',
  'Manutenção', 'Pagamento de funcionários', 'Taxas bancárias', 'Impostos', 'Dívidas e financiamentos', 'Retiradas pessoais', 'Outras despesas', 'Não identificada',
];
export const MEIOS = ['Dinheiro', 'PIX', 'Cartão de crédito', 'Cartão de débito', 'Transferência', 'Não informado'];
export const CONTAS = ['Caixa físico', 'Mercado Pago', 'Ton', 'Outra conta', 'Não informada'];
export const COMPRAS = ['Fornecedores de peças', 'Compra de estoque']; // saídas de caixa por estoque, não custo da mercadoria vendida

export const ENTRADA_TIPOS = ['RECEITA', 'RECEBIMENTO_PENDENCIA', 'AJUSTE', 'APORTE_PROPRIETARIO'];
export const SAIDA_TIPOS = ['DESPESA_OPERACIONAL', 'RETIRADA_PESSOAL', 'PAGAMENTO_DIVIDA'];
const COMERCIAL = ['RECEITA', 'RECEBIMENTO_PENDENCIA', 'AJUSTE'];

// toPrecision(15) remove o ruído de ponto flutuante (1.005*100 = 100.49999999999999) antes de arredondar
export const toCents = (reais) => Math.round(parseFloat((Number(reais) * 100).toPrecision(15)));
export const fromCents = (c) => c / 100;

export function meioBucket(meio) {
  if (meio === 'Dinheiro') return 'dinheiro';
  if (meio === 'PIX') return 'pix';
  if (meio === 'Cartão de crédito' || meio === 'Cartão de débito') return 'cartao';
  if (meio === 'Transferência') return 'transferencia';
  return 'nao_informado';
}

// Tipo "efetivo" de um lançamento: um ESTORNO conta como o inverso do original.
export function effectiveType(m, byId) {
  if (m.tipo !== 'ESTORNO') return { tipo: m.tipo, sign: 1, ref: m };
  const orig = m.estorna_id ? byId.get(m.estorna_id) : null;
  return orig ? { tipo: orig.tipo, sign: -1, ref: orig } : { tipo: 'ESTORNO', sign: 1, ref: m };
}

export function emptySummary() {
  return {
    recebimentos: { total: 0, dinheiro: 0, pix: 0, cartao: 0, transferencia: 0, nao_informado: 0 },
    despesasOperacionais: 0, // sem compras de estoque
    comprasEstoque: 0,
    pagamentosOperacionais: 0, // despesas + compras
    retiradas: 0, dividas: 0, aportes: 0,
    saldoOperacional: 0, saldoGerado: 0,
    porCategoria: {}, // despesas (operacionais + compras) por categoria
    semCategoria: 0, // despesas "Não identificada"
  };
}

// movs: lançamentos ATIVOS. byId permite resolver estornos de períodos fora do filtro.
export function summarize(movs, byId = new Map(movs.map((m) => [m.id, m]))) {
  const s = emptySummary();
  for (const m of movs) {
    const { tipo, sign, ref } = effectiveType(m, byId);
    const v = sign * m.valor_cents;
    if (COMERCIAL.includes(tipo)) {
      s.recebimentos.total += v;
      s.recebimentos[meioBucket(ref.meio)] += v;
    } else if (tipo === 'DESPESA_OPERACIONAL') {
      s.pagamentosOperacionais += v;
      if (COMPRAS.includes(ref.categoria)) s.comprasEstoque += v; else s.despesasOperacionais += v;
      s.porCategoria[ref.categoria] = (s.porCategoria[ref.categoria] || 0) + v;
      if (ref.categoria === 'Não identificada') s.semCategoria += 1;
    } else if (tipo === 'RETIRADA_PESSOAL') s.retiradas += v;
    else if (tipo === 'PAGAMENTO_DIVIDA') s.dividas += v;
    else if (tipo === 'APORTE_PROPRIETARIO') s.aportes += v;
    // TRANSFERENCIA_INTERNA e CONTAS_A_RECEBER: neutros (não mexem em caixa nem faturamento)
  }
  s.saldoOperacional = s.recebimentos.total - s.pagamentosOperacionais;
  s.saldoGerado = s.saldoOperacional - s.retiradas - s.dividas + s.aportes;
  return s;
}

// Validação/normalização determinística de um movimento vindo da IA. Retorna {ok, mov} ou {ok:false, pergunta}.
export const LIMITE_CONFIRMAR = 2_000_000; // R$ 20.000: valor alto => confirmar
export function validateMovement(raw, { today, minDate }) {
  const fail = (pergunta) => ({ ok: false, pergunta });
  const cents = toCents(raw.valor);
  if (!Number.isFinite(cents) || cents <= 0) return fail('Não entendi o valor. Pode repetir quanto foi?');
  if (cents > LIMITE_CONFIRMAR) return fail(`Confirmando: foram mesmo R$ ${(cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}? Me diga o valor certo.`);
  let tipo = raw.tipo;
  if (tipo === 'DESPESA_OPERACIONAL' && raw.categoria === 'Retiradas pessoais') tipo = 'RETIRADA_PESSOAL';
  if (tipo === 'DESPESA_OPERACIONAL' && raw.categoria === 'Dívidas e financiamentos') tipo = 'PAGAMENTO_DIVIDA';
  if (!TIPOS.includes(tipo)) return fail('Não entendi que tipo de movimento foi esse. Pode explicar de outro jeito?');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw.data) || raw.data > today || raw.data < minDate) return fail('Não entendi a data. Foi quando?');
  const meio = MEIOS.includes(raw.meio) ? raw.meio : 'Não informado';
  const conta = CONTAS.includes(raw.conta) ? raw.conta : 'Não informada';
  let conta_destino = CONTAS.includes(raw.conta_destino) ? raw.conta_destino : null;
  let categoria = raw.categoria;
  const ehReceita = COMERCIAL.includes(tipo);
  if (ehReceita) { if (!CAT_RECEITA.includes(categoria)) categoria = 'Não identificada'; }
  else if (tipo === 'DESPESA_OPERACIONAL') { if (!CAT_DESPESA.includes(categoria)) categoria = 'Não identificada'; }
  else if (tipo === 'RETIRADA_PESSOAL') categoria = 'Retiradas pessoais';
  else if (tipo === 'PAGAMENTO_DIVIDA') categoria = 'Dívidas e financiamentos';
  else if (tipo === 'TRANSFERENCIA_INTERNA') {
    categoria = 'Transferência interna';
    if (conta === 'Não informada' || !conta_destino || conta_destino === 'Não informada') return fail('De qual conta para qual conta foi essa transferência?');
    if (conta === conta_destino) return fail('A conta de origem e a de destino são a mesma. Pode confirmar?');
  } else if (tipo === 'CONTAS_A_RECEBER') { if (!CAT_RECEITA.includes(categoria)) categoria = 'Não identificada'; }
  else if (tipo === 'APORTE_PROPRIETARIO') categoria = 'Aporte do proprietário';
  else if (!categoria) categoria = 'Não identificada';
  const descricao = String(raw.descricao || '').trim().slice(0, 120) || (categoria === 'Não identificada' ? 'Sem descrição' : categoria);
  return {
    ok: true,
    mov: {
      data: raw.data, tipo, descricao, categoria, contraparte: raw.contraparte ? String(raw.contraparte).trim().slice(0, 80) : null,
      valor_cents: cents, meio, conta, conta_destino: tipo === 'TRANSFERENCIA_INTERNA' ? conta_destino : null,
      cliente: raw.cliente ? String(raw.cliente).trim().slice(0, 80) : null,
      previsao: raw.previsao ? String(raw.previsao).slice(0, 40) : null,
      valor_liquido_cents: Number.isFinite(raw.valor_liquido) && raw.valor_liquido > 0 ? toCents(raw.valor_liquido) : null,
    },
  };
}

export const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
export const fuzzyIncludes = (hay, needle) => {
  const h = norm(hay); const n = norm(needle);
  return n.length > 0 && (h.includes(n) || n.includes(h));
};
