/* ---------- text of a web page ---------- */
const panelDocMax = 60000;
const panelDocSkip = new Set(
  "script style nav noscript template svg iframe object head footer select".split(
    " ",
  ),
);
const panelDocBlock = new Set(
  "address article aside blockquote br dd div dl dt figcaption h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table td th tr ul".split(
    " ",
  ),
);
const panelDocEntities = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  rarr: "→",
};
const panelDocDecode = (text) =>
  text.replace(
    /&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]{1,10}));/gi,
    (whole, hex, dec, name) => {
      if (name)
        return Object.hasOwn(panelDocEntities, name)
          ? panelDocEntities[name]
          : whole;
      const code = parseInt(hex ?? dec, hex ? 16 : 10);
      return code && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    },
  );
/**
 * The readable text of a page: { title, text }. One pass from left to right,
 * so a hostile page cannot make it slow, and nothing is ever run or inserted.
 */
function panelReadable(source, skipped = panelDocSkip) {
  const html = source.slice(0, 5e6);
  const lower = html.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  const out = [];
  let title = "";
  let pos = 0;
  let skip = ""; // the element being left out, and how deep inside it we are
  let depth = 0;
  let quotes = true; // false once a quote is never closed
  const after = (mark, from) => {
    const at = lower.indexOf(mark, from);
    return at < 0 ? html.length : at + mark.length;
  };
  while (pos < html.length) {
    const open = lower.indexOf("<", pos);
    const end = open < 0 ? html.length : open;
    if (!skip) out.push(html.slice(pos, end));
    if (open < 0) break;
    if (lower.startsWith("<!" + "--", open)) {
      pos = after("--" + ">", open + 4);
      continue;
    }
    const closing = lower[open + 1] === "/";
    let at = open + (closing ? 2 : 1);
    const nameAt = at;
    while (/[a-z\d-]/.test(lower[at] ?? "")) at += 1;
    const name = lower.slice(nameAt, at);
    if (!name) {
      // "<!doctype ...>" and the like are left out; a lone "<" is text.
      if (/[!?/]/.test(lower[open + 1] ?? "")) pos = after(">", open);
      else {
        if (!skip) out.push("<");
        pos = open + 1;
      }
      continue;
    }
    // The end of the tag; a ">" inside a quoted value does not count.
    for (; at < html.length && html[at] !== ">"; at += 1) {
      if (!quotes || (html[at] !== '"' && html[at] !== "'")) continue;
      if (html[at - (html[at - 1] === " " ? 2 : 1)] !== "=") continue;
      const close = html.indexOf(html[at], at + 1);
      if (close < 0) quotes = false;
      else at = close;
    }
    pos = at + 1;
    if (!closing && (name === "script" || name === "style")) {
      pos = after(">", after(`</${name}`, pos));
      continue;
    }
    if (name === "title" && !closing) {
      const stop = lower.indexOf("</title", pos);
      if (stop < 0) break;
      const text = html.slice(pos, Math.min(stop, pos + 1000));
      title ||= panelDocDecode(text).replace(/\s+/g, " ").trim().slice(0, 200);
      pos = after(">", stop);
      continue;
    }
    if (skip) {
      if (name === skip) depth += closing ? -1 : 1;
      // A page body always ends its head, closed or not.
      if (!depth || (skip === "head" && name === "body")) skip = "";
    } else if (!closing && skipped.has(name)) {
      skip = name;
      depth = 1;
    } else if (panelDocBlock.has(name)) out.push("\n");
  }
  const text = panelDocDecode(out.join(""))
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line, i, all) => line || all[i - 1])
    .join("\n")
    .trim();
  // Some pages never close their menu.
  if (!text && skipped === panelDocSkip)
    return { title, text: panelReadable(html, new Set(["head"])).text };
  return { title, text: text.slice(0, panelDocMax) };
}

