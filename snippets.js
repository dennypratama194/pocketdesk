// Text snippets: typing a shortcut such as /intro expands to saved text.
// One chrome.storage.sync key per snippet, because sync caps each item at 8 KB.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.QuillSnippets = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const PREFIX = "snippet:";

  // { "snippet:/intro": "Hi", model: "..." } -> Map { "/intro" => "Hi" }
  function fromStorage(items) {
    return new Map(
      Object.entries(items || {})
        .filter(([key]) => key.startsWith(PREFIX))
        .map(([key, body]) => [key.slice(PREFIX.length), body])
    );
  }

  // A shortcut only counts at the start of the text or after whitespace, so
  // "example.com/signup" never fires "/sig".
  function findTrigger(textBeforeCaret, triggers) {
    for (const trigger of triggers) {
      if (!textBeforeCaret.endsWith(trigger)) continue;
      const previous = textBeforeCaret.charAt(textBeforeCaret.length - trigger.length - 1);
      if (!previous || /\s/.test(previous)) return trigger;
    }
    return null;
  }

  // Returns an error message, or null when the shortcut can be saved. One
  // shortcut must not start another: the shorter would always fire first.
  function triggerError(trigger, others) {
    if (trigger.length < 2 || /\s/.test(trigger)) {
      return "Use at least 2 characters and no spaces, for example /intro.";
    }
    for (const other of others) {
      if (other === trigger) return `${trigger} already exists.`;
      if (other.startsWith(trigger) || trigger.startsWith(other)) {
        return `${trigger} clashes with ${other}: the shorter one would always expand first.`;
      }
    }
    return null;
  }

  return Object.freeze({ PREFIX, fromStorage, findTrigger, triggerError });
});
