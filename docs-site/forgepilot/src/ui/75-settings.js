/* ---------- settings ---------- */
const panelNumbers = {
  "#temperature": "temperature",
  "#topP": "topP",
  "#topK": "topK",
  "#maxTokens": "maxTokens",
  "#contextSize": "contextSize",
  "#seedValue": "seed",
  "#maxSteps": "maxSteps",
  "#spendLimit": "spendLimit",
  "#fontSize": "fontSize",
};
const panelChoices = {
  "#reasoningLevel": "reasoning",
  "#routingPref": "routing",
  "#fallbackBehavior": "fallback",
  "#themePref": "theme",
  "#retention": "retention",
};
const panelSwitches = {
  "#streamResponses": "stream",
  "#allowWrites": "writes",
  "#previewNetwork": "previewNetwork",
  "#syntaxHl": "syntax",
  "#wrapLines": "wrap",
  "#autoTest": "autoTest",
  "#animations": "animations",
  "#hapticsToggle": "haptics",
};
const panelPolicies = {
  "#policyRead": "read",
  "#policyWrite": "write",
  "#policyRun": "run",
};
const panelModelPicks = {
  "#primaryModel": "main",
  "#fallbackModel": "fallback",
  "#autocompleteModel": "autocomplete",
  "#judgeModel": "judge",
};
function panelSetting(name, value) {
  state = { ...state, settings: { ...state.settings, [name]: value } };
  save();
  render();
}
for (const [id, name] of Object.entries(panelNumbers)) {
  // The same limits as when the saved state is read back.
  const [min, max] = stateRanges[name];
  $(id).setAttribute("min", min);
  $(id).setAttribute("max", max);
  on(id, "change", ({ target }) => {
    const old = state.settings[name];
    const value = stateNumber(target.value, old, stateRanges[name]);
    if (target.value.trim() && Number(target.value) !== value)
      toast(`Changed to ${value}, the nearest number that works.`);
    target.value = String(value);
    panelSetting(name, value);
  });
}
for (const [id, name] of Object.entries(panelChoices))
  on(id, "change", ({ target }) => panelSetting(name, target.value));
for (const [id, name] of Object.entries(panelSwitches))
  on(id, "change", async ({ target }) => {
    const { checked } = target;
    if (name === "previewNetwork" && checked) {
      // Nothing changes until the person has said yes.
      target.checked = false;
      if (!(await askPreviewNetwork())) return;
    }
    panelSetting(name, checked);
  });
for (const [id, role] of Object.entries(panelModelPicks))
  on(id, "change", ({ target }) => panelPickModel(role, target.value));

const panelPolicyRisk = {
  write:
    "The agent will change, create and delete your files without asking first. You can undo with a restore point.",
  run: "The agent will run code it wrote without asking first. The code runs in a closed-off frame, but it can still be slow or wrong.",
};
for (const [id, risk] of Object.entries(panelPolicies))
  on(id, "change", async ({ target }) => {
    const { value } = target;
    if (value === "auto" && Object.hasOwn(panelPolicyRisk, risk)) {
      // Nothing changes until the person has said yes.
      target.value = state.settings.toolPolicy[risk];
      const yes = await askConfirm(
        risk === "write"
          ? "Change files without asking?"
          : "Run code without asking?",
        panelPolicyRisk[risk],
        "Use automatic",
        true,
      );
      if (!yes) return;
    }
    panelSetting("toolPolicy", { ...state.settings.toolPolicy, [risk]: value });
  });

renderers.settings = () => {
  const { settings } = state;
  const show = (id, value) => {
    const field = $(id);
    if (document.activeElement !== field && field.value !== String(value))
      field.value = String(value);
  };
  for (const [id, role] of Object.entries(panelModelPicks)) {
    const chosen = panelRoleId(panelRoles[role]);
    fillModelSelect(id, chosen, chosen ? {} : { empty: "None chosen yet" });
  }
  for (const [id, name] of Object.entries(panelNumbers))
    show(id, settings[name]);
  for (const [id, name] of Object.entries(panelChoices))
    $(id).value = settings[name];
  for (const [id, name] of Object.entries(panelSwitches))
    $(id).checked = settings[name];
  for (const [id, risk] of Object.entries(panelPolicies))
    $(id).value = settings.toolPolicy[risk];
};