/* ---------- reading a page ---------- */
const panelDocUrl = (text) => {
  try {
    const url = new URL(text.trim());
    const ok = /^https?:$/.test(url.protocol) && !url.username && !url.password;
    return ok ? url.href : null;
  } catch (_) {
    return null;
  }
};
/** Why a page did not load. The browser itself only says "failed". */
async function panelDocBlocked(url) {
  if (navigator.onLine === false)
    return "You are offline. Connect and try again.";
  if (location.protocol === "https:" && url.startsWith("http:"))
    return "The browser blocks pages that start with http:. Try https:, or paste the text.";
  try {
    // This tells only whether the site answers, never what it says.
    await fetch(url, {
      mode: "no-cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(10000),
    });
    return "This site does not let other pages read it (CORS). Open it, copy the text and paste it here.";
  } catch (_) {
    return "This site could not be reached. Check the address.";
  }
}
/** { title, text } of a web page; throws the reason when there is none. */
async function panelDocFetch(url) {
  let response;
  try {
    response = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    throw new Error(
      error?.name === "TimeoutError"
        ? "This site took too long to answer. Try again later."
        : await panelDocBlocked(url),
    );
  }
  const { status } = response;
  if (status === 404 || status === 410)
    throw new Error(`This page does not exist (${status}). Check the address.`);
  if (status === 401 || status === 403)
    throw new Error(
      `This page is not open to everyone (${status}). Paste its text instead.`,
    );
  if (status === 429)
    throw new Error("This site wants fewer requests (429). Try again later.");
  if (!response.ok)
    throw new Error(
      `This site answered with error ${status}. Try again later.`,
    );
  const type = response.headers.get("content-type") || "text/html";
  if (!/^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml|yaml))/i.test(type))
    throw new Error("This address is not a page of text.");
  let body;
  try {
    body = await response.text();
  } catch (_) {
    throw new Error("The page stopped loading halfway. Try again.");
  }
  const page = /html|xml/i.test(type)
    ? panelReadable(body)
    : { title: "", text: body.trim().slice(0, panelDocMax) };
  if (!page.text)
    throw new Error(
      "This page has no text of its own, it is drawn by scripts. Copy the text and paste it here.",
    );
  return page;
}

/* ---------- the list of pages ---------- */
/** Put a page on top of the list, in place of an older copy of it. */
function panelDocStore({ url, title, content }) {
  const doc = {
    url,
    ...(title ? { title } : {}),
    content,
    when: new Date().toISOString(),
  };
  state = {
    ...state,
    docs: [doc, ...state.docs.filter((d) => d.url !== url)],
  };
  save();
  render("docs");
}
const panelDocBusy = new Set();
async function panelDocRead(url) {
  if (panelDocBusy.has(url)) return false;
  panelDocBusy.add(url);
  panelStatus("#docsStatus", "Reading the page…");
  render("docs");
  try {
    const page = await panelDocFetch(url);
    panelDocStore({ url, title: page.title, content: page.text });
    panelStatus(
      "#docsStatus",
      `Added ${page.text.length.toLocaleString()} characters.`,
    );
    return true;
  } catch (error) {
    panelStatus("#docsStatus", error.message, true);
    return false;
  } finally {
    panelDocBusy.delete(url);
    render("docs");
  }
}
const panelPasteOpen = (open) => {
  $("#pasteCard").classList.toggle("hidden", !open);
  $("#openPaste").setAttribute("aria-expanded", String(open));
  if (open) $("#pasteTitle").focus();
};
async function panelDocAdd() {
  const field = $("#docsUrl");
  const typed = field.value;
  const url = panelDocUrl(typed);
  if (!url) {
    panelStatus(
      "#docsStatus",
      "Enter a full web address that starts with https://",
      true,
    );
    return;
  }
  if ((await panelDocRead(url)) && field.value === typed) field.value = "";
}
function panelPasteSave() {
  const title = $("#pasteTitle").value.trim();
  const text = $("#pasteText").value.trim();
  if (!title || !text) {
    panelStatus("#docsStatus", "Give the text a title and paste it in.", true);
    return;
  }
  // Text for the address in the box belongs to that page.
  const typed = panelDocUrl($("#docsUrl").value);
  let url = typed || `pasted:${title}`;
  for (let n = 2; !typed && state.docs.some((d) => d.url === url); n += 1)
    url = `pasted:${title} ${n}`;
  panelDocStore({ url, title, content: text.slice(0, panelDocMax) });
  for (const id of ["#pasteTitle", "#pasteText"]) $(id).value = "";
  if (typed) $("#docsUrl").value = "";
  panelPasteOpen(false);
  panelStatus(
    "#docsStatus",
    text.length > panelDocMax
      ? `Saved the first ${panelDocMax.toLocaleString()} characters.`
      : "Text saved.",
  );
}
on("#addDoc", "click", panelDocAdd);
on("#docsUrl", "keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") panelDocAdd();
});
on("#openPaste", "click", () =>
  panelPasteOpen($("#pasteCard").classList.contains("hidden")),
);
on("#cancelPaste", "click", () => panelPasteOpen(false));
on("#savePaste", "click", panelPasteSave);

