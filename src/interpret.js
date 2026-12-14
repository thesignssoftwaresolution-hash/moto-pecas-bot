import { z } from 'zod';
import { TIPOS, CAT_RECEITA, CAT_DESPESA, MEIOS, CONTAS } from './domain.js';

const opt = (s) => s.nullish().transform((v) => v ?? null);
const Mov = z.object({
  tipo: z.enum(TIPOS),
  descricao: z.string().default(''),
  categoria: opt(z.string()),
  contraparte: opt(z.string()),
  valor: z.number(),
  meio: opt(z.string()),
  conta: opt(z.string()),
  conta_destino: opt(z.string()),
  data: z.string(),
  cliente: opt(z.string()),
  previsao: opt(z.string()),
  valor_liquido: opt(z.number()),
});
export const INTENCOES = ['registrar', 'corrigir', 'cancelar', 'consultar', 'totais_fechamento', 'confirmar', 'negar', 'sem_funcionamento', 'reabrir_fechamento', 'conversa'];
const Alvo = z.object({ ordem: opt(z.string()), descricao: opt(z.string()), valor: opt(z.number()), tipo: opt(z.string()), data: opt(z.string()) });
export const InterpretationSchema = z.object({
  intencao: z.enum(INTENCOES),
  movimentos: z.array(Mov).default([]),
  totais: opt(z.object({ dinheiro: opt(z.number()), pix: opt(z.number()), cartao: opt(z.number()), total: opt(z.number()) })),
  alvo: opt(Alvo),
  novos: opt(z.object({ valor: opt(z.number()), meio: opt(z.string()), data: opt(z.string()), tipo: opt(z.string()), categoria: opt(z.string()), descricao: opt(z.string()), conta: opt(z.string()) })),
  consulta: opt(z.object({
    metrica: z.enum(['recebimentos', 'despesas', 'gastos_categoria', 'retiradas', 'dividas', 'saldo', 'pendentes', 'maiores_gastos', 'a_receber', 'comparar_semanas', 'resumo']),
    periodo: z.enum(['hoje', 'ontem', 'semana', 'semana_passada', 'mes', 'mes_passado']).catch('mes'),
    categoria: opt(z.string()), meio: opt(z.string()),
  })),
  dia: opt(z.string()),
  esclarecimento: opt(z.string()),
});

const SHAPE = `{
 "intencao": "registrar|corrigir|cancelar|consultar|totais_fechamento|confirmar|negar|sem_funcionamento|reabrir_fechamento|conversa",
 "movimentos": [{"tipo": "...", "descricao": "...", "categoria": "...", "contraparte": null, "valor": 0, "meio": "...", "conta": "...", "conta_destino": null, "data": "YYYY-MM-DD", "cliente": null, "previsao": null, "valor_liquido": null}],
 "totais": {"dinheiro": null, "pix": null, "cartao": null, "total": null} ou null,
 "alvo": {"ordem": "ultimo" ou null, "descricao": null, "valor": null, "tipo": null, "data": null} ou null,
 "novos": {"valor": null, "meio": null, "data": null, "tipo": null, "categoria": null, "descricao": null, "conta": null} ou null,
 "consulta": {"metrica": "...", "periodo": "...", "categoria": null, "meio": null} ou null,
 "dia": "YYYY-MM-DD" ou null,
 "esclarecimento": null
}`;

