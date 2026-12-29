// A tiny indexedDB: one store, enough for the app, with faults on request.
// faults: { open, get, put, clear } hold an Error to fail with, or "hang".
export function fakeIndexedDB(records = new Map(), faults = {}) {
  const settle = (request, work) => {
    queueMicrotask(() => {
      try {
        request.result = work();
        request.onsuccess?.();
      } catch (error) {
        request.error = error;
        request.onerror?.();
      }
    });
    return request;
  };
  const check = (name) => {
    const fault = faults[name];
    if (fault instanceof Error) throw fault;
  };
  let opened = 0;
  return {
    deleteDatabase() {},
    records,
    faults,
    get opened() {
      return opened;
    },
    open() {
      const request = {};
      if (faults.open === "hang") return request;
      return settle(request, () => {
        check("open");
        opened += 1;
        let closed = false;
        return {
          createObjectStore() {},
          close() {
            closed = true;
          },
          // The system closes connections of an app in the background.
          drop() {
            closed = true;
          },
          transaction() {
            if (closed || faults.dropped) {
              faults.dropped = false;
              throw new DOMException("closing", "InvalidStateError");
            }
            const tx = {};
            tx.objectStore = () => ({
              get: (key) =>
                settle({}, () => {
                  check("get");
                  return records.get(key);
                }),
              put(value, key) {
                queueMicrotask(() => {
                  const fault = faults.put;
                  if (fault && !(fault.max && value.length <= fault.max)) {
                    tx.error = fault;
                    tx.onerror?.();
                  } else {
                    records.set(key, value);
                    tx.oncomplete?.();
                  }
                });
              },
              clear() {
                queueMicrotask(() => {
                  if (faults.clear) {
                    tx.error = faults.clear;
                    tx.onerror?.();
                  } else {
                    records.clear();
                    tx.oncomplete?.();
                  }
                });
              },
            });
            return tx;
          },
        };
      });
    },
  };
}
