// Small syntax highlighter. Every scanner makes one pass over the code, and
// the text content of the result always equals the input.

const HL_EXTENSIONS = new Map(
  Object.entries({
    js: "js mjs cjs",
    jsx: "jsx",
    ts: "ts mts cts",
    tsx: "tsx",
    java: "java",
    c: "c h",
    cpp: "cpp cc cxx hpp hh",
    cs: "cs",
    go: "go",
    rust: "rs",
    swift: "swift",
    kotlin: "kt kts",
    php: "php",
    dart: "dart",
    python: "py pyi",
    ruby: "rb",
    shell: "sh bash zsh",
    html: "html htm vue svelte",
    xml: "xml svg",
    css: "css scss less",
    json: "json jsonc webmanifest",
    yaml: "yaml yml",
    sql: "sql",
    markdown: "md mdx markdown",
  }).flatMap(([lang, exts]) => exts.split(" ").map((ext) => [ext, lang])),
);

const HL_ALIASES = new Map([
  ["javascript", "js"],
  ["typescript", "ts"],
  ["c++", "cpp"],
  ["csharp", "cs"],
  ["c#", "cs"],
  ["golang", "go"],
  ["console", "shell"],
]);

const hlWords = (text) => new Set(text.split(" "));

const HL_JS = {
  line: ["//"],
  block: true,
  quotes: "\"'`",
  multiline: "`",
  words: hlWords(
    "abstract any as async await boolean break case catch class const continue " +
      "debugger declare default delete do else enum export extends false " +
      "finally for from function get if implements import in instanceof " +
      "interface keyof let namespace never new null number of override private " +
      "protected public readonly return satisfies set static string super " +
      "switch symbol this throw true try type typeof undefined unknown var " +
      "void while with yield",
  ),
};

const HL_OO = {
  line: ["//"],
  block: true,
  quotes: "\"'",
  triple: ['"""'],
  words: hlWords(
    "abstract actor as assert async await base bool boolean break byte case " +
      "catch char class companion const continue data decimal default defer " +
      "deinit delegate do double dynamic else enum event extends extension " +
      "factory false final finally float for foreach fun func get goto guard " +
      "if implements import in init inout int interface internal is late let " +
      "lock long mixin namespace new nil null object open operator out " +
      "override package params private protected protocol public readonly " +
      "record ref repeat required rethrow return sealed self set short static " +
      "string struct super suspend switch synchronized this throw throws " +
      "transient true try typealias typeof using val var virtual void " +
      "volatile when where while with yield",
  ),
};

const HL_C = {
  line: ["//"],
  block: true,
  quotes: "\"'",
  directives: true,
  words: hlWords(
    "alignas alignof auto bool break case catch char class concept const " +
      "constexpr continue decltype default delete do double else enum explicit " +
      "export extern false final float for friend goto if inline int long " +
      "mutable namespace new noexcept nullptr operator override private " +
      "protected public register requires restrict return short signed sizeof " +
      "static struct switch template this throw true try typedef typename " +
      "union unsigned using virtual void volatile while NULL",
  ),
};

