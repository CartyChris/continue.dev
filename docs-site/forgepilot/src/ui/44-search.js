/* Workspace: search and replace in all files. */
const wsSearch = { regex: false, exact: false, timer: 0 };
const wsMatches = (count) => (count === 1 ? "1 match" : `${count} matches`);
const wsSearchOptions = () => ({
  regex: wsSearch.regex,
  caseSensitive: wsSearch.exact,
  include: $("#wsSearchInclude").value.trim() || undefined,
});
/** The line of a hit, cut to the part around it, with the match marked. */
function wsHitText(hit, query) {
  const from = Math.max(0, hit.column - 1);
  const found = hit.text.slice(from, from + query.length);
  const line = make("span", { class: "ws-hit-text" });
  if (wsSearch.regex || found.toLowerCase() !== query.toLowerCase()) {
    line.textContent = hit.text.trim().slice(0, 200);
    return line;
  }
  const start = Math.max(0, from - 30);
  const lead = hit.text.slice(start, from);
  line.append(
    start ? `…${lead}` : lead.trimStart(),
    make("mark", { text: found }),
    hit.text.slice(from + query.length, from + 160),
  );
  return line;
}
function wsRunSearch() {
  clearTimeout(wsSearch.timer);
  const query = $("#wsSearchText").value;
  const list = $("#wsResults");
  const note = $("#wsSearchNote");
  if (!query) {
    list.replaceChildren();
    note.textContent = "";
    return;
  }
  const { hits, truncated, error } = searchFiles(state.files, query, {
    ...wsSearchOptions(),
    limit: 300,
  });
  if (error) {
    list.replaceChildren();
    note.textContent = error;
    return;
  }
  const groups = new Map();
  for (const hit of hits)
    groups.set(hit.path, [...(groups.get(hit.path) || []), hit]);
  note.textContent = !hits.length
    ? truncated
      ? "That search took too long. Try a simpler one."
      : "Nothing found."
    : truncated
      ? `The first ${wsMatches(hits.length)}. Narrow the search to see the rest.`
      : `${wsMatches(hits.length)} in ${plural(groups.size, "file")}.`;
  list.replaceChildren(
    ...[...groups].map(([path, found]) =>
      make(
        "section",
        {},
        make("h4", { text: `${path} (${found.length})` }),
        ...found.map((hit) =>
          make(
            "button",
            {
              type: "button",
              class: "ws-hit",
              "data-path": hit.path,
              "data-line": String(hit.line),
            },
            make("span", { class: "muted", text: String(hit.line) }),
            wsHitText(hit, query),
          ),
        ),
      ),
    ),
  );
}
const wsSearchSoon = () => {
  clearTimeout(wsSearch.timer);
  wsSearch.timer = setTimeout(wsRunSearch, 250);
};
async function wsReplaceEverywhere() {
  const query = $("#wsSearchText").value;
  if (!query) {
    toast("Type what to search for first.");
    return;
  }
  const text = $("#wsSearchReplace").value;
  const options = wsSearchOptions();
  const plan = () => replaceAll(state.files, query, text, options);
  const first = plan();
  const count = ({ changed }) => changed.reduce((n, item) => n + item.count, 0);
  if (first.error) {
    toast(first.error, { long: true });
    return;
  }
  if (!first.changed.length) {
    toast("Nothing found to replace.");
    return;
  }
  const yes = await askConfirm(
    `Replace ${wsMatches(count(first))} in ${plural(first.changed.length, "file")}?`,
    make(
      "ul",
      { class: "ws-list" },
      ...first.changed.map((item) =>
        make("li", { text: `${item.path}: ${wsMatches(item.count)}` }),
      ),
    ),
    "Replace all",
  );
  if (!yes) return;
  // The files may have changed while the question was open.
  const now = plan();
  if (now.error || !now.changed.length) {
    toast(now.error || "Nothing found to replace.");
    return;
  }
  wsApply(`Before replacing "${query.slice(0, 40)}"`, now.files, {
    active: state.active,
    message: `Replaced ${wsMatches(count(now))} in ${plural(now.changed.length, "file")}.`,
  });
  wsRunSearch();
}
for (const id of ["#wsSearchText", "#wsSearchInclude"]) {
  on(id, "input", wsSearchSoon);
  on(id, "keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) wsRunSearch();
  });
}
for (const [id, key] of [
  ["#wsSearchCase", "exact"],
  ["#wsSearchRegex", "regex"],
])
  on(id, "click", () => {
    wsSearch[key] = !wsSearch[key];
    $(id).setAttribute("aria-pressed", String(wsSearch[key]));
    wsRunSearch();
  });
on("#wsReplaceAll", "click", () => wsReplaceEverywhere());
on("#wsResults", "click", (event) => {
  const hit = event.target.closest(".ws-hit");
  if (hit) openFile(hit.dataset.path, { line: Number(hit.dataset.line) });
});
when("files", () => {
  if ($("#wsSearchText").value) wsSearchSoon();
});
