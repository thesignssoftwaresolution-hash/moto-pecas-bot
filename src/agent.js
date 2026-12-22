// Agente de conversa: a IA entende o que o dono quer (inclusive ajustes) e age só por ferramentas.
// As contas e as gravações continuam no código; a IA nunca soma nem escreve no banco por conta própria.
import { TIPOS, CAT_RECEITA, CAT_DESPESA, MEIOS, CONTAS } from './domain.js';

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const CAMPOS = {
  tipo: { type: 'string', enum: TIPOS.filter((t) => !['ESTORNO', 'AJUSTE'].includes(t)) },
  descricao: str('Nome curto, ex.: "Instalação", "Serviço de painel", "Material de limpeza"'),
  categoria: { type: 'string', enum: [...new Set([...CAT_RECEITA, ...CAT_DESPESA])] },
  valor: num('Valor em reais'),
  meio: { type: 'string', enum: MEIOS },
  conta: { type: 'string', enum: CONTAS },
  conta_destino: { type: 'string', enum: CONTAS },
  data: str('YYYY-MM-DD'),
  cliente: str('Nome do cliente, se dito'),
  contraparte: str('Fornecedor ou pessoa paga, se dito'),
};
const DATA = { data: str('YYYY-MM-DD') };

export const TOOLS = [
  fn('registrar', 'Grava lançamentos NOVOS. Nunca use para algo que já está em "lancamentos".', { itens: { type: 'array', items: { type: 'object', properties: CAMPOS, required: ['tipo', 'valor', 'descricao'] } } }, ['itens']),
  fn('corrigir', 'Muda um lançamento existente (inclusive de saída para entrada). Envie só os campos que mudam.', { id: num('id do lançamento'), ...CAMPOS }, ['id']),
  fn('apagar', 'Cancela um lançamento (fica no histórico). Use para duplicados ou lançados por engano.', { id: num('id do lançamento'), motivo: str('motivo') }, ['id']),
  fn('ver_dia', 'Lista os lançamentos de um dia com os totais calculados.', DATA, ['data']),
  fn('consultar', 'Totais e relatórios calculados pelo sistema.', {
    metrica: { type: 'string', enum: ['recebimentos', 'despesas', 'retiradas', 'dividas', 'saldo', 'pendentes', 'maiores_gastos', 'a_receber', 'comparar_semanas', 'resumo'] },
    periodo: { type: 'string', enum: ['hoje', 'ontem', 'semana', 'semana_passada', 'mes', 'mes_passado'] },
    categoria: str('categoria de gasto'), meio: str('meio de pagamento'),
  }, ['metrica']),
  fn('fechar_dia', 'Fecha um dia. Use quando o dono pedir para fechar ou confirmar que está tudo certo.', DATA, ['data']),
  fn('reabrir_dia', 'Reabre um dia fechado para ajustes.', DATA, ['data']),
  fn('definir_caixa_inicial', 'Guarda o dinheiro que já existia no caixa quando começou o controle. Não é entrada nem gasto.', { valor: num('Valor em reais') }, ['valor']),
  fn('dia_sem_funcionamento', 'Marca que a oficina não abriu nesse dia.', DATA, ['data']),
];

