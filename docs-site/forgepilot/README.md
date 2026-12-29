# ForgePilot Local, the sources

ForgePilot Local is one HTML file, `docs-site/public/forgepilot-local/index.html`.
That file is built from this folder. Edit here, then build:

```sh
node docs-site/forgepilot/build.mjs          # writes the page
node docs-site/forgepilot/build.mjs --check  # fails if the page is out of date
node --test 'docs-site/forgepilot/test/*.test.mjs'
```

There is nothing to install for any of that.

- `src/core/*.mjs` holds the logic: no DOM, one job per file, tested in Node.
- `src/ui/*.js` holds the interface. The files share one scope and run in name order.
- `src/template.html` and `src/styles.css` are the page and its styles.
- `test/browser/` runs the built page in Chromium and WebKit. It needs Playwright, so it runs on GitHub.

Two rules keep a person's API key safe:

- Code the workbench did not write (previews, code the agent runs) runs only in a sandboxed frame without `allow-same-origin`. See `src/core/sandbox.mjs`.
- Every bit of model output, file text and imported data is escaped before it becomes HTML.
