import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';
import { DATA_DIR } from './config.mjs';
import { activeTasks, nextTaskId } from './state.mjs';

const DEFAULT_WORKSPACE = process.env.WORKSPACE_ROOT || path.join(os.homedir(), 'Projects');

const ALLOWED_ROOTS = process.env.ALLOWED_ROOTS
  ? process.env.ALLOWED_ROOTS.split(',').map((p) => path.resolve(p.trim())).filter(Boolean)
  : [
      DEFAULT_WORKSPACE,
      path.join(os.homedir(), 'Documents', 'antigravity'),
    ];

const BLOCKED_CMD_PATTERNS = [
  /launchctl\s+(unload|remove|bootout)/i,
  /LaunchAgents\//i,
  /rm\s+-rf\s+\/($|\s)/,
  /\.kunci-ai\.env|\.env\b/i,
];

function isPathAllowed(targetPath) {
  const resolved = path.resolve(targetPath);
  return ALLOWED_ROOTS.some((root) => resolved === root || resolved.startsWith(root + path.sep));
}

export const TOOL_DECLARATIONS = [
  {
    name: 'run_bash',
    description:
      'Menjalankan perintah shell/bash di Mac Dani (misalnya git status, ls, cek proses, jalankan skrip node/python). Hindari perintah interaktif atau destruktif.',
    parameters: {
      type: 'OBJECT',
      properties: {
        command: {
          type: 'STRING',
          description: 'Perintah bash yang akan dijalankan.',
        },
        cwd: {
          type: 'STRING',
          description: 'Direktori kerja (opsional, default /Users/dani/Projects).',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'read_file',
    description: 'Membaca isi file teks di dalam /Users/dani/Projects atau /Users/dani/Documents/antigravity.',
    parameters: {
      type: 'OBJECT',
      properties: {
        filePath: {
          type: 'STRING',
          description: 'Path absolut ke file.',
        },
        maxChars: {
          type: 'INTEGER',
          description: 'Maksimal karakter yang dibaca (default 8000).',
        },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'list_dir',
    description: 'Melihat daftar file dan folder di suatu direktori.',
    parameters: {
      type: 'OBJECT',
      properties: {
        dirPath: {
          type: 'STRING',
          description: 'Path absolut direktori.',
        },
      },
      required: ['dirPath'],
    },
  },
  {
    name: 'system_status',
    description: 'Mengambil telemetri Mac: baterai, disk, uptime, dan proses agent CLI yang sedang aktif.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'take_screenshot',
    description: 'Mengambil screenshot layar MacBook saat ini dan langsung mengirimkannya ke chat Telegram Dani.',
    parameters: {
      type: 'OBJECT',
      properties: {
        caption: {
          type: 'STRING',
          description: 'Keterangan singkat untuk foto screenshot.',
        },
      },
    },
  },
  {
    name: 'delegate_agent',
    description:
      'Mendelegasikan tugas berat (coding, riset mendalam, debugging) ke CLI agent lokal di background (claude, codex, qwen, opencode, gemini). Bot akan mengirim notifikasi ke Telegram saat selesai.',
    parameters: {
      type: 'OBJECT',
      properties: {
        agent: {
          type: 'STRING',
          description: 'Nama agent: claude | codex | qwen | opencode | gemini',
        },
        prompt: {
          type: 'STRING',
          description: 'Instruksi lengkap dan spesifik untuk agent tersebut.',
        },
        cwd: {
          type: 'STRING',
          description: 'Direktori kerja project target.',
        },
      },
      required: ['agent', 'prompt'],
    },
  },
];

export function runDirectBash(command, cwd = DEFAULT_WORKSPACE, timeoutMs = 20000) {
  for (const pat of BLOCKED_CMD_PATTERNS) {
    if (pat.test(command)) {
      return `DITOLAK: Perintah diblokir oleh aturan keamanan (${pat}).`;
    }
  }
  const safeCwd = isPathAllowed(cwd) && fs.existsSync(cwd) ? cwd : DEFAULT_WORKSPACE;
  try {
    const out = execSync(command, {
      cwd: safeCwd,
      timeout: timeoutMs,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `/usr/local/bin:/opt/homebrew/bin:${os.homedir()}/.local/bin:${process.env.PATH || ''}`,
      },
      maxBuffer: 1024 * 1024,
    });
    const text = (out || '').trim() || '(selesai tanpa output)';
    return text.length > 3500 ? text.slice(0, 3500) + '\n...(dipotong)' : text;
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    const stdout = err.stdout ? String(err.stdout).trim() : '';
    const msg = [err.message, stdout, stderr].filter(Boolean).join('\n');
    return `ERROR (${err.status ?? 'timeout'}):\n${msg.slice(0, 3000)}`;
  }
}

export function getSystemStatus() {
  const sh = (cmd) => {
    try {
      return execSync(cmd, { encoding: 'utf8', timeout: 5000 }).trim();
    } catch {
      return 'n/a';
    }
  };
  const battery = sh('pmset -g batt | grep -Eo "\\d+%" | head -1');
  const disk = sh('df -h / | awk "NR==2 {print \\$4 \\" bebas dari \\" \\$2}"');
  const uptime = sh('uptime | sed "s/.*up //; s/, [0-9]* user.*//"');
  const procs = sh(
    `ps -axo pid,comm | grep -E "claude|codex|qwen|opencode|gemini|telegram-inbox" | grep -v grep | head -n 10`
  );
  return {
    battery: battery || 'AC/Unknown',
    disk,
    uptime,
    runningAgents: procs || 'tidak ada',
    backgroundTasksCount: activeTasks.size,
  };
}

export function spawnBackgroundAgent({ agent, prompt, cwd, chatId, telegram }) {
  const safeCwd = isPathAllowed(cwd || '') && fs.existsSync(cwd) ? cwd : DEFAULT_WORKSPACE;
  const taskId = nextTaskId();
  const logFile = path.join(DATA_DIR, `task-${taskId}.log`);

  const specs = {
    claude: { cmd: 'claude', args: ['-p', prompt] },
    codex: { cmd: 'codex', args: ['exec', '--sandbox', 'workspace-write', prompt] },
    qwen: { cmd: 'qwen', args: ['--yolo', '-p', prompt] },
    opencode: { cmd: 'opencode', args: ['run', prompt] },
    gemini: { cmd: 'gemini', args: ['--yolo', '-p', prompt] },
  };

  const spec = specs[(agent || '').toLowerCase()];
  if (!spec) {
    return { ok: false, error: `Agent "${agent}" tidak dikenal. Pilih: claude, codex, qwen, opencode, gemini.` };
  }

  const outStream = fs.createWriteStream(logFile, { flags: 'w' });
  const child = spawn(spec.cmd, spec.args, {
    cwd: safeCwd,
    env: {
      ...process.env,
      PATH: `/usr/local/bin:/opt/homebrew/bin:${os.homedir()}/.local/bin:${process.env.PATH || ''}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout.pipe(outStream);
  child.stderr.pipe(outStream);

  const startedAt = Date.now();
  const timer = setTimeout(() => {
    try {
      child.kill('SIGTERM');
    } catch {}
  }, 15 * 60 * 1000); // Batas 15 menit

  const taskInfo = {
    id: taskId,
    agent,
    cwd: safeCwd,
    prompt: prompt.slice(0, 120),
    pid: child.pid,
    startedAt,
    logFile,
    kill: () => {
      clearTimeout(timer);
      child.kill('SIGTERM');
    },
  };
  activeTasks.set(taskId, taskInfo);

  child.on('close', async (code) => {
    clearTimeout(timer);
    activeTasks.delete(taskId);
    outStream.end();
    const durSec = Math.round((Date.now() - startedAt) / 1000);
    let tail = '';
    try {
      const raw = fs.readFileSync(logFile, 'utf8').trim();
      tail = raw.length > 2200 ? '...\n' + raw.slice(-2200) : raw;
    } catch {
      tail = '(log kosong)';
    }
    const statusText = code === 0 ? 'SELESAI' : `BERHENTI (kode ${code})`;
    const msg = `🤖 *Task ${taskId} (${agent}) ${statusText}* dalam ${durSec}s\nFolder: \`${safeCwd}\`\n\n${tail}`;
    if (telegram && chatId) {
      await telegram.sendMessage(chatId, msg).catch(() => {});
    }
  });

  return {
    ok: true,
    taskId,
    pid: child.pid,
    message: `Task ${taskId} (${agent}) dijalankan di background (PID ${child.pid}). Hasil akan dikirim ke Telegram saat selesai.`,
  };
}

export async function executeTool(name, args, ctx) {
  const { config, chatId, telegram } = ctx;
  switch (name) {
    case 'run_bash': {
      return { output: runDirectBash(args.command, args.cwd || config.workspaceRoot) };
    }
    case 'read_file': {
      const fp = path.resolve(args.filePath || '');
      if (!isPathAllowed(fp)) {
        return { error: 'Akses ditolak: path di luar folder Projects/antigravity.' };
      }
      if (/\.env(\.|$)|\.kunci/i.test(path.basename(fp))) {
        return { error: 'Akses ditolak: dilarang membaca file rahasia/.env.' };
      }
      if (!fs.existsSync(fp)) {
        return { error: `File tidak ditemukan: ${fp}` };
      }
      const max = Math.min(Number(args.maxChars) || 8000, 15000);
      const content = fs.readFileSync(fp, 'utf8');
      return {
        content: content.length > max ? content.slice(0, max) + '\n...(dipotong)' : content,
      };
    }
    case 'list_dir': {
      const dp = path.resolve(args.dirPath || config.workspaceRoot);
      if (!isPathAllowed(dp)) {
        return { error: 'Akses ditolak: path di luar folder Projects/antigravity.' };
      }
      if (!fs.existsSync(dp)) {
        return { error: `Direktori tidak ditemukan: ${dp}` };
      }
      const items = fs.readdirSync(dp, { withFileTypes: true }).slice(0, 80);
      return {
        entries: items.map((d) => `${d.isDirectory() ? '[DIR] ' : ''}${d.name}`),
      };
    }
    case 'system_status': {
      return getSystemStatus();
    }
    case 'take_screenshot': {
      const outPath = path.join(DATA_DIR, `screen-${Date.now()}.png`);
      try {
        execSync(`screencapture -x "${outPath}"`, { timeout: 10000 });
        if (!fs.existsSync(outPath)) {
          return { error: 'Screenshot gagal dibuat (cek izin Screen Recording macOS).' };
        }
        await telegram.sendPhoto(chatId, outPath, args.caption || 'Screenshot layar MacBook');
        fs.rmSync(outPath, { force: true });
        return { ok: true, message: 'Screenshot terkirim ke Telegram.' };
      } catch (e) {
        return { error: `Gagal screenshot: ${e.message}` };
      }
    }
    case 'delegate_agent': {
      return spawnBackgroundAgent({
        agent: args.agent,
        prompt: args.prompt,
        cwd: args.cwd || config.workspaceRoot,
        chatId,
        telegram,
      });
    }
    default:
      return { error: `Tool "${name}" tidak dikenal.` };
  }
}
