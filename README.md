# Tele-Agent — Zero-Dependency Multi-Agent Telegram Orchestrator

A lightweight, **zero-dependency Node.js** Telegram bot that orchestrates multiple local AI coding agents (`gemini`, `claude`, `codex`, `qwen`, `opencode`, `deepseek`) with tool calling, multimodal voice/image input, security guardrails, and background task management.

## Key Features
- **Tool-Calling Orchestrator:** Native function calling for sandboxed bash execution (`run_bash`), file inspection (`read_file`, `list_dir`), system telemetry (`system_status`), screen capture (`take_screenshot`), and asynchronous background agent delegation (`delegate_agent`).
- **Live Model Switcher (`/model`):** Route tasks on the fly across `gemini`, `claude`, `codex`, `qwen`, `opencode`, and `deepseek`.
- **Security Guardrails:** Enforces workspace path allowlists (`ALLOWED_ROOTS`) and blocks destructive or secret-reading shell patterns (e.g., `.env` exfiltration, `rm -rf /`, `launchctl` tampering).
- **Multimodal Input:** Accepts Telegram voice notes (auto-transcoded via `ffmpeg`) and images for multimodal LLM reasoning.
- **Background Agent Queue & Cost Tracking:** Spawns long-running coding agents in the background with bounded timeouts, task cancellation (`/kill`), and per-session token/cost tracking (`/cost`).
- **Zero External `node_modules`:** Built purely with native Node.js `fetch` and `child_process`.

## Architecture
```text
Telegram (Text / Voice / Photo)
        │
        ▼
  src/index.mjs  ──► Auth Allowlist (TELEGRAM_ALLOWED_USERS)
        │
        ▼
  src/brain.mjs  ──► Multi-Model Router + Tool-Calling Loop
        │
        ▼
  src/tools.mjs  ──► Path Allowlist + Command Guardrails
                        ├── Local tools (bash, files, telemetry, screenshot)
                        └── Background CLI agents (claude, codex, qwen, gemini, opencode)
```

## Quick Start
1. Create a bot via `@BotFather` and obtain `TELEGRAM_BOT_TOKEN`.
2. Configure environment variables:
   ```bash
   cp .env.example .env
   # Fill in TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_USERS, and GEMINI_API_KEY
   ```
3. Run the test suite:
   ```bash
   npm test
   ```
4. Start the orchestrator:
   ```bash
   npm start
   ```

## Telegram Commands
- `/help` — Show active model and available commands
- `/model [name]` — Switch active LLM/agent backend (`gemini`, `claude`, `codex`, `qwen`, `opencode`, `deepseek`)
- `/sh <command>` — Execute a guarded bash command directly without LLM overhead
- `/screen` — Capture and return a screenshot of the host machine
- `/tasks` — List active background agent tasks
- `/kill <id>` — Terminate a running background task
- `/cost` — Display session token usage and host battery/disk/uptime telemetry
- `/clear` — Reset conversation memory
