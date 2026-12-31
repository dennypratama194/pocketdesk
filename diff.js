(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.QuillDiff = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const DIFF_ADDED_STYLE = "background:var(--pd-added-bg);color:var(--pd-added);border-radius:3px;padding:0 2px;font-weight:700;";
  const DIFF_DELETED_STYLE = "color:var(--pd-faint);text-decoration:line-through;";
  const MAX_LCS_CELLS = 4_000_000;

  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  // Words and punctuation are separate tokens, so adding a comma highlights the
  // comma instead of the whole word. Each token remembers whether whitespace
  // followed it so the rendered diff keeps the original spacing.
  const TOKEN_PATTERN = /\n|[\p{L}\p{N}][\p{L}\p{N}\p{M}'’_-]*|[^\s]/gu;

  function tokenizeWithSpacing(text) {
    const source = String(text);
    const tokens = [];
    for (const match of source.matchAll(TOKEN_PATTERN)) {
      const value = match[0];
      const next = source[match.index + value.length];
      tokens.push({ value, start: match.index, end: match.index + value.length, space: value !== "\n" && next !== undefined && /[^\S\n]/.test(next) });
    }
    return tokens;
  }

  function tokenizeForDiff(text) {
    return tokenizeWithSpacing(text).map((token) => token.value);
  }

  function renderPlainRefined(refined) {
    return String(refined)
      .split("\n")
      .map((line) =>
        line
          .split(/\s+/)
          .filter(Boolean)
          .map((word) => `<span>${escapeHTML(word)} </span>`)
          .join("")
      )
      .join("<br>");
  }

  // lcs[i][j] is the length of the longest common run of a[i..] and b[j..].
  function buildLcs(a, b) {
    const lcs = [];
    for (let i = 0; i <= a.length; i += 1) lcs.push(new Int32Array(b.length + 1));

    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        lcs[i][j] = a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    return lcs;
  }

  // The separate corrections that turn `original` into `refined`, as character
  // ranges in `original`. Whitespace-only differences are ignored.
  function buildHunks(original, refined) {
    const a = tokenizeWithSpacing(original);
    const b = tokenizeWithSpacing(refined);
    if (!a.length || !b.length || a.length * b.length > MAX_LCS_CELLS) return [];
    const lcs = buildLcs(a.map((t) => t.value), b.map((t) => t.value));

    const gaps = [];
    let i = 0;
    let j = 0;
    let gap = null;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i].value === b[j].value) {
        gap = null;
        i += 1;
        j += 1;
        continue;
      }
      if (!gap) gaps.push(gap = { i0: i, i1: i, j0: j, j1: j });
      if (j >= b.length || (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1])) gap.i1 = ++i;
      else gap.j1 = ++j;
    }

    const merged = [];
    for (const next of gaps) {
      // A pure insertion or deletion borrows a neighbouring word, so there is
      // something to underline and click.
      if (next.i0 === next.i1 || next.j0 === next.j1) {
        if (next.i0 > 0 && next.j0 > 0) {
          next.i0 -= 1;
          next.j0 -= 1;
        } else {
          next.i1 += 1;
          next.j1 += 1;
        }
      }
      const last = merged[merged.length - 1];
      if (last && next.i0 <= last.i1) {
        last.i1 = Math.max(last.i1, next.i1);
        last.j1 = Math.max(last.j1, next.j1);
      } else {
        merged.push(next);
      }
    }

    return merged
      .filter((h) => h.i1 > h.i0 && h.j1 > h.j0)
      .map((h) => ({
        start: a[h.i0].start,
        end: a[h.i1 - 1].end,
        replacement: String(refined).slice(b[h.j0].start, b[h.j1 - 1].end),
      }))
      .filter((h) => !(String(original).slice(h.start, h.end) + h.replacement).includes("\n"));
  }

  // The smallest edits that turn `original` into `refined`, as character ranges in
  // `original`. Unlike hunks they include whitespace, and never cover a word that
  // stays. Null when the texts are too long to compare.
  function buildEdits(original, refined) {
    const a = tokenizeWithSpacing(original);
    const b = tokenizeWithSpacing(refined);
    if (a.length * b.length > MAX_LCS_CELLS) return null;
    const lcs = buildLcs(a.map((t) => t.value), b.map((t) => t.value));

    const edits = [];
    const same = (x, y) => x === y && !/[\uD800-\uDFFF]/.test(x); // never cuts an emoji in half
    const compare = (start, end, from, to) => {
      while (start < end && from < to && same(original[start], refined[from])) {
        start += 1;
        from += 1;
      }
      while (start < end && from < to && same(original[end - 1], refined[to - 1])) {
        end -= 1;
        to -= 1;
      }
      const replacement = refined.slice(from, to);
      if (original.slice(start, end) !== replacement) edits.push({ start, end, replacement });
    };
    let aEnd = 0;
    let bEnd = 0;
    const pair = (before, after) => {
      compare(aEnd, before.start, bEnd, after.start);
      compare(before.start, before.end, after.start, after.end);
      aEnd = before.end;
      bEnd = after.end;
    };

    let i = 0;
    let j = 0;
    let i0 = 0;
    let j0 = 0;
    // Neighbouring changed words are matched one to one when their number is
    // equal, so each keeps its own formatting.
    const pairChanged = () => {
      if (i - i0 === j - j0) while (i0 < i) pair(a[i0++], b[j0++]);
    };
    while (i < a.length && j < b.length) {
      if (a[i].value === b[j].value) {
        pairChanged();
        pair(a[i], b[j]);
        i0 = i += 1;
        j0 = j += 1;
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        i += 1;
      } else {
        j += 1;
      }
    }
    i = a.length;
    j = b.length;
    pairChanged();
    compare(aEnd, original.length, bEnd, refined.length);
    return edits;
  }

  function buildDiffHTML(original, refined) {
    const aTokens = tokenizeWithSpacing(original);
    const bTokens = tokenizeWithSpacing(refined);
    const a = aTokens.map((token) => token.value);
    const b = bTokens.map((token) => token.value);
    const n = a.length;
    const m = b.length;

    if (n * m > MAX_LCS_CELLS) {
      return renderPlainRefined(refined);
    }

    const lcs = buildLcs(a, b);

    let html = "";
    const emit = (token, kind) => {
      if (token.value === "\n") {
        if (kind !== "del") html += "<br>";
        return;
      }

      const text = escapeHTML(token.value);
      const space = token.space ? " " : "";
      if (kind === "same") {
        html += `<span>${text}${space}</span>`;
      } else if (kind === "add") {
        html += `<span style="${DIFF_ADDED_STYLE}">${text}</span>${space}`;
      } else {
        html += `<span style="${DIFF_DELETED_STYLE}">${text}</span>${space}`;
      }
    };

    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        emit(bTokens[j], "same");
        i += 1;
        j += 1;
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        emit(aTokens[i], "del");
        i += 1;
      } else {
        emit(bTokens[j], "add");
        j += 1;
      }
    }

    while (i < n) emit(aTokens[i++], "del");
    while (j < m) emit(bTokens[j++], "add");
    return html;
  }

  return Object.freeze({
    escapeHTML,
    tokenizeForDiff,
    buildDiffHTML,
    buildEdits,
    buildHunks,
  });
});