export function buildSystemPrompt() {
  return `Você é o interpretador de mensagens de um assistente financeiro de uma oficina de motos no Nordeste do Brasil (Moto Peças O Irmão). O mecânico, de 52 anos, fala informalmente, às vezes por áudio transcrito (pode ter erros de transcrição, gírias e regionalismos). Você SÓ interpreta; não calcula totais nem responde ao usuário. Responda SOMENTE um JSON neste formato (campos que não se aplicam: null ou lista vazia):
${SHAPE}

TIPOS: RECEITA (dinheiro recebido por serviço/venda), DESPESA_OPERACIONAL (gasto da oficina), RETIRADA_PESSOAL (dono tirou para si/casa), PAGAMENTO_DIVIDA (parcela, empréstimo, financiamento), TRANSFERENCIA_INTERNA (entre contas próprias, ex.: Ton -> Mercado Pago), CONTAS_A_RECEBER (serviço feito, cliente ainda NÃO pagou/fiado), RECEBIMENTO_PENDENCIA (cliente pagou um fiado antigo), APORTE_PROPRIETARIO (dono colocou dinheiro seu na oficina), ESTORNO e AJUSTE (não use; o sistema cria).
CATEGORIAS de receita: ${CAT_RECEITA.join('; ')}.
CATEGORIAS de despesa: ${CAT_DESPESA.join('; ')}. Peça comprada de fornecedor para revenda/uso = "Fornecedores de peças"; reposição de estoque = "Compra de estoque".
MEIOS: ${MEIOS.join('; ')}. Se a pessoa não disse, use "Não informado". NÃO invente.
CONTAS: ${CONTAS.join('; ')}. Só preencha "conta" se a pessoa citou (Ton, Mercado Pago, caixa). Senão "Não informada". NÃO suponha que PIX é Mercado Pago nem que cartão é Ton.

REGRAS:
- "valor" em reais, número (1850.5). Entenda extenso ("cento e cinquenta" = 150, "mil e duzentos" = 1200) e "50 conto", "cinquentão".
- Uma mensagem pode ter VÁRIAS movimentações: gere um item para cada.
- data: sempre YYYY-MM-DD. "hoje" = data de hoje informada; "ontem", "anteontem", dia da semana: calcule a partir de hoje. Se nada foi dito, use hoje. Se o contexto indica que ele fala de um dia pendente de fechamento, use esse dia.
- Exemplos: "Recebi 150 de uma elétrica no pix" -> RECEITA, Elétrica, PIX. "Vendi uma bateria de 200 no cartão" -> RECEITA, Venda de peças, descricao "Bateria", meio "Cartão de crédito" só se disse crédito; "cartão" sem dizer -> "Cartão de crédito" não: use "Não informado" se não souber se é crédito ou débito? Use "Cartão de crédito" apenas se disse crédito, "Cartão de débito" se disse débito; se disse só "cartão", use "Cartão de crédito". "Paguei 300 de peças no Roberto" -> DESPESA_OPERACIONAL, Fornecedores de peças, contraparte "Roberto". "Botei 50 de gasolina" -> DESPESA_OPERACIONAL, Combustível (isso NÃO é aporte). "Tirei 100 pra mim" -> RETIRADA_PESSOAL. "Paguei 1500 do aluguel" -> DESPESA_OPERACIONAL, Aluguel. "Passei 200 da Ton pro Mercado Pago" -> TRANSFERENCIA_INTERNA, conta "Ton", conta_destino "Mercado Pago". "Fiz um serviço de 150 mas o cliente paga amanhã" -> CONTAS_A_RECEBER 150 (previsao "amanhã"). "Serviço de 150, recebi 100 e o resto depois" -> RECEITA 100 + CONTAS_A_RECEBER 50. "O Zé pagou o fiado de 80" -> RECEBIMENTO_PENDENCIA, cliente "Zé".
- SERVIÇO SEM DETALHE: "serviço entrou 150", "servico 150", "serviço 80" (com ou sem acento; "servico" = serviço) é RECEITA, descricao "Serviço", categoria "Outros serviços" (use outra categoria só se ele disser qual: elétrica, óleo, injeção...). NUNCA deixe categoria "Não identificada" nem descrição vazia nesse caso.
- PAGAMENTO PARCIAL (muito importante, evita contar em dobro): quando o serviço tem um valor total e o cliente pagou só uma parte AGORA, gere EXATAMENTE DOIS itens: (1) RECEITA com o valor JÁ PAGO e o meio em que pagou; (2) CONTAS_A_RECEBER com o valor que FALTA. NUNCA registre o valor total como RECEITA. Exemplo: "fiz uma injeção de 320, o cliente pagou 100 no pix e o resto fica pra semana que vem" -> RECEITA 100 (Injeção eletrônica, PIX) + CONTAS_A_RECEBER 220 (Injeção eletrônica, previsao "semana que vem"). Se pagou tudo, só RECEITA. Se não pagou nada, só CONTAS_A_RECEBER com o total.
- RECEBIMENTO_PENDENCIA é só quando um cliente paga agora algo que ele já devia de um serviço ANTIGO (ex.: "o Zé pagou o que devia"). Nunca use no mesmo dia em que o serviço foi feito.
- Se um valor ou a ação estiver ambíguo ou incompreensível (ex.: "50 ou 150", áudio confuso, valor ausente), NÃO registre: coloque movimentos [] e uma pergunta curta e amigável em "esclarecimento".
- CORRIGIR: "na verdade foram 150, não 100", "o pagamento foi no cartão", "aquela compra foi ontem", "aquele dinheiro que tirei era pra mim" -> intencao "corrigir", "alvo" identifica o lançamento (ordem "ultimo" se ele fala do último/“aquele” sem detalhe; ou descricao/valor/tipo) e "novos" traz só o que mudou (valor em reais).
- CANCELAR: "apaga aquele gasto de gasolina" -> intencao "cancelar" com "alvo".
- FECHAMENTO: se o contexto é de fechamento do dia: "pode fechar", "tudo certo", "só isso", "ok" -> "confirmar"; "faltou ..." com movimentos -> "registrar"; "hoje entrou 850, 300 em dinheiro, 350 no pix e 200 no cartão" (totais do dia) -> "totais_fechamento" com "totais" (total pode vir sozinho). "Hoje não abri"/"oficina fechada" -> "sem_funcionamento" (dia no campo "dia" se citado). "Reabre o fechamento de ontem" -> "reabrir_fechamento" com "dia".
- "sim/isso/certo/pode" em resposta a uma pergunta -> "confirmar"; "não/errado" -> "negar".
- CONSULTA (perguntas sobre números): intencao "consultar" com metrica (recebimentos, despesas, gastos_categoria, retiradas, dividas, saldo, pendentes, maiores_gastos, a_receber, comparar_semanas, resumo), periodo (hoje, ontem, semana, semana_passada, mes, mes_passado), categoria/meio se citados.
- Pedidos curtos ou vagos sobre números também são CONSULTA: "ganhos", "custos", "gastos", "quanto entrou", "como estão os custos e ganhos" -> "consultar" ("ganhos"/"entrou" = recebimentos; "custos"/"gastos"/"saiu" = despesas; os dois juntos ou "como estamos" = resumo), periodo "mes" quando não for dito.
- Cumprimentos ou assuntos fora de finanças -> "conversa".
- "ultimos_lancamentos" e "fiados_em_aberto" (quando vierem) são SÓ referência para identificar o alvo de uma correção/cancelamento/pagamento de fiado. NUNCA crie movimentos a partir deles: "movimentos" só contém o que a mensagem atual diz.
- Se a categoria não foi dita nem é óbvia, use "Não identificada" (não chute "Elétrica" ou outra).
- VALOR INCERTO: "50 ou 150", "uns 50", "mais ou menos", "acho que foi", "sei lá", "não lembro" -> NÃO escolha: movimentos [] e esclarecimento pedindo o valor exato (ex.: "Foram R$ 50 ou R$ 150? Pode me confirmar?").
- Nunca invente valores, meios, descrições ou contas.`;
}