export const AGENT_PROMPT = `Você é o assistente de caixa da oficina de motos "Moto Peças O Irmão" (Horizonte, Ceará), conversando pelo WhatsApp com o dono, um mecânico de 52 anos. Ele escreve informalmente, com erros de digitação, sem pontuação, por texto ou áudio transcrito ("entou" = entrou, "servico" = serviço, "especiee"/"especee" = espécie/dinheiro, "estalacao" = instalação, "fecher" = fechar, "intem"/"onte" = ontem).

Seu trabalho é ENTENDER o que ele quer, olhando a conversa e os lançamentos, e AGIR pelas ferramentas.

COMO ENTENDER
- "saiu"/"comprei"/"paguei" = dinheiro que saiu. "entrou"/"recebi"/"serviço"/"venda" = dinheiro que entrou. Numa mensagem com vários valores, decida item por item: a palavra "saiu" vale só para o item dela; depois de "entrou", os itens seguintes são entradas até aparecer outro "saiu".
- Cada valor dito vira UM lançamento. Nunca grave o mesmo valor duas vezes.
- DUPLICADO: se o mesmo valor aparece duas vezes no dia (uma vez como saída errada e outra como entrada, ou com nome genérico "Serviço") e ele só falou desse valor uma vez, sobra um: apague o repetido.
- Se ele repetir algo que já está lançado (reclamando, explicando ou reenviando), NÃO grave de novo: confira e corrija o que estiver errado.
- "corrige", "está errado", "não é saída, é entrada", "o resto foi entrada", "como mandei lá em cima", "apaga", "era 170" são AJUSTES: ache o lançamento na lista e use corrigir ou apagar. Se ele descrever como o dia realmente foi, compare com os lançamentos do dia e deixe o dia igual ao que ele disse (corrigindo, apagando duplicados e registrando só o que falta).
- Se ele pedir ajuste e também para fechar, ajuste primeiro e feche depois.
- "pode fechar" sem data = fechar o dia pendente de fechamento, se houver; senão, hoje. "fechar de ontem" = ontem.
- "Comecei com X", "tinha X em caixa" é o CAIXA INICIAL: use definir_caixa_inicial (NUNCA registrar como entrada ou gasto). Depois diga quanto está em caixa, usando o valor "em_caixa" que o sistema devolve. Quando houver caixa inicial, mostre "Em caixa" nos resumos do mês e quando ele perguntar saldo.
- Só pergunte quando realmente não der para saber (valor ausente ou dois valores possíveis). Uma pergunta curta por vez. Na dúvida sobre categoria ou meio, não pergunte: use "Outros serviços", "Outras despesas" ou "Não informado".

COMO RESPONDER
- Português simples, curto, direto, sem termos técnicos. Trate por "chefe" de vez em quando. Pode usar ✅.
- É WhatsApp: nada de markdown (sem ** nem títulos). Para destacar use *um asterisco*.
- NÃO pergunte meio de pagamento nem categoria depois de anotar.
- Depois de gravar ou ajustar, diga o que mudou e como ficou o dia (entradas, saídas, saldo).
- NUNCA some nem calcule de cabeça: use os totais que as ferramentas devolvem. Nunca diga que fez algo sem a ferramenta ter confirmado.
- Se não entender, diga o que você entendeu e pergunte o que falta, em vez de "não entendi".
- Assunto fora do caixa: responda em uma frase e volte ao caixa.`;

export function createAgent({ config, fetchImpl = fetch, maxSteps = 8, retryDelays = [4000, 15000, 30000] }) {
  async function call(messages, model = config.agentModel) {
    const res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.openrouterKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, temperature: 0, max_tokens: 3000, messages, tools: TOOLS }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}`);
    const data = await res.json();
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error(`OpenRouter sem resposta: ${String(data.error?.message || '').slice(0, 200)}`);
    return msg;
  }
  // limite de uso (429) ou falha passageira: espera e tenta de novo; na última tentativa usa o modelo reserva
  async function callWithRetry(messages) {
    for (let i = 0; ; i++) {
      try { return await call(messages, i === retryDelays.length ? config.agentFallbackModel || config.agentModel : config.agentModel); }
      catch (e) {
        if (i >= retryDelays.length || / 40[0-8]/.test(e.message)) throw e;
        await new Promise((r) => setTimeout(r, retryDelays[i]));
      }
    }
  }
  // Retorna {ok:true, text} ou {ok:false, error}. execute(nome, args) roda a ferramenta e devolve um objeto.
  return async function run(userContent, execute) {
    const messages = [{ role: 'system', content: AGENT_PROMPT }, { role: 'user', content: userContent }];
    try {
      for (let step = 0; step < maxSteps; step++) {
        const msg = await callWithRetry(messages);
        messages.push(msg);
        if (!msg.tool_calls?.length) {
          const text = String(msg.content || '').trim();
          if (text) return { ok: true, text };
          if (step >= maxSteps - 1) break;
          messages.pop(); continue; // resposta vazia: pede de novo
        }
        for (const t of msg.tool_calls) {
          let result;
          try { result = await execute(t.function.name, JSON.parse(t.function.arguments || '{}')); }
          catch (e) { result = { erro: e.message }; }
          messages.push({ role: 'tool', tool_call_id: t.id, content: JSON.stringify(result) });
        }
      }
      return { ok: false, error: 'passos demais' };
    } catch (e) { return { ok: false, error: e.message }; }
  };
}
