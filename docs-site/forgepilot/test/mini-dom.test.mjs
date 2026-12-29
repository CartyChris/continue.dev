import assert from "node:assert/strict";
import { test } from "node:test";
import { bootApp } from "./helpers/boot.mjs";
import { createWindow } from "./helpers/mini-dom.mjs";

const page = (body, options) =>
  createWindow(`<!doctype html><html><body>${body}</body></html>`, options);
const ids = (nodes) => [...nodes].map((n) => n.id).join(" ");
const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const script = (code) => `<script>${code}</scr` + "ipt>";
const COMMENT = "<!" + "-- note <b> -->";

test("parses a document, raw text, attributes and entities", () => {
  const { document } = createWindow(`<!DOCTYPE html>
<html lang="en"><head><meta charset=utf-8><title>A &amp; B</title>
<style>a > b { content: "</b>"; }</style></head>
<body class='x y'>${COMMENT}<input disabled value="a&quot;b" data-n=5>
<textarea>
<b>&lt;raw</textarea><p>one<p>two<ul><li>a<li>b</ul>
&lt;&#39;&#x41;&apos;&nbsp;&bogus;</body></html>`);
  assert.equal(document.documentElement.lang, "en");
  assert.equal(document.title, "A & B");
  assert.equal(document.head.children.length, 3);
  assert.match(document.querySelector("style").textContent, /"<\/b>"/);
  assert.equal(document.body.className, "x y");
  const input = document.querySelector("input");
  assert.equal(input.value, 'a"b');
  assert.equal(input.disabled, true);
  assert.equal(input.childNodes.length, 0);
  assert.equal(input.dataset.n, "5");
  assert.equal(document.querySelector("textarea").value, "<b><raw");
  assert.equal(document.querySelectorAll("body > p").length, 2);
  assert.equal(document.querySelectorAll("ul > li").length, 2);
  assert.match(document.body.textContent, /<'A'\u00a0&bogus;\s*$/);
  assert.doesNotMatch(document.body.textContent, /note/);
  document.title = "New";
  assert.equal(document.querySelector("title").textContent, "New");
});

test("parses options, inline svg and hostile attribute names", () => {
  const { document } = page(
    `<select><option value=a>A<option value=b>B</select>
    <svg viewBox="0 0 1 1"><path d="M0"/><circle r="1"/></svg><i id=after></i>
    <u __proto__=x constructor=y id=u></u>`,
  );
  assert.equal(document.querySelectorAll("select > option").length, 2);
  assert.equal(document.querySelectorAll("svg > *").length, 2);
  assert.equal(
    document.querySelector("svg").getAttribute("viewBox"),
    "0 0 1 1",
  );
  assert.equal(document.getElementById("after").parentNode, document.body);
  const u = document.getElementById("u");
  assert.equal(u.getAttribute("__proto__"), "x");
  assert.equal(u.getAttribute("constructor"), "y");
  assert.equal(u.getAttribute("toString"), null);
});

