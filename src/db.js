import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Fonte principal dos dados. A planilha é só visualização (sincronizada daqui).
// Nada é apagado: cancelamentos e correções ficam na tabela audit.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS oficinas (id INTEGER PRIMARY KEY, nome TEXT NOT NULL);
INSERT OR IGNORE INTO oficinas (id, nome) VALUES (1, 'Moto Peças O Irmão');

CREATE TABLE IF NOT EXISTS messages (
  msg_id TEXT PRIMARY KEY, oficina_id INTEGER NOT NULL DEFAULT 1, chat TEXT NOT NULL, sender TEXT, kind TEXT NOT NULL,
  text TEXT, transcript TEXT, status TEXT NOT NULL, error TEXT, received_at TEXT NOT NULL, processed_at TEXT, media_json TEXT
);
CREATE TABLE IF NOT EXISTS movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, oficina_id INTEGER NOT NULL DEFAULT 1,
  data TEXT NOT NULL, hora TEXT NOT NULL, tipo TEXT NOT NULL, descricao TEXT NOT NULL, categoria TEXT NOT NULL,
  contraparte TEXT, valor_cents INTEGER NOT NULL CHECK (valor_cents > 0), valor_liquido_cents INTEGER,
  meio TEXT NOT NULL, conta TEXT NOT NULL, conta_destino TEXT, origem TEXT NOT NULL,
  conciliacao TEXT NOT NULL DEFAULT 'Não conferido', status TEXT NOT NULL DEFAULT 'ativo',
  message_id TEXT, idx INTEGER, estorna_id INTEGER, receivable_id INTEGER, cliente TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (message_id, idx)
);
CREATE INDEX IF NOT EXISTS ix_mov_data ON movements (data, status);
CREATE TABLE IF NOT EXISTS receivables (
  id INTEGER PRIMARY KEY AUTOINCREMENT, oficina_id INTEGER NOT NULL DEFAULT 1, cliente TEXT, servico TEXT NOT NULL, data TEXT NOT NULL,
  original_cents INTEGER NOT NULL, previsao TEXT, status TEXT NOT NULL DEFAULT 'aberto', movement_id INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS days (
  data TEXT NOT NULL, oficina_id INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL, confirmed_at TEXT, updated_at TEXT NOT NULL,
  PRIMARY KEY (oficina_id, data)
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, actor TEXT, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT, before_json TEXT, after_json TEXT, message_id TEXT
);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  const iso = () => new Date().toISOString();
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const get = (sql, ...p) => db.prepare(sql).get(...p);
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const audit = (actor, action, entity, entityId, before, after, messageId = null) =>
    run('INSERT INTO audit (ts, actor, action, entity, entity_id, before_json, after_json, message_id) VALUES (?,?,?,?,?,?,?,?)',
      iso(), actor, action, entity, String(entityId ?? ''), before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, messageId);

  const api = {
    raw: db, tx, audit, all, get, run,
    // ---- mensagens (idempotência por id do WhatsApp) ----
    registerMessage(m) {
      const r = run('INSERT OR IGNORE INTO messages (msg_id, chat, sender, kind, text, status, received_at, media_json) VALUES (?,?,?,?,?,?,?,?)',
        m.msgId, m.chat, m.sender ?? null, m.kind, m.text ?? null, 'recebida', iso(), m.media ? JSON.stringify(m.media) : null);
      return r.changes === 1; // false = duplicada
    },
    getMessage: (id) => get('SELECT * FROM messages WHERE msg_id = ?', id),
    updateMessage(id, f) {
      const keys = Object.keys(f);
      run(`UPDATE messages SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE msg_id = ?`, ...keys.map((k) => f[k]), id);
    },
    pendingMessages: () => all("SELECT * FROM messages WHERE status = 'recebida' ORDER BY received_at"),
    // ---- lançamentos ----
    insertMovement(m, actor = 'sistema') {
      if (!Number.isInteger(m.valor_cents) || m.valor_cents <= 0) throw new Error('valor_cents inválido');
      const now = iso();
      const r = run(`INSERT OR IGNORE INTO movements (data, hora, tipo, descricao, categoria, contraparte, valor_cents, valor_liquido_cents, meio, conta, conta_destino, origem, conciliacao, message_id, idx, estorna_id, receivable_id, cliente, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      m.data, m.hora, m.tipo, m.descricao, m.categoria, m.contraparte ?? null, m.valor_cents, m.valor_liquido_cents ?? null, m.meio, m.conta, m.conta_destino ?? null,
      m.origem, m.conciliacao ?? 'Não conferido', m.message_id ?? null, m.idx ?? null, m.estorna_id ?? null, m.receivable_id ?? null, m.cliente ?? null, now, now);
      if (r.changes === 0) return null; // mesma mensagem+índice: já gravado
      const id = Number(r.lastInsertRowid);
      audit(actor, 'criar', 'movement', id, null, { ...m }, m.message_id);
      return id;
    },
    getMovement: (id) => get('SELECT * FROM movements WHERE id = ?', id),
    movements({ from, to, includeCancelled = false } = {}) {
      const w = []; const p = [];
      if (from) { w.push('data >= ?'); p.push(from); }
      if (to) { w.push('data <= ?'); p.push(to); }
      if (!includeCancelled) w.push("status = 'ativo'");
      return all(`SELECT * FROM movements ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY data, hora, id`, ...p);
    },
    recentMovements: (n = 15) => all("SELECT * FROM movements WHERE status = 'ativo' ORDER BY id DESC LIMIT ?", n),
    updateMovement(id, fields, actor, messageId = null) {
      const before = this.getMovement(id);
      const keys = Object.keys(fields);
      run(`UPDATE movements SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((k) => fields[k]), iso(), id);
      audit(actor, 'corrigir', 'movement', id, before, this.getMovement(id), messageId);
    },
    cancelMovement(id, actor, motivo = null, messageId = null) {
      const before = this.getMovement(id);
      run("UPDATE movements SET status = 'cancelado', updated_at = ? WHERE id = ?", iso(), id);
      audit(actor, 'cancelar', 'movement', id, before, { motivo }, messageId);
    },
    // ---- contas a receber ----
    insertReceivable: (r) => Number(run('INSERT INTO receivables (cliente, servico, data, original_cents, previsao, movement_id, created_at) VALUES (?,?,?,?,?,?,?)',
      r.cliente ?? null, r.servico, r.data, r.original_cents, r.previsao ?? null, r.movement_id ?? null, iso()).lastInsertRowid),
    receivables() {
      return all(`SELECT r.*, COALESCE((SELECT SUM(m.valor_cents) FROM movements m WHERE m.receivable_id = r.id AND m.tipo = 'RECEBIMENTO_PENDENCIA' AND m.status = 'ativo'), 0) AS recebido_cents
        FROM receivables r WHERE r.status != 'cancelado' ORDER BY r.data, r.id`).map((r) => ({ ...r, pendente_cents: Math.max(0, r.original_cents - r.recebido_cents) }));
    },
    openReceivables() { return this.receivables().filter((r) => r.pendente_cents > 0); },
    setReceivableStatus: (id, status) => run('UPDATE receivables SET status = ? WHERE id = ?', status, id),
    // ---- dias ----
    getDay: (d) => get('SELECT * FROM days WHERE oficina_id = 1 AND data = ?', d),
    setDay(d, status, confirmedAt = null) {
      run(`INSERT INTO days (data, status, confirmed_at, updated_at) VALUES (?,?,?,?)
        ON CONFLICT (oficina_id, data) DO UPDATE SET status = excluded.status, confirmed_at = excluded.confirmed_at, updated_at = excluded.updated_at`, d, status, confirmedAt, iso());
    },
    days: () => all('SELECT * FROM days ORDER BY data'),
    // ---- kv (estado de conversa, flags) ----
    kvGet(k, def = null) { const r = get('SELECT v FROM kv WHERE k = ?', k); return r ? JSON.parse(r.v) : def; },
    kvSet(k, v) { run('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v)); },
    kvDel(k) { run('DELETE FROM kv WHERE k = ?', k); },
    close: () => db.close(),
  };
  return api;
}
