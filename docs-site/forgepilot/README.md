# ForgePilot Local, the sources

ForgePilot Local is one HTML file, `docs-site/public/forgepilot-local/index.html`.
That file is built from this folder. Never edit it by hand. Edit here, then build:

```sh
node docs-site/forgepilot/build.mjs          # writes the page
node docs-site/forgepilot/build.mjs --check  # fails if the page is out of date
node --test docs-site/forgepilot/test/*.test.mjs
```

There is nothing to install for any of that.

## Where things are

- `src/core/*.mjs` holds the logic: no DOM, one job per file.
- `src/ui/*.js` holds the interface. The files share one scope and run in name order.
- `src/views/*.html` holds the HTML of each screen. `src/template.html` is the page around them and includes them by name.
- `src/styles.css` holds the shared look and the colours. `src/styles/*.css` holds the styles of each part, added after it in name order.

## Tests

- `test/*.test.mjs` runs in Node. The files named `ui-*` start the whole page on a small stand-in for the browser's DOM (`test/helpers/mini-dom.mjs`) and then click and type like a person.
- `test/browser/` runs the built page in real Chromium and WebKit. It needs Playwright, so it runs on GitHub (`.github/workflows/forgepilot.yml`).

## How the page saves

- Files, chats and settings are saved in the browser, in IndexedDB. Where that is missing, localStorage is used.
- Only one tab saves. A second tab says that its changes are not saved, and has a button to take over.
- The browser may clear the data when space runs low. Settings has a button that asks it not to, and buttons to export.

## What leaves the device

There is no ForgePilot server and no tracking.

- Model requests go to the service you choose: OpenRouter, or a model server at the address you set. They hold your message and what goes with it, such as files and earlier messages.
- The OpenRouter key is only ever sent to `openrouter.ai`.
- The list of models is fetched from `openrouter.ai`, without the key.
- GitHub projects and doc pages are fetched only when you ask for them, without the key or cookies.
- A page in the preview has no internet unless you allow it. If you do, that page can send what it can see to the addresses you allowed.

## Rules that keep a person's key safe

- Code the workbench did not write (previews, code the agent runs) runs only in a sandboxed frame without `allow-same-origin`. See `src/core/sandbox.mjs`.
- Every bit of model output, file text and imported data is escaped before it becomes HTML.

## Known limits

- A page in the preview can loop forever. In browsers where the preview shares a process with the app, that freezes the tab.
- In WebKit (Safari), a hostile script in a preview can still open a connection to an address of its choice through a preconnect hint. No page data is sent beyond the host name, but a script can choose that name.
- A key you choose to remember is stored unencrypted in this browser.
