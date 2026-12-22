import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers, downloadMediaMessage, jidNormalizedUser } from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { join } from 'node:path';
import { config } from './config.js';
import { openDb } from './db.js';
import { createAssistant } from './assistant.js';
import { createAgent } from './agent.js';
import { createTranscriber } from './transcribe.js';
import { createMediaStore } from './media.js';
import { defaultSettings } from './settings.js';
import { authorize } from './auth.js';
import { createSyncer } from './syncer.js';
import * as sheets from './sheets.js';
import { createWatchdog } from './watchdog.js';

const logger = pino({ level: config.logLevel });
const log = (evt, data = {}) => logger.info({ evt, ...data });
const MARK = '​​'; // marca invisível nas mensagens do bot: evita reprocessar o que ele mesmo enviou (chat privado)
const db = openDb(join(config.dataDir, 'caixa.db'));
let settings = defaultSettings(config);
let sock = null; let ownJids = new Set();
// "pronto" = conectado. Só cria uma promessa nova se a atual já foi resolvida: várias quedas seguidas não podem
// deixar um envio esperando uma promessa antiga que ninguém mais resolve (isso travou a fila inteira antes).
let ready; let resolveReady; let isReady = false;
const resetReady = () => {
  if (ready && !isReady) return;
  isReady = false;
  ready = new Promise((r) => { resolveReady = () => { isReady = true; r(); }; });
};
resetReady();

async function send(role, text) {
  await ready;
  const jid = role === 'admin' ? [...ownJids][0] : config.groupJid;
  await sock.sendMessage(jid, { text: text + MARK });
}

// avisos ao administrador (chat "Você") sobre a saúde da conexão; falha ao avisar nunca derruba o bot
const watchdog = createWatchdog({ tz: config.tz, notify: (t) => { enqueue(() => send('admin', t)).catch(() => {}); } });

// IA recusando a chave ou sem crédito: avisa o administrador (no máximo a cada 6 h)
let lastAiAlert = 0;
const aiAlert = (erro) => {
  if (!/40[123]/.test(erro) || Date.now() - lastAiAlert < 6 * 3600_000) return;
  lastAiAlert = Date.now();
  send('admin', `⚠️ A IA do bot está recusando pedidos (${erro}). Provavelmente acabou o crédito do OpenRouter ou a chave mudou. As mensagens não estão sendo lançadas.`).catch(() => {});
};

const syncer = createSyncer({ db, syncFn: () => sheets.syncAll(db), log });
const requestSync = () => syncer.request();

const assistant = createAssistant({
  db, agent: createAgent({ config }), onAiError: (e) => aiAlert(e), transcribe: createTranscriber({ config }), media: createMediaStore(join(config.dataDir, 'tmp')),
  send, requestSync, getSettings: () => settings, config, log,
});

let chain = Promise.resolve(); // uma operação por vez (mensagens e agenda): sem concorrência no banco
// cada operação tem prazo: uma que trave (rede, IA, planilha) não pode bloquear mensagens e agenda para sempre
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('operação excedeu o prazo')), ms).unref())]);
const enqueue = (fn) => { chain = chain.then(() => withTimeout(Promise.resolve().then(fn), 10 * 60_000)).catch((e) => logger.error({ evt: 'erro', erro: e.message })); return chain; };

async function onMessage(m) {
  const msg = m.message; if (!msg || !m.key?.id) return;
  const jid = m.key.remoteJid; const fromMe = !!m.key.fromMe;
  const role = authorize({ jid, fromMe, participant: m.key.participantAlt || m.key.participant || '', groupJid: config.groupJid, ownJids, numeroProprietario: settings.numeroProprietario });
  if (!role) return;
  const ts = Number(m.messageTimestamp || 0) * 1000;
  if (ts && Date.now() - ts > 24 * 3600 * 1000) return;
  const text = msg.conversation || msg.extendedTextMessage?.text;
  const base = { msgId: `${jid}:${m.key.id}`, role, sender: m.key.participant || jid };
  if (text) {
    if (text.endsWith(MARK)) return;
    return assistant.ingest({ ...base, kind: 'text', text });
  }
  if (msg.audioMessage) {
    let buffer;
    try { buffer = await downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage }); }
    catch (e) { log('download_audio_falhou', { erro: e.message }); return send(role, 'Não consegui baixar o áudio 😕 Pode mandar de novo ou escrever?'); }
    return assistant.ingest({ ...base, kind: 'audio', buffer, mimetype: msg.audioMessage.mimetype || 'audio/ogg' });
  }
}

