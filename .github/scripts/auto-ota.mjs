import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const {
  GEMINI_API_KEY,
  VOITH_ADMIN_USER,
  VOITH_ADMIN_PASS,
  SUPABASE_URL,
  SUPABASE_KEY,
  LIVE_APP_URL = 'https://carvpab.github.io/metrologia-voith/'
} = process.env;

const STATE_FILE = path.join('.github', 'ota-state.json');
const INDEX_FILE = 'index.html';

function fail(msg) {
  console.error('[AUTO-OTA ERRO]', msg);
  process.exit(1);
}

function getTodayBRT() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function bumpPatch(ver) {
  const clean = String(ver || '16.25.0').replace(/^v/i, '').trim();
  const nums = clean.split('.').map((n) => parseInt(n, 10) || 0);
  while (nums.length < 3) nums.push(0);
  nums[2] += 1;
  return `${nums[0]}.${nums[1]}.${nums[2]}`;
}

function readCurrentVersion(html) {
  const m = html.match(/APP_VERSION\s*:\s*["']([^"']+)["']/);
  return m ? m[1].trim() : '16.25.0';
}

function readState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch (_) {}
  return null;
}

function getCommitDiff() {
  try {
    const diff = execSync(
      'git diff HEAD~1 HEAD -- . ":(exclude).github" ":(exclude)README.md"',
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }
    );
    return diff.trim();
  } catch (err) {
    console.log('[AUTO-OTA] Não foi possível obter git diff:', err.message);
    return '';
  }
}

async function callGemini(prompt) {
  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  let lastErr = '';
  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 600 }
      })
    });
    const text = await res.text();
    if (!res.ok) {
      lastErr = `Modelo ${model} retornou HTTP ${res.status}: ${text.slice(0, 200)}`;
      continue;
    }
    const json = JSON.parse(text);
    const out = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n').trim();
    if (out) return out;
    lastErr = `Modelo ${model} retornou resposta vazia.`;
  }
  fail(lastErr || 'Falha ao consultar a API do Gemini.');
}

