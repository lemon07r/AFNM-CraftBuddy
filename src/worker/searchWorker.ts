/**
 * Self-contained search worker entry (webpack second compilation, inlined
 * into the main bundle as a string and instantiated from a Blob URL).
 *
 * Purity rule: imports only `src/optimizer/*`. React/MUI are webpack
 * externals that do not exist inside a worker, and `src/modContent/*` would
 * drag the game-integration layer in, so neither may appear here.
 *
 * Each depth pass runs in its own task so `cancel` or a replacement search can
 * be handled between passes. The client drops replies for stale epochs.
 */

import { CrossStepSearchCache } from '../optimizer/crossStepCache';
import {
  createSearchBackendSession,
  partitionRootSkillKeys,
  reviveSearchInput,
  type SearchWorkerRequest,
  type SearchWorkerResponse,
} from '../optimizer/searchBackend';

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<SearchWorkerRequest>) => void) | null;
  postMessage: (message: SearchWorkerResponse) => void;
};

// Per-instance cross-step cache: never shared with or merged into another
// worker's table (steering rule), scoped exactly like the sync backend's.
const crossStepCache = new CrossStepSearchCache();

let activeEpoch = 0;
let abortRequested = false;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function clearPendingTimer(): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}

workerScope.onmessage = (event: MessageEvent<SearchWorkerRequest>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') {
    return;
  }

  if (message.kind === 'probe') {
    workerScope.postMessage({ kind: 'probe', ok: true });
    return;
  }

  if (message.kind === 'cancel') {
    if (message.epoch === activeEpoch) {
      abortRequested = true;
    }
    return;
  }

  const { epoch, scope, partition, rootSkillKeys, input } = message;
  clearPendingTimer();
  activeEpoch = epoch;
  abortRequested = false;

  try {
    const revived = reviveSearchInput(input);
    const session = createSearchBackendSession({
      ...revived,
      searchConfig: {
        ...revived.searchConfig,
        transpositionCache: crossStepCache.tableFor(scope),
        rootSkillKeys:
          partition.of > 1
            ? partitionRootSkillKeys(
                rootSkillKeys,
                partition.index,
                partition.of,
              )
            : revived.searchConfig.rootSkillKeys,
        shouldAbort: () => abortRequested || activeEpoch !== epoch,
      },
    });

    const stepLoop = (): void => {
      if (activeEpoch !== epoch) return;
      pendingTimer = null;

      try {
        if (!abortRequested && session.step()) {
          pendingTimer = setTimeout(stepLoop, 0);
          return;
        }
        workerScope.postMessage({
          kind: 'result',
          epoch,
          result: session.finalize(),
        });
      } catch (error) {
        workerScope.postMessage({
          kind: 'error',
          epoch,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    };

    stepLoop();
  } catch (error) {
    workerScope.postMessage({
      kind: 'error',
      epoch,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
