/* Start: read the saved state, then draw. Everything above only defines things
   or adds listeners. */
async function boot() {
  await loadStore();
  bootDone = true;
  claimStore();
  render();
  switchView(currentView);
  emit("boot");
}
globalThis.forgepilotReady = boot();
