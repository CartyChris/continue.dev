/* ----- quick actions & sheets ----- */
$$(".quick").forEach((b) =>
  b.addEventListener("click", () => {
    const q = b.dataset.quick;
    buzz(10);
    if (q === "newchat") clearChat();
    else if (q === "html") { addMsg("user", "Generate a complete, impressive single-file HTML5 game or app, iPhone-friendly."); send("Generate a complete, polished single-file HTML5 game or interactive app that works great on iPhone (touch controls, viewport-fit, safe areas). Output the full HTML in one code block so I can preview it."); }
    else if (q === "agent") { state.mode = "agent"; save(); render(); showAssistant(true); $("#prompt").focus(); }
    else if (q === "arena") switchView("arena");
    else if (q === "import") $("#importFile").click();
    else if (q === "preview") previewHtml();
    else if (q === "share") shareChat();
    else if (q === "rules") switchView("docs");
  })
);
const actionSheetItems = () => [
  { icon: "＋", label: "New chat", run: clearChat },
  { icon: "📄", label: "New file", run: newFile },
  { icon: "🌐", label: "Generate HTML app", run: () => { addMsg("user", "Generate an HTML app"); send("Generate a complete, polished single-file HTML5 app, iPhone-friendly. Output the full HTML in one code block."); } },
  { icon: "👁️", label: "Preview HTML", run: previewHtml },
  { icon: "🥊", label: "Compare models (Arena)", run: () => switchView("arena") },
  { icon: "🤖", label: "Agent mode", run: () => { state.mode = "agent"; save(); render(); showAssistant(true); } },
  { icon: "📤", label: "Share chat", run: shareChat },
  { icon: "📎", label: "Import workspace", run: () => $("#importFile").click() },
  { icon: "🧾", label: "Export Continue config", run: exportConfig },
  { icon: "🔎", label: "Detect local models", run: detectLocal },
];
on("plusBtn", "click", () => openSheet(actionSheetItems()));
on("mobilePlus", "click", () => openSheet(actionSheetItems()));
on("actionSheet", "click", (e) => { if (e.target.id === "actionSheet") closeSheet(); });

/* ----- swipe navigation (iOS gesture) ----- */
let touchX = null, touchY = null;
const ws = $("#workspacePanel");
ws.addEventListener("touchstart", (e) => {
  if (e.target.closest("textarea, input, select, .scroll, .assistant, pre, button")) return;
  touchX = e.touches[0].clientX;
  touchY = e.touches[0].clientY;
}, { passive: true });
ws.addEventListener("touchend", (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  const dy = e.changedTouches[0].clientY - touchY;
  touchX = null;
  if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6) {
    const i = views.indexOf(currentView);
    switchView(views[(i + (dx < 0 ? 1 : views.length - 1)) % views.length]);
  }
}, { passive: true });

/* ----- assistant swipe-down to dismiss (iOS sheet gesture) ----- */
let asY = null;
const aHead = $(".assistant-head");
aHead.addEventListener("touchstart", (e) => { asY = e.touches[0].clientY; }, { passive: true });
aHead.addEventListener("touchend", (e) => {
  if (asY === null) return;
  if (e.changedTouches[0].clientY - asY > 60) showAssistant(false);
  asY = null;
}, { passive: true });

/* ----- pull-to-refresh on models list ----- */
let ptY = null;
const ms = $("#modelsScroll");
ms.addEventListener("touchstart", (e) => { if (ms.scrollTop <= 0) ptY = e.touches[0].clientY; }, { passive: true });
ms.addEventListener("touchend", (e) => {
  if (ptY === null) return;
  if (e.changedTouches[0].clientY - ptY > 90 && ms.scrollTop <= 0) {
    toast("Refreshing catalog…");
    loadCatalog().catch((err) => toast("Catalog error: " + err.message));
  }
  ptY = null;
}, { passive: true });

/* ----- iOS keyboard handling via visualViewport ----- */
if (window.visualViewport) {
  const onResizeVV = () => {
    const kb = Math.max(0, window.innerHeight - window.visualViewport.height - (window.visualViewport.offsetTop || 0));
    document.documentElement.style.setProperty("--kb", kb > 60 ? kb + "px" : "0px");
    if (kb > 60) setTimeout(scrollMsgs, 60);
  };
  window.visualViewport.addEventListener("resize", onResizeVV);
  window.visualViewport.addEventListener("scroll", onResizeVV);
}

/* ----- global shortcuts ----- */
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); showAssistant(true); $("#prompt").focus(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") { e.preventDefault(); switchView("workspace"); }
  if (e.key === "Escape" && !$("#actionSheet").classList.contains("hidden")) closeSheet();
});
