// Page-side scrolling and temporary styles for a single capture.
(function () {
  const MAX_IMAGE_HEIGHT = 32000;
  const MAX_WARMUP_MS = 10000;
  const IDLE_TIMEOUT_MS = 20000;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function planScroll(pageHeight, viewHeight) {
    if (!Number.isFinite(viewHeight) || viewHeight <= 0) throw new Error("The page has no visible viewport.");
    const last = Math.max(0, pageHeight - viewHeight);
    const offsets = [];
    for (let y = 0; y < last; y += viewHeight) offsets.push(y);
    offsets.push(last);
    return offsets;
  }

  // App layouts (Upwork, Gmail) scroll a panel instead of the window.
  // shortcut: one panel per capture, at least half the viewport and fully on screen.
  function findScroller() {
    const root = document.scrollingElement || document.documentElement;
    let scroller = root;
    let hidden = root.scrollHeight - root.clientHeight;
    for (const element of document.querySelectorAll("*")) {
      const extra = element.scrollHeight - element.clientHeight;
      if (element === root || extra <= Math.max(1, hidden) ||
          element.clientWidth * element.clientHeight < window.innerWidth * window.innerHeight / 2) continue;
      // With a visible <html>, <body>'s overflow belongs to the window.
      if (element === document.body && getComputedStyle(document.documentElement).overflow === "visible") continue;
      if (!/auto|scroll|overlay/.test(getComputedStyle(element).overflowY)) continue;
      const box = element.getBoundingClientRect();
      if (box.top < -1 || box.bottom > window.innerHeight + 1) continue;
      scroller = element;
      hidden = extra;
    }
    return scroller;
  }

  function finishAnimations() {
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        // Endless animations can't be finished.
      }
    }
  }

  function listen() {
    // Injected only when the user starts the capture, and perhaps more than once
    // per page: listen once per running copy of the extension. A copy left
    // behind by an extension update reports itself as no longer running.
    if (window !== window.top || globalThis.pocketdeskCaptureReady?.()) return;
    const runtime = chrome.runtime;
    globalThis.pocketdeskCaptureReady = () => Boolean(runtime?.id);
    let active = null;

    function restore(session) {
      if (active !== session) return;
      active = null;
      clearTimeout(session.timer);
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== session.sheet);
      for (const undo of session.undo.reverse()) undo();
      session.scroller?.scrollTo({ top: session.top, behavior: "instant" });
      window.scrollTo({ left: session.x, top: session.y, behavior: "instant" });
    }

    function refreshTimeout(session) {
      clearTimeout(session.timer);
      session.timer = setTimeout(() => restore(session), IDLE_TIMEOUT_MS);
    }

    function requireActive(session) {
      if (active !== session) throw new Error("Capture was interrupted.");
    }

    function override(session, element, property, value) {
      const before = element.style.getPropertyValue(property);
      const priority = element.style.getPropertyPriority(property);
      element.style.setProperty(property, value, "important");
      session.undo.push(() => {
        // Leave changes the site made while capture was running in place.
        if (element.style.getPropertyValue(property) === value &&
            element.style.getPropertyPriority(property) === "important") {
          element.style.setProperty(property, before, priority);
        }
      });
    }

    async function start(id) {
      if (active) throw new Error("A capture is already running on this page.");
      const session = { id, x: window.scrollX, y: window.scrollY, undo: [], fixed: [] };
      active = session;
      refreshTimeout(session);
      try {
        const scroller = findScroller();
        const isWindow = scroller === (document.scrollingElement || document.documentElement);
        session.scroller = scroller;
        session.top = scroller.scrollTop;
        if (!isWindow) window.scrollTo({ left: session.x, top: 0, behavior: "instant" });
        // Not overflow: hidden, which can turn <body> into its own one-screen scroll box.
        override(session, scroller, "scrollbar-width", "none");
        override(session, scroller, "scroll-snap-type", "none");
        if (scroller.clientHeight <= 0) throw new Error("The page has no visible viewport.");

        // Shorten CSS transitions triggered by scrolling without seeking or
        // finishing the page's existing animations.
        session.sheet = new CSSStyleSheet();
        session.sheet.replaceSync("* { transition-duration: 0s !important; transition-delay: 0s !important; }");
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, session.sheet];

        // The image is the viewport plus whatever the scroller keeps out of sight.
        const around = isWindow ? 0 : window.innerHeight - scroller.clientHeight;
        const maxHeight = Math.floor(MAX_IMAGE_HEIGHT / window.devicePixelRatio) - around;
        const deadline = Date.now() + MAX_WARMUP_MS;
        for (let y = 0; y < Math.min(scroller.scrollHeight, maxHeight) && Date.now() < deadline; y += scroller.clientHeight) {
          scroller.scrollTo({ top: y, behavior: "instant" });
          await wait(150);
          requireActive(session);
          if (scroller.clientHeight <= 0) throw new Error("The page has no visible viewport.");
        }

        // Load images the scroll didn't reach in time, then wait for them.
        const images = [...document.images];
        for (const image of images) image.loading = "eager";
        await Promise.race([Promise.all(images.map((image) => image.decode().catch(() => {}))), wait(3000)]);
        requireActive(session);

        for (const element of document.querySelectorAll("*")) {
          const { position } = getComputedStyle(element);
          if (position === "sticky") override(session, element, "position", "static");
          if (position === "fixed") session.fixed.push(element);
        }

        const viewHeight = scroller.clientHeight;
        const height = Math.min(scroller.scrollHeight, maxHeight);
        const box = scroller.getBoundingClientRect();
        return {
          panel: isWindow ? null : {
            left: box.left + scroller.clientLeft,
            top: box.top + scroller.clientTop,
            width: scroller.clientWidth,
            height: viewHeight,
          },
          offsets: planScroll(height, viewHeight),
          height: Math.max(height, viewHeight) + around,
          viewHeight,
          viewWidth: window.innerWidth,
          truncated: scroller.scrollHeight > maxHeight,
        };
      } catch (error) {
        restore(session);
        throw error;
      }
    }

    async function scrollForShot(session, { y, hideFixed }) {
      if (hideFixed && session.fixed.length) {
        // Hiding a fixed wrapper of the scrolling panel would blank the panel.
        for (const element of session.fixed) {
          if (!element.contains(session.scroller)) override(session, element, "visibility", "hidden");
        }
        session.fixed = [];
      }
      session.scroller.scrollTo({ top: y, behavior: "instant" });
      await wait(250);
      finishAnimations();
      await wait(50);
      requireActive(session);
      return { y: session.scroller.scrollTop, viewHeight: session.scroller.clientHeight, viewWidth: window.innerWidth };
    }

    chrome.runtime.onMessage.addListener((message, _sender, reply) => {
      if (message?.type === "quill-capture-start") {
        start(message.id).then(reply, (error) => reply({ error: error.message }));
        return true;
      }
      if (!active || active.id !== message?.id) return;
      if (message.type === "quill-capture-scroll") {
        refreshTimeout(active);
        scrollForShot(active, message).then(reply, (error) => reply({ error: error.message }));
        return true;
      }
      if (message.type === "quill-capture-end") {
        restore(active);
        reply({});
      }
    });
  }

  if (typeof module === "object" && module.exports) module.exports = { planScroll };
  else listen();
})();
