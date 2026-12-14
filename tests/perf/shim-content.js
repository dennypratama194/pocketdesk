// Benchmark instrumentation. tests/perf/bench.js loads it before Pocketdesk's
// content scripts in a throwaway copy of the extension, never in a real build.
// It runs in the content scripts' isolated world, so it sees only Pocketdesk's
// own listeners, timers and storage calls, never the page's.
(() => {
  if (globalThis.__pdBench) return;
  const stats = (globalThis.__pdBench = {
    top: window === window.top,
    storage: {},
    storageEvents: { listeners: 0, invocations: { sync: 0, local: 0, session: 0, managed: 0 } },
    messages: { listeners: 0, invocations: 0 },
    // Listeners on window and document stay for the life of the page.
    pageListeners: { active: 0, types: {} },
    handlers: {}, // event type -> { n, ms } spent in Pocketdesk handlers
    timers: { timeout: 0, interval: 0, raf: 0, fired: 0, ms: 0 },
  });
  const now = () => performance.now();

  const wrappers = new WeakMap();
  const registered = new WeakMap();
  const capture = (options) => (typeof options === "boolean" ? options : Boolean(options?.capture));
  function wrapperFor(listener, type, useCapture) {
    let byKey = wrappers.get(listener);
    if (!byKey) wrappers.set(listener, (byKey = new Map()));
    const key = `${type}|${useCapture}`;
    if (!byKey.has(key)) {
      byKey.set(key, function (event) {
        const start = now();
        try {
          return listener.call(this, event);
        } finally {
          const bucket = (stats.handlers[type] ||= { n: 0, ms: 0 });
          bucket.n += 1;
          bucket.ms += now() - start;
        }
      });
    }
    return byKey.get(key);
  }
  const isPage = (target) => target === window || target === document;
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (typeof listener !== "function" || options?.once) return add.call(this, type, listener, options);
    const wrapped = wrapperFor(listener, type, capture(options));
    let set = registered.get(this);
    if (!set) registered.set(this, (set = new Set()));
    if (!set.has(wrapped) && isPage(this)) {
      stats.pageListeners.active += 1;
      stats.pageListeners.types[type] = (stats.pageListeners.types[type] || 0) + 1;
    }
    set.add(wrapped);
    return add.call(this, type, wrapped, options);
  };
  EventTarget.prototype.removeEventListener = function (type, listener, options) {
    if (typeof listener !== "function") return remove.call(this, type, listener, options);
    const wrapped = wrappers.get(listener)?.get(`${type}|${capture(options)}`);
    if (!wrapped) return remove.call(this, type, listener, options);
    if (registered.get(this)?.delete(wrapped) && isPage(this)) {
      stats.pageListeners.active -= 1;
      stats.pageListeners.types[type] -= 1;
    }
    return remove.call(this, type, wrapped, options);
  };

  const timed = (callback) => function (...args) {
    const start = now();
    try {
      return callback.apply(this, args);
    } finally {
      stats.timers.fired += 1;
      stats.timers.ms += now() - start;
    }
  };
  const { setTimeout: timeout, setInterval: interval, requestAnimationFrame: raf } = globalThis;
  globalThis.setTimeout = (callback, ...rest) => {
    stats.timers.timeout += 1;
    return timeout(typeof callback === "function" ? timed(callback) : callback, ...rest);
  };
  globalThis.setInterval = (callback, ...rest) => {
    stats.timers.interval += 1;
    return interval(typeof callback === "function" ? timed(callback) : callback, ...rest);
  };
  globalThis.requestAnimationFrame = (callback) => {
    stats.timers.raf += 1;
    return raf(timed(callback));
  };

  for (const area of ["sync", "local"]) {
    for (const method of ["get", "set", "remove"]) {
      const original = chrome.storage?.[area]?.[method];
      if (typeof original !== "function") continue;
      chrome.storage[area][method] = function (...args) {
        const key = `${area}.${method}`;
        stats.storage[key] = (stats.storage[key] || 0) + 1;
        return original.apply(this, args);
      };
    }
  }

  function countEvent(event, onCall, counter) {
    if (!event?.addListener) return;
    const original = event.addListener;
    event.addListener = function (listener) {
      counter();
      return original.call(this, function (...args) {
        onCall(...args);
        return listener.apply(this, args);
      });
    };
  }
  const storageListener = () => { stats.storageEvents.listeners += 1; };
  countEvent(chrome.storage?.onChanged, (_changes, area) => { stats.storageEvents.invocations[area] += 1; }, storageListener);
  for (const area of ["sync", "local", "session"]) {
    countEvent(chrome.storage?.[area]?.onChanged, () => { stats.storageEvents.invocations[area] += 1; }, storageListener);
  }
  countEvent(chrome.runtime?.onMessage, () => { stats.messages.invocations += 1; }, () => { stats.messages.listeners += 1; });
})();
