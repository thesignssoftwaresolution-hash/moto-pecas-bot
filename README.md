# Assistente financeiro — Moto Peças O Irmão

Bot de WhatsApp (Baileys) que registra entradas e saídas da oficina a partir de **texto ou áudio**, classifica sozinho, guarda tudo num banco SQLite e mantém uma planilha Google Sheets como visão para o administrador.

> Princípio: o mecânico fala, a IA organiza e o administrador acompanha.

## Como funciona

```
Texto/Áudio (WhatsApp) → [ffmpeg + transcrição] → IA interpreta (JSON validado com zod)
  → validação e regras financeiras em código (centavos inteiros) → SQLite (fonte) → Google Sheets (visão) + resposta no WhatsApp
```

- **Quem fala com quem.** O bot usa o número do administrador. O **grupo da oficina** (`GROUP_JID`) é o canal do mecânico: tudo que *não* vem do número do bot é tratado como o proprietário. A **conversa privada do administrador com ele mesmo** ("Você") é o canal de consultas e do relatório semanal. Mensagens do próprio bot são ignoradas (marca invisível). Opcional: `Número do proprietário` na aba CONFIGURAÇÕES restringe quem pode lançar no grupo.
- **Dia a dia.** 07:30 mensagem curta (não pede saldo). Durante o dia o mecânico manda o que recebeu/gastou, em texto ou áudio; o bot grava e confirma só depois de gravar. 19:00 resumo do dia e pergunta "posso fechar?". Sem resposta: 1 lembrete após 30 min; depois o dia fica **pendente** (nunca é fechado sem confirmação) e é oferecido no dia seguinte. Domingo e dias marcados como "não abriu" não recebem cobrança.
- **Fechamento por totais.** "Hoje entrou 850: 300 dinheiro, 350 pix, 200 cartão" é tratado como conferência: o bot compara com o já lançado e propõe registrar **só a diferença** como ajuste (com confirmação). Valores menores que o já registrado não apagam nada.
- **Correções naturais.** "Na verdade foram 150", "o pagamento foi no cartão", "apaga aquele gasto de gasolina", "reabre o fechamento de ontem". Nada é apagado de verdade: cancelamentos e alterações ficam na tabela `audit` (antes/depois).
- **Dúvida = pergunta.** Valor ambíguo ("50 ou 150", "uns 50", áudio incompreensível) nunca é gravado: o bot pergunta antes.
- **Administrador (chat privado).** Consultas por texto/áudio: "quanto entrou este mês?", "quanto gastamos com peças?", "quanto meu pai retirou?", "maiores gastos", "quais dias estão pendentes?", "compare esta semana com a anterior". As respostas vêm só dos dados gravados (código, não IA). Relatório semanal aos domingos 09:00.

## Regras financeiras (em `src/domain.js`)

| Tipo | Efeito |
|---|---|
| RECEITA, RECEBIMENTO_PENDENCIA, AJUSTE | entram nos **recebimentos comerciais** (regime de caixa) |
| CONTAS_A_RECEBER (fiado) | **não** é dinheiro recebido; vira linha em CONTAS A RECEBER. O recebimento liquida a pendência sem duplicar faturamento |
| DESPESA_OPERACIONAL | saída operacional. Categorias *Fornecedores de peças* e *Compra de estoque* aparecem separadas no RESUMO (saem do caixa, mas não são custo da mercadoria vendida) |
| RETIRADA_PESSOAL, PAGAMENTO_DIVIDA | fora das despesas operacionais, linhas próprias |
| APORTE_PROPRIETARIO | não é faturamento; entra só no saldo gerado |
| TRANSFERENCIA_INTERNA | neutra (aba TRANSFERÊNCIAS) |
| ESTORNO | inverso do lançamento original (associado por `estorna_id`) |

