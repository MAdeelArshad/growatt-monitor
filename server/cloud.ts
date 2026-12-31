import { setTimeout as sleep } from 'node:timers/promises';
import type { Store } from './store';
import type { SyncStatus } from './types';

const batchLimit = 200;
const intervalMs = 15_000;
const maximumRetryMs = 300_000;
const requestTimeoutMs = 10_000;

interface Destination {
  endpoint: string;
  publishableKey: string;
  token: string;
}

function destinationFrom(env: NodeJS.ProcessEnv): Destination | 'unconfigured' | 'config_error' {
  const project = env.SUPABASE_URL?.trim();
  const publishableKey = env.SUPABASE_PUBLISHABLE_KEY?.trim();
  const token = env.GROWATT_INGEST_TOKEN?.trim();
  if (!project && !publishableKey && !token) return 'unconfigured';
  if (!project || !publishableKey || !token || !/^[!-~]{64}$/.test(token) || !URL.canParse(project)) return 'config_error';
  const url = new URL(project);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    return 'config_error';
  }
  return {endpoint: url.origin + '/rest/v1/rpc/ingest_growatt_batch', publishableKey, token};
}

async function confirmsCount(response: Response, expected: number) {
  // The RPC returns a single integer (1–200). Limit bytes before buffering the reply.
  const reader = response.body?.getReader();
  if (!reader) return false;
  let body = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return JSON.parse(body) === expected;
      if (body.length + value.length > 32) {
        await reader.cancel();
        return false;
      }
      body += Buffer.from(value).toString('latin1');
    }
  } finally {
    reader.releaseLock();
  }
}

export class CloudSync {
  private readonly destination: ReturnType<typeof destinationFrom>;
  private failed = false;
  private controller?: AbortController;
  private worker?: Promise<void>;

  constructor(private readonly store: Store, env: NodeJS.ProcessEnv, private readonly request: typeof fetch = fetch) {
    this.destination = destinationFrom(env);
  }

  status(): SyncStatus {
    const pending = this.store.pendingCount();
    const lastSyncedAt = this.store.lastSyncedAt();
    let status: SyncStatus['status'];
    if (typeof this.destination === 'string') status = this.destination;
    else if (this.failed) status = 'error';
    else status = pending || !lastSyncedAt ? 'pending' : 'synced';
    return {status, pending, lastSyncedAt};
  }

  start(): void {
    if (this.controller || typeof this.destination === 'string') return;
    this.controller = new AbortController();
    this.worker = this.run(this.destination, this.controller.signal).finally(() => { this.controller = undefined; });
  }

  async stop(): Promise<void> {
    this.controller?.abort();
    await this.worker;
  }

  private async run(destination: Destination, signal: AbortSignal): Promise<void> {
    let retryAfter = intervalMs;
    while (!signal.aborted) {
      let wait = intervalMs;
      try {
        const count = await this.upload(destination, signal);
        this.failed = false;
        retryAfter = intervalMs;
        if (count === batchLimit) continue;
      } catch {
        if (signal.aborted) return;
        this.failed = true;
        wait = retryAfter;
        retryAfter = Math.min(2 * retryAfter, maximumRetryMs);
      }
      try {
        await sleep(wait, undefined, {signal});
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
  }

  private async upload(destination: Destination, stop: AbortSignal): Promise<number> {
    const batch = this.store.pendingBatch(batchLimit);
    if (!batch.length) return 0;
    const response = await this.request(destination.endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([stop, AbortSignal.timeout(requestTimeoutMs)]),
      headers: {
        'Content-Type': 'application/json',
        apikey: destination.publishableKey,
        'x-growatt-token': destination.token,
      },
      body: JSON.stringify({records: batch.map(({kind, payload}) => ({kind, payload}))}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Cloud ingestion failed.');
    }
    if (!await confirmsCount(response, batch.length)) throw new Error('Cloud ingestion count mismatch.');
    this.store.acknowledge(batch, new Date().toISOString());
    return batch.length;
  }
}
