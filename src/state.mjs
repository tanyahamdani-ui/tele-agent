import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';

const STATE_FILE = path.join(DATA_DIR, 'session.json');
const OFFSET_FILE = path.join(DATA_DIR, 'telegram.offset');

const DEFAULT_STATE = {
  activeModel: 'gemini',
  history: [], // [{ role: 'user' | 'model', text: string, ts: number }]
  usage: {
    geminiInputTokens: 0,
    geminiOutputTokens: 0,
    deepseekInputTokens: 0,
    deepseekOutputTokens: 0,
    requests: 0,
  },
};

export function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      return {
        ...DEFAULT_STATE,
        ...parsed,
        usage: { ...DEFAULT_STATE.usage, ...(parsed.usage || {}) },
        history: Array.isArray(parsed.history) ? parsed.history : [],
      };
    }
  } catch {
    // Fallback ke default jika JSON rusak
  }
  return structuredClone(DEFAULT_STATE);
}

export function saveState(state) {
  // Simpan maks 24 pesan terakhir agar konteks tidak membengkak
  const trimmed = {
    ...state,
    history: (state.history || []).slice(-24),
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(trimmed, null, 2));
}

export function readOffset() {
  try {
    if (fs.existsSync(OFFSET_FILE)) {
      const n = Number(fs.readFileSync(OFFSET_FILE, 'utf8').trim());
      return Number.isFinite(n) ? n : 0;
    }
  } catch {}
  return 0;
}

export function writeOffset(offset) {
  fs.writeFileSync(OFFSET_FILE, String(offset));
}

// Registry proses background aktif (in-memory per sesi proses)
export const activeTasks = new Map();
let taskSeq = 1;
export function nextTaskId() {
  return `T${taskSeq++}`;
}