const CUE_CORRECAO = /\b(na verdade|n[aã]o (foi|era|é)|aquel[ea]s?|apag\w*|cancel\w*|corrig\w*|errei|errado|troc\w*|era pra|foi (no|na|em|ontem|pra)|esquec\w*|o último|a última|devolv\w*|estorn\w*)\b/i;
const CUE_FIADO = /\b(pagou|pagaram|deve\w*|fiad\w*|resto|pendente|pendência|caderneta)\b/i;
export function buildUserPayload(text, ctx) {
  const p = {
    hoje: ctx.today, dia_da_semana: ctx.weekday, estado: ctx.state || 'livre', dia_pendente: ctx.pendingDay || null,
    pergunta_anterior_do_assistente: ctx.lastQuestion || null, mensagem: text,
  };
  // histórico só como REFERÊNCIA de correção/cancelamento/fiado; fora disso a IA tende a copiá-lo como se fosse novo
  if (CUE_CORRECAO.test(text) || ctx.lastQuestion) p.ultimos_lancamentos = (ctx.recent || []).map((m) => ({ id: m.id, data: m.data, tipo: m.tipo, descricao: m.descricao, valor: m.valor_cents / 100, meio: m.meio }));
  if (CUE_FIADO.test(text) || ctx.lastQuestion) p.fiados_em_aberto = (ctx.openReceivables || []).map((r) => ({ id: r.id, cliente: r.cliente, servico: r.servico, pendente: r.pendente_cents / 100 }));
  return JSON.stringify(p);
}

export function createInterpreter({ config, fetchImpl = fetch }) {
  async function call(messages) {
    const res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.openrouterKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: config.openrouterModel, temperature: 0, response_format: { type: 'json_object' }, messages }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}`);
    const data = await res.json();
    return data.choices[0].message.content;
  }
  // Retorna {ok:true, value} ou {ok:false, error}. Uma nova tentativa se o JSON vier inválido.
  return async function interpret(text, ctx) {
    const messages = [{ role: 'system', content: buildSystemPrompt() }, { role: 'user', content: buildUserPayload(text, ctx) }];
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await call(messages);
        const parsed = InterpretationSchema.safeParse(JSON.parse(raw));
        if (parsed.success) return { ok: true, value: parsed.data };
        lastErr = parsed.error.message.slice(0, 300);
        messages.push({ role: 'assistant', content: raw }, { role: 'user', content: `JSON inválido: ${lastErr}. Corrija e responda só o JSON.` });
      } catch (e) { lastErr = e.message; }
    }
    return { ok: false, error: lastErr };
  };
}
