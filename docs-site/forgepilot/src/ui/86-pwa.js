/* Installing, working offline, and noticing a new version. */
let pwaPrompt = null; // Chrome's own install dialog, once it offers one
on(window, "beforeinstallprompt", (event) => {
  event.preventDefault();
  pwaPrompt = event;
});
on(window, "appinstalled", () => {
  pwaPrompt = null;
});
function pwaInstallHelp() {
  if (matchMedia("(display-mode: standalone)").matches || navigator.standalone)
    return toast("ForgePilot is already installed.");
  if (pwaPrompt) {
    pwaPrompt.prompt();
    pwaPrompt = null; // it can be shown only once
    return undefined;
  }
  const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
  return ask({
    title: "Install ForgePilot",
    body: !/^https?:/.test(location.origin)
      ? "This page is open as a file. Open it from a web address to install it."
      : apple
        ? "In Safari, tap Share, then Add to Home Screen (on a Mac: Add to Dock)."
        : "Open your browser's menu and choose Install app or Add to Home screen.",
    buttons: [{ label: "OK", value: null, kind: "primary" }],
  });
}

/* Listens from the start: the news may come while the page still loads. */
try {
  on(navigator.serviceWorker, "message", (event) => {
    if (event.data?.type !== "forgepilot-new-version") return;
    toast("New version ready", {
      action: "Reload",
      run: async () => {
        await save(true);
        location.reload();
      },
    });
  });
} catch (_) {
  // A closed-off frame may not even look at navigator.serviceWorker.
}
const pwaCheckEvery = 30 * 60 * 1000;
async function pwaStart() {
  const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/;
  if (!navigator.serviceWorker) return;
  if (location.protocol !== "https:" && !local.test(location.origin)) return;
  try {
    const registration = await navigator.serviceWorker.register("sw.js");
    // An installed app stays open for days.
    let checked = Date.now();
    on(document, "visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - checked < pwaCheckEvery) return;
      checked = Date.now();
      registration.active?.postMessage({ type: "forgepilot-check" });
    });
  } catch (_) {
    // It still works, only not offline.
  }
}
when("boot", pwaStart);
