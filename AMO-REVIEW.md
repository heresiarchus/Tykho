# Notes for addons.mozilla.org reviewers

Tykho (Тихо) is an ad and tracker blocker for Firefox desktop. The UI is in Ukrainian.
This file explains how to rebuild the submitted package from this source archive
and answers the questions reviewers usually have about ad blockers.

## Rebuild

Environment used for releases: Ubuntu 24.04 x64, Node.js 22 (any Node.js ≥ 22 works,
including the default reviewer environment with Node.js 24 on ARM64), npm ≥ 10.
No other tools are needed for the build itself.

```
npm ci
npm run build:offline
```

The unpacked extension is written to `dist/tykho/` (and also zipped to `dist/tykho-<version>.xpi`).
To compare with the submitted file:

```
mkdir /tmp/submitted && unzip -q tykho-<version>.xpi -d /tmp/submitted
diff -r /tmp/submitted dist/tykho      # no output = identical
```

`--offline` makes the build use the copies of the filter lists and of the Public Suffix List
stored in `vendor/` (included in this archive). Those are the exact files the release was built from;
without `--offline` the build downloads the current versions, which change several times a day.

## What the build does (`build/build.mjs`)

No minifier, bundler or transpiler is used. Every file in `src/` is copied to `dist/tykho/` unchanged.
(The same repository also holds a separate Chrome build; its sources are excluded from this archive.
`esbuild` in `devDependencies` and the `build:chrome` / `test:chrome` scripts in `package.json` belong to it
and are not used by `npm run build` / `build:offline`.)
The build adds only these files:

| File | Origin |
|---|---|
| `scriptlets/lib.js` | `src/scriptlets/library.js`: the function `tykhoScriptlets` written out with `Function.prototype.toString()` (same source text, not minified) |
| `lists/*.txt` | third-party filter lists, verbatim copies of `vendor/lists/*.txt` (sources and licenses: `src/lib/lists.js`, `README.md`) and `filters/tykho.txt` from this repository |
| `lists/index.json` | URL and download time of each bundled list (`vendor/lists/index.json`) |
| `data/psl.dat` | Public Suffix List from `vendor/psl.dat`, comments removed and names converted to punycode |
| `LICENSE` | GPL-3.0 |

## Remote resources: data only, no remote code

The extension never executes downloaded code. At runtime it downloads only data:

- **Filter lists** (uBlock Origin lists via `raw.githubusercontent.com/uBlockOrigin/uAssetsCDN`, EasyList, EasyPrivacy,
  AdGuard Ukrainian, optional RU AdList and uBlock annoyance lists) and **differential patches** for them
  (`src/lib/diff.js`, the Diff-Path format used by uBlock Origin, verified by SHA-1 / MD5 checksums).
  Lists are parsed by `src/lib/compiler.js` into data structures for the matcher.
- **Scriptlet filters** (`example.com##+js(name, args)`) in these lists only *select* one of the functions
  bundled in `src/scriptlets/library.js` and pass it string arguments. The injected content script
  (`src/background/scriptlets.js`) consists of the bundled library plus a call with the arguments
  serialized by `JSON.stringify`. Names not in `SCRIPTLET_NAMES` (`src/scriptlets/library.js`) are dropped
  by the compiler. This is the same model as
  uBlock Origin. Scriptlets marked `trusted-*` are accepted only from the uBlock Origin lists, Tykho's own list
  and the user's own filters.
- `filters/tykho.txt` and `config/youtube.json` from this repository: Tykho's own filter list and up to 32
  extra pairs of JSON property names that `src/background/youtube.js` renames in YouTube player responses
  (to neutralize ad slots). Both are plain data.

## Data collection

None (`"data_collection_permissions": { "required": ["none"] }`). The extension sends no information about
the user anywhere. Its own network requests are only the downloads listed above (GET requests without
any user data) and, when the user clicks "Read without distractions" (reader mode), a reload of the page
the user is already viewing, from the same site.

## Permissions

- `<all_urls>`, `webRequest`, `webRequestBlocking`, `webNavigation`, `tabs`: blocking network requests,
  per-tab counters, injecting cosmetic filters and scriptlets at document start.
- `dns`: resolving CNAME records of first-party subdomains to detect trackers disguised as first party
  (can be turned off in the options).
- `scripting`: fallback injection of scriptlets into the page's main world when the registered
  content script was too late.
- `storage`, `unlimitedStorage`: settings and downloaded filter lists (~10 MB).
- `alarms`: periodic filter-list updates.

## Features that change pages beyond ad blocking

- Removal of "subscribe to continue" overlays is **off by default** and must be enabled in the options.
  It only hides an overlay and restores scrolling when the article text is already present in the page.
  It does not fetch anything, does not change cookies or the user agent and does not decode hidden text.
- "Remove overlays" and reader mode run only when the user clicks the corresponding button.
- Soft mode (on sites that refuse to work with an ad blocker): ads are allowed to load but are hidden from view.
  Tykho never clicks ads and does not fake viewability.

## Testing

No account is needed. Install, open any news site or YouTube; the toolbar popup shows the number of
blocked requests. The options page shows the state of every filter list.
Automated tests: `npm test` (unit), `npm run test:e2e` (Firefox, needs geckodriver; see `test/e2e/run.mjs`).