test("tree navigation and mutation", () => {
  const { document } = page(`<div id=a>t<i id=b></i><i id=c></i>u</div>`);
  const [a, b, c] = ["a", "b", "c"].map((id) => document.getElementById(id));
  assert.equal(a.firstChild.textContent, "t");
  assert.equal(a.lastChild.textContent, "u");
  assert.equal(a.firstElementChild, b);
  assert.equal(b.nextSibling, c);
  assert.equal(b.nextElementSibling, c);
  assert.equal(c.previousElementSibling, b);
  assert.equal(c.nextElementSibling, null);
  assert.equal(b.parentElement, a);
  assert.equal(document.documentElement.parentElement, null);
  assert.equal(document.documentElement.parentNode, document);
  assert.equal(a.childNodes.length, 4);

  const d = document.createElement("i");
  d.id = "d";
  assert.equal(d.isConnected, false);
  assert.equal(a.insertBefore(d, b), d);
  assert.equal(ids(a.children), "d b c");
  a.append(b, "tail");
  a.prepend("head");
  assert.equal(ids(a.children), "d c b");
  assert.equal(a.textContent, "headtutail");
  b.remove();
  assert.equal(b.isConnected, false);
  assert.equal(a.contains(b), false);
  assert.equal(a.contains(a), true);
  c.replaceWith(b, "x");
  assert.equal(ids(a.children), "d b");
  assert.equal(a.removeChild(d), d);
  assert.throws(() => a.removeChild(d), { name: "NotFoundError" });
  assert.throws(() => b.appendChild(a), { name: "HierarchyRequestError" });
  a.insertAdjacentElement("beforebegin", c);
  a.insertAdjacentHTML("beforeend", "<i id=e></i><i id=f></i>");
  a.insertAdjacentHTML("afterbegin", "<i id=g></i>");
  a.insertAdjacentHTML("afterend", "<i id=h></i>");
  assert.equal(ids(a.children), "g b e f");
  assert.equal(ids(document.body.children), "c a h");
  a.replaceChildren(d);
  assert.equal(ids(a.childNodes), "d");
  const fragment = document.createDocumentFragment();
  fragment.append(b, c);
  a.appendChild(fragment);
  assert.equal(ids(a.children), "d b c");
  assert.equal(fragment.childNodes.length, 0);
});

test("a failed check on a node prints the node, not the whole page", () => {
  const { document } = page('<p id="this-one">x</p><i></i><i></i>');
  const message = (actual) => {
    try {
      assert.equal(actual, null);
    } catch (error) {
      return error.message;
    }
  };
  const p = document.querySelector("p");
  p.tabIndex = 0;
  p.focus();
  p.addEventListener("click", () => {});
  assert.match(message(p), /'this-one'/);
  // Node compares the printed text line by line, in memory that grows with
  // the square of its length: a printed page takes all the machine has.
  for (const node of [p, p.firstChild, document, document.body, p.children]) {
    const lines = message(node).split("\n").length;
    assert.ok(lines < 60, `${node} is printed as ${lines} lines`);
  }
  const [one, two] = document.querySelectorAll("i");
  assert.notDeepEqual(one, two);
});

test("collections behave like the browser's, not like arrays", () => {
  const { document } = page(`<div id=a><i></i><i></i></div>`);
  const a = document.getElementById("a");
  assert.equal(a.children.map, undefined);
  assert.equal(document.querySelectorAll("i").map, undefined);
  assert.equal(document.querySelectorAll("i").item(1), a.lastChild);
  const live = a.children;
  a.append(document.createElement("i"));
  assert.equal(live.length, 3);
});

test("innerHTML, outerHTML, textContent and cloneNode", () => {
  const { document } = page(`<div id=a></div>`);
  const a = document.getElementById("a");
  a.textContent = `<b> & "q"`;
  assert.equal(a.children.length, 0);
  assert.equal(a.innerHTML, `&lt;b&gt; &amp; "q"`);
  a.innerHTML = `<b title="x &quot; &amp;">hi</b><br>${COMMENT}`;
  assert.equal(
    a.outerHTML,
    `<div id="a"><b title="x &quot; &amp;">hi</b><br>${COMMENT}</div>`,
  );
  const copy = a.cloneNode(true);
  assert.equal(copy.outerHTML, a.outerHTML);
  assert.equal(copy.parentNode, null);
  assert.equal(a.cloneNode().childNodes.length, 0);
  a.textContent = "";
  assert.equal(a.childNodes.length, 0);
});

