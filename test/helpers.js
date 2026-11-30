import { openDb } from '../src/db.js';
import { createAssistant } from '../src/assistant.js';
import { defaultSettings } from '../src/settings.js';

export const cfg = { tz: 'America/Fortaleza', startDate: '2026-12-01' };
export const mov = (o) => ({ tipo: 'RECEITA', descricao: '', categoria: 'Outros serviços', contraparte: null, valor: 0, meio: 'Não informado', conta: 'Não informada', conta_destino: null, data: '2026-12-01', cliente: null, previsao: null, valor_liquido: null, ...o });
export const it = (o) => ({ intencao: 'registrar', movimentos: [], totais: null, alvo: null, novos: null, consulta: null, dia: null, esclarecimento: null, ...o });

// instante em horário de Fortaleza (UTC-3, sem horário de verão)
export const at = (iso, hhmm = '10:00') => new Date(`${iso}T${hhmm}:00-03:00`);

// interpret roteirizado: cada chamada consome a próxima resposta da fila (ou usa a função)
export function setup({ now = at('2026-12-01'), script = [], transcribe = async () => 'texto transcrito' } = {}) {
  const db = openDb(':memory:');
  const sent = []; const calls = []; let syncs = 0; let clock = now; const files = new Map();
  const queue = [...script];
  const interpret = async (text, ctx) => { calls.push({ text, ctx }); const r = queue.shift(); if (!r) throw new Error('sem resposta roteirizada'); return typeof r === 'function' ? r(text, ctx) : { ok: true, value: r }; };
  const media = { save: (id, b) => files.set(id, b), load: (id) => files.get(id) ?? null, remove: (id) => files.delete(id) };
  let settings = defaultSettings({});
  const a = createAssistant({
    db, interpret, transcribe, media, send: async (role, text) => { sent.push({ role, text }); }, requestSync: () => { syncs++; },
    getSettings: () => settings, config: cfg, nowFn: () => clock,
  });
  let n = 0;
  const say = (text, role = 'owner') => a.ingest({ msgId: `m${++n}`, role, sender: 'x', kind: 'text', text });
  const voice = (role = 'owner') => a.ingest({ msgId: `m${++n}`, role, sender: 'x', kind: 'audio', buffer: Buffer.from('ogg'), mimetype: 'audio/ogg; codecs=opus' });
  return { db, a, sent, calls, say, voice, queue, setNow: (d) => { clock = d; }, syncs: () => syncs, settings: (s) => { settings = { ...settings, ...s }; }, last: () => sent.at(-1)?.text, files };
}
