/* Swiping between views, and room for the phone keyboard. */
const gestureBlocked =
  "input, textarea, select, button, a, label, pre, code, table, summary, " +
  "canvas, iframe, [contenteditable], [role=tablist], .tabs, .editor-wrap, " +
  ".diff, .assistant";
/** True when a sideways drag on `node` scrolls it or something around it. */
function gestureScrolls(node) {
  for (let el = node; el && el !== document.body; el = el.parentElement)
    if (
      el.scrollWidth > el.clientWidth + 1 &&
      /auto|scroll/.test(getComputedStyle(el).overflowX)
    )
      return true;
  return false;
}
{
  const edge = 24; // the browser's own back swipe starts there
  const passive = { passive: true };
  let start = null;
  on("#workspacePanel", "touchstart", startSwipe, passive);
  on("#workspacePanel", "touchend", endSwipe, passive);
  on("#workspacePanel", "touchcancel", () => (start = null), passive);
  function startSwipe(event) {
    start = null;
    const { clientX: x, clientY: y } = event.touches[0];
    if (event.touches.length > 1) return;
    if (x < edge || x > window.innerWidth - edge) return;
    if (event.target.closest(gestureBlocked)) return;
    if (gestureScrolls(event.target)) return;
    start = { x, y, at: Date.now() };
  }
  function endSwipe(event) {
    if (!start) return;
    const { x, y, at } = start;
    start = null;
    const dx = event.changedTouches[0].clientX - x;
    const dy = event.changedTouches[0].clientY - y;
    // A slow drag selects text.
    if (Date.now() - at > 700) return;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    const next = shellViews[shellViews.indexOf(currentView) - Math.sign(dx)];
    if (next) switchView(next);
  }
}

/* iOS lays the keyboard over the page, so the page is told how tall it is. */
{
  const viewport = window.visualViewport;
  const measure = () => {
    const covered = window.innerHeight - viewport.height - viewport.offsetTop;
    // A page that is zoomed in is smaller too, but has no keyboard.
    const open = covered > 60 && viewport.scale <= 1.01;
    document.documentElement.style.setProperty(
      "--kb",
      open ? `${Math.round(covered)}px` : "0px",
    );
    document.body.classList.toggle("kb-open", open);
  };
  on(viewport, "resize", measure);
  on(viewport, "scroll", measure);
}