test("attributes, reflection, classList, dataset and style", () => {
  const { document } = page(`<div id=a class="x y"></div><button></button>`);
  const a = document.getElementById("a");
  a.setAttribute("ROLE", "tab");
  assert.equal(a.getAttribute("role"), "tab");
  assert.equal(a.hasAttribute("role"), true);
  a.removeAttribute("role");
  assert.equal(a.getAttribute("role"), null);
  assert.equal(a.toggleAttribute("open"), true);
  assert.equal(a.toggleAttribute("open", true), true);
  assert.equal(a.toggleAttribute("open"), false);
  a.hidden = true;
  assert.equal(a.getAttribute("hidden"), "");
  a.hidden = false;
  assert.equal(a.hasAttribute("hidden"), false);
  a.title = "tip";
  assert.equal(a.getAttribute("title"), "tip");
  assert.equal(a.tabIndex, -1);
  assert.equal(document.querySelector("button").tabIndex, 0);
  a.tabIndex = 2;
  assert.equal(a.getAttribute("tabindex"), "2");
  a.setAttribute("aria-label", "L");
  assert.equal(a.ariaLabel, "L");

  a.classList.add("z", "x");
  a.classList.remove("y");
  assert.equal(a.className, "x z");
  assert.equal(a.classList.toggle("x"), false);
  assert.equal(a.classList.toggle("w", true), true);
  assert.equal(a.classList.toggle("w", true), true);
  assert.equal(a.classList.replace("w", "v"), true);
  assert.deepEqual([...a.classList], ["z", "v"]);
  assert.equal(a.classList.contains("v"), true);
  assert.throws(() => a.classList.add("a b"));

  a.dataset.fooBar = 1;
  assert.equal(a.getAttribute("data-foo-bar"), "1");
  assert.equal("fooBar" in a.dataset, true);
  assert.deepEqual(Object.keys(a.dataset), ["fooBar"]);
  delete a.dataset.fooBar;
  assert.equal(a.hasAttribute("data-foo-bar"), false);
  assert.equal(a.dataset.constructor, undefined);

  a.style.backgroundColor = "red";
  a.style.setProperty("--x", "1px");
  assert.equal(a.style.getPropertyValue("background-color"), "red");
  assert.equal(a.getAttribute("style"), "background-color: red; --x: 1px;");
  assert.equal(a.style.removeProperty("--x"), "1px");
  a.style.cssText = "background: url('a;b'); height: 1px";
  assert.equal(a.style.background, "url('a;b')");
  assert.equal(a.style.height, "1px");
  assert.equal(a.style.width, "");
  a.style.height = "";
  assert.equal(a.style.cssText, "background: url('a;b');");
});

test("selectors", () => {
  const { document } = page(`<div id=a class="k one" data-v="ab cd">
    <p id=p1 class=k></p><p id=p2></p><span id=s><b id=b1></b></span>
    <input id=i1 type=checkbox checked name="n"><input id=i2 disabled></div>`);
  const all = (s) => ids(document.querySelectorAll(s));
  assert.equal(all("p"), "p1 p2");
  assert.equal(all("#a > *"), "p1 p2 s i1 i2");
  assert.equal(all(".k"), "a p1");
  assert.equal(all("div.k.one"), "a");
  assert.equal(all("[name]"), "i1");
  assert.equal(all("[name=n], #b1"), "b1 i1");
  assert.equal(all('[data-v="ab cd"]'), "a");
  assert.equal(all("[data-v^=ab][data-v$='cd'][data-v*='b c']"), "a");
  assert.equal(all(":checked"), "i1");
  assert.equal(all("input:disabled"), "i2");
  assert.equal(all("p:not(.k)"), "p2");
  assert.equal(all("#a > :first-child"), "p1");
  assert.equal(all("#a > :last-child"), "i2");
  assert.equal(all("div b"), "b1");
  assert.equal(all("div > b"), "");
  assert.equal(all("p + p"), "p2");
  const b = document.getElementById("b1");
  assert.equal(b.closest(".k").id, "a");
  assert.equal(b.closest(".none"), null);
  assert.equal(b.matches("span > b"), true);
  assert.equal(document.querySelector("nope"), null);
  for (const bad of ["p:hover", "a ~ b", "", "a,", "> a", "#1", "[a=1]", "p >"])
    assert.throws(() => document.querySelector(bad), { name: "SyntaxError" });
});

