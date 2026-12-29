// A tiny indexedDB: one store, enough for the app, with faults on request.
// faults: { open, get, put, clear } hold an Error to fail with, or "hang".
// As in WebKit, a transaction has no `error` yet when its request fails.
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
  const connections = new Set();
  const failed = (tx, fault) => {
    tx.onerror?.({ target: { error: fault } });
    tx.error = fault;
    tx.onabort?.({ target: tx });
  };
  return {
    // Waits, as the real one does, for every connection to be closed.
    deleteDatabase() {
      const request = {};
      queueMicrotask(() => {
        for (const db of [...connections]) db.onversionchange?.();
        if (connections.size) return;
        records.clear();
        request.onsuccess?.();
      });
      return request;
    },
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
        const db = {
          createObjectStore() {},
          close() {
            closed = true;
            connections.delete(db);
          },
          transaction() {
            if (closed || faults.dropped) {
              faults.dropped = false;
              throw new DOMException("closing", "InvalidStateError");
            }
            const tx = { error: null };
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
                    failed(tx, fault);
                  } else {
                    records.set(key, value);
                    tx.oncomplete?.();
                  }
                });
              },
              clear() {
                queueMicrotask(() => {
                  if (faults.clear) {
                    failed(tx, faults.clear);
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
        connections.add(db);
        return db;
      });
    },
  };
}
