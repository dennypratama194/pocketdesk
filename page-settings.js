// Settings for every content-script feature: one chrome.storage.sync read per
// frame, and one change listener, instead of one of each per feature.
const QuillPageSettings = (() => {
  let items = null;
  const waiting = [];
  const watchers = [];

  chrome.storage.sync.get(null, (all) => {
    items = all || {};
    for (const callback of waiting.splice(0)) callback(items);
  });

  chrome.storage.sync.onChanged.addListener((changes) => {
    if (items) {
      for (const [key, change] of Object.entries(changes)) {
        if ("newValue" in change) items[key] = change.newValue;
        else delete items[key];
      }
    }
    for (const callback of watchers) callback(changes, items);
  });

  return Object.freeze({
    // Runs once the settings have loaded, with every stored item.
    ready(callback) {
      if (items) callback(items);
      else waiting.push(callback);
    },
    // Runs on every change with the changed keys and all items (null until loaded).
    onChange(callback) {
      watchers.push(callback);
    },
  });
})();