test("form controls", () => {
  const { document } = page(`
    <input id=t value=hello><input id=n type=number>
    <input id=r1 type=radio name=g value=1 checked>
    <input id=r2 type=radio name=g value=2><input id=r3 type=radio name=h checked>
    <textarea id=ta>abc</textarea><input id=f type=file>
    <select id=s><option>One</option><option value=2 selected>Two</option></select>
    <select id=e></select>`);
  const $ = (id) => document.getElementById(id);
  assert.equal($("t").type, "text");
  $("t").value = "world";
  assert.equal($("t").getAttribute("value"), "hello");
  assert.equal($("t").selectionStart, 5);
  $("t").select();
  assert.deepEqual([$("t").selectionStart, $("t").selectionEnd], [0, 5]);
  $("n").value = "abc";
  assert.equal($("n").value, "");
  $("n").value = 5;
  assert.equal($("n").value, "5");
  $("r2").checked = true;
  assert.equal($("r1").checked, false);
  assert.equal($("r3").checked, true);
  $("ta").setSelectionRange(1, 2);
  $("ta").setRangeText("XY");
  assert.equal($("ta").value, "aXYc");
  $("ta").setRangeText("-", 0, 1, "end");
  assert.equal($("ta").value, "-XYc");
  assert.equal($("ta").selectionStart, 1);
  assert.equal($("ta").name, "");
  assert.equal($("f").files.length, 0);
  $("f").files = [1];
  assert.deepEqual($("f").files, [1]);
  assert.equal($("s").value, "2");
  assert.equal($("s").selectedIndex, 1);
  assert.equal($("s").options.length, 2);
  $("s").value = "One";
  assert.equal($("s").selectedIndex, 0);
  $("s").value = "missing";
  assert.equal($("s").value, "");
  assert.equal($("s").selectedIndex, -1);
  assert.equal($("e").value, "");
  $("s").innerHTML = "<option value=x>X</option><option value=y>Y</option>";
  assert.equal($("s").value, "x");
  $("s").disabled = true;
  assert.equal($("s").hasAttribute("disabled"), true);
});

test("event phases, options and default prevention", () => {
  const window = page(`<div id=a><b id=b></b></div>`);
  const { document } = window;
  const [a, b] = [document.getElementById("a"), document.getElementById("b")];
  const log = [];
  window.addEventListener("x", () => log.push("win-cap"), true);
  window.addEventListener("x", (e) => log.push(e.currentTarget === window));
  a.addEventListener("x", () => log.push("a-cap"), { capture: true });
  a.addEventListener("x", () => log.push("a"));
  a.onx = () => log.push("not a real handler name but still called");
  b.addEventListener("x", (e) => log.push(`b${e.detail}`), { once: true });
  b.dispatchEvent(new window.CustomEvent("x", { detail: 7, bubbles: true }));
  assert.deepEqual(log.slice(0, 4), ["win-cap", "a-cap", "b7", "a"]);
  assert.equal(log.at(-1), true);
  log.length = 0;
  b.dispatchEvent(new window.Event("x"));
  assert.deepEqual(log, ["win-cap", "a-cap"]);

  const controller = new window.AbortController();
  let hits = 0;
  const hit = () => hits++;
  b.addEventListener("y", hit, { signal: controller.signal });
  b.addEventListener("y", hit);
  b.dispatchEvent(new window.Event("y"));
  assert.equal(hits, 1);
  controller.abort();
  b.dispatchEvent(new window.Event("y"));
  assert.equal(hits, 1);
  b.addEventListener("y", hit);
  b.removeEventListener("y", hit);
  b.dispatchEvent(new window.Event("y"));
  assert.equal(hits, 1);

  const stop = (type, method) => {
    const seen = [];
    b.addEventListener(type, (e) => (seen.push(1), e[method]()));
    b.addEventListener(type, () => seen.push(2));
    a.addEventListener(type, () => seen.push(3));
    b.dispatchEvent(new window.Event(type, { bubbles: true }));
    return seen;
  };
  assert.deepEqual(stop("s1", "stopPropagation"), [1, 2]);
  assert.deepEqual(stop("s2", "stopImmediatePropagation"), [1]);

  a.addEventListener("s3", (e) => e.stopPropagation(), true);
  assert.deepEqual(stop("s3", "stopPropagation"), []);

  b.onkeydown = (e) => e.preventDefault();
  const key = new window.KeyboardEvent("keydown", {
    key: "k",
    metaKey: true,
    cancelable: true,
  });
  assert.equal(b.dispatchEvent(key), false);
  assert.equal(key.metaKey && !key.ctrlKey && key.defaultPrevented, true);
  b.addEventListener("p", (e) => e.preventDefault(), { passive: true });
  assert.equal(
    b.dispatchEvent(new window.Event("p", { cancelable: true })),
    true,
  );
  assert.equal(new window.MouseEvent("m", { clientX: 3 }).clientX, 3);
  assert.equal(new window.InputEvent("input", { data: "d" }).data, "d");
  assert.equal(
    new window.PointerEvent("p", { pointerType: "pen" }).pointerType,
    "pen",
  );
  const touches = [{ clientX: 1, clientY: 2 }];
  assert.equal(new window.TouchEvent("t", { touches }).touches[0].clientY, 2);
});

