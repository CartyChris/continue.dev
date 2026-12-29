import { normalizePath } from "./workspace.mjs";

const IMPORT_MAX_FILE = 1e6;
const IMPORT_MAX_TOTAL = 8e6;
const importSkipDirs = ["node_modules", ".git", "dist", "build", ".next"];
const importLockFile =
  /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb|go\.sum|.+\.lock)$/;
const importSecretFile = /^(\.env|\.env\..+|.+\.pem|.*\.key|id_rsa.*)$/;
const importBinaryFile =
  /\.(png|jpe?g|gif|webp|avif|heic|ico|icns|bmp|tiff?|psd|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|war|class|exe|dll|so|dylib|a|o|bin|wasm|node|dmg|iso|woff2?|ttf|otf|eot|mp[34]|m4[av]|mov|avi|mkv|webm|wav|ogg|flac|sqlite3?|db|pyc|pack|lockb)$/;
const importTotalReason = "over the total size limit for one project";

const importSkipReason = (path, size, maxFile) => {
  const parts = path.toLowerCase().split("/");
  const name = parts.pop();
  const dir = importSkipDirs.find((d) => parts.includes(d));
  if (dir) return `inside ${dir}/, which holds generated files`;
  if (importSecretFile.test(name) && name !== ".env.example")
    return "this kind of file usually holds secrets";
  if (importLockFile.test(name) && size > 200_000)
    return "lock file over 200 KB";
  if (size > maxFile)
    return `too large (limit ${Math.round(maxFile / 1000)} KB)`;
  return null;
};

export function planImport(
  items,
  {
    existing = {},
    maxFile = IMPORT_MAX_FILE,
    maxTotal = IMPORT_MAX_TOTAL,
  } = {},
) {
  const encoder = new TextEncoder();
  const clean = items.map((item) => ({
    ...item,
    clean: normalizePath(item.path),
  }));
  const usable = clean.filter((item) => item.clean !== null);
  const top = usable[0]?.clean.split("/")[0];
  const strip =
    top !== undefined &&
    !importSkipDirs.includes(top.toLowerCase()) &&
    usable.every((item) => item.clean.startsWith(`${top}/`));

  const files = new Map();
  const skipped = [];
  let total = 0;
  for (const item of clean) {
    if (item.clean === null) {
      skipped.push({ path: String(item.path), reason: "not a usable path" });
      continue;
    }
    // Stripping can uncover nothing unsafe: every segment was checked above.
    const path = strip ? item.clean.slice(top.length + 1) : item.clean;
    const isText = typeof item.text === "string";
    const size = isText
      ? encoder.encode(item.text).length
      : Number(item.size) || 0;
    let reason = importSkipReason(path, size, maxFile);
    if (!reason && !isText) reason = "binary file";
    if (!reason && files.has(path)) reason = "listed twice; kept the first";
    if (!reason && total + size > maxTotal) reason = importTotalReason;
    if (reason) {
      skipped.push({ path, reason });
      continue;
    }
    total += size;
    files.set(path, item.text);
  }
  return {
    files: Object.fromEntries(files),
    skipped,
    conflicts: [...files.keys()].filter((p) => Object.hasOwn(existing, p)),
  };
}

