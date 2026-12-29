// A Worker for the page. The code of its blob: address runs in a real thread,
// so a test can see that an endless pattern is stopped and the page goes on.
import { Worker as Thread } from "node:worker_threads";

const prelude = `const { parentPort } = require("node:worker_threads");
globalThis.postMessage = (data) => parentPort.postMessage(data);
parentPort.on("message", (data) => globalThis.onmessage({ data }));
`;

/**
 * Adds Worker to the page's window; `started` lists the ones it made, each with
 * what it was `sent`. `started.delay` is how long the next ones take to start.
 */
export function addWorker(window) {
  const started = Object.assign([], { delay: 0 });
  window.Worker = class {
    ended = false;
    sent = [];
    #thread;
    constructor(url) {
      const { blob } = window.objectUrls.find((entry) => entry.url === url);
      const { delay } = started;
      this.#thread = blob.text().then(async (code) => {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        if (this.ended) return null;
        const thread = new Thread(prelude + code, { eval: true });
        thread.on("message", (data) => this.onmessage?.({ data }));
        thread.on("error", (error) => this.onerror?.(error));
        return thread;
      });
      started.push(this);
    }
    async postMessage(data) {
      this.sent.push(data);
      (await this.#thread)?.postMessage(data);
    }
    async terminate() {
      this.ended = true;
      (await this.#thread)?.terminate();
    }
  };
  return started;
}