let falhas = 0; // reconexões seguidas sem sucesso (backoff exponencial, evita martelar o WhatsApp)
async function connect() {
  const { state: auth, saveCreds } = await useMultiFileAuthState(config.authDir);
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({ version, auth, logger: pino({ level: 'warn' }), browser: Browsers.macOS('Caixa Oficina'), markOnlineOnConnect: false, syncFullHistory: false });
  sock.ev.on('creds.update', saveCreds);
  if (!sock.authState.creds.registered && config.pairingPhone) {
    setTimeout(async () => { try { console.log('\nCÓDIGO DE PAREAMENTO:', await sock.requestPairingCode(config.pairingPhone), '\n'); } catch (e) { console.error(e.message); } }, 3000);
  }
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && !config.pairingPhone) {
      if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
      console.log('Escaneie no WhatsApp > Configurações > Aparelhos conectados > Conectar um aparelho');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') {
      ownJids = new Set([sock.user?.id, sock.user?.lid].filter(Boolean).map(jidNormalizedUser));
      falhas = 0; watchdog.onOpen(new Date());
      log('wa_conectado', { admin_chat: ownJids.size > 0 });
      if (!config.groupJid) {
        const groups = await sock.groupFetchAllParticipating();
        console.log('[wa] GROUP_JID não definido. Grupos disponíveis:');
        for (const g of Object.values(groups)) console.log(`  ${g.id}  ${g.subject}`);
      } else resolveReady();
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      resetReady(); watchdog.onClose(new Date());
      if (code === DisconnectReason.loggedOut) { console.error('[wa] sessão encerrada; apague a pasta auth e pareie de novo'); process.exit(1); }
      const espera = Math.min(300_000, 3000 * 2 ** Math.min(falhas++, 7));
      log('wa_desconectado', { code, motivo: lastDisconnect?.error?.message, proxima_tentativa_s: Math.round(espera / 1000) });
      setTimeout(connect, espera);
    }
  });
  sock.ev.on('messaging-history.set', ({ messages = [] }) => {
    for (const m of messages) {
      if (m.key?.remoteJid !== config.groupJid) continue;
      log('wa_historico', { id: m.key.id, deMim: !!m.key.fromMe, part: m.key.participantAlt || m.key.participant, ts: Number(m.messageTimestamp || 0), texto: m.message?.conversation || m.message?.extendedTextMessage?.text || null, tipoMsg: Object.keys(m.message || {})[0] || null });
    }
  });
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    // diagnóstico: registra tudo que chega (sem texto), inclusive o que é descartado, para achar mensagens "perdidas"
    watchdog.onEvent(new Date());
    for (const m of messages) log('wa_upsert', { tipo: type, jid: m.key?.remoteJid, deMim: !!m.key?.fromMe, part: m.key?.participantAlt || m.key?.participant, ts: Number(m.messageTimestamp || 0), conteudo: Object.keys(m.message || {})[0] || null });
    if (type !== 'notify' && type !== 'append') return; // 'append' = mensagens entregues em lote após reconectar; o msg_id é único, então reprocessar é seguro
    for (const m of messages) enqueue(() => onMessage(m));
  });
}

let tickCount = 0;
// fila de envio manual: quem opera o bot grava em kv 'outbox' [{role,text}] e o próximo tick envia (evita abrir um segundo socket do WhatsApp)
async function flushOutbox() {
  const box = db.kvGet('outbox');
  if (!Array.isArray(box) || !box.length) return;
  db.kvDel('outbox');
  for (const m of box) { try { await send(m.role, m.text); log('outbox_enviado', { role: m.role }); } catch (e) { log('outbox_falhou', { erro: e.message }); } }
}

// pedido de histórico sob demanda (kv 'cmd'): o celular responde por messaging-history.set; só registra em log
async function runCmd() {
  const c = db.kvGet('cmd'); if (!c || c.type !== 'history') return;
  db.kvDel('cmd');
  try { await sock.fetchMessageHistory(c.count || 50, { remoteJid: c.jid, id: c.id, fromMe: !!c.fromMe }, c.tsMs); log('historico_pedido', { jid: c.jid }); }
  catch (e) { log('historico_falhou', { erro: e.message }); }
}

async function tick() {
  watchdog.tick(new Date());
  await flushOutbox();
  await runCmd();
  if (tickCount++ % 10 === 0) { try { settings = await sheets.readSettings(settings); } catch (e) { log('config_nao_lida', { erro: e.message }); } }
  if (config.groupJid) await assistant.tick();
  await syncer.retryIfDirty();
}

await sheets.ensureLayout();
requestSync();
await connect();
await ready.catch(() => {});
await enqueue(() => assistant.recover());
setInterval(() => enqueue(tick), 60_000);
process.on('SIGTERM', () => { try { db.close(); } catch { /* ignora */ } process.exit(0); });