/** Take one entry out of a list in the state, with a way back. */
function panelRemove(list, item, label, area) {
  const index = state[list].indexOf(item);
  if (index < 0) return;
  state = { ...state, [list]: state[list].filter((v, i) => i !== index) };
  save();
  render(area);
  toast(`${label} removed.`, {
    action: "Undo",
    run: () => {
      state = { ...state, [list]: state[list].toSpliced(index, 0, item) };
      save();
      render(area);
    },
  });
}
function panelDocMeta(doc) {
  const size = typeof doc.content === "string" ? doc.content.length : 0;
  if (!size) return "No text yet. Tap Refresh to read the page.";
  const at = new Date(doc.when);
  const when = Number.isNaN(at.getTime())
    ? String(doc.when || "")
    : at.toLocaleString();
  return `${size.toLocaleString()} characters${when ? `, ${when}` : ""}`;
}
function panelDocCard(doc) {
  const isPage = /^https?:/i.test(doc.url);
  const title = String(doc.title || doc.url);
  const busy = panelDocBusy.has(doc.url);
  return make(
    "div",
    { class: "cardlet" },
    make("strong", { text: title }),
    isPage && doc.title && panelNote(doc.url),
    panelNote(panelDocMeta(doc)),
    make(
      "div",
      { class: "row" },
      panelButton(
        "Add to chat",
        () => {
          insertIntoPrompt(mentionToken("doc", doc.url));
          openAssistant(true);
        },
        { "aria-label": `Add ${title} to chat` },
      ),
      isPage &&
        panelButton(
          busy ? "Reading…" : "Refresh",
          () => panelDocRead(doc.url),
          {
            "aria-label": `Refresh ${title}`,
            "data-focus": `refresh ${doc.url}`,
            disabled: busy,
          },
        ),
      panelIconButton("trash", `Remove ${title}`, () =>
        panelRemove("docs", doc, "Page", "docs"),
      ),
    ),
  );
}