const HL_CONFIGS = new Map(
  Object.entries({
    js: HL_JS,
    jsx: HL_JS,
    ts: HL_JS,
    tsx: HL_JS,
    java: HL_OO,
    swift: HL_OO,
    kotlin: HL_OO,
    dart: { ...HL_OO, triple: ['"""', "'''"] },
    cs: { ...HL_OO, directives: true },
    c: HL_C,
    cpp: HL_C,
    go: {
      line: ["//"],
      block: true,
      quotes: "\"'`",
      multiline: "`",
      words: hlWords(
        "any bool break byte case chan const continue default defer else error " +
          "fallthrough false float32 float64 for func go goto if import int " +
          "int32 int64 interface iota map nil package range return rune select " +
          "string struct switch true type uint uint32 uint64 var",
      ),
    },
    rust: {
      line: ["//"],
      block: true,
      quotes: '"',
      multiline: '"',
      lifetimes: true,
      words: hlWords(
        "as async await bool break char const continue crate dyn else enum " +
          "extern f32 f64 false fn for i32 i64 if impl in let loop match mod " +
          "move mut pub ref return self Self static str struct super trait " +
          "true type u8 u32 u64 union unsafe use usize where while",
      ),
    },
    php: {
      line: ["//", "#"],
      block: true,
      quotes: "\"'",
      multiline: "\"'",
      words: hlWords(
        "abstract array as break case catch class clone const continue default " +
          "do echo else elseif enum extends false final finally fn for foreach " +
          "function global if implements include instanceof interface match " +
          "namespace new null print private protected public readonly require " +
          "require_once return static switch throw trait true try use var " +
          "while yield",
      ),
    },
    python: {
      line: ["#"],
      quotes: "\"'",
      triple: ['"""', "'''"],
      words: hlWords(
        "and as assert async await break case class continue def del elif else " +
          "except False finally for from global if import in is lambda match " +
          "None nonlocal not or pass raise return self True try while with " +
          "yield",
      ),
    },
    ruby: {
      line: ["#"],
      quotes: "\"'`",
      multiline: "\"'`",
      words: hlWords(
        "alias and begin break case class def do else elsif end ensure false " +
          "for if in module next nil not or raise redo require rescue retry " +
          "return self super then true undef unless until when while yield",
      ),
    },
    shell: {
      line: ["#"],
      spacedComments: true,
      quotes: "\"'`",
      multiline: "\"'`",
      rawQuote: "'",
      words: hlWords(
        "break case continue do done elif else esac exit export fi for function " +
          "if in local readonly return select set shift source then trap unset " +
          "until while",
      ),
    },
    css: {
      line: [],
      block: true,
      quotes: "\"'",
      css: true,
      ident: /[A-Za-z_-][\w-]*/y,
      words: hlWords("important"),
    },
    json: {
      line: ["//"],
      block: true,
      quotes: '"',
      json: true,
      words: hlWords("true false null"),
    },
    yaml: {
      line: ["#"],
      spacedComments: true,
      quotes: "\"'",
      multiline: "\"'",
      rawQuote: "'",
      yaml: true,
      ident: /[A-Za-z_][\w.-]*/y,
      words: hlWords("true false null yes no on off"),
    },
    sql: {
      line: ["--"],
      block: true,
      quotes: "\"'`",
      multiline: "\"'`",
      rawQuote: "\"'`",
      ignoreCase: true,
      words: hlWords(
        "add all alter and as asc begin between bigint boolean by cascade case " +
          "check column commit constraint create cross database date default " +
          "delete desc distinct drop else end exists false foreign from full " +
          "function grant group having if in index inner insert integer int " +
          "into is join key left like limit not null offset on or order outer " +
          "primary references replace returning right rollback select set " +
          "table text then timestamp trigger true union unique update using " +
          "values varchar view when where with",
      ),
    },
  }),
);

const HL_IDENT = /[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*/y;
const HL_NUMBER =
  /0[xX][\da-fA-F_]+\w*|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?\w*/y;
const HL_RUST_CHAR = /'(?:\\(?:u\{[\da-fA-F_]{1,8}\}|x..|[^])|[^\\'\n]{1,2})'/y;

