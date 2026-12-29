// A Worker for the page. The code of its blob: address runs in a real thread,
// so a test can see that an endless pattern is stopped and the page goes on.
import { Worker as Thread } from "node:worker_threads";

const prelude = `const { parentPort } = require("node:worker_threads");
globalThis.postMessage = (data) => parentPort.postMessage(data);
parentPort.on("message", (data) => globalThis.onmessage({ data }));
`;

/** Adds Worker to the page's window; `started` lists the ones it made. */
export function addWorker(window) {
  const started = [];
  window.Worker = class {
    ended = false;
    #thread;
    constructor(url) {
      const { blob } = window.objectUrls.find((entry) => entry.url === url);
      this.#thread = blob.text().then((code) => {
        if (this.ended) return null;
        const thread = new Thread(prelude + code, { eval: true });
        thread.on("message", (data) => this.onmessage?.({ data }));
        thread.on("error", (error) => this.onerror?.(error));
        return thread;
      });
      started.push(this);
    }
    async postMessage(data) {
      (await this.#thread)?.postMessage(data);
    }
    async terminate() {
      this.ended = true;
      (await this.#thread)?.terminate();
    }
  };
  return started;
}
