// Configurações operacionais. Defaults aqui; a aba CONFIGURAÇÕES da planilha sobrescreve (lida a cada 10 min).
import { norm } from './domain.js';

export function defaultSettings(config = {}) {
  return {
    nomeOficina: 'Moto Peças O Irmão',
    numeroProprietario: '', numeroAdministrador: '',
    abertura: '07:30', fechamento: '19:00', lembreteMin: 30,
    diasFuncionamento: [1, 2, 3, 4, 5, 6], // seg a sáb (0 = domingo)
    relatorioDow: 0, relatorioHora: '09:00',
    contaDinheiro: 'Caixa físico', contaPix: '', contaCartao: '', // PIX/cartão só viram conta se configurado
    contasFinanceiras: 'Caixa físico, Mercado Pago, Ton, Outra conta',
    link: config.sheetId ? `https://docs.google.com/spreadsheets/d/${config.sheetId}` : '',
  };
}

const DIAS = { dom: 0, seg: 1, ter: 2, qua: 3, qui: 4, sex: 5, sab: 6, sáb: 6 };
export const SETTING_KEYS = [
  ['nomeOficina', 'Nome da oficina'], ['numeroProprietario', 'Número do proprietário'], ['numeroAdministrador', 'Número do administrador'],
  ['abertura', 'Horário de abertura (mensagem da manhã)'], ['fechamento', 'Horário de fechamento (resumo da noite)'],
  ['diasFuncionamento', 'Dias de funcionamento'], ['lembreteMin', 'Minutos entre lembretes'],
  ['relatorioDow', 'Dia do relatório semanal (dom, seg...)'], ['relatorioHora', 'Horário do relatório semanal'],
  ['contaDinheiro', 'Conta padrão do dinheiro'], ['contaPix', 'Conta padrão do PIX (vazio = não assumir)'], ['contaCartao', 'Conta padrão do cartão (vazio = não assumir)'],
  ['contasFinanceiras', 'Contas financeiras (informativo)'],
];

export function settingsToRows(s) {
  const dias = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  return SETTING_KEYS.map(([k, label]) => {
    let v = s[k];
    if (k === 'diasFuncionamento') v = s[k].map((d) => dias[d]).join(', ');
    if (k === 'relatorioDow') v = dias[s[k]];
    return [label, v ?? ''];
  });
}

// rows: [[rótulo, valor], ...] da planilha. Valores inválidos são ignorados (mantém o anterior).
export function parseSettingsRows(rows, base) {
  const out = { ...base };
  const byLabel = new Map(SETTING_KEYS.map(([k, l]) => [norm(l), k]));
  const hhmm = (v) => (/^\d{1,2}:\d{2}$/.test(String(v).trim()) ? String(v).trim().padStart(5, '0') : null);
  for (const [label, raw] of rows) {
    const k = byLabel.get(norm(label));
    if (!k) continue;
    const v = String(raw ?? '').trim();
    if (k === 'abertura' || k === 'fechamento' || k === 'relatorioHora') { const h = hhmm(v); if (h) out[k] = h; }
    else if (k === 'lembreteMin') { const n = Number(v); if (Number.isInteger(n) && n >= 5 && n <= 240) out[k] = n; }
    else if (k === 'diasFuncionamento') {
      const ds = v.split(/[,\s;]+/).map((x) => DIAS[norm(x).slice(0, 3)]).filter((x) => x !== undefined);
      if (ds.length) out[k] = [...new Set(ds)];
    } else if (k === 'relatorioDow') { const d = DIAS[norm(v).slice(0, 3)]; if (d !== undefined) out[k] = d; }
    else out[k] = v;
  }
  return out;
}