function hlEscape(text) {
  const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
  return text.replace(/[&<>"']/g, (c) => map[c] ?? "&#39;");
}

const hlSpan = (cls, text) =>
  `<span class="tok-${cls}">${hlEscape(text)}</span>`;

// End index of a sticky match at `at`, or `at` when there is none.
function hlMatch(regex, code, at) {
  regex.lastIndex = at;
  return regex.test(code) ? regex.lastIndex : at;
}

function hlFind(code, needle, from) {
  const at = code.indexOf(needle, from);
  return at < 0 ? code.length : at + needle.length;
}

function hlStringEnd(code, at, cfg) {
  const quote = code[at];
  const triple = cfg.triple?.find((t) => code.startsWith(t, at));
  if (triple) return hlFind(code, triple, at + 3);
  const multiline = cfg.multiline?.includes(quote);
  const raw = cfg.rawQuote?.includes(quote);
  for (let i = at + 1; i < code.length; i++) {
    if (code[i] === "\\" && !raw) i++;
    else if (code[i] === quote) return i + 1;
    else if (code[i] === "\n" && !multiline) return i;
  }
  return code.length;
}

function hlCommentEnd(code, at, cfg) {
  if (cfg.block && code.startsWith("/*", at)) return hlFind(code, "*/", at + 2);
  if (!cfg.line.some((mark) => code.startsWith(mark, at))) return at;
  if (cfg.spacedComments && at > 0 && !/\s/.test(code[at - 1])) return at;
  const end = code.indexOf("\n", at);
  return end < 0 ? code.length : end;
}

function hlScan(code, cfg) {
  const ident = cfg.ident ?? HL_IDENT;
  let out = "";
  let plain = 0; // start of the text not written yet
  let depth = 0;
  let i = 0;
  const token = (cls, end) => {
    out += hlEscape(code.slice(plain, i)) + hlSpan(cls, code.slice(i, end));
    i = plain = end;
  };
  while (i < code.length) {
    const c = code[i];
    const digit = c >= "0" && c <= "9";
    const nextDigit = code[i + 1] >= "0" && code[i + 1] <= "9";
    let end = hlCommentEnd(code, i, cfg);
    if (end > i) {
      token("c", end);
    } else if (cfg.quotes.includes(c)) {
      end = hlStringEnd(code, i, cfg);
      const key = cfg.json && code[hlMatch(/\s*/y, code, end)] === ":";
      token(key ? "t" : "s", end);
    } else if (
      cfg.lifetimes &&
      c === "'" &&
      (end = hlMatch(HL_RUST_CHAR, code, i)) > i
    ) {
      token("s", end);
    } else if (digit || (cfg.json && c === "-" && nextDigit)) {
      token("n", hlMatch(HL_NUMBER, code, digit ? i : i + 1));
    } else if (
      (cfg.directives && (end = hlMatch(/#[ \t]*[a-z]+/y, code, i)) > i) ||
      (cfg.css && (end = hlMatch(/@[\w-]+/y, code, i)) > i)
    ) {
      token("k", end);
    } else if (
      cfg.css &&
      depth > 0 &&
      (end = hlMatch(/#[\da-fA-F]{3,8}/y, code, i)) > i
    ) {
      token("n", end);
    } else if (
      !(c === "-" && nextDigit) &&
      (end = hlMatch(ident, code, i)) > i
    ) {
      const word = code.slice(i, end);
      const member = code[i - 1] === "." && code[i - 2] !== ".";
      const key =
        (cfg.yaml && hlMatch(/:(?=\s|$)/y, code, end) > end) ||
        (cfg.css && depth > 0 && hlMatch(/\s*:/y, code, end) > end);
      if (key) token("t", end);
      else if (
        !member &&
        cfg.words.has(cfg.ignoreCase ? word.toLowerCase() : word)
      )
        token("k", end);
      else if (code[end] === "(" && !cfg.yaml && !cfg.json) token("f", end);
      else i = end;
    } else {
      if (c === "{") depth++;
      else if (c === "}" && depth > 0) depth--;
      i++;
    }
  }
  return out + hlEscape(code.slice(plain));
}

function hlScanHtml(code) {
  const comment = "<!" + "--";
  let out = "";
  let i = 0;
  const token = (cls, end) => {
    out += hlSpan(cls, code.slice(i, end));
    i = end;
  };
  while (i < code.length) {
    if (code.startsWith(comment, i)) {
      token("c", hlFind(code, "-->", i + 4));
      continue;
    }
    const nameEnd = hlMatch(/<[/!?]?[A-Za-z][\w:.-]*/y, code, i);
    if (nameEnd === i) {
      const next = code.indexOf("<", i + 1);
      const end = next < 0 ? code.length : next;
      out += hlEscape(code.slice(i, end));
      i = end;
      continue;
    }
    const name = code.slice(i + 1, nameEnd).toLowerCase();
    token("t", nameEnd);
    let value = false; // just after "="
    while (i < code.length && code[i] !== "<" && code[i] !== ">") {
      const c = code[i];
      const wordEnd = hlMatch(/[^\s"'<>/=]+/y, code, i);
      if (c === '"' || c === "'") token("s", hlFind(code, c, i + 1));
      else if (wordEnd > i) token(value ? "s" : "t", wordEnd);
      else {
        out += c;
        i++;
        if (c === "=" || /\s/.test(c)) value = c === "=" || value;
        continue;
      }
      value = false;
    }
    if (code[i] !== ">") continue;
    token("t", i + 1);
    if (name !== "script" && name !== "style") continue;
    const close = name === "script" ? /<\/script/gi : /<\/style/gi;
    close.lastIndex = i;
    const end = close.exec(code)?.index ?? code.length;
    const inner = HL_CONFIGS.get(name === "script" ? "js" : "css");
    out += hlScan(code.slice(i, end), inner);
    i = end;
  }
  return out;
}

export function highlightCode(code, lang) {
  const text = String(code ?? "");
  const name = String(lang ?? "")
    .trim()
    .toLowerCase();
  const id = HL_ALIASES.get(name) ?? HL_EXTENSIONS.get(name) ?? name;
  if (id === "html" || id === "xml") return hlScanHtml(text);
  const cfg = HL_CONFIGS.get(id);
  return cfg ? hlScan(text, cfg) : hlEscape(text);
}

// Language id for a file path from its extension, "" when unknown.
export function languageOf(path) {
  const name = String(path).split("/").pop();
  const dot = name.lastIndexOf(".");
  if (dot < 0) return "";
  return HL_EXTENSIONS.get(name.slice(dot + 1).toLowerCase()) ?? "";
}
