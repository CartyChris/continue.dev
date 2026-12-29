import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createWindow } from "./mini-dom.mjs";

const PAGE = new URL(
  "../../../public/forgepilot-local/index.html",
  import.meta.url,
);
const TYPED_ARRAYS =
  "ArrayBuffer DataView Int8Array Uint8Array Uint8ClampedArray Int16Array " +
  "Uint16Array Int32Array Uint32Array Float32Array Float64Array";

/* Unhandled rejections from a page belong to that page, not to the test
   runner, which would fail the test. Everything else goes to the listeners
   that were there before. */
const openPages = new Set();
let otherListeners = [];
function onRejection(reason, promise) {
  for (const page of openPages)
    if (promise instanceof page.Promise) return page.report(reason);
  if (!otherListeners.length) throw reason;
  for (const listener of otherListeners)
    listener.call(process, reason, promise);
}
function trackRejections(page) {
  if (!openPages.size) {
    otherListeners = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", onRejection);
  }
  openPages.add(page);
}
function untrackRejections(page) {
  if (!openPages.delete(page) || openPages.size) return;
  process.off("unhandledRejection", onRejection);
  for (const listener of otherListeners)
    process.on("unhandledRejection", listener);
}

function runScripts(document, context, source, filename) {
  for (const script of document.querySelectorAll("script")) {
    const type = script.getAttribute("type");
    if (script.hasAttribute("src") || (type && type !== "text/javascript"))
      continue;
    const before = source.slice(0, script.sourceOffset ?? 0);
    vm.runInContext(script.textContent, context, {
      filename,
      lineOffset: before.split("\n").length - 1,
      columnOffset: before.length - before.lastIndexOf("\n") - 1,
    });
  }
}

/** Boots a page and returns helpers to drive it. Always call close(). */
export async function bootApp({ html, globals, ...options } = {}) {
  const source = html ?? (await readFile(PAGE, "utf8"));
  const errors = [];
  const sandbox = createWindow(source, {
    ...options,
    onError: (error) => errors.push(error),
  });
  // Host APIs return host buffers, so the page must share those classes for
  // `instanceof` to work.
  for (const name of TYPED_ARRAYS.split(" ")) sandbox[name] = globalThis[name];
  const stopTimers = sandbox.close; // the page may redefine close()
  Object.assign(sandbox, globals);

  vm.createContext(sandbox);
  const window = vm.runInContext("globalThis", sandbox);
  for (const name of ["window", "self", "parent", "top"])
    sandbox[name] = window;
  // Page promises, so that an unhandled failure is traced to the page.
  sandbox.fetch = vm.runInContext(
    "(f) => async (...args) => f(...args)",
    sandbox,
  )(sandbox.fetch);

  const page = {
    Promise: vm.runInContext("Promise", sandbox),
    report: (reason) => errors.push(reason),
  };
  const close = () => {
    stopTimers();
    untrackRejections(page);
  };
  const { document } = sandbox;
  const event = (Class, type, init) =>
    new sandbox[Class](type, { bubbles: true, cancelable: true, ...init });
  trackRejections(page);
  try {
    document.readyState = "loading";
    runScripts(
      document,
      sandbox,
      source,
      html === undefined ? PAGE.pathname : "page.html",
    );
    document.readyState = "interactive";
    document.dispatchEvent(event("Event", "DOMContentLoaded"));
    document.readyState = "complete";
    window.dispatchEvent(new sandbox.Event("load"));
  } catch (error) {
    close();
    throw error;
  }

  const $ = (selector) => document.querySelector(selector);
  const need = (target) => {
    const el = typeof target === "string" ? $(target) : target;
    if (!el) throw new Error(`No element matches ${target}`);
    return el;
  };
  return {
    window,
    document,
    errors,
    close,
    $,
    $$: (selector) => [...document.querySelectorAll(selector)],
    click: (target) => need(target).click(),
    type(target, text) {
      const el = need(target);
      el.focus();
      el.value = text;
      el.dispatchEvent(event("InputEvent", "input", { data: String(text) }));
    },
    /** Returns false when the page prevented the keydown's default. */
    press(target, key, modifiers) {
      const el = need(target);
      const init = { key, ...modifiers };
      const allowed = el.dispatchEvent(event("KeyboardEvent", "keydown", init));
      el.dispatchEvent(event("KeyboardEvent", "keyup", init));
      return allowed;
    },
    tick: (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
