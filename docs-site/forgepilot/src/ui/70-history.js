/* ---------- what it cost ---------- */
/*
 * state.history holds the last 100 requests, with the time as text for the
 * person. The totals need more, so each new request is also added to a small
 * ledger: [day, model, dollars, requests], with "" for days long ago.
 */
const panelLedgerKey = "forgepilot-costs";
const panelLedgerDays = 60;
const panelDay = (ago = 0) => {
  const date = new Date();
  date.setDate(date.getDate() - ago);
  const two = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};
let panelLedger = null;
let panelLedgerSeen = null; // the newest request that has been counted
function panelLedgerAdd(day, model, cost) {
  const row = panelLedger.find((r) => r[0] === day && r[1] === model);
  if (row) {
    row[2] += cost;
    row[3] += 1;
  } else panelLedger.push([day, model, cost, 1]);
}
function panelLedgerSave() {
  const oldest = panelDay(panelLedgerDays);
  const rows = panelLedger;
  panelLedger = [];
  for (const [day, model, cost, count] of rows) {
    const kept = day && day >= oldest ? day : "";
    const row = panelLedger.find((r) => r[0] === kept && r[1] === model);
    if (row) {
      row[2] += cost;
      row[3] += count;
    } else panelLedger.push([kept, model, cost, count]);
  }
  localSet(panelLedgerKey, JSON.stringify(panelLedger));
}
/** Count the requests made since the last look. */
function panelLedgerUpdate() {
  const { history } = state;
  if (!panelLedger) {
    const saved = panelJson(panelLedgerKey, null);
    panelLedger = (Array.isArray(saved) ? saved : []).filter(
      (r) =>
        Array.isArray(r) &&
        typeof r[0] === "string" &&
        typeof r[1] === "string" &&
        Number.isFinite(r[2]) &&
        Number.isFinite(r[3]),
    );
    if (!saved && history.length) {
      for (const { title, cost } of history) panelLedgerAdd("", title, cost);
      panelLedgerSave();
    }
  } else if (history[0] !== panelLedgerSeen) {
    const end = history.indexOf(panelLedgerSeen);
    // An unknown list was put in place of ours; its requests are not new.
    const fresh = history.slice(
      0,
      end >= 0 ? end : panelLedgerSeen ? 0 : undefined,
    );
    for (const { title, cost } of fresh)
      panelLedgerAdd(panelDay(), title, cost);
    if (fresh.length) panelLedgerSave();
  }
  panelLedgerSeen = history[0] ?? null;
}
/** Count a request that is not in the history, like a code suggestion. */
function panelLedgerCount(model, cost) {
  panelLedgerUpdate();
  panelLedgerAdd(panelDay(), model, cost);
  panelLedgerSave();
  render("history");
}
const panelLedgerSum = (from) =>
  panelLedger
    .filter(([day]) => day >= from)
    .reduce((sum, [, , cost]) => sum + cost, 0);
function panelCostBars() {
  const models = new Map();
  for (const [, model, cost, count] of panelLedger) {
    const row = models.get(model) || { cost: 0, count: 0 };
    models.set(model, { cost: row.cost + cost, count: row.count + count });
  }
  const rows = [...models].sort(
    ([, a], [, b]) => b.cost - a.cost || b.count - a.count,
  );
  const most = rows[0]?.[1].cost || 0;
  return rows.slice(0, 8).flatMap(([model, { cost, count }]) => {
    const share = most ? (cost / most) * 100 : 0;
    return [
      make("small", {
        text: `${model}: ${money(cost)}, ${plural(count, "request")}`,
      }),
      make("span", { style: `width:${Math.max(1, share).toFixed(1)}%` }),
    ];
  });
}
on("#clearHistory", "click", async () => {
  const yes = await askConfirm(
    "Clear the history?",
    "The list of requests and all cost totals start again from zero. Your chats stay.",
    "Clear",
    true,
  );
  if (!yes) return;
  panelLedger = [];
  panelLedgerSeen = null;
  localSet(panelLedgerKey, null);
  state = { ...state, history: [] };
  save();
  render();
});

