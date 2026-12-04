'use strict';

// Wybór sesji do odpytania metadanych (lsof/ps) i ograniczona współbieżność.
// Czyste funkcje - bez Electrona, testowane osobno.

const BACKGROUND_MIN_INTERVAL_MS = 3_000;
const BACKGROUND_BATCH_SIZE = 4;
const BACKGROUND_CONCURRENCY = 4;

// Sesje w tle: round-robin wg najstarszego ostatniego odpytania; do batchSize
// sesji na tik, każda najwcześniej po minIntervalMs od poprzedniego odpytania.
function selectBackgroundSessions(sessionIds, activeSessionId, lastPolledAt, now, {
  minIntervalMs = BACKGROUND_MIN_INTERVAL_MS,
  batchSize = BACKGROUND_BATCH_SIZE
} = {}) {
  return sessionIds
    .filter((id) => id !== activeSessionId)
    .map((id) => ({ id, at: lastPolledAt.get(id) ?? -Infinity }))
    .filter(({ at }) => now - at >= minIntervalMs)
    .sort((a, b) => a.at - b.at)
    .slice(0, Math.max(0, batchSize))
    .map(({ id }) => id);
}

// Jak Promise.all(items.map(fn)), ale co najwyżej `limit` wywołań naraz.
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

module.exports = {
  BACKGROUND_MIN_INTERVAL_MS,
  BACKGROUND_BATCH_SIZE,
  BACKGROUND_CONCURRENCY,
  selectBackgroundSessions,
  mapWithConcurrency
};
