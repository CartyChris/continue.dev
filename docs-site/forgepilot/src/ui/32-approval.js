/* Asking before a tool runs. Everything shown comes from a model, so it goes
   in as text, and characters that hide or disguise something are spelled out. */
const approvalCodes = (text, pattern) =>
  text.replace(pattern, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

// Joiners and selectors that do their work inside an emoji.
const approvalEmoji =
  /(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)\u200d(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic}\p{Emoji_Modifier}?)\ufe0f|(?<=[0-9#*])\ufe0f(?=\u20e3)/u;
// Not printing, reordering, odd spaces, and stand-ins for "." and "/".
const approvalOddCharacter =
  /[\p{C}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Zl}\p{Zp}\u2800\u2024-\u2026\u3002\ua4f8\uff0e\uff61\u2044\u2215\u29f8\uff0f\uff3c]|(?! )\p{Zs}/u;
const approvalOdd = new RegExp(
  `(?!${approvalEmoji.source})(?:${approvalOddCharacter.source})`,
  "gu",
);
/** A file name, or a line with one, safe to judge by eye. */
const approvalName = (text) => approvalCodes(String(text), approvalOdd);
/** A line of code: tabs, joiners and other languages stay as they are. */
const approvalHidden = new RegExp(
  `(?!${approvalEmoji.source})(?![\\t\\n\\u200c\\u200d])[\\p{Cc}\\p{Default_Ignorable_Code_Point}\\p{Bidi_Control}\\p{Zl}\\p{Zp}\\uffa0\\u2800]`,
  "gu",
);
const approvalCode = (text) =>
  approvalCodes(text.replace(/\r$/gm, ""), approvalHidden);

const approvalWords = {
  edit_file: ["change a file", "edits"],
  write_file: ["write a file", "file writes"],
  rename_file: ["rename a file", "renames"],
  delete_file: ["delete a file", "deletions"],
  run_js: ["run code in a closed sandbox", "code runs"],
  check_file: ["check a file for errors", "checks"],
  read_file: ["read a file", "reading"],
  list_files: ["list the files", "file lists"],
  search_files: ["search the files", "searches"],
  view_diff: ["look at its changes", "looks at changes"],
};

function approvalBody(name, args, preview) {
  const { path, before = "", after = "" } = preview;
  if (name === "edit_file" || name === "write_file")
    return changesDiff(before, after);
  if (name === "delete_file") {
    const count = before.length.toLocaleString("en-US");
    const rows = changesLines(before).length;
    return make("p", {
      text: `The file has ${count} characters in ${plural(rows, "line")}.`,
    });
  }
  if (name === "rename_file")
    return make(
      "dl",
      { class: "approval-names" },
      make("dt", { text: "From" }),
      make("dd", { text: approvalName(path) }),
      make("dt", { text: "To" }),
      make("dd", { text: approvalName(normalizePath(args.to) ?? args.to) }),
    );
  if (name === "check_file") return null;
  const code = name === "run_js" ? after : JSON.stringify(args, null, 2);
  return make("pre", {
    class: "diff approval-code",
    tabindex: "0",
    text: approvalCode(code),
  });
}

/**
 * Resolves to "allow", "always" (this tool, this run) or { deny: reason }.
 * Only its buttons, Escape or Stop close it, never a tap beside it.
 */
function approvalSheet({ name, args, preview, signal }) {
  if (signal?.aborted) return Promise.resolve({ deny: "The run was stopped." });
  return new Promise((resolve) => {
    let answer = null;
    const close = (value) => {
      answer ??= value;
      dialog.close();
    };
    const why = make("input", {
      type: "text",
      class: "approval-why",
      maxlength: "500",
      autocomplete: "off",
      placeholder: "Tell it why, optional",
      "aria-label": "If you deny: tell it why, optional",
    });
    const deny = () => ({ deny: why.value.trim() });
    why.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Enter") return;
      event.preventDefault();
      close(deny());
    });
    const button = (text, kind, onclick) =>
      make("button", { type: "button", class: kind, text, onclick });

    const [wants, all] = Object.hasOwn(approvalWords, name)
      ? approvalWords[name]
      : ["use a tool", "uses of this tool"];
    const title = approvalName(preview.title);
    const writes = name === "edit_file" || name === "write_file";
    const stat = writes && diffStat(preview.before, preview.after);
    const denyButton = button("Deny", "secondary", () => close(deny()));
    const dialog = make(
      "dialog",
      {
        class: "approval",
        "aria-labelledby": "approvalTitle",
        "aria-describedby": "approvalWants",
      },
      make(
        "div",
        { class: "approval-head" },
        make(
          "div",
          {},
          make("h3", { id: "approvalTitle", text: title }),
          make("p", {
            id: "approvalWants",
            class: "muted",
            text: `The agent wants to ${wants}.`,
          }),
        ),
        button("Stop the run", "ghost", stopTask),
      ),
      title !== preview.title &&
        make("p", {
          class: "approval-warning",
          text: "This name has characters that are invisible or look like others. They are shown as \\u{...} codes.",
        }),
      stat &&
        make("p", {
          class: "badge approval-stat",
          text: `+${stat.added} -${stat.removed}`,
        }),
      make(
        "div",
        { class: "approval-body" },
        approvalBody(name, args, preview),
      ),
      why,
      make(
        "div",
        { class: "approval-buttons" },
        denyButton,
        button(`Allow all ${all} this run`, "secondary", () => close("always")),
        button("Allow", "primary", () => close("allow")),
      ),
    );
    const stopped = () => close({ deny: "The run was stopped." });
    signal?.addEventListener("abort", stopped);
    dialog.addEventListener("close", () => {
      signal?.removeEventListener("abort", stopped);
      dialog.remove();
      resolve(answer ?? deny());
    });
    document.body.append(dialog);
    dialog.showModal();
    denyButton.focus();
    buzz(20);
  });
}
