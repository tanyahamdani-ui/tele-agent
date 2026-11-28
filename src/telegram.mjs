import fs from 'node:fs';
import path from 'node:path';

export function createTelegramClient(token) {
  const base = `https://api.telegram.org/bot${token}`;

  async function call(method, body, timeoutMs = 15000) {
    const res = await fetch(`${base}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json();
    if (!data.ok) {
      throw new Error(`Telegram ${method} error: ${data.description || res.status}`);
    }
    return data.result;
  }

  async function getUpdates(offset = 0, timeoutSec = 25) {
    return call(
      'getUpdates',
      {
        offset,
        timeout: timeoutSec,
        allowed_updates: ['message'],
      },
      (timeoutSec + 10) * 1000
    );
  }

  async function sendChatAction(chatId, action = 'typing') {
    try {
      await call('sendChatAction', { chat_id: chatId, action }, 5000);
    } catch {
      // Non-fatal
    }
  }

  async function sendMessage(chatId, text) {
    const str = String(text || '(kosong)').trim() || '(kosong)';
    const chunks = [];
    for (let i = 0; i < str.length; i += 3800) {
      chunks.push(str.slice(i, i + 3800));
    }

    for (const chunk of chunks) {
      try {
        await call('sendMessage', {
          chat_id: chatId,
          text: chunk,
          parse_mode: 'Markdown',
        });
      } catch {
        // Fallback plain text jika Markdown tidak valid
        await call('sendMessage', {
          chat_id: chatId,
          text: chunk,
        });
      }
    }
  }

  async function sendPhoto(chatId, filePath, caption = '') {
    const bytes = fs.readFileSync(filePath);
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (caption) form.append('caption', caption.slice(0, 1000));
    form.append('photo', new Blob([bytes]), path.basename(filePath));

    const res = await fetch(`${base}/sendPhoto`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(30000),
    });
    const data = await res.json();
    if (!data.ok) {
      throw new Error(`Telegram sendPhoto error: ${data.description || res.status}`);
    }
    return data.result;
  }

  async function downloadFile(fileId) {
    const info = await call('getFile', { file_id: fileId });
    const fileUrl = `https://api.telegram.org/file/bot${token}/${info.file_path}`;
    const res = await fetch(fileUrl, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`Gagal download file Telegram: HTTP ${res.status}`);
    const arrayBuffer = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuffer),
      remotePath: info.file_path,
    };
  }

  return {
    getUpdates,
    sendChatAction,
    sendMessage,
    sendPhoto,
    downloadFile,
  };
}
