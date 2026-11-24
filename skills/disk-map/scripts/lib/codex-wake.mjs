import { execFile } from 'node:child_process';
import path from 'node:path';

const THREAD_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const PROBE_TIMEOUT_MS = 1_500;
const QUEUE_TIMEOUT_MS = 8_000;
const CLI_ENV_KEYS = ['HOME', 'CODEX_HOME', 'PATH', 'TMPDIR', 'XDG_CACHE_HOME'];

/**
 * Run a bounded Codex CLI request for the wake relay. Captured output stays private.
 *
 * @example
 * const result = await runCodex(cli, ['queue', '--help'], { env, signal, timeout: 1500 });
 */
function runCodex(file, args, options) {
  return new Promise(resolve => {
    let result;
    const child = execFile(file, args, { ...options, maxBuffer: 128 * 1024, killSignal: 'SIGKILL' }, (error, stdout) => {
      result = { ok: !error, stdout,
        interrupted: Boolean(error?.killed || error?.signal || ['ABORT_ERR', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(error?.code)),
      };
    });
    // Abort can call the exec callback before the killed process is reaped.
    child.once('close', () => resolve(result));
    child.stdin?.end();
  });
}

/**
 * Create a wake relay for the invoking Codex chat.
 *
 * The session calls {@link createCodexWake} with its private session file. It calls
 * wake only after accepting an authorized viewer event. A successful queue
 * response acknowledges enqueueing. The session observes the agent's event claim
 * separately to know whether Codex picked up that event.
 *
 * @example
 * const relay = createCodexWake({ sessionFile: '/abs/disk-map/runs/id/session.json' });
 * const canRequestWake = await relay?.check();
 */
export function createCodexWake({ sessionFile, env = process.env, run = runCodex } = {}) {
  const threadId = env.CODEX_THREAD_ID;
  const file = env.CODEX_APP_RUNTIME_CLI_PATH || 'codex';
  if (!THREAD_ID.test(threadId ?? '') || typeof sessionFile !== 'string' || !path.isAbsolute(sessionFile) || /[\r\n\0]/.test(sessionFile)) return null;
  if (file !== 'codex' && !path.isAbsolute(file)) return null;

  const lifetime = new AbortController();
  const childEnv = Object.fromEntries(CLI_ENV_KEYS.filter(key => env[key] !== undefined).map(key => [key, env[key]]));
  const prompt = [
    'Disk Map viewer notification. A pending event may need your response in this chat.',
    'Use the disk-map skill to read the event with next --session and a short timeout. Handle it and use respond where the skill calls for a reply.',
    'If there is no pending event, end this wake turn. For cleanup, follow the existing viewer confirmation flow.',
    'Disk Map session file path (JSON string): ' + JSON.stringify(sessionFile),
  ].join('\n');

  const invoke = (args, timeout) => run(file, args, { env: childEnv, signal: lifetime.signal, timeout });

  return {
    async check() {
      if (lifetime.signal.aborted) return false;
      try {
        const help = await invoke(['queue', '--help'], PROBE_TIMEOUT_MS);
        return !lifetime.signal.aborted && help.ok &&
          ['--thread', '--message', '--resume'].every(flag => help.stdout.includes(flag));
      } catch {
        return false;
      }
    },

    async wake() {
      if (lifetime.signal.aborted) throw new Error('The Codex wake relay is closed.');
      // Codex's normal local startup can bring up the queue transport when the user's wake request needs it.
      const result = await invoke(['queue', '--thread', threadId, '--message', prompt, '--resume'], QUEUE_TIMEOUT_MS);
      // Queue may exit successfully with a warning that resuming the chat failed.
      if (result.ok) return;
      if (result.interrupted) throw Object.assign(new Error('Codex wake delivery is unconfirmed.'), { code: 'wake-unconfirmed' });
      throw new Error('Codex could not queue the wake request.');
    },

    close() {
      lifetime.abort();
    },
  };
}
