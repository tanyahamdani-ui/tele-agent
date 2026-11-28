import assert from 'node:assert/strict';
import { loadConfig } from './config.mjs';
import { loadState } from './state.mjs';
import { runDirectBash, getSystemStatus } from './tools.mjs';
import { processBrain } from './brain.mjs';

const config = loadConfig();
console.log('1. Config loaded. Workspace:', config.workspaceRoot, '| Gemini Key present:', Boolean(config.geminiApiKey));

// Uji proteksi bash
const blocked = runDirectBash('cat ~/.gemini/.env');
assert.match(blocked, /DITOLAK/, 'Harusnya menolak akses file .env');
const blockedLaunch = runDirectBash('launchctl unload ~/Library/LaunchAgents/id.scntr.test.plist');
assert.match(blockedLaunch, /DITOLAK/, 'Harusnya menolak launchctl unload');
console.log('2. Security guard test: PASS');

// Uji system status
const sys = getSystemStatus();
assert.ok(sys.disk, 'Disk status harus terbaca');
console.log('3. System status test: PASS ->', JSON.stringify(sys));

// Uji Gemini Orchestrator + Tool Calling jika GEMINI_API_KEY tersedia
if (config.geminiApiKey) {
  const state = loadState();
  const reply = await processBrain({
    text: 'Cek status baterai dan sisa disk MacBook sekarang pakai tool system_status, jawab singkat 1-2 kalimat.',
    config,
    state,
    chatId: 'test',
    telegram: null,
  });
  console.log('4. Gemini Orchestrator + Tool Calling test: PASS');
  console.log('   Reply:', reply);
  console.log('   Tokens:', state.usage.geminiInputTokens, 'in /', state.usage.geminiOutputTokens, 'out');
} else {
  console.log('4. Gemini test SKIPPED (GEMINI_API_KEY tidak ditemukan)');
}
