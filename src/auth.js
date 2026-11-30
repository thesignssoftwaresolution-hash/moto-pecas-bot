// Autorização por número/conversa. Retorna 'owner' (grupo da oficina), 'admin' (chat privado do administrador) ou null.
const digits = (j) => String(j || '').split('@')[0].split(':')[0].replace(/\D/g, '');
const normJid = (j) => String(j || '').replace(/:\d+@/, '@');

export function authorize({ jid, fromMe, participant, groupJid, ownJids, numeroProprietario }) {
  if (groupJid && jid === groupJid && !fromMe) { // no grupo, o número do bot (do administrador) nunca é o proprietário
    if (numeroProprietario && /@s\.whatsapp\.net$/.test(participant || '') && digits(participant) !== digits(numeroProprietario)) return null;
    return 'owner';
  }
  if (fromMe && ownJids.has(normJid(jid))) return 'admin';
  return null;
}
