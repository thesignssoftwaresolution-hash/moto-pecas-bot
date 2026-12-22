export const config = {
  tz: process.env.TZ || 'America/Fortaleza',
  sheetId: process.env.SHEET_ID || '',
  saPath: process.env.GOOGLE_SA_PATH || 'secrets/google-sa.json',
  groupJid: process.env.GROUP_JID || '',
  pairingPhone: process.env.PAIRING_PHONE || '', // ex.: 5585999999999 (opcional, alternativa ao QR)
  openrouterKey: process.env.OPENROUTER_API_KEY || '',
  agentModel: process.env.OPENROUTER_AGENT_MODEL || 'anthropic/claude-sonnet-5.5', // conversa e ajustes (ferramentas)
  agentFallbackModel: process.env.OPENROUTER_AGENT_FALLBACK || 'anthropic/claude-haiku-4.5',
  openrouterModel: process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini', // interpretação das mensagens
  transcribeModel: process.env.TRANSCRIBE_MODEL || 'google/gemini-3.5-flash-lite', // transcrição de áudio
  dataDir: process.env.DATA_DIR || 'data',
  authDir: process.env.AUTH_DIR || 'auth',
  startDate: process.env.START_DATE || '2026-12-01', // não pergunta nem lembra antes desta data
  logLevel: process.env.LOG_LEVEL || 'info',
};
