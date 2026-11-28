import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { TOOL_DECLARATIONS, executeTool } from './tools.mjs';

const SYSTEM_PROMPT = `Kamu adalah Personal AI Agent Orchestrator milik Dani di MacBook miliknya (diakses lewat Telegram).
Aturan utama:
1. Bahasa Indonesia santai, lugas, langsung ke inti (cocok dibaca di layar HP).
2. ZERO HALLUCINATION: Jangan pernah mengarang isi file, angka, status proses, atau hasil perintah. Wajib panggil tool (run_bash, read_file, list_dir, system_status, take_screenshot, delegate_agent) untuk cek fakta riil di Mac.
3. Untuk tugas coding berat atau riset panjang (>30 detik), tawarkan atau gunakan delegate_agent ke claude/codex/qwen/opencode agar jalan di background dan tidak memblokir chat.
4. Dilarang menyentuh atau membocorkan isi file .env / kunci API / launchd id.scntr.*.`;

export const AVAILABLE_MODELS = ['gemini', 'claude', 'codex', 'qwen', 'opencode', 'deepseek'];

async function callGeminiTurn({ apiKey, model, contents, state }) {
  const candidates = [...new Set([model, 'gemini-3-flash-preview', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'])];
  let lastErr = null;
  for (const m of candidates) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${apiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents,
          tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 2048,
          },
        }),
        signal: AbortSignal.timeout(25000),
      });

      const json = await res.json();
      if (!res.ok || json.error) {
        lastErr = new Error(`Gemini (${m}) error: ${json.error?.message || res.status}`);
        if (res.status === 429 || res.status === 503 || res.status >= 500) continue;
        throw lastErr;
      }

      if (json.usageMetadata) {
        state.usage.geminiInputTokens += json.usageMetadata.promptTokenCount || 0;
        state.usage.geminiOutputTokens += json.usageMetadata.candidatesTokenCount || 0;
      }

      const candidate = json.candidates?.[0];
      if (!candidate?.content?.parts) {
        lastErr = new Error(`Gemini (${m}) mengembalikan respons kosong.`);
        continue;
      }
      return candidate.content;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Semua model Gemini gagal merespons.');
}

async function runGeminiOrchestrator({ userParts, config, state, chatId, telegram }) {
  if (!config.geminiApiKey) {
    return 'GEMINI_API_KEY belum ditemukan. Isi di .env atau ~/.gemini/.env.';
  }

  const contents = [];
  for (const h of state.history.slice(-12)) {
    contents.push({
      role: h.role === 'model' ? 'model' : 'user',
      parts: [{ text: h.text }],
    });
  }
  contents.push({ role: 'user', parts: userParts });

  const executedTools = [];
  for (let step = 0; step < 6; step++) {
    await telegram?.sendChatAction(chatId, 'typing');
    const modelContent = await callGeminiTurn({
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      contents,
      state,
    });

    contents.push(modelContent);

    const fnCalls = modelContent.parts.filter((p) => p.functionCall);
    if (!fnCalls.length) {
      const replyText = modelContent.parts
        .map((p) => p.text || '')
        .join('')
        .trim();
      const footer = executedTools.length ? `\n\n_Tools: ${executedTools.join(', ')}_` : '';
      return (replyText || '(selesai)') + footer;
    }

    const fnResponses = [];
    for (const part of fnCalls) {
      const { name, args } = part.functionCall;
      executedTools.push(name);
      const result = await executeTool(name, args || {}, { config, chatId, telegram });
      fnResponses.push({
        functionResponse: {
          name,
          response: { result },
        },
      });
    }
    contents.push({ role: 'user', parts: fnResponses });
  }

  return 'Batas langkah tool tercapai. Coba pecah perintahnya jadi lebih spesifik.';
}

async function runDeepSeek({ text, config, state }) {
  if (!config.deepseekApiKey) {
    return 'DEEPSEEK_API_KEY tidak ditemukan di ~/.config/llm-keys.env atau .env.';
  }
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    ...state.history.slice(-10).map((h) => ({
      role: h.role === 'model' ? 'assistant' : 'user',
      content: h.text,
    })),
    { role: 'user', content: text },
  ];

  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.deepseekApiKey}`,
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages,
      max_tokens: 2048,
    }),
    signal: AbortSignal.timeout(45000),
  });

  const json = await res.json();
  if (!res.ok || json.error) {
    throw new Error(`DeepSeek API error: ${json.error?.message || res.status}`);
  }
  if (json.usage) {
    state.usage.deepseekInputTokens += json.usage.prompt_tokens || 0;
    state.usage.deepseekOutputTokens += json.usage.completion_tokens || 0;
  }
  return json.choices?.[0]?.message?.content?.trim() || '(kosong)';
}

function runCliAgent(agentName, text, config) {
  const specs = {
    claude: { cmd: 'claude', args: ['-p', text] },
    codex: { cmd: 'codex', args: ['exec', '--sandbox', 'workspace-write', text] },
    qwen: { cmd: 'qwen', args: ['--yolo', '-p', text] },
    opencode: { cmd: 'opencode', args: ['run', text] },
  };
  const spec = specs[agentName];
  if (!spec) throw new Error(`CLI agent ${agentName} tidak dikenal.`);

  const out = execFileSync(spec.cmd, spec.args, {
    cwd: config.workspaceRoot,
    timeout: 120000,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `/usr/local/bin:/opt/homebrew/bin:${os.homedir()}/.local/bin:${process.env.PATH || ''}`,
    },
    maxBuffer: 1024 * 1024,
  });
  return (out || '').trim() || '(selesai tanpa output)';
}

export async function processBrain({ text, mediaPart, config, state, chatId, telegram }) {
  state.usage.requests += 1;
  const active = state.activeModel || 'gemini';

  // Voice note atau gambar selalu diproses oleh Gemini multimodal
  if (mediaPart || active === 'gemini') {
    const userParts = [];
    if (mediaPart) userParts.push(mediaPart);
    if (text) userParts.push({ text });
    const reply = await runGeminiOrchestrator({ userParts, config, state, chatId, telegram });
    state.history.push({ role: 'user', text: text || '[Voice/Media]', ts: Date.now() });
    state.history.push({ role: 'model', text: reply, ts: Date.now() });
    return reply;
  }

  if (active === 'deepseek') {
    const reply = await runDeepSeek({ text, config, state });
    state.history.push({ role: 'user', text, ts: Date.now() });
    state.history.push({ role: 'model', text: reply, ts: Date.now() });
    return reply;
  }

  // CLI agents: claude | codex | qwen | opencode
  await telegram?.sendChatAction(chatId, 'typing');
  const reply = runCliAgent(active, text, config);
  state.history.push({ role: 'user', text, ts: Date.now() });
  state.history.push({ role: 'model', text: reply.slice(0, 1500), ts: Date.now() });
  return reply;
}
