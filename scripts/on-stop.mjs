import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendLog, loadConfig, recordPendingTrigger } from './storage.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = join(SCRIPT_DIR, 'translate-title.mjs');

function readStdin() {
  return new Promise(resolve => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      raw += chunk;
    });
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', () => resolve(raw));
  });
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  try {
    payload = JSON.parse(raw || '{}');
  } catch {
    payload = {};
  }

  const config = loadConfig();
  const conversationId = String(payload.conversationId || '').trim();
  const transcriptPath = String(payload.transcriptPath || '').trim();
  const hasLsAddr = Boolean(String(process.env.ANTIGRAVITY_LS_ADDRESS || '').trim());
  const hasCsrf = Boolean(String(process.env.ANTIGRAVITY_CSRF_TOKEN || '').trim());

  if (config.enabled && conversationId && payload.continuationActive !== true) {
    try {
      recordPendingTrigger({ conversationId, transcriptPath });
    } catch {}
  }

  appendLog({
    event: 'Stop',
    enabled: config.enabled,
    conversationId,
    terminationReason: String(payload.terminationReason || ''),
    continuationActive: Boolean(payload.continuationActive),
    queuedForDaemon: Boolean(config.enabled && conversationId && payload.continuationActive !== true),
    hasLsAddr,
    hasCsrf
  });

  if (config.enabled && conversationId && payload.continuationActive !== true && hasLsAddr && hasCsrf) {
    try {
      const workerArgs = [WORKER_PATH, '--from-hook', '--conversation', conversationId];
      if (transcriptPath) {
        workerArgs.push('--transcript', transcriptPath);
      }
      const child = spawn(process.execPath, workerArgs, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: process.env
      });
      child.unref();
    } catch (err) {
      appendLog({
        event: 'SpawnError',
        conversationId,
        error: err?.message || String(err)
      });
    }
  }

  process.stdout.write('{}\n');
}

main().catch(() => {
  process.stdout.write('{}\n');
});