/* ---------- research ---------- */
let panelResearchDraft = null; // { title, text, error } while one is written
let panelResearchFrame = 0;
/** Ask the model about a topic and keep the answer as a card. */
async function runResearch(topic) {
  const title = String(topic ?? "").trim();
  if (!title) {
    toast("Write what you want to find out.");
    return null;
  }
  const task = beginTask("Research");
  if (!task) return null;
  const draft = { title, text: "", error: "" };
  panelResearchDraft = draft;
  render("history");
  try {
    const { text } = await callModel({
      signal: task.signal,
      messages: [
        {
          role: "system",
          content:
            "You are a careful research assistant. You cannot browse the web, so say what you are unsure of and how to check it. Answer in Markdown with these parts: what is known, open questions, risks, next step.",
        },
        { role: "user", content: title },
      ],
      onText: (delta) => {
        draft.text += delta;
        panelResearchFrame ||= requestAnimationFrame(() => {
          panelResearchFrame = 0;
          render("history");
        });
      },
    });
    if (!text.trim()) throw new Error("The model sent no answer. Try again.");
    const card = { title: title.slice(0, 200), body: text };
    state = { ...state, research: [card, ...state.research].slice(0, 50) };
    save();
    panelResearchDraft = null;
    return text;
  } catch (error) {
    draft.error = isAbort(error) ? "Stopped." : error.message;
    return null;
  } finally {
    task.end();
    render("history");
  }
}
function panelResearchCard(item) {
  return make(
    "div",
    { class: "cardlet" },
    make("strong", { text: item.title }),
    panelMarkdown(item.body),
    make(
      "div",
      { class: "row" },
      panelButton(
        "Add to chat",
        () => {
          insertIntoPrompt(`${item.title}\n\n${item.body}\n`);
          openAssistant(true);
        },
        { "aria-label": `Add ${item.title} to chat` },
      ),
      panelIconButton("trash", `Remove ${item.title}`, () =>
        panelRemove("research", item, "Research", "history"),
      ),
    ),
  );
}
function panelResearchLive({ title, text, error }) {
  const close = () => {
    panelResearchDraft = null;
    render("history");
  };
  return make(
    "div",
    { class: "cardlet" },
    make("strong", { text: title }),
    text ? panelMarkdown(text) : !error && panelNote("Waiting…"),
    error && make("p", { class: "panel-status bad", text: error }),
    error &&
      make(
        "div",
        { class: "row" },
        panelButton("Try again", () => runResearch(title)),
        panelButton("Close", close, { class: "ghost" }),
      ),
  );
}
on("#makeResearch", "click", async () => {
  const field = $("#researchPrompt");
  const topic = field.value;
  if ((await runResearch(topic)) && field.value === topic) field.value = "";
});
on("#stopResearch", "click", stopTask);

renderers.history = () => {
  panelLedgerUpdate();
  const { history, research } = state;
  $("#historyState").textContent = plural(history.length, "request");
  $("#costToday").textContent = money(panelLedgerSum(panelDay()));
  $("#costWeek").textContent = money(panelLedgerSum(panelDay(6)));
  $("#costTotal").textContent = money(panelLedgerSum(""));
  $("#clearHistory").disabled = !history.length && !panelLedger.length;
  panelPaint($("#costBars"), [JSON.stringify(panelLedger)], panelCostBars);
  panelPaint($("#historyList"), [history], () =>
    history.length
      ? history.map(({ title, meta, body }) =>
          make(
            "div",
            { class: "cardlet" },
            make("strong", { text: title }),
            panelNote(meta),
            panelNote(body),
          ),
        )
      : panelNote("No requests yet."),
  );
  const busy = running.task?.label === "Research";
  $("#researchState").textContent = busy ? "Working…" : "";
  $("#makeResearch").classList.toggle("hidden", busy);
  $("#stopResearch").classList.toggle("hidden", !busy);
  const draft = panelResearchDraft;
  panelPaint(
    $("#researchLive"),
    [draft, draft?.text, draft?.error],
    () => draft && panelResearchLive(draft),
  );
  panelPaint($("#researchCards"), [research], () =>
    research.length
      ? research.map(panelResearchCard)
      : panelNote("No research yet."),
  );
};