`Saldo operacional de caixa = recebimentos comerciais − pagamentos operacionais`
`Saldo de caixa gerado = saldo operacional − retiradas − dívidas + aportes`
Nenhum dos dois é lucro contábil. PIX/cartão **não** são atribuídos a Mercado Pago/Ton a menos que a aba CONFIGURAÇÕES defina "Conta padrão do PIX/cartão".

## Planilha

Abas: **RESUMO** (mês de referência editável em `B2`, totais, médias, 3 gráficos), **CONTROLE DIÁRIO**, **ENTRADAS**, **SAÍDAS**, **CONTAS A RECEBER**, **TRANSFERÊNCIAS**, **CONFIGURAÇÕES**. As abas do modelo antigo ficaram como `Resumo (antigo)` e `Saídas (antigo)`. As abas de dados são regravadas a partir do banco a cada mudança (não edite à mão); RESUMO e CONTROLE DIÁRIO usam fórmulas. Se o Google estiver fora, o banco guarda tudo e a sincronização é refeita sozinha (a cada minuto).

## Variáveis de ambiente (`.env`, não versionado)

| Variável | Para quê |
|---|---|
| `OPENROUTER_API_KEY` | IA de interpretação e transcrição (obrigatória) |
| `OPENROUTER_MODEL` | interpretação (padrão `openai/gpt-4o-mini`) |
| `TRANSCRIBE_MODEL` | transcrição de áudio (padrão `google/gemini-3.5-flash-lite`) |
| `GROUP_JID` | id do grupo da oficina |
| `START_DATE` | não pergunta antes desta data (padrão `2026-12-01`) |
| `SHEET_ID`, `GOOGLE_SA_PATH` | id da planilha e conta de serviço (`secrets/google-sa.json`); veja `.env.example` |
| `DATA_DIR`, `AUTH_DIR`, `TZ`, `LOG_LEVEL` | pastas, fuso (`America/Fortaleza`), logs |
| `PAIRING_PHONE` | só para parear com código em vez de QR |

Horários, dias de funcionamento, lembretes e contas ficam na aba **CONFIGURAÇÕES** (lida a cada 10 min).

## Executar

```bash
npm install && npm test        # testes (mocks; sem rede)
docker compose up -d --build   # na VPS (~/caixa-moto-bot)
docker compose logs -f caixa-bot
```

Pareamento: apague `auth/`, rode `docker compose run --rm --no-deps caixa-bot` e escaneie o QR (Aparelhos conectados). Scripts manuais (gastam centavos): `scripts/live-ai.js` (frases na IA), `scripts/live-audio.js` (áudio → transcrição → IA), `scripts/compare-models.js`, `scripts/sheet-demo.js` (valida fórmulas na planilha real e limpa).

## Estrutura

`src/assistant.js` (conversa, correções, fechamento, agenda) · `src/domain.js` (regras e cálculos) · `src/db.js` (SQLite: movements, receivables, days, messages, audit, kv) · `src/interpret.js` (prompt + schema) · `src/transcribe.js` · `src/queries.js` (consultas e relatório) · `src/sheets.js` + `src/syncer.js` (planilha) · `src/auth.js` · `src/index.js` (WhatsApp).
Modelo de dados com `oficina_id` e tabelas separadas, pronto para crescer (múltiplas oficinas, OS, clientes, estoque) sem reescrever.

## Limitações conhecidas

- Baileys não é a API oficial: há risco (baixo, com este volume) de o WhatsApp restringir o número.
- No grupo, "proprietário" = qualquer participante que não seja o número do bot; a restrição por número só vale quando o WhatsApp informa o número do participante.
- Valor bruto x líquido do cartão: o campo existe no banco, mas não é pedido ao mecânico nem entra nos cálculos.
- Recebimento maior que o fiado pendente é aceito com aviso (a pendência zera).
- Fiado: o bot casa o pagamento pelo nome do cliente/serviço; se houver dúvida, pergunta.
- Sem reconhecimento de voz do falante: a autorização é pelo número/grupo.
