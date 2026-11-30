// Sincronização banco -> planilha com "sujo" persistido: se o Sheets cair, nada se perde e tentamos de novo no próximo minuto.
export function createSyncer({ db, syncFn, log = () => {}, delayMs = 2000 }) {
  let running = false; let timer = null;
  async function run() {
    if (running) return false;
    running = true;
    try { const r = await syncFn(); db.kvSet('sheets_dirty', false); log('sheets_sync_ok', r); return true; }
    catch (e) { db.kvSet('sheets_dirty', true); log('sheets_sync_falhou', { erro: e.message }); return false; }
    finally { running = false; }
  }
  return {
    run,
    request() { db.kvSet('sheets_dirty', true); clearTimeout(timer); timer = setTimeout(run, delayMs); timer.unref?.(); },
    retryIfDirty: async () => (db.kvGet('sheets_dirty', false) ? run() : null),
  };
}
