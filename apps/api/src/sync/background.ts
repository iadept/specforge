import type { ApiError, SyncResultDto } from '@specforge/shared';
import { HttpError } from '../errors.js';

// Project Sync runs in the background: the click is answered right away, the client polls the sync status.
// One sync per project at a time; the outcome of the last one is kept for the status. Kept in memory of this API process.
const running = new Map<string, Promise<void>>();
const outcomes = new Map<string, { lastResult: SyncResultDto | null; lastError: ApiError | null }>();

export const isProjectSyncing = (spaceId: string) => running.has(spaceId);

export const lastProjectSync = (spaceId: string) => outcomes.get(spaceId) ?? { lastResult: null, lastError: null };

// Starts a sync unless one is already running. Errors other than HttpError are logged and shown as a generic one.
export function syncProjectInBackground(spaceId: string, run: () => Promise<SyncResultDto>, onError: (err: unknown) => void) {
  if (running.has(spaceId)) return;
  outcomes.delete(spaceId);
  // Deferred a tick: the sync is registered as running before any of it runs.
  const done = Promise.resolve().then(async () => {
    try {
      outcomes.set(spaceId, { lastResult: await run(), lastError: null });
    } catch (err) {
      if (!(err instanceof HttpError)) onError(err);
      const error = err instanceof HttpError ? { error: err.code, message: err.message } : { error: 'internal', message: 'Internal error' };
      outcomes.set(spaceId, { lastResult: null, lastError: error });
    } finally {
      running.delete(spaceId);
    }
  });
  running.set(spaceId, done);
}

// Done pushes main to git too: it waits for a running project sync so the two don't race on the branch.
export async function projectSyncDone(spaceId: string) {
  await running.get(spaceId);
}

export async function allProjectSyncsDone() {
  await Promise.all(running.values());
}
