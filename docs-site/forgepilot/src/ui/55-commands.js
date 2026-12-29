/* ---------- export / import / share ---------- */
function download(name, text, type = "application/json") {
  const blob = new Blob([text], { type });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function shareOrDownload(name, text, type = "application/json") {
  try {
    const file = new File([text], name, { type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
      return;
    }
  } catch (_) {}
  download(name, text, type);
}

/* ---------- slash commands & @ mentions ---------- */
const slashCommands = [
  { cmd: "/plan", desc: "Switch to Plan mode" },
  { cmd: "/agent", desc: "Switch to Agent mode" },
  { cmd: "/edit", desc: "Inline-edit the current file (diff review)" },
  { cmd: "/test", desc: "Generate tests for the current file" },
  { cmd: "/review", desc: "Code-review the current file" },
  { cmd: "/docs", desc: "Index a docs URL (@Docs)" },
  { cmd: "/share", desc: "Share/export the conversation" },
  { cmd: "/clear", desc: "Clear the conversation" },
  { cmd: "/help", desc: "List capabilities" },
];
function slashItems(prefix) {
  const items = [];
  if (prefix.startsWith("/")) {
    for (const c of slashCommands) if (c.cmd.startsWith(prefix)) items.push({ label: c.cmd, desc: c.desc, run: () => applySlash(c.cmd) });
  } else if (prefix.startsWith("@")) {
    const q = prefix.slice(1).toLowerCase();
    for (const f of Object.keys(state.files)) if (f.toLowerCase().includes(q)) items.push({ label: "@" + f, desc: "attach file", run: () => applyMention(f) });
    if ("code".includes(q)) items.push({ label: "@code", desc: "current file", run: () => applyMention("code") });
    for (const d of state.docs) if (d.url.toLowerCase().includes(q)) items.push({ label: "@" + d.url, desc: "docs", run: () => applyMention(d.url) });
  }
  return items.slice(0, 8);
}
function applyMention(name) {
  if (!state.ctx.includes(name)) state.ctx.push(name);
  const ta = $("#prompt");
  ta.value = ta.value.replace(/@[\w./-]*$/, "").trimEnd();
  save(); renderCtxChips(); ta.focus();
}
function applySlash(cmd) {
  const ta = $("#prompt");
  hideSlash();
  ta.value = "";
  if (cmd === "/plan") { state.mode = "plan"; save(); render(); toast("Plan mode"); }
  else if (cmd === "/agent") { state.mode = "agent"; save(); render(); toast("Agent mode"); }
  else if (cmd === "/edit") { runAiEdit(""); }
  else if (cmd === "/test") { const f = state.active; addMsg("user", `/test ${f}`); send(`Write a comprehensive test suite for ${f}. Output the full test file in one code block.`); }
  else if (cmd === "/review") { const f = state.active; addMsg("user", `/review ${f}`); send(`Review ${f} for bugs, security issues and style. Be specific with line references.`); }
  else if (cmd === "/docs") { switchView("docs"); setTimeout(() => $("#docsUrl").focus(), 120); }
  else if (cmd === "/share") { shareChat(); }
  else if (cmd === "/clear") { clearChat(); }
  else if (cmd === "/help") { addMsg("ai", slashCommands.map((c) => `**${c.cmd}** — ${c.desc}`).join("\n")); }
}
function hideSlash() { $("#slashMenu").classList.add("hidden"); }
function updateSlashMenu() {
  const v = $("#prompt").value;
  const m = v.match(/(^|\s)(\/[\w-]*|@[\w./-]*)$/);
  const menu = $("#slashMenu");
  if (!m) { hideSlash(); return; }
  const items = slashItems(m[2]);
  if (!items.length) { hideSlash(); return; }
  menu.innerHTML = items
    .map((it, i) => `<button data-i="${i}" class="${i === 0 ? "active" : ""}"><span>${esc(it.label)}</span><span class="muted">${esc(it.desc)}</span></button>`)
    .join("");
  menu.classList.remove("hidden");
  menu.querySelectorAll("button").forEach((b, i) => (b.onclick = () => items[i].run()));
}
