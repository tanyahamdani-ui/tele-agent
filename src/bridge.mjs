import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig, DATA_DIR } from './config.mjs';
import { loadState, saveState, activeTasks } from './state.mjs';
import { createTelegramClient } from './telegram.mjs';
import { AVAILABLE_MODELS, processBrain } from './brain.mjs';
import { runDirectBash, getSystemStatus } from './tools.mjs';

const TELE_AGENT_CMD_RE = /^\/(agent|sh|screen|model|tasks|kill|cost|clear)\b/i;

export function isTeleAgentMessage(msg) {
  if (!msg) return false;
  if (msg.voice) return true;
  const text = (msg.text || msg.caption || '').trim();
  return TELE_AGENT_CMD_RE.test(text);
}

function formatHelp(state, config) {
  return [
    '🤖 *Tele-Agent Orchestrator*',
    `Model aktif: \`${state.activeModel}\` (${config.geminiModel})`,
    '',
    '*Perintah:*',
    '`/agent <perintah>` — Tanya / suruh AI orchestrator (tools + delegate agent)',
    '`/model [nama]` — Ganti model (`gemini`, `claude`, `codex`, `qwen`, `opencode`, `deepseek`)',
    '`/sh <cmd>` — Jalankan bash langsung tanpa LLM',
    '`/screen` — Ambil screenshot layar MacBook',
    '`/tasks` — Lihat background task agent',
    '`/kill <id>` — Hentikan background task',
    '`/cost` — Cek pemakaian token sesi & status Mac',
    '`/clear` — Reset memori percakapan',
    '',
    'Bisa juga kirim *Voice Note* langsung tanpa prefix.',
  ].join('\n');
}

async function handleVoice(telegram, fileId) {
  const { buffer } = await telegram.downloadFile(fileId);
  const ts = Date.now();
  const inPath = path.join(DATA_DIR, `voice-${ts}.oga`);
  const outPath = path.join(DATA_DIR, `voice-${ts}.mp3`);
  fs.writeFileSync(inPath, buffer);
  try {
    execFileSync(
      process.env.FFMPEG_PATH || 'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', inPath, '-ac', '1', '-b:a', '64k', outPath],
      { timeout: 15000 }
    );
    const mp3 = fs.readFileSync(outPath);
    return { inlineData: { mimeType: 'audio/mp3', data: mp3.toString('base64') } };
  } catch {
    return { inlineData: { mimeType: 'audio/ogg', data: buffer.toString('base64') } };
  } finally {
    fs.rmSync(inPath, { force: true });
    fs.rmSync(outPath, { force: true });
  }
}

async function handlePhoto(telegram, photos) {
  const best = photos[photos.length - 1];
  const { buffer } = await telegram.downloadFile(best.file_id);
  return { inlineData: { mimeType: 'image/jpeg', data: buffer.toString('base64') } };
}

export async function handleTeleAgentMessage(msg, tokenOverride) {
  const config = loadConfig();
  const token = tokenOverride || config.telegramToken;
  if (!token) throw new Error('Token Telegram tidak tersedia.');

  const telegram = createTelegramClient(token);
  const state = loadState();
  const chatId = String(msg.chat?.id || '');
  const rawText = (msg.text || msg.caption || '').trim();

  if (rawText.startsWith('/')) {
    const [cmdRaw, ...rest] = rawText.split(/\s+/);
    const cmd = cmdRaw.toLowerCase().split('@')[0];
    const arg = rest.join(' ').trim();

    if (cmd === '/agent' && !arg && !msg.voice && !msg.photo?.length) {
      await telegram.sendMessage(chatId, formatHelp(state, config));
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
      await telegram.sendMessage(chatId, `✅ Model Tele-Agent diganti ke: \`${target}\``);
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

    if (cmd === '/cost') {
      const sys = getSystemStatus();
      const u = state.usage;
      const info = [
        `📊 *Status & Pemakaian Token*`,
        `• Model aktif: \`${state.activeModel}\` (${config.geminiModel})`,
        `• Request sesi ini: ${u.requests}`,
        `• Gemini token: ${u.geminiInputTokens} in / ${u.geminiOutputTokens} out`,
        `• DeepSeek token: ${u.deepseekInputTokens} in / ${u.deepseekOutputTokens} out`,
        `• Background tasks: ${sys.backgroundTasksCount}`,
        `• Baterai Mac: ${sys.battery} | Disk: ${sys.disk}`,
        `• Uptime: ${sys.uptime}`,
      ].join('\n');
      await telegram.sendMessage(chatId, info);
      return true;
    }

    if (cmd === '/clear') {
      state.history = [];
      saveState(state);
      await telegram.sendMessage(chatId, '🧹 Memori percakapan Tele-Agent dibersihkan.');
      return true;
    }
  }

  // Tangani /agent <prompt>, Voice Note, atau Foto
  let promptText = rawText.replace(/^\/agent(@\S+)?\s*/i, '').trim();
  let mediaPart = null;

  await telegram.sendChatAction(chatId, 'typing');
  if (msg.voice) {
    mediaPart = await handleVoice(telegram, msg.voice.file_id);
    promptText = promptText || 'Dengarkan voice note ini dan jalankan/jawab perintah Dani secara ringkas.';
  } else if (msg.photo?.length) {
    mediaPart = await handlePhoto(telegram, msg.photo);
    promptText = promptText || 'Jelaskan gambar ini atau bantu sesuai konteksnya.';
  }

  if (!promptText && !mediaPart) return false;

  try {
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
    await telegram.sendMessage(chatId, `❌ Error Tele-Agent: ${err.message}`).catch(() => {});
  }
  return true;
}
