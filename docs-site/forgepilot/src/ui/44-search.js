/* Workspace: search and replace in all files. */
const wsSearch = {
  regex: false,
  exact: false,
  timer: 0,
  run: 0,
  worker: null, // stops the last search by pattern
};
const wsMatches = (count) => (count === 1 ? "1 match" : `${count} matches`);
const wsSearchOptions = () => ({
  regex: wsSearch.regex,
  caseSensitive: wsSearch.exact,
  include: $("#wsSearchInclude").value.trim() || undefined,
});
/* Runs in the worker, next to the functions of searchWorkerSource(). It goes
   line by line, so that what was found is out before a line that never ends. */
function wsWorkerRun([files, query, options, text]) {
  postMessage({ ready: true });
  if (text !== undefined) {
    const {
      changed,
      error,
      files: next,
    } = replaceAll(files, query, text, options);
    const only = changed.map(({ path }) => [path, next[path]]);
    return { changed, error, files: Object.fromEntries(only) };
  }
  const end = Date.now() + 500;
  let left = options.limit ?? 100;
  for (const path of workspaceSelect(files)) {
    const lines = files[path].split(/\r\n|\n|\r/);
    for (let i = 0; i < lines.length; i += 1) {
      if (Date.now() > end) return { truncated: true, late: true };
      const { hits, truncated, error } = searchFiles(
        { [path]: lines[i] },
        query,
        { ...options, limit: left },
      );
      if (error) return { error };
      if (hits.length)
        postMessage({ hits: hits.map((hit) => ({ ...hit, line: i + 1 })) });
      if (truncated) return { truncated };
      left -= hits.length;
    }
  }
  return { truncated: false };
}
const wsWorkerSource = () => `${searchWorkerSource()}
const wsWorkerRun = ${wsWorkerRun};
globalThis.onmessage = ({ data }) => postMessage(wsWorkerRun(data));`;
/**
 * searchFiles() with a pattern, or replaceAll() when there is a `text`, in a
 * worker: some patterns would keep this page busy for hours, and a worker can
 * be stopped. Resolves to what the function returns, with `late: true` when the
 * time was up before everything was searched.
 */
function wsInWorker(all, query, { include, signal, ...options }, text) {
  const matches = include ? globMatcher(include) : () => true;
  const files = Object.fromEntries(
    Object.entries(all).filter(([path]) => matches(path)),
  );
  return new Promise((resolve) => {
    const code = new Blob([wsWorkerSource()], { type: "text/javascript" });
    const url = URL.createObjectURL(code);
    const hits = [];
    let worker = null;
    let timer = 0;
    const end = ({ files: next, ...result }) => {
      clearTimeout(timer);
      if (worker) worker.onmessage = worker.onerror = null;
      worker?.terminate();
      URL.revokeObjectURL(url);
      resolve({ hits, changed: [], files: { ...all, ...next }, ...result });
    };
    const fail = (error) => end({ error });
    const broken = () =>
      fail("Patterns do not work in this browser. Search for plain text.");
    // Starting takes a while on a slow phone or with many files.
    timer = setTimeout(
      () =>
        fail(
          "The search could not start. Try again, or search in fewer files.",
        ),
      8000,
    );
    signal?.addEventListener("abort", () => end({}));
    try {
      worker = new Worker(url);
      worker.onmessage = ({ data }) => {
        if (data.hits) hits.push(...data.hits);
        else if (!data.ready) end(data);
        else {
          clearTimeout(timer);
          // It ends by itself after 500 ms, unless one line keeps it busy.
          timer = setTimeout(() => {
            if (hits.length) end({ truncated: true, late: true });
            else fail("That pattern takes too long. Make it simpler.");
          }, 800);
        }
      };
      worker.onerror = broken;
      worker.postMessage([files, query, options, text]);
    } catch (_) {
      broken();
    }
  });
}
/** For the agent: searchFiles() with a pattern. */
const wsSearchRegex = (files, query, options) =>
  wsInWorker(files, query, { ...options, regex: true });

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
async function wsRunSearch() {
  clearTimeout(wsSearch.timer);
  wsSearch.run += 1;
  const { run } = wsSearch;
  wsSearch.worker?.abort();
  const query = $("#wsSearchText").value;
  const list = $("#wsResults");
  const note = $("#wsSearchNote");
  if (!query) {
    list.replaceChildren();
    note.textContent = "";
    return;
  }
  const options = { ...wsSearchOptions(), limit: 300 };
  // A mistake in a pattern is told at once.
  const { error: mistake } = searchFiles({}, query, options);
  wsSearch.worker = new AbortController();
  const { signal } = wsSearch.worker;
  const { hits, truncated, late, error } =
    options.regex && !mistake
      ? await wsSearchRegex(state.files, query, { ...options, signal })
      : searchFiles(state.files, query, options);
  if (run !== wsSearch.run) return;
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
      ? "The search ran out of time. Search in fewer files."
      : "Nothing found."
    : late
      ? `${wsMatches(hits.length)} so far. The search ran out of time, so there may be more.`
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
  const plan = (files) =>
    options.regex
      ? wsInWorker(files, query, options, text)
      : replaceAll(files, query, text, options);
  let first = plan(state.files);
  if (options.regex) first = await first;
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
  const { files } = state;
  const now = await plan(files);
  if (state.files !== files) {
    toast("The files changed in the meantime. Nothing was replaced.");
    return;
  }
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
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") wsRunSearch();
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
