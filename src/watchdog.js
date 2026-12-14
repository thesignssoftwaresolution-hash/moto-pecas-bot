// Vigia da conexão com o WhatsApp: avisa o administrador (chat "Você") quando o bot ficou fora do ar
// ou quando está conectado mas nada chega há muito tempo (sinal de que o WhatsApp parou de entregar).
import { hhmm, localParts } from './dates.js';

export function createWatchdog({ notify, tz, offlineMin = 15, staleMin = 180, repeatMin = 360, startHour = 7, endHour = 21 }) {
  let offlineSince = null; let lastEventAt = null; let lastStaleAlertAt = null; let connected = false;
  const mins = (a, b) => Math.round((b - a) / 60000);
  const dur = (m) => (m >= 120 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  return {
    onOpen(now) {
      connected = true; lastEventAt = now;
      if (offlineSince && mins(offlineSince, now) >= offlineMin) {
        const m = mins(offlineSince, now);
        notify(`⚠️ Fiquei desconectado do WhatsApp por ${dur(m)} (das ${hhmm(offlineSince, tz)} às ${hhmm(now, tz)}). Já voltei. Mensagens do grupo desse período podem ter chegado atrasadas ou não ter chegado: se seu pai escreveu algo e eu não respondi, me avise.`);
      }
      offlineSince = null;
    },
    onClose(now) { connected = false; if (!offlineSince) offlineSince = now; },
    onEvent(now) { lastEventAt = now; },
    tick(now) {
      if (!connected || !lastEventAt) return;
      const h = localParts(now, tz).hh;
      if (h < startHour || h >= endHour) return;
      const quiet = mins(lastEventAt, now);
      if (quiet < staleMin) return;
      if (lastStaleAlertAt && mins(lastStaleAlertAt, now) < repeatMin) return;
      lastStaleAlertAt = now;
      notify(`⚠️ Estou conectado, mas não chega nenhuma mensagem do WhatsApp há ${dur(quiet)}. Pode ser que o WhatsApp tenha parado de entregar para mim. Se seu pai escreveu algo no grupo e eu não respondi, me avise.`);
    },
  };
}
