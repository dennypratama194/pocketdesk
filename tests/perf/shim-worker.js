// Benchmark instrumentation for the service worker, loaded first by a
// throwaway copy of background.js. Counts the storage operations each worker
// start makes in its first second, and leaves them in storage.session (which
// it does not count) so the benchmark can read them after a restart.
(() => {
  const stats = (self.__pdBenchWorker = { startedAt: Date.now(), storage: {} });
  for (const area of ["sync", "local"]) {
    for (const method of ["get", "set", "remove", "setAccessLevel"]) {
      const original = chrome.storage[area][method];
      if (typeof original !== "function") continue;
      chrome.storage[area][method] = function (...args) {
        const key = `${area}.${method}`;
        stats.storage[key] = (stats.storage[key] || 0) + 1;
        return original.apply(this, args);
      };
    }
  }
  setTimeout(() => {
    chrome.storage.session.set({ [`benchWorker:${stats.startedAt}`]: { ...stats.storage } });
  }, 1000);
})();
