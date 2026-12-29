// Keeps the last good copy of ForgePilot for when there is no connection.
// Only the page and its manifest: never another site, never a request to a
// model. Change the version when this file changes what it stores.
const PREFIX = "forgepilot-local-";
const CACHE = `${PREFIX}v3`;
const PAGE = new URL("index.html", self.location).href;
const FOLDER = new URL("./", self.location).href;
const MANIFEST = new URL("manifest.webmanifest", self.location).href;
const PATIENCE = 4000; // ms for the network, when there is a copy to show

/** The name a request is stored under, or null when it is none of ours. */
function keyOf(request) {
  if (request.method !== "GET") return null;
  const url = new URL(request.url);
  const address = url.origin + url.pathname;
  if (address === FOLDER || address === PAGE) return PAGE;
  return address === MANIFEST ? MANIFEST : null;
}

/** A copy: browsers refuse a stored answer that came through a redirect. */
const whole = async (response) =>
  new Response(await response.blob(), { headers: response.headers });
async function store(key, response) {
  if (!response.ok) return;
  await (await caches.open(CACHE)).put(key, await whole(response));
}
const stored = async (key) => (await caches.open(CACHE)).match(key);

/**
 * The network first, so a new version always wins; the copy when it fails or is
 * slow. Then the network goes on, and the page is told of a new version.
 */
async function answer(event, key) {
  const copy = await stored(key).catch(() => undefined);
  const old = copy?.clone();
  let late = false;
  const load = async () => {
    const response = await fetch(event.request, { cache: "no-cache" });
    const fresh = response.ok ? response.clone() : null;
    // With a copy to show, a page that stops half way counts as slow too.
    return { response, fresh: fresh && copy ? await whole(fresh) : fresh };
  };
  const loading = load();
  const keep = async () => {
    const { fresh } = await loading;
    if (!fresh) return;
    const text = late && key === PAGE ? await fresh.clone().text() : null;
    await store(key, fresh);
    if (text === null || text === (await old.text())) return;
    const page = await self.clients.get(event.resultingClientId);
    page?.postMessage({ type: "forgepilot-new-version" });
  };
  // A full disk must not cost the person the page.
  event.waitUntil(keep().catch(() => {}));
  if (!copy) return (await loading).response;
  const patience = new Promise((resolve) => setTimeout(resolve, PATIENCE));
  const found = await Promise.race([loading, patience]).catch(() => null);
  if (found && found.response.status < 500) return found.response;
  late = !found;
  return copy;
}

self.addEventListener("fetch", (event) => {
  const key = keyOf(event.request);
  if (key) event.respondWith(answer(event, key));
});

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    Promise.all(
      [PAGE, MANIFEST].map(async (url) =>
        store(url, await fetch(url, { cache: "no-cache" })),
      ),
    ),
  );
});

self.addEventListener("activate", (event) => {
  const clean = async () => {
    for (const name of await caches.keys())
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    await self.clients.claim();
  };
  event.waitUntil(clean());
});

// An open page asks whether the server has something newer than what it loaded.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "forgepilot-check") return;
  const check = async () => {
    const [fresh, copy] = await Promise.all([
      fetch(PAGE, { cache: "no-cache" }),
      stored(PAGE),
    ]);
    if (!fresh.ok || !copy) return;
    if ((await fresh.text()) !== (await copy.text()))
      event.source.postMessage({ type: "forgepilot-new-version" });
  };
  event.waitUntil(check().catch(() => {}));
});
