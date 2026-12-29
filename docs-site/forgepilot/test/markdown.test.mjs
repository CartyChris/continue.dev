import assert from "node:assert/strict";
import { test } from "node:test";

import {
  extractCodeBlocks,
  renderMarkdown,
  singleFileFrom,
} from "../src/core/markdown.mjs";

const REL = 'target="_blank" rel="noopener noreferrer nofollow"';
const html = (text, options) => renderMarkdown(text, options);

test("escapes raw HTML everywhere", () => {
  const evil = `<img src=x onerror="alert('1')">&amp;`;
  const safe =
    "&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;amp;";
  assert.equal(html(evil), `<p>${safe}</p>`);
  for (const wrap of [
    (s) => `# ${s}`,
    (s) => `- ${s}`,
    (s) => `- [x] ${s}`,
    (s) => `> ${s}`,
    (s) => `**${s}**`,
    (s) => `\`${s}\``,
    (s) => `| ${s} |\n|---|\n| ${s} |`,
    (s) => `\`\`\`${s}\n${s}\n\`\`\``,
    (s) => `~~~js ${s}.js\n${s}`,
    (s) => `[${s}](https://a.b/${s})`,
    (s) => `![${s}](https://a.b/x)`,
    (s) => `https://a.b/${s}`,
  ]) {
    const out = html(wrap(evil));
    assert.doesNotMatch(out, /<img|onerror="/, wrap("X"));
    assert.match(out, /&lt;img/);
  }
});

test("attributes cannot be broken out of", () => {
  const out = html('[x](https://a.b/"onmouseover="alert(1))');
  assert.doesNotMatch(out, /"onmouseover/);
  assert.match(
    html('```js title="a\'><b>.js"\nx\n```'),
    /data-file="a&#39;&gt;&lt;b&gt;\.js"/,
  );
});

test("headings are capped at h3..h6", () => {
  assert.equal(
    html("# a\n## b ##\n### c\n#### d\n##### e\n###### f"),
    "<h3>a</h3><h4>b</h4><h5>c</h5><h6>d</h6><h6>e</h6><h6>f</h6>",
  );
  assert.equal(html("#nope"), "<p>#nope</p>");
  assert.equal(html("####### no"), "<p>####### no</p>");
});

test("paragraphs and line breaks", () => {
  assert.equal(html("a\nb\n\nc"), "<p>a<br>b</p><p>c</p>");
  assert.equal(html("a\r\nb\r\n\r\nc"), "<p>a<br>b</p><p>c</p>");
  assert.equal(html(""), "");
  assert.equal(html(null), "");
});

test("inline emphasis", () => {
  assert.equal(
    html("**b** *i* ***bi*** ~~s~~ __b__ _i_"),
    "<p><strong>b</strong> <em>i</em> <em><strong>bi</strong></em> " +
      "<del>s</del> <strong>b</strong> <em>i</em></p>",
  );
  assert.equal(html("**a *b* c**"), "<p><strong>a <em>b</em> c</strong></p>");
  for (const literal of ["snake_case_name", "2 * 3 * 4", "**open", "a ~b~"])
    assert.equal(html(literal), `<p>${literal}</p>`);
  assert.equal(html("\\*a\\*"), "<p>*a*</p>");
});

test("mismatched emphasis stays well nested", () => {
  assert.equal(html("*a _b* c_"), "<p><em>a _b</em> c_</p>");
});

test("inline code is literal", () => {
  assert.equal(
    html("`**a** <b> [x](https://a.b)`"),
    "<p><code>**a** &lt;b&gt; [x](https://a.b)</code></p>",
  );
  assert.equal(html("`` a`b ``"), "<p><code>a`b</code></p>");
  assert.equal(html("`open **b**"), "<p>`open <strong>b</strong></p>");
});

test("links", () => {
  assert.equal(
    html("[a **b**](https://x.y/a_(b)_c)"),
    `<p><a href="https://x.y/a_(b)_c" ${REL}>a <strong>b</strong></a></p>`,
  );
  assert.equal(
    html('[a](https://x.y "title")'),
    `<p><a href="https://x.y" ${REL}>a</a></p>`,
  );
  assert.equal(
    html("[m](mailto:a@b.c)"),
    `<p><a href="mailto:a@b.c" ${REL}>m</a></p>`,
  );
  assert.equal(
    html("(see https://x.y/a_b_c?d=1&e=2)."),
    `<p>(see <a href="https://x.y/a_b_c?d=1&amp;e=2" ${REL}>` +
      "https://x.y/a_b_c?d=1&amp;e=2</a>).</p>",
  );
  assert.equal(
    html("**https://x.y**"),
    `<p><strong><a href="https://x.y" ${REL}>https://x.y</a></strong></p>`,
  );
  assert.equal(
    html("[https://x.y](https://x.y)").match(/<a /g).length,
    1,
    "no nested anchors",
  );
});

test("unsafe link targets are shown as text", () => {
  for (const url of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "\u0001javascript:alert(1)",
    "java\u0000script:alert(1)",
    "data:text/html,x",
    "vbscript:x",
    "file:///etc/passwd",
    "//evil.example",
    "src/a.js",
  ])
    for (const bang of ["", "!"]) {
      const out = html(`${bang}[t](${url})`);
      assert.doesNotMatch(out, /<a|href/, url);
      assert.ok(out.includes("[t]("), out);
    }
  assert.match(html("[t](\u0001https://x.y)"), /href="https:\/\/x\.y"/);
});

test("images never load", () => {
  assert.equal(
    html("![cat](https://x.y/c.png) ![](https://x.y/d.png)"),
    `<p><a href="https://x.y/c.png" ${REL}>cat</a> ` +
      `<a href="https://x.y/d.png" ${REL}>image</a></p>`,
  );
  const badge = html("[![ci](https://x.y/b.svg)](https://x.y/ci)");
  assert.equal(badge, `<p><a href="https://x.y/ci" ${REL}>ci</a></p>`);
});

test("lists", () => {
  assert.equal(
    html("- a\n- b\n  - c\n    - d\n- e"),
    "<ul><li>a</li><li>b<ul><li>c<ul><li>d</li></ul></li></ul></li>" +
      "<li>e</li></ul>",
  );
  assert.equal(
    html("1. a\n  - x\n    - y\n2. b"),
    "<ol><li>a<ul><li>x<ul><li>y</li></ul></li></ul></li><li>b</li></ol>",
  );
  assert.equal(html("3. a\n4. b"), '<ol start="3"><li>a</li><li>b</li></ol>');
  assert.equal(html("- a\n\n- b"), "<ul><li>a</li><li>b</li></ul>");
  assert.equal(html("intro\n- a"), "<p>intro</p><ul><li>a</li></ul>");
  assert.equal(html("- a\n\nafter"), "<ul><li>a</li></ul><p>after</p>");
  assert.equal(
    html("- [ ] a\n- [x] b"),
    '<ul><li class="task"><input type="checkbox" disabled> a</li>' +
      '<li class="task"><input type="checkbox" disabled checked> b</li></ul>',
  );
});

test("a fence in a list item ends where it closes", () => {
  const text = "1. step\n   ```js\nlet a;\n\n   b\n   ```\n2. next";
  assert.deepEqual(extractCodeBlocks(text), [
    { lang: "js", file: "", code: "let a;\n\nb\n", closed: true },
  ]);
  assert.match(html(text), /<\/div><\/li><li>next<\/li><\/ol>$/);
  const nested = "- a\n  - ```js\n    x\n    ```\n\nafter";
  assert.match(html(nested), /<\/ul><p>after<\/p>$/);
});

test("blockquotes, rules and tables", () => {
  assert.equal(
    html("> a\n> > b\n\n---\n***"),
    "<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote>" +
      "<hr><hr>",
  );
  assert.equal(
    html("| a | b | c |\n|:--|:-:|--:|\n| 1 | **2** | x \\| y |\nend"),
    '<table><thead><tr><th align="left">a</th><th align="center">b</th>' +
      '<th align="right">c</th></tr></thead><tbody><tr>' +
      '<td align="left">1</td><td align="center"><strong>2</strong></td>' +
      '<td align="right">x | y</td></tr></tbody></table><p>end</p>',
  );
  assert.equal(html("a | b"), "<p>a | b</p>");
});

test("fenced code markup and info strings", () => {
  const COPY =
    '<button type="button" class="code-btn" data-code-action="copy">' +
    "Copy</button>";
  assert.equal(
    html("```js src/a.js\na < b\n```"),
    '<div class="code-block" data-lang="js" data-file="src/a.js">' +
      `<div class="code-head"><span>src/a.js</span>${COPY}</div>` +
      "<pre><code>a &lt; b\n</code></pre></div>",
  );
  const cases = {
    js: ["js", ""],
    "": ["", ""],
    "js src/a.js": ["js", "src/a.js"],
    "src/a.js": ["js", "src/a.js"],
    'js title="src/a.js"': ["js", "src/a.js"],
    "js src/a.js (1-20)": ["js", "src/a.js"],
    "js src/my file.js (1-20)": ["js", "src/my file.js"],
    "js {1,3}": ["js", ""],
    "js copy": ["js", ""],
    __proto__: ["__proto__", ""],
  };
  for (const [info, [lang, file]] of Object.entries(cases)) {
    const [block] = extractCodeBlocks(`\`\`\`${info}\nx\n\`\`\``);
    assert.deepEqual(block, { lang, file, code: "x\n", closed: true }, info);
  }
  const acts = html("```\nx\n```", { actions: true });
  assert.match(acts, /data-code-action="apply">Apply<\/button>/);
  assert.match(acts, /data-code-action="insert">Insert<\/button>/);
  assert.doesNotMatch(html("```\nx\n```"), /apply|insert/);
});

test("only closed code blocks can be applied or inserted", () => {
  for (const text of ["```js a.js\nx", "- item\n  ```js a.js\n  x"]) {
    const open = html(text, { actions: true });
    assert.match(open, /data-code-action="copy"/);
    assert.match(open, /Not complete/);
    assert.doesNotMatch(open, /apply|insert/);
    const live = html(text, { actions: true, live: true });
    assert.doesNotMatch(live, /Not complete|apply|insert/);
    assert.doesNotMatch(html(text), /Not complete/);
  }
});

test("highlight hook receives raw code and language", () => {
  const seen = [];
  const out = html("```js\na<b\n```", {
    highlight: (code, lang) => (seen.push([code, lang]), "<i>ok</i>"),
  });
  assert.deepEqual(seen, [["a<b\n", "js"]]);
  assert.match(out, /<pre><code><i>ok<\/i><\/code><\/pre>/);
});

test("fence lengths, tildes and unclosed fences", () => {
  const four = "````md\n```js\nx\n```\n````";
  assert.deepEqual(extractCodeBlocks(four), [
    { lang: "md", file: "", code: "```js\nx\n```\n", closed: true },
  ]);
  assert.equal(extractCodeBlocks("~~~\n```\n~~~")[0].code, "```\n");
  assert.deepEqual(extractCodeBlocks("hi\n```js\nlet a = **1"), [
    { lang: "js", file: "", code: "let a = **1", closed: false },
  ]);
  assert.match(
    html("hi\n```js\nlet a = **1"),
    /^<p>hi<\/p>.*<pre><code>let a = \*\*1<\/code><\/pre><\/div>$/,
  );
  assert.equal(html("```x```"), "<p><code>x</code></p>");
  assert.deepEqual(extractCodeBlocks("no code"), []);
});

test("every streaming prefix renders", () => {
  const text =
    "# T\n\n- a **b** [l](https://x.y)\n  ```js a.js\n  x\n  ```\n\n" +
    "| a | b |\n|---|---|\n| 1 | 2 |\n\n> q `c`\n\n```\nend\n```";
  for (let i = 0; i <= text.length; i++) {
    const out = html(text.slice(0, i));
    for (const tag of ["ul", "li", "div", "pre", "p", "a", "strong", "table"])
      assert.equal(
        out.split(new RegExp(`<${tag}[ >]`)).length,
        out.split(`</${tag}>`).length,
        `${tag} at ${i}`,
      );
  }
});

test("property: random input gives balanced, known tags only", () => {
  const parts = (
    "* ** *** _ __ ~~ ` `` ``` ~~~ [ ] ]( ) ( ![ < > <b> & \" ' \\ | |-| :-- - " +
    "1. # > [x] a b1 https://x.y (https://x.y) (javascript:x) \n \n\n \n> \n- " +
    "\n  - \n1. \n```js \n|a|b|\n|-|-|\n"
  )
    .split(" ")
    .concat(" ", "  ");
  const known =
    /^<(?:(?:p|h[3-6]|strong|em|del|code|pre|blockquote|ul|ol|li|table|thead|tbody|tr|th|td|span)|ol start="\d+"|li class="task"|a href="(?:https:)[^"<>]*" target="_blank" rel="noopener noreferrer nofollow"|div class="code-head"|div class="code-block" data-lang="[^"<>]*" data-file="[^"<>]*"|button type="button" class="code-btn" data-code-action="copy")>$/;
  let s = 11;
  const rand = (n) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 2 ** 32) * n);
  };
  for (let n = 0; n < 5000; n++) {
    const text = Array.from(
      { length: rand(40) },
      () => parts[rand(parts.length)],
    ).join("");
    const out = html(text);
    const stack = [];
    for (const [tag] of out.matchAll(/<[^>]*>?/g)) {
      if (tag === "<br>" || tag === "<hr>") continue;
      if (/^<input type="checkbox" disabled(?: checked)?>$/.test(tag)) continue;
      const name = /\w+/.exec(tag)[0];
      if (tag.startsWith("</")) assert.equal(stack.pop(), name, text);
      else {
        assert.match(tag, known, text);
        assert.ok(name !== "a" || !stack.includes("a"), text);
        stack.push(name);
      }
    }
    assert.deepEqual(stack, [], text);
  }
});

