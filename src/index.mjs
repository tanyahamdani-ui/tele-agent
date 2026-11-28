import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig, DATA_DIR } from './config.mjs';
import { loadState, saveState, readOffset, writeOffset, activeTasks } from './state.mjs';
import { createTelegramClient } from './telegram.mjs';
import { AVAILABLE_MODELS, processBrain } from './brain.mjs';
import { runDirectBash, getSystemStatus } from './tools.mjs';

const config = loadConfig();
if (!config.telegramToken) {
  console.error(
    'TELEGRAM_BOT_TOKEN is not set in .env.\n' +
      'Create a bot via @BotFather, copy .env.example to .env, and set TELEGRAM_BOT_TOKEN.'
  );
  process.exit(1);
}

const telegram = createTelegramClient(config.telegramToken);
let state = loadState();
let running = true;

function formatHelp() {
  return [
    '🤖 *Tele-Agent Orchestrator*',
    `Model aktif: \`${state.activeModel}\` (${config.geminiModel})`,
    '',
    '*Perintah Cepat:*',
    '`/model` — Lihat / ganti model (`gemini`, `claude`, `codex`, `qwen`, `opencode`, `deepseek`)',
    '`/sh <cmd>` — Jalankan bash langsung tanpa LLM',
    '`/screen` — Ambil screenshot layar MacBook',
    '`/tasks` — Lihat background task agent',
    '`/kill <id>` — Hentikan background task',
    '`/cost` — Cek pemakaian token sesi ini & status Mac',
    '`/clear` — Reset memori percakapan',
    '',
    'Atau kirim teks, *Voice Note*, atau *Foto* langsung.',
  ].join('\n');
}

async function handleVoice(fileId) {
  const { buffer } = await telegram.downloadFile(fileId);
  const ts = Date.now();
  const inPath = path.join(DATA_DIR, `voice-${ts}.oga`);
  const outPath = path.join(DATA_DIR, `voice-${ts}.mp3`);
  fs.writeFileSync(inPath, buffer);
  try {
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-y', '-loglevel', 'error', '-i', inPath, '-ac', '1', '-b:a', '64k', outPath], {
      timeout: 15000,
    });
    const mp3 = fs.readFileSync(outPath);
    return { inlineData: { mimeType: 'audio/mp3', data: mp3.toString('base64') } };
  } catch {
    return { inlineData: { mimeType: 'audio/ogg', data: buffer.toString('base64') } };
  } finally {
    fs.rmSync(inPath, { force: true });
    fs.rmSync(outPath, { force: true });
  }
}

async function handlePhoto(photos) {
  const best = photos[photos.length - 1];
  const { buffer } = await telegram.downloadFile(best.file_id);
  return { inlineData: { mimeType: 'image/jpeg', data: buffer.toString('base64') } };
}