/* ---------- rules ---------- */
const panelRulesKey = "forgepilot-rules-off";
const panelRulesOff = () => {
  const list = panelJson(panelRulesKey, []);
  return Array.isArray(list) ? list.filter((r) => typeof r === "string") : [];
};
/** The rule being edited: { on, rule, text }. */
let panelRuleEdit = null;
/** Every change to the rules goes through here: change(active, off). */
function panelRulesSet(change) {
  const [active, off] = change([...state.rules], panelRulesOff());
  localSet(panelRulesKey, off.length ? JSON.stringify(off) : null);
  state = { ...state, rules: active };
  save();
  render("docs");
}
function panelRuleKnown(text, except) {
  const known = [...state.rules, ...panelRulesOff()];
  if (!known.includes(text) || text === except) return false;
  toast("You already have this rule.");
  return true;
}
function panelRuleAdd() {
  const text = $("#newRule").value.trim();
  if (!text || panelRuleKnown(text)) return;
  $("#newRule").value = "";
  panelRulesSet((active, off) => [[...active, text], off]);
}
on("#addRule", "click", panelRuleAdd);
on("#newRule", "keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter") panelRuleAdd();
});
function panelRuleEditor(rule) {
  const field = make("textarea", {
    rows: 3,
    "aria-label": "Rule",
    "data-focus": "rule text",
    oninput: () => (panelRuleEdit.text = field.value),
  });
  field.value = panelRuleEdit.text;
  const close = () => {
    panelRuleEdit = null;
    render("docs");
  };
  return make(
    "div",
    { class: "cardlet stack" },
    field,
    make(
      "div",
      { class: "row" },
      panelButton(
        "Save rule",
        () => {
          const isOn = panelRuleEdit.on;
          const text = field.value.trim();
          if (!text || panelRuleKnown(text, rule)) return;
          panelRuleEdit = null;
          panelRulesSet((active, off) => {
            const list = isOn ? active : off;
            const index = list.indexOf(rule);
            if (index >= 0) list[index] = text;
            return [active, off];
          });
        },
        { class: "primary" },
      ),
      panelButton("Cancel", close, { class: "ghost" }),
    ),
  );
}
function panelRuleCard(rule, isOn, index, count) {
  const list = isOn ? state.rules : panelRulesOff();
  if (
    panelRuleEdit?.on === isOn &&
    panelRuleEdit.rule === rule &&
    list.indexOf(rule) === index
  )
    return panelRuleEditor(rule);
  const move = (step) => () =>
    panelRulesSet((active, off) => {
      active.splice(index + step, 0, ...active.splice(index, 1));
      return [active, off];
    });
  const toggle = () =>
    panelRulesSet((active, off) => {
      const [from, to] = isOn ? [active, off] : [off, active];
      to.push(...from.splice(index, 1));
      return [active, off];
    });
  const remove = () => {
    panelRulesSet((active, off) => {
      (isOn ? active : off).splice(index, 1);
      return [active, off];
    });
    toast("Rule removed.", {
      action: "Undo",
      run: () =>
        panelRulesSet((active, off) => {
          (isOn ? active : off).splice(index, 0, rule);
          return [active, off];
        }),
    });
  };
  const edit = () => {
    panelRuleEdit = { on: isOn, rule, text: rule };
    render("docs");
    $("#rulesList textarea")?.focus();
  };
  return make(
    "div",
    { class: `cardlet${isOn ? "" : " panel-off"}` },
    make("p", { text: rule }),
    make(
      "div",
      { class: "row" },
      make(
        "label",
        { class: "panel-check" },
        make("input", {
          type: "checkbox",
          checked: isOn,
          onchange: toggle,
          "aria-label": `Use the rule: ${rule}`,
        }),
        make("span", { text: isOn ? "On" : "Off" }),
      ),
      panelIconButton("edit", "Edit rule", edit),
      isOn &&
        index > 0 &&
        panelIconButton("chevron", "Move rule up", move(-1), {
          class: "ghost panel-icon panel-up",
          "data-focus": `up ${rule}`,
        }),
      isOn &&
        index < count - 1 &&
        panelIconButton("chevron", "Move rule down", move(1), {
          class: "ghost panel-icon panel-down",
          "data-focus": `down ${rule}`,
        }),
      panelIconButton("trash", "Remove rule", remove),
    ),
  );
}

renderers.docs = () => {
  $("#docsState").textContent = plural(state.docs.length, "page");
  $("#addDoc").disabled = panelDocBusy.size > 0;
  panelPaint($("#docsList"), [state.docs, [...panelDocBusy].join()], () =>
    state.docs.length
      ? state.docs.map(panelDocCard)
      : panelNote("No pages yet."),
  );
  const off = panelRulesOff();
  $("#rulesState").textContent =
    `${state.rules.length} on${off.length ? `, ${off.length} off` : ""}`;
  panelPaint(
    $("#rulesList"),
    [state.rules, JSON.stringify(off), panelRuleEdit],
    () => {
      const cards = [
        ...state.rules.map((r, i) =>
          panelRuleCard(r, true, i, state.rules.length),
        ),
        ...off.map((r, i) => panelRuleCard(r, false, i, off.length)),
      ];
      return cards.length ? cards : panelNote("No rules yet.");
    },
  );
};