test("singleFileFrom picks the file, never prose", () => {
  assert.equal(singleFileFrom("Sure! Here you go."), null);
  assert.equal(
    singleFileFrom("a\n```sh\nnpm i\n```\nb\n```js\nlong code here\n```\nc"),
    "long code here\n",
  );
  assert.equal(
    singleFileFrom("```\nx\n```\n```js\nmuch longer but unclosed"),
    "x\n",
  );
  assert.equal(singleFileFrom("ok\n```js\nlet a;"), "let a;");
  assert.equal(singleFileFrom("```\n```"), "");
});

test("pathological input renders in linear time", () => {
  const N = 200_000;
  const fill = (s) => s.repeat(Math.ceil(N / s.length));
  let ticks = "";
  for (let n = 1; ticks.length < N; n++) ticks += "`".repeat(n) + " ";
  const inputs = [
    ...["*", "_", "~", "[", "]", "`", ">", "#", " ", "\\", "|", "!["],
    ...["*a ", "a* ", "*a _b ", "**a *b", "a**b_c~~", "~~a ", "* ", "- "],
    ...["[a](", "[](", "![a](", "[a](https://x.y)", "![a](https://x.y) "],
    ...["https://", "https://a) ", "(https://a", "> ", ">\n", "- a\n", "1. "],
    ...["|a", "|\n", "|a|b|\n|-|-|\n", "```\n", "~~~a\n", "\n", "<", "\t"],
    ...["- ```\n", "  - a\n", " #", "[x] ", "`a", "\r\n", "title='", "a\n"],
  ].map(fill);
  const half = N / 2;
  inputs.push(
    ticks,
    "[".repeat(half) + "](https://x.y)".repeat(half / 13),
    "![".repeat(half / 2) + "](https://x.y)".repeat(half / 13),
    "*a ".repeat(half / 3) + "a* ".repeat(half / 3),
    "# a" + " ".repeat(N) + "b",
    "# a " + "#".repeat(N) + "b",
    "https://a" + ")".repeat(N),
    "[a](" + "(".repeat(N),
    "[a](https://x" + " ".repeat(N) + "b",
    "```" + fill('title="'),
    "|a".repeat(half / 2) + "|\n" + "|-".repeat(half / 2) + "|\n" + fill("|\n"),
    Array.from({ length: 600 }, (_, i) => " ".repeat(i) + "- a").join("\n"),
  );
  for (const input of inputs) {
    const start = performance.now();
    html(input);
    extractCodeBlocks(input);
    const ms = performance.now() - start;
    assert.ok(ms < 1000, `${JSON.stringify(input.slice(0, 24))}: ${ms} ms`);
  }
});