test("click activation", () => {
  const { document } =
    page(`<label id=l><i id=in>x</i><input id=c type=checkbox>
    </label><label id=l2 for=c></label><button id=d disabled></button>
    <input id=r1 type=radio name=g checked><input id=r2 type=radio name=g>`);
  const $ = (id) => document.getElementById(id);
  const log = [];
  for (const type of ["click", "input", "change"])
    $("c").addEventListener(type, () => log.push(`${type}:${$("c").checked}`));
  $("c").click();
  assert.deepEqual(log, ["click:true", "input:true", "change:true"]);
  $("in").click();
  assert.equal($("c").checked, false);
  $("l2").click();
  assert.equal($("c").checked, true);
  $("c").addEventListener("click", (e) => e.preventDefault());
  log.length = 0;
  $("c").click();
  assert.equal($("c").checked, true);
  assert.deepEqual(log, ["click:false"]);
  $("r2").click();
  assert.equal($("r1").checked, false);
  $("d").onclick = () => assert.fail("disabled");
  $("d").click();
});

test("focus management", () => {
  const { document } = page(
    `<input id=a><input id=b><input id=c disabled><p id=p></p>`,
  );
  const [a, b, c, p] = [..."abcp"].map((id) => document.getElementById(id));
  const log = [];
  for (const type of ["focus", "blur", "focusin", "focusout"])
    for (const el of [a, b])
      el.addEventListener(type, () => log.push(el.id + type));
  assert.equal(document.activeElement, document.body);
  a.focus();
  assert.equal(document.activeElement, a);
  b.focus();
  assert.deepEqual(
    log.sort(),
    "afocus afocusin ablur afocusout bfocus bfocusin".split(" ").sort(),
  );
  c.focus();
  p.focus();
  assert.equal(document.activeElement, b);
  b.blur();
  assert.equal(document.activeElement, document.body);
  a.focus();
  a.remove();
  assert.equal(document.activeElement, document.body);
});

