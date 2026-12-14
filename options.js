const { PREFIX, fromStorage, triggerError } = QuillSnippets;
const list = document.getElementById("list");
const template = document.getElementById("snippetTemplate");

// Each card saves on its own, so saving one never discards edits in another.
function addCard(trigger = "", body = "") {
  const form = template.content.firstElementChild.cloneNode(true);
  const { trigger: triggerInput, body: bodyInput, deleteButton } = form.elements;
  const output = form.querySelector("output");
  let savedTrigger = trigger;
  triggerInput.value = trigger;
  bodyInput.value = body;

  const report = (message, isError = false) => {
    output.textContent = message;
    output.className = isError ? "error" : "";
  };

  form.addEventListener("input", () => report(""));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const next = triggerInput.value.trim();
    try {
      const others = [...fromStorage(await chrome.storage.sync.get(null)).keys()]
        .filter((other) => other !== savedTrigger);
      const error = triggerError(next, others) || (bodyInput.value ? null : "Add some text first.");
      if (error) return report(error, true);

      await chrome.storage.sync.set({ [PREFIX + next]: bodyInput.value });
      if (savedTrigger && savedTrigger !== next) await chrome.storage.sync.remove(PREFIX + savedTrigger);
      savedTrigger = next;
      delete form.dataset.dirty;
      report("Saved.");
    } catch (error) {
      // Sync rejects items over 8 KB and more than about 100 KB in total.
      report(/QUOTA_BYTES|kQuotaBytes/.test(error.message)
        ? "Not saved: too long. Keep each snippet under about 8,000 characters."
        : `Not saved: ${error.message}`, true);
    }
  });

  deleteButton.addEventListener("click", async () => {
    if (savedTrigger) {
      if (!confirm(`Delete ${savedTrigger}?`)) return;
      await chrome.storage.sync.remove(PREFIX + savedTrigger);
    }
    form.remove();
  });

  list.append(form);
  return form;
}

document.getElementById("addButton").addEventListener("click", () => {
  addCard().elements.trigger.focus();
});

window.addEventListener("beforeunload", (event) => {
  const unsaved = [...list.children].some((form) => form.dataset.dirty);
  if (unsaved) event.preventDefault();
});

list.addEventListener("input", (event) => { event.target.form.dataset.dirty = "1"; });

chrome.storage.sync.get(null).then((items) => {
  for (const [trigger, body] of fromStorage(items)) addCard(trigger, body);
  // The popup's "Add snippet" lands here with a blank card ready to type in.
  if (location.hash === "#new") addCard().elements.trigger.focus();
});
