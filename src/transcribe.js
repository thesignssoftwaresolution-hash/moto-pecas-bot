import { spawn } from 'node:child_process';

// Áudio do WhatsApp (OGG/Opus) -> MP3 (ffmpeg) só quando necessário -> transcrição por modelo de áudio do OpenRouter.
export function convertToMp3(buf) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-b:a', '48k', '-f', 'mp3', 'pipe:1']);
    const out = []; let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 && out.length ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg falhou (${code}): ${err.slice(0, 200)}`))));
    p.stdin.on('error', () => {});
    p.stdin.end(buf);
  });
}

const PROMPT = 'Transcreva fielmente este áudio em português do Brasil (sotaque nordestino possível). Contexto: um mecânico de motos falando de dinheiro recebido e gasto. Escreva os números exatamente como falados, sem arredondar. Responda APENAS com a transcrição, sem comentários. Se não houver fala compreensível, responda exatamente: [inaudível]';

export function createTranscriber({ config, fetchImpl = fetch, convert = convertToMp3 }) {
  return async function transcribe(buf, mimetype = '') {
    const direct = /mpeg|mp3/.test(mimetype);
    const mp3 = direct ? buf : await convert(buf);
    const res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.openrouterKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.transcribeModel, temperature: 0,
        messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'input_audio', input_audio: { data: mp3.toString('base64'), format: 'mp3' } }] }],
      }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`transcrição HTTP ${res.status}`);
    const data = await res.json();
    const text = String(data.choices?.[0]?.message?.content || '').trim();
    if (!text || /^\[inaud[ií]vel\]$/i.test(text)) throw new Error('áudio inaudível');
    return text;
  };
}
