const QuillSnippetInput = (() => {
  function listen(isSiteDisabled) {
    let snippets = new Map();
    let expandingSnippet = false;
    let selectedPlaceholder = null;

    QuillPageSettings.ready((items) => {
      snippets = QuillSnippets.fromStorage(items);
    });
    QuillPageSettings.onChange((changes, items) => {
      if (items && Object.keys(changes).some((key) => key.startsWith(QuillSnippets.PREFIX))) {
        snippets = QuillSnippets.fromStorage(items);
      }
    });
    document.addEventListener("input", handleSnippetInput, true);

    // Only a single typed character counts, so pastes, undo and Quill's own
    // insertions can't expand anything.
    function handleSnippetInput(event) {
      if (!event.isTrusted || isSiteDisabled() || expandingSnippet) return;
      if (event.inputType !== "insertText" || event.isComposing || event.data?.length !== 1) return;

      selectedPlaceholder = null;
      // Most people have no snippets; then a keystroke needs no further work.
      if (!snippets.size) return;
      const element = QuillEditors.getDeepActiveElement(document);
      if (!QuillEditors.isTextInput(element)) return;

      // Wait for the page's own handlers to process the keystroke first.
      setTimeout(() => {
        if (!isSiteDisabled() && QuillEditors.getDeepActiveElement(document) === element) expandSnippet(element);
      }, 0);
    }

    function expandSnippet(element) {
      const snapshot = snippetSnapshot(element);
      if (!snapshot) return;
      const body = snippets.get(snapshot.originalText);

      expandingSnippet = true;
      try {
        if (!QuillEditors.applyRefinedText(snapshot, body).ok) return;
      } finally {
        expandingSnippet = false;
      }

      // shortcut: placeholder selection in inputs and textareas only; extend to
      // contenteditable if a snippet with [brackets] is used in a rich editor.
      const placeholder = body.match(/\[[^\]\n]*\]/);
      if (!placeholder || snapshot.kind !== "input") return;
      const start = element.value.indexOf(placeholder[0], snapshot.start);
      if (start < 0) return;
      selectedPlaceholder = placeholder[0];
      element.setSelectionRange(start, start + placeholder[0].length);
    }

    // A snapshot covering the shortcut just before the caret, or null.
    function snippetSnapshot(element) {
      if (element.isContentEditable) {
        const selection = QuillEditors.getSelectionFor(element);
        const node = selection?.focusNode;
        if (!selection?.isCollapsed || node?.nodeType !== Node.TEXT_NODE || !element.contains(node)) return null;

        const end = selection.focusOffset;
        const trigger = QuillSnippets.findTrigger(node.data.slice(0, end), snippets.keys());
        if (!trigger) return null;

        const range = document.createRange();
        range.setStart(node, end - trigger.length);
        range.setEnd(node, end);
        return QuillEditors.createSelectionSnapshot(element, trigger, range);
      }

      // Email inputs report no caret position, so they are skipped.
      const end = element.selectionStart;
      if (!Number.isInteger(end) || element.selectionEnd !== end) return null;
      const trigger = QuillSnippets.findTrigger(element.value.slice(0, end), snippets.keys());
      if (!trigger) return null;
      return { kind: "input", element, originalText: trigger, start: end - trigger.length, end };
    }

    return (text) => text === selectedPlaceholder;
  }

  return Object.freeze({ listen });
})();