async function handleCommand(chatId, text) {
  const [cmdRaw, ...rest] = text.trim().split(/\s+/);
  const cmd = cmdRaw.toLowerCase().split('@')[0];
  const arg = rest.join(' ').trim();

  if (cmd === '/start' || cmd === '/help') {
    await telegram.sendMessage(chatId, formatHelp());
    return true;
  }

  if (cmd === '/model') {
    if (!arg) {
      await telegram.sendMessage(
        chatId,
        `Model aktif: \`${state.activeModel}\`\nPilihan: ${AVAILABLE_MODELS.map((m) => `\`${m}\``).join(', ')}\nContoh: \`/model claude\``
      );
      return true;
    }
    const target = arg.toLowerCase();
    if (!AVAILABLE_MODELS.includes(target)) {
      await telegram.sendMessage(chatId, `Model \`${target}\` tidak ada. Pilih: ${AVAILABLE_MODELS.join(', ')}`);
      return true;
    }
    state.activeModel = target;
    saveState(state);
    await telegram.sendMessage(chatId, `✅ Model diganti ke: \`${target}\``);
    return true;
  }

  if (cmd === '/sh') {
    if (!arg) {
      await telegram.sendMessage(chatId, 'Pakai: `/sh <perintah bash>`');
      return true;
    }
    await telegram.sendChatAction(chatId, 'typing');
    const out = runDirectBash(arg, config.workspaceRoot);
    await telegram.sendMessage(chatId, `\`\`\`\n${out}\n\`\`\``);
    return true;
  }

  if (cmd === '/screen') {
    await telegram.sendChatAction(chatId, 'upload_photo');
    const outPath = path.join(DATA_DIR, `screen-${Date.now()}.png`);
    try {
      execFileSync('screencapture', ['-x', outPath], { timeout: 10000 });
      await telegram.sendPhoto(chatId, outPath, 'Screenshot MacBook');
    } catch (e) {
      await telegram.sendMessage(chatId, `Gagal screenshot: ${e.message}`);
    } finally {
      fs.rmSync(outPath, { force: true });
    }
    return true;
  }

  if (cmd === '/tasks') {
    if (activeTasks.size === 0) {
      await telegram.sendMessage(chatId, 'Tidak ada background task yang sedang berjalan.');
      return true;
    }
    const lines = [...activeTasks.values()].map((t) => {
      const sec = Math.round((Date.now() - t.startedAt) / 1000);
      return `• \`${t.id}\` [${t.agent}] (${sec}s) PID ${t.pid}\n  _${t.prompt}_`;
    });
    await telegram.sendMessage(chatId, `*Background Tasks (${activeTasks.size}):*\n` + lines.join('\n'));
    return true;
  }

  if (cmd === '/kill') {
    const task = activeTasks.get(arg.toUpperCase());
    if (!task) {
      await telegram.sendMessage(chatId, `Task \`${arg}\` tidak ditemukan.`);
      return true;
    }
    task.kill();
    activeTasks.delete(task.id);
    await telegram.sendMessage(chatId, `🛑 Task \`${task.id}\` dihentikan.`);
    return true;
  }

  if (cmd === '/cost' || cmd === '/status') {
    const sys = getSystemStatus();
    const u = state.usage;
    const msg = [
      `📊 *Status & Pemakaian Token*`,
      `• Model aktif: \`${state.activeModel}\` (${config.geminiModel})`,
      `• Request sesi ini: ${u.requests}`,
      `• Gemini token: ${u.geminiInputTokens} in / ${u.geminiOutputTokens} out`,
      `• DeepSeek token: ${u.deepseekInputTokens} in / ${u.deepseekOutputTokens} out`,
      `• Background tasks: ${sys.backgroundTasksCount}`,
      `• Baterai Mac: ${sys.battery} | Disk: ${sys.disk}`,
      `• Uptime: ${sys.uptime}`,
    ].join('\n');
    await telegram.sendMessage(chatId, msg);
    return true;
  }

  if (cmd === '/clear') {
    state.history = [];
    saveState(state);
    await telegram.sendMessage(chatId, '🧹 Memori percakapan dibersihkan.');
    return true;
  }

  return false;
}

async function processMessage(msg) {
  const userId = String(msg.from?.id || '');
  const chatId = String(msg.chat?.id || '');
  if (!config.allowedUsers.has(userId) && !config.allowedUsers.has(chatId)) {
    console.warn(`[BLOCKED] Pesan dari user tidak dikenal: ${userId}`);
    return;
  }

  const text = (msg.text || msg.caption || '').trim();
  if (text.startsWith('/')) {
    const handled = await handleCommand(chatId, text);
    if (handled) return;
  }

  let mediaPart = null;
  let promptText = text;
  try {
    await telegram.sendChatAction(chatId, 'typing');
    if (msg.voice) {
      mediaPart = await handleVoice(msg.voice.file_id);
      promptText = promptText || 'Dengarkan voice note ini dan jalankan/jawab perintah Dani secara ringkas.';
    } else if (msg.photo?.length) {
      mediaPart = await handlePhoto(msg.photo);
      promptText = promptText || 'Jelaskan gambar ini atau bantu sesuai konteksnya.';
    }

    if (!promptText && !mediaPart) return;

    const reply = await processBrain({
      text: promptText,
      mediaPart,
      config,
      state,
      chatId,
      telegram,
    });
    saveState(state);
    await telegram.sendMessage(chatId, reply);
  } catch (err) {
    console.error('[ERROR]', err);
    await telegram.sendMessage(chatId, `❌ Error: ${err.message}`).catch(() => {});
  }
}

async function main() {
  console.log(`Tele-Agent aktif. Model: ${state.activeModel} (${config.geminiModel}). Allowed: ${[...config.allowedUsers].join(',')}`);
  let offset = readOffset();

  while (running) {
    try {
      const updates = await telegram.getUpdates(offset, 25);
      for (const up of updates) {
        offset = Math.max(offset, up.update_id + 1);
        writeOffset(offset);
        if (up.message) {
          await processMessage(up.message);
        }
      }
    } catch (err) {
      console.error('Polling error:', err.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

process.on('SIGINT', () => {
  running = false;
  saveState(state);
  process.exit(0);
});
process.on('SIGTERM', () => {
  running = false;
  saveState(state);
  process.exit(0);
});

main();