test("layout stubs, dialog, canvas and iframe", async () => {
  const { document, HTMLElement } = page(`<div id=a></div>
    <dialog id=d><button id=ok></button></dialog><canvas></canvas>
    <iframe sandbox="allow-scripts"></iframe>`);
  const a = document.getElementById("a");
  assert.ok(a instanceof HTMLElement);
  assert.equal(a.getBoundingClientRect().width, 0);
  for (const name of ["clientHeight", "clientWidth", "offsetHeight"])
    assert.equal(a[name], 0);
  a.scrollHeight = 500;
  a.scrollTo({ top: 40 });
  a.scrollBy(0, 5);
  assert.equal(a.scrollTop, 45);
  a.scrollIntoView();

  const d = document.getElementById("d");
  let closed = 0;
  d.onclose = () => closed++;
  d.showModal();
  assert.equal(d.open && d.hasAttribute("open"), true);
  assert.equal(document.activeElement.id, "ok");
  assert.throws(() => d.showModal(), { name: "InvalidStateError" });
  d.close("yes");
  await wait(5);
  assert.deepEqual([d.open, d.returnValue, closed], [false, "yes", 1]);
  d.show();
  assert.equal(d.open, true);

  const context = document.querySelector("canvas").getContext("2d");
  context.fillStyle = "red";
  context.fillRect(0, 0, 1, 1);
  assert.equal(context.measureText("abc").width, 0);

  const frame = document.querySelector("iframe");
  assert.equal(frame.sandbox, "allow-scripts");
  frame.sandbox = "";
  assert.equal(frame.getAttribute("sandbox"), "");
  frame.srcdoc = "<p>";
  assert.equal(frame.getAttribute("srcdoc"), "<p>");
  frame.contentWindow.postMessage({ a: 1 }, "*");
  assert.deepEqual(frame.contentWindow.sent, [
    { data: { a: 1 }, targetOrigin: "*" },
  ]);
});

test("document basics", () => {
  const window = page("");
  const { document } = window;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "g");
  assert.equal(svg.tagName, "g");
  assert.equal(document.createElement("DIV").tagName, "DIV");
  assert.equal(document.createElement("DIV").localName, "div");
  assert.equal(document.createTextNode("a<b").textContent, "a<b");
  assert.equal(document.visibilityState, "visible");
  assert.equal(document.hidden, false);
  assert.equal(document.execCommand("copy"), false);
  assert.equal(document.getElementById("nope"), null);
  let hits = 0;
  document.addEventListener("click", () => hits++);
  document.body.click();
  assert.equal(hits, 1);
});

test("window: location, navigator, dialogs, timers and stubs", async () => {
  const window = page("", {
    url: "https://a.test/dir/x.html?q=1#h",
    media: { "(prefers-reduced-motion: reduce)": true },
    answers: [true, "typed"],
  });
  const { location, navigator } = window;
  assert.equal(location.href, "https://a.test/dir/x.html?q=1#h");
  assert.deepEqual(
    [location.origin, location.pathname, location.hash, location.search],
    ["https://a.test", "/dir/x.html", "#h", "?q=1"],
  );
  assert.deepEqual(
    [location.protocol, location.host, location.hostname],
    ["https:", "a.test", "a.test"],
  );
  await navigator.clipboard.writeText("copied");
  assert.equal(navigator.clipboard.text, "copied");
  assert.equal(navigator.vibrate(5), true);
  assert.equal(navigator.onLine, true);
  assert.equal(
    typeof navigator.userAgent + typeof navigator.language,
    "stringstring",
  );

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  assert.equal(reduced.matches, true);
  reduced.addEventListener("change", () => {});
  reduced.removeEventListener("change", () => {});
  assert.equal(window.matchMedia("(min-width: 1px)").matches, false);
  window.visualViewport.addEventListener("resize", () => {});

  assert.equal(window.alert("a"), undefined);
  assert.equal(window.confirm("c"), true);
  assert.equal(window.prompt("p", "d"), "typed");
  assert.equal(window.confirm("again"), false);
  assert.deepEqual(
    window.dialogs.map((d) => `${d.type}:${d.message}`),
    ["alert:a", "confirm:c", "prompt:p", "confirm:again"],
  );
  assert.equal(window.open("https://b.test"), null);
  assert.equal(window.opened[0].url, "https://b.test");

  const time = await new Promise(window.requestAnimationFrame);
  assert.equal(typeof time, "number");
  const id = window.requestAnimationFrame(() => assert.fail("cancelled"));
  window.cancelAnimationFrame(id);
  const early = window.setTimeout(() => assert.fail("cleared"), 0);
  window.clearTimeout(early);
  await wait(5);
  window.document.body.style.color = "red";
  assert.equal(window.getComputedStyle(window.document.body).color, "red");
  assert.equal(window.atob(window.btoa("hi")), "hi");
  assert.equal(typeof window.performance.now(), "number");
  assert.equal(window.crypto.randomUUID().length, 36);
  for (const name of ["Mutation", "Resize", "Intersection"]) {
    const observer = new window[`${name}Observer`](() => {});
    observer.observe(window.document.body);
    observer.disconnect();
  }
  assert.equal(window.parent, window);
  assert.equal(window.top === window && window.self === window, true);
  assert.deepEqual(window.structuredClone({ a: [1] }), { a: [1] });
});

