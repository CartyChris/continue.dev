/* ----- welcome ----- */
on("startBtn", "click", () => {
  $("#welcome").remove();
  localStorage.setItem(storeKey + "-welcomed", "1");
  buzz(20);
});
if (localStorage.getItem(storeKey + "-welcomed") || localStorage.getItem(legacyKey + "-welcomed")) $("#welcome")?.remove();

/* ----- PWA manifest (runtime-generated) ----- */
try {
  const manifest = {
    name: "ForgePilot Local",
    short_name: "ForgePilot",
    display: "standalone",
    background_color: "#060812",
    theme_color: "#080b16",
    start_url: ".",
    icons: [
      { src: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#22d3ee"/></linearGradient></defs><rect width="100" height="100" rx="24" fill="url(#g)"/><text x="50" y="66" font-size="52" text-anchor="middle" fill="white" font-family="system-ui">F</text></svg>'), sizes: "any", type: "image/svg+xml" },
    ],
  };
  const link = document.createElement("link");
  link.rel = "manifest";
  link.href = URL.createObjectURL(new Blob([JSON.stringify(manifest)], { type: "application/json" }));
  document.head.appendChild(link);
} catch (_) {}

/* ----- boot ----- */
document.body.dataset.theme = state.settings.theme;
document.body.classList.toggle("no-anim", !state.settings.animations);
render();
addMsg(
  "ai",
  "👋 **ForgePilot Local v2.0** — the full Continue.dev feature set, rebuilt iPhone-first.\n\n" +
    "• Modes: **Chat / Plan / Edit / Agent** — Agent has real tool-calling (read/write/search/delete files)\n" +
    "• Type **/** for commands, **@** to attach files & docs\n" +
    "• 🎙️ voice input · 🌊 streaming · ⏹ stop · 📳 haptics · 👁️ HTML preview · 🎨 syntax highlighting\n" +
    "• Your API key stays memory-only unless you opt in. Swipe left/right to change views.",
  { open: false, ephemeral: true }
);
