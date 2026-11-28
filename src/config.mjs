import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

function parseEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split('\n');
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const clean = line.startsWith('export ') ? line.slice(7).trim() : line;
      const eq = clean.indexOf('=');
      if (eq <= 0) continue;
      const k = clean.slice(0, eq).trim();
      const v = clean.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (k && v) out[k] = v;
    }
  } catch {
    // Abaikan file yang tidak bisa dibaca
  }
  return out;
}

export function loadConfig() {
  const localEnv = parseEnvFile(path.join(ROOT_DIR, '.env'));
  const geminiEnv = parseEnvFile(path.join(os.homedir(), '.gemini/.env'));
  const configGeminiEnv = parseEnvFile(path.join(os.homedir(), '.config/gemini.env'));
  const llmKeysEnv = parseEnvFile(path.join(os.homedir(), '.config/llm-keys.env'));

  const merged = {
    ...llmKeysEnv,
    ...configGeminiEnv,
    ...geminiEnv,
    ...localEnv,
  };

  const telegramToken = process.env.TELEGRAM_BOT_TOKEN || localEnv.TELEGRAM_BOT_TOKEN || '';
  const allowedRaw =
    process.env.TELEGRAM_ALLOWED_USERS ||
    localEnv.TELEGRAM_ALLOWED_USERS ||
    '';

  const allowedUsers = new Set(
    allowedRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const defaultWorkspace = path.join(os.homedir(), 'Projects');

  return {
    telegramToken,
    allowedUsers,
    defaultChatId: [...allowedUsers][0] || '',
    geminiApiKey: process.env.GEMINI_API_KEY || merged.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || localEnv.GEMINI_MODEL || 'gemini-3-flash-preview',
    deepseekApiKey: process.env.DEEPSEEK_API_KEY || merged.DEEPSEEK_API_KEY || '',
    workspaceRoot: process.env.WORKSPACE_ROOT || localEnv.WORKSPACE_ROOT || defaultWorkspace,
  };
}