test("window: fetch, blobs, files and object URLs", async () => {
  await assert.rejects(page("").fetch("/x"), { name: "TypeError" });
  const window = page("", { fetch: async (url) => `got ${url}` });
  assert.equal(await window.fetch("/x"), "got /x");
  const blob = new window.Blob(["hi"], { type: "text/plain" });
  const url = window.URL.createObjectURL(blob);
  assert.match(url, /^blob:/);
  assert.equal(window.objectUrls[0].url, url);
  assert.equal(window.objectUrls[0].blob, blob);
  window.URL.revokeObjectURL(url);
  assert.equal(window.objectUrls[0].revoked, true);
  assert.equal(new window.URL("b", "https://a.test/").href, "https://a.test/b");
  const read = (method, file) =>
    new Promise((resolve) => {
      const reader = new window.FileReader();
      reader.onload = (e) => resolve(e.target.result);
      reader[method](file);
      assert.equal(reader.result, null);
    });
  const file = new window.File(["hi"], "a.txt", { type: "text/plain" });
  assert.equal(await read("readAsText", file), "hi");
  assert.equal(
    await read("readAsDataURL", file),
    "data:text/plain;base64,aGk=",
  );
  const bytes = new window.TextEncoder().encode("é");
  assert.equal(new window.TextDecoder().decode(bytes), "é");
});

test("storage semantics, seed and quota", () => {
  const { localStorage, sessionStorage } = page("", {
    localStorage: { a: "1" },
    quota: 12,
  });
  assert.equal(localStorage.getItem("a"), "1");
  assert.equal(localStorage.getItem("constructor"), null);
  localStorage.setItem("__proto__", 5);
  assert.equal(localStorage.getItem("__proto__"), "5");
  assert.equal(localStorage.length, 2);
  assert.equal(localStorage.key(0), "a");
  assert.equal(localStorage.key(9), null);
  localStorage.removeItem("__proto__");
  assert.deepEqual(Object.keys(localStorage), ["a"]);
  assert.throws(() => localStorage.setItem("b", "x".repeat(20)), {
    name: "QuotaExceededError",
  });
  assert.equal(localStorage.getItem("b"), null);
  localStorage.b = "2";
  assert.equal(localStorage.getItem("b"), "2");
  localStorage.clear();
  assert.equal(localStorage.length, 0);
  assert.equal(sessionStorage.getItem("a"), null);
});