/* ---------- check JavaScript after the assistant changed it ---------- */
const panelCheckPaths = new Set();
let panelCheckTimer = 0;
when("files", ({ changed }) => {
  // What a person types is checked by the editor, when they ask for it. And a
  // whole project coming in is not a change to check file by file.
  if (
    !state.settings.autoTest ||
    changed.length > 10 ||
    document.activeElement?.id === "editor"
  )
    return;
  for (const path of changed)
    if (/\.m?js$/i.test(path)) panelCheckPaths.add(path);
  clearTimeout(panelCheckTimer);
  if (panelCheckPaths.size) panelCheckTimer = setTimeout(panelCheckNow, 400);
});
async function panelCheckNow() {
  const paths = [...panelCheckPaths].filter((path) =>
    hasFile(state.files, path),
  );
  panelCheckPaths.clear();
  for (const path of paths) await checkFile(path);
  const problems = currentProblems().filter(({ path }) => paths.includes(path));
  if (!problems.length) return;
  const [{ path, line, message }] = problems;
  const more = problems.length > 1 ? ` And ${problems.length - 1} more.` : "";
  toast(
    `Problem in ${path}${line ? `, line ${line}` : ""}: ${message}${more}`,
    {
      long: true,
      action: "Show",
      run: () => {
        switchView("workspace");
        openFile(path, { line });
      },
    },
  );
}

/* ---------- data on this device ---------- */
async function panelStorage() {
  const parts = [];
  try {
    const { usage } = await navigator.storage.estimate();
    if (Number.isFinite(usage)) {
      const size =
        usage < 1e6
          ? `${Math.ceil(usage / 1e3)} KB`
          : `${(usage / 1e6).toFixed(1)} MB`;
      parts.push(`This app uses ${size} on this device.`);
    }
    const safe = await navigator.storage.persisted();
    $("#persistStorage").disabled = safe;
    parts.push(
      safe
        ? "The browser will not clear it by itself."
        : "The browser may clear it when space runs low.",
    );
  } catch (_) {
    if (!parts.length)
      parts.push("This browser does not say how much space is used.");
  }
  panelStatus("#storageUse", parts.join(" "));
}
when("view", (name) => {
  if (name === "settings") panelStorage();
});
on("#persistStorage", "click", async () => {
  let kept = false;
  try {
    kept = await navigator.storage.persist();
  } catch (_) {
    // this browser has no such promise to give
  }
  await panelStorage();
  toast(
    kept
      ? "Your data is protected."
      : "The browser said no. Export your workspace now and then to be safe.",
    { long: !kept },
  );
});
on("#dataExport", "click", () => exportWorkspaceFile());
on("#dataExportZip", "click", () => exportZip());
on("#dataImport", "click", () => openImport());

async function panelDeleteAll() {
  stopTask();
  // From here on nothing may write the old state back.
  const wasReadOnly = store.readOnly;
  store.readOnly = true;
  store.dirty = false;
  clearTimeout(store.timer);
  store.timer = 0;
  // Another tab stops saving first, or it would write its copy back.
  await takeStore();
  if (!store.db && localGet(storeMarker) === "idb") {
    // It did not open at the start. Saying "deleted" would not be true.
    store.db = await openStore();
    if (!store.db) {
      store.readOnly = wasReadOnly;
      throw new Error("The saved work could not be opened.");
    }
  }
  if (store.db) {
    try {
      await idbWrite((kv) => kv.clear());
    } catch (error) {
      // Everything is still there, so go on as before.
      store.readOnly = wasReadOnly || store.mine === false;
      save();
      throw error;
    }
    store.db.close();
    // Also removes what another tab was writing just now. Emptied already, so
    // do not wait long for a tab that holds this up.
    await Promise.race([
      idbRequest(indexedDB.deleteDatabase("forgepilot-local")),
      pause(1000),
    ]).catch(() => {});
  }
  sessionKey = "";
  const keys = Array.from({ length: localStorage.length }, (_, i) =>
    localStorage.key(i),
  );
  for (const key of keys)
    if (/^(?:forgepilot|local-ai-workbench)/.test(key))
      localStorage.removeItem(key);
  storeChannel?.postMessage("deleted");
}
on("#deleteEverything", "click", async () => {
  const field = make("input", {
    class: "ask-field",
    "aria-label": 'Type "delete" to confirm',
    placeholder: "delete",
    autocapitalize: "off",
    autocomplete: "off",
  });
  const typed = await ask({
    title: "Delete everything?",
    body: make(
      "div",
      { class: "stack" },
      make("p", {
        text: 'Your files, chats, settings and key are deleted from this device. This cannot be undone. Export first if you want to keep something. Type "delete" to confirm.',
      }),
      field,
    ),
    focus: field,
    buttons: [
      { label: "Cancel", value: null },
      {
        label: "Delete everything",
        value: () => field.value,
        kind: "primary danger",
      },
    ],
  });
  if (typed == null) return;
  if (typed.trim().toLowerCase() !== "delete") {
    toast('Nothing was deleted. Type "delete" to confirm.');
    return;
  }
  try {
    await panelDeleteAll();
  } catch (_) {
    toast(
      `Nothing was deleted: the browser did not allow it. Your work is still here${store.readOnly ? "" : " and still being saved"}. Close other tabs and try again.`,
      { long: true },
    );
    return;
  }
  location.reload();
});