export function parseRepoUrl(text) {
  if (typeof text !== "string") return null;
  const match =
    /^(https:\/\/github\.com\/)?([a-z\d][a-z\d-]{0,38})\/([\w.-]{1,100})(?:\/tree\/([\w.-]{1,200})((?:\/[^/\\?#]+)*))?\/?$/i.exec(
      text.trim(),
    );
  if (!match) return null;
  const [, host, owner, name, ref = null, folder = ""] = match;
  const repo = name.replace(/\.git$/i, "");
  if (/^\.{0,2}$/.test(repo) || (ref && (!host || /^\.+$/.test(ref))))
    return null;
  let dir = "";
  if (folder) {
    try {
      dir = decodeURIComponent(folder.slice(1));
    } catch {
      return null;
    }
    if (normalizePath(dir) !== dir) return null;
  }
  return { owner, repo, ref, dir };
}

const importNetError = (e, what) => {
  const status = e?.status;
  if (status === 404)
    return new Error(
      `${what} was not found on GitHub. Check the name; private repositories cannot be opened here.`,
    );
  if (status === 403 || status === 429)
    return new Error(
      "GitHub's hourly limit for visitors is used up. Try again later, or import a zip instead.",
    );
  return new Error(
    status
      ? `GitHub answered with an error (${status}). Try again later.`
      : "GitHub could not be reached. Check your connection.",
  );
};

const importSegments = (path) =>
  path.split("/").map(encodeURIComponent).join("/");

/**
 * `spec` comes from parseRepoUrl. `fetchJson(url)` and `fetchText(url)` reject
 * with an error that has a numeric `status` for an HTTP failure.
 * Resolves to `{ ref, items, skipped }`; `items` go to planImport.
 */
export async function fetchPublicRepo(
  { owner, repo, ref, dir },
  { fetchJson, fetchText, limit = 300, onProgress = () => {} },
) {
  const id = importSegments(`${owner}/${repo}`);
  const api = `https://api.github.com/repos/${id}`;
  const getJson = async (url) => {
    try {
      return await fetchJson(url);
    } catch (e) {
      throw importNetError(e, ref ? `${id} at "${ref}"` : id);
    }
  };
  const unexpected = () => new Error("GitHub sent an unexpected answer.");
  if (!ref) {
    ref = (await getJson(api))?.default_branch;
    if (typeof ref !== "string" || !ref) throw unexpected();
  }
  const list = await getJson(
    `${api}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
  );
  if (!Array.isArray(list?.tree)) throw unexpected();
  if (list.truncated)
    throw new Error(
      "This repository is too big for GitHub to list at once. Download it as a zip and import that.",
    );

  const prefix = dir ? `${dir}/` : "";
  const blobs = list.tree.filter(
    (f) =>
      f?.type === "blob" &&
      typeof f.path === "string" &&
      f.path.startsWith(prefix),
  );
  if (dir && !blobs.length)
    throw new Error(`There is no folder "${dir}" in ${id}.`);

  const skipped = [];
  const wanted = [];
  let total = 0;
  for (const blob of blobs) {
    const path = blob.path.slice(prefix.length);
    const size = Number(blob.size) || 0;
    let reason = importSkipReason(path, size, IMPORT_MAX_FILE);
    if (normalizePath(path) !== path) reason = "not a usable path";
    else if (blob.mode === "120000") reason = "a link to another file";
    else if (!reason && importBinaryFile.test(path.toLowerCase()))
      reason = "binary file";
    else if (!reason && wanted.length >= limit)
      reason = `over the limit of ${limit} files`;
    else if (!reason && total + size > IMPORT_MAX_TOTAL)
      reason = importTotalReason;
    if (reason) {
      skipped.push({ path, reason });
      continue;
    }
    total += size;
    wanted.push({ path, size, full: blob.path });
  }

  const raw = `https://raw.githubusercontent.com/${id}/${importSegments(ref)}/`;
  const results = [];
  let next = 0;
  let done = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < wanted.length) {
      const index = next++;
      const { path, size, full } = wanted[index];
      try {
        const text = await fetchText(raw + importSegments(full));
        results[index] = {
          path,
          text: typeof text === "string" && !text.includes("\0") ? text : null,
          size,
        };
      } catch (e) {
        if (e?.status === 403 || e?.status === 429) {
          stopped = true;
          throw importNetError(e);
        }
        skipped.push({ path, reason: "could not be downloaded" });
      }
      if (!stopped) onProgress({ done: ++done, total: wanted.length });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const items = results.filter(Boolean);
  if (wanted.length && !items.length)
    throw new Error(
      "None of the files could be downloaded. Check your connection.",
    );
  return { ref, items, skipped };
}