test("bootApp runs classic scripts in one global scope", async () => {
  const app = await bootApp({
    html: `<body><button id=b></button><input id=i>
      ${script("var one = 1; const two = 2; window.three = extra;")}
      <script type="application/json">{"not": "code"}</scr${""}ipt>
      <script src="x.js"></scr${""}ipt>
      ${script(`function f() { return one + two + three; }
        globalThis.same = globalThis === window && window.f === f;
        document.getElementById("i").oninput = (e) => (seen = e.target.value);
        document.getElementById("i").onkeydown = (e) => (key = e);
        var seen, key;
        setInterval(() => {}, 1);`)}</body>`,
    globals: { extra: 3 },
    localStorage: { k: "v" },
  });
  const { window } = app;
  assert.equal(window.f(), 6);
  assert.equal(window.same, true);
  assert.equal(window.localStorage.getItem("k"), "v");
  app.type("#i", "abc");
  assert.equal(window.seen, "abc");
  app.press("#i", "Enter", { metaKey: true });
  assert.equal(window.key.key + window.key.metaKey, "Entertrue");
  assert.equal(app.$$("input").length, 1);
  assert.equal(app.$("#b"), app.document.getElementById("b"));
  assert.throws(() => app.click("#missing"), /#missing/);
  assert.deepEqual(app.errors, []);
  app.close();
});

test("bootApp collects uncaught errors and rejections", async () => {
  const app = await bootApp({
    html: `<button></button>${script(`
      document.querySelector("button").onclick = () => { throw new Error("E1"); };
      setTimeout(() => { throw new Error("E2"); });
      Promise.reject(new Error("E3"));
      fetch("/offline");`)}`,
  });
  app.click("button");
  await app.tick(10);
  assert.deepEqual(app.errors.map((e) => e.message).sort(), [
    "E1",
    "E2",
    "E3",
    "Failed to fetch",
  ]);
  app.close();
  let ran = false;
  app.window.setTimeout(() => (ran = true));
  await wait(5);
  assert.equal(ran, false);
});

test("bootApp rejects with the page's own line numbers", async () => {
  await assert.rejects(
    bootApp({ html: `<p>\n</p>\n${script("\n  nope();")}` }),
    (error) => {
      assert.equal(error.name, "ReferenceError");
      assert.match(error.stack, /page\.html:4:3/);
      return true;
    },
  );
});

/* ---------- the shipped page ---------- */
async function bootShipped(t, localStorage) {
  const app = await bootApp({
    localStorage,
    globals: { __forgepilotStrict: true }, // a part that cannot draw throws
  });
  t.after(app.close);
  await app.window.forgepilotReady;
  await app.tick();
  return app;
}
/** Every file as a person sees it: opened from the tree, read in the editor. */
function readFiles(app) {
  const paths = app.$$("#fileTree [data-file]").map((el) => el.dataset.file);
  return Object.fromEntries(
    paths.map((path) => {
      app.click(`#fileTree [data-file="${path}"]`);
      return [path, app.$("#editor").value];
    }),
  );
}

test("the shipped page starts with nothing stored", async (t) => {
  const app = await bootShipped(t);
  assert.equal(app.$("#welcome").open, true);
  const lookAround = app
    .$$("#welcome button")
    .find((button) => button.textContent === "Look around first");
  app.click(lookAround);
  await app.tick();
  assert.equal(app.$("#welcome"), null);
  assert.deepEqual(app.errors, []);
});

test("the shipped page opens every view from the navigation", async (t) => {
  const app = await bootShipped(t);
  app.click("#startBtn");
  const views = app.$$(".view").map((view) => view.id);
  const opened = app.$$("nav [data-view]").map((button) => {
    button.click();
    const shown = app.$$(".view:not(.hidden)").map((view) => view.id);
    assert.deepEqual(shown, [`${button.dataset.view}View`]);
    assert.equal(button.getAttribute("aria-current"), "page");
    return shown[0];
  });
  assert.equal(views.length, 8);
  assert.deepEqual([...new Set(opened)].sort(), views.sort());
  await app.tick();
  assert.deepEqual(app.errors, []);
});

test("the shipped page has the same files after a reload", async (t) => {
  const app = await bootShipped(t);
  app.click("#startBtn");
  await app.tick();
  app.click('#fileTree [data-file="README.md"]');
  app.type("#editor", "# Mine\n\n<b>é</b>\n");
  const files = readFiles(app);
  assert.equal(Object.keys(files).length, 6);
  assert.equal(files["README.md"], "# Mine\n\n<b>é</b>\n");
  app.window.dispatchEvent(new app.window.Event("pagehide"));

  const again = await bootShipped(t, { ...app.window.localStorage });
  assert.equal(again.$("#welcome"), null);
  assert.deepEqual(readFiles(again), files);
  assert.deepEqual([...app.errors, ...again.errors], []);
});
