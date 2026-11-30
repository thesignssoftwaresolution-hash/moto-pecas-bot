// Utilitários de data no fuso configurado.
export function localParts(date, tz) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, iso: `${p.year}-${p.month}-${p.day}` };
}
// Número serial do Google Sheets (dias desde 1899-12-30) para uma data ISO yyyy-mm-dd.
export function serialFromIso(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}
export function brl(n) {
  return 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function brDate(iso) { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; }

export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
export function dow(iso) { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
export const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export function weekStart(iso) { const w = dow(iso); return addDays(iso, -((w + 6) % 7)); } // segunda
export function monthStart(iso) { return iso.slice(0, 8) + '01'; }
export function monthEnd(iso) { const [y, m] = iso.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); }
export function hhmm(date, tz) { const p = localParts(date, tz); return `${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`; }
export function minutesOf(hhmmStr) { const [h, m] = hhmmStr.split(':').map(Number); return h * 60 + (m || 0); }