function normalizeBullets(raw) {
  const cleaned = String(raw || '')
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[a-z]*\n?/gi, '').replace(/```/g, ''))
    .replace(/\*\*/g, '')
    .trim();

  if (/SEM_MUDANCA_USUARIO/i.test(cleaned)) return '';

  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.replace(/^[•*–—]\s*/, '- '))
    .filter((l) => l.startsWith('- '));

  return lines.slice(0, 7).join('\n');
}

async function callVoithRpc(body) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/voith_rpc`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      payload: Object.assign({}, body, {
        clientPlatform: 'GITHUB_ACTIONS',
        requestId: `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
      })
    })
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (_) {
    return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
  }
}

async function main() {
  if (!GEMINI_API_KEY) fail('Secret GEMINI_API_KEY não configurado no GitHub.');
  if (!VOITH_ADMIN_USER || !VOITH_ADMIN_PASS) fail('Secrets VOITH_ADMIN_USER ou VOITH_ADMIN_PASS não configurados.');
  if (!SUPABASE_URL || !SUPABASE_KEY) fail('SUPABASE_URL ou SUPABASE_KEY ausentes.');

  const diff = getCommitDiff();
  if (!diff) {
    console.log('[AUTO-OTA] Nenhuma alteração de código relevante neste commit. Encerrando.');
    return;
  }

  const html = fs.readFileSync(INDEX_FILE, 'utf8');
  const currentVersion = readCurrentVersion(html);
  const today = getTodayBRT();
  const state = readState();
  const sameDay = Boolean(state && state.date === today && state.version);

  let targetVersion = sameDay ? state.version : bumpPatch(currentVersion);
  const existingToday = sameDay ? String(state.changelog || '').trim() : '';
  const commitMsg = execSync('git log -1 --pretty=%s', { encoding: 'utf8' }).trim();

  const prompt = [
    'Você escreve notas de atualização ("O que mudou") para o sistema web/app "Voith Metrologia" (gestão de calibração e instrumentos industriais da Voith Turbo).',
    'Analise o diff de código abaixo e escreva um resumo claro em português do Brasil para os usuários finais (engenheiros, técnicos de qualidade e operadores).',
    '',
    'REGRAS OBRIGATÓRIAS:',
    '1. Responda APENAS com tópicos começando com "- " (um por linha). Sem título, sem saudação, sem negrito (**), sem crases.',
    '2. Fale exclusivamente do benefício prático e visível para quem usa o sistema (ex.: "Adicionados filtros por usuário, módulo, ação, mês e data na Trilha de Auditoria").',
    '3. NUNCA cite linhas de código, HTML, CSS, JavaScript, funções, variáveis, tags, commits, arquivos ou termos de programação.',
    '4. Mantenha entre 1 e 6 tópicos objetivos e fáceis de ler.',
    existingToday
      ? '5. MODO DIÁRIO ACUMULADO: Já existem melhorias registradas hoje (listadas abaixo). Mantenha as melhorias anteriores de hoje e integre as novas alterações do diff. Se a nova alteração for um ajuste no mesmo recurso já listado hoje, combine em um único tópico mais completo sem repetir assunto.'
      : '5. Resuma apenas o que realmente mudou neste diff.',
    '6. Se o diff tiver SOMENTE alterações invisíveis ao usuário (como comentários, espaçamento ou troca de número de versão), responda exatamente: SEM_MUDANCA_USUARIO',
    '',
    `Mensagem do commit (apenas referência): ${commitMsg}`,
    existingToday ? `\nNovidades já acumuladas hoje (${today}):\n${existingToday}\n` : '',
    'Diff das alterações:',
    diff.slice(0, 45000)
  ].join('\n');

  console.log(`[AUTO-OTA] Consultando Gemini (${sameDay ? 'acumulando no dia ' + today : 'nova release diária ' + today})...`);
  const aiRaw = await callGemini(prompt);
  const changelog = normalizeBullets(aiRaw);

  if (!changelog) {
    console.log('[AUTO-OTA] Nenhuma alteração perceptível ao usuário detectada pela IA. Nada publicado.');
    return;
  }

  console.log('[AUTO-OTA] Novidades geradas:\n' + changelog);

  // 1. Login admin no Supabase voith_rpc
  const loginRes = await callVoithRpc({
    action: 'login',
    username: VOITH_ADMIN_USER,
    login: VOITH_ADMIN_USER,
    password: VOITH_ADMIN_PASS
  });

  const token = loginRes?.token || loginRes?.session?.token;
  if (!loginRes?.ok || !token) {
    fail(`Falha no login admin do Supabase: ${JSON.stringify(loginRes)}`);
  }

  // 2. Publica release no Canal OTA (com fallback se o banco bloquear versão repetida no mesmo dia)
  let pubRes = await callVoithRpc({
    action: 'publish_release',
    version: targetVersion,
    channel: 'stable',
    changelog,
    downloadUrl: LIVE_APP_URL,
    auth: { token }
  });

  if (!pubRes?.ok && sameDay && /duplicate|unique|already|existe/i.test(String(pubRes?.error || ''))) {
    targetVersion = bumpPatch(targetVersion);
    console.log(`[AUTO-OTA] Banco exige versão única; incrementando para v${targetVersion}...`);
    pubRes = await callVoithRpc({
      action: 'publish_release',
      version: targetVersion,
      channel: 'stable',
      changelog,
      downloadUrl: LIVE_APP_URL,
      auth: { token }
    });
  }

  if (!pubRes?.ok) {
    fail(`Falha ao publicar release v${targetVersion}: ${JSON.stringify(pubRes)}`);
  }

  // 3. Atualiza APP_VERSION no index.html e grava estado diário
  let updatedHtml = html.replace(
    /(APP_VERSION\s*:\s*["'])([^"']+)(["'])/,
    `$1${targetVersion}$3`
  );
  updatedHtml = updatedHtml.replace(
    /(id="otaPubVersion"[^>]*value=")([^"]+)(")/,
    `$1${targetVersion}$3`
  );

  if (updatedHtml !== html) {
    fs.writeFileSync(INDEX_FILE, updatedHtml, 'utf8');
  }

  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(
    STATE_FILE,
    JSON.stringify({
      date: today,
      version: targetVersion,
      changelog,
      updatedAt: new Date().toISOString()
    }, null, 2) + '\n',
    'utf8'
  );

  console.log(`[AUTO-OTA] Sucesso! Release v${targetVersion} publicada no Canal OTA.`);
}

main().catch((err) => fail(err?.stack || err?.message || String(err)));
