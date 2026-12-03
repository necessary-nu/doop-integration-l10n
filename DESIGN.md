# Localisation (`l10n`): design as built

A Doop integration package (contract: Doop's `.context/specs/integration-packages.md`). Designers flip a whole page,
a frame, or one layer between languages. Translations live in this package's tables, not in frame HTML: flipping
writes no frame, so no version is made and sign-off stands. Doop composes a frame wherever it is shown (the editor,
server renders, exports, clients that cannot compose) and this package's `compose.apply` swaps the translations in
there; its `strip` takes them out of anything sent back.

This stage has the repo, the build, the shared logic, the server side and a server end-to-end test. The editor UI
and a browser end-to-end test are the next stage ([What the client does](#what-the-client-does)).

## Repo

```
manifest.json          id l10n, name Localisation, 0.1.0, apiVersion 1 (its version must match package.json)
src/shared/            bundled into server.js and client.js
  compose.ts           apply, strip, editedUnits, unitSources, fitsElement, fittingTranslations
  leaves.ts            textLeaves: the bulk "make every text translatable" finder
  markup.ts            parse5 helpers, normalisation, contentHash
  hash.ts              FNV-1a
  model.ts             wire types, composeDataOf, applyRoomMessage, limits
  exchange.ts, xml.ts  JSON and XLIFF 1.2 export/import
src/tables.ts          the tables, as a function of drizzle's pg-core
src/server.ts          server.js: the IntegrationFactory
src/server/            data.ts (cache and reads), service.ts (every write), routes.ts, mcp.ts
src/client.ts          client.js: room store and compose only, for now
src/client/store.ts    the room store
migrations/            drizzle-kit output (`bun run migrations` after changing src/tables.ts)
tests/unit/            vitest, the shared logic and the client store
tests/e2e/             vitest, the package on a real Doop server
```

- `bun run build` writes `dist/l10n/` (manifest without `$schema`, `server.js` with everything bundled and nothing
  imported, `client.js` with `react`, `react/jsx-runtime`, `react-dom` and `@doop-design/integration-api` external,
  `migrations/`). Install by copying `dist/l10n` into Doop's `DOOP_INTEGRATIONS_DIR` and restarting.
- `bun run typecheck` (tsc against the packed types), `bun run test` (unit), `bun run test:e2e` (builds, then boots
  Doop from `DOOP_DIR`, default `../doop`), `bun run format`.
- Types come from `"@doop-design/integration-api": "file:../doop/integration-api/dist"`: run
  `bun run pack:integration-api` in Doop, then `bun install` here, when Doop's API changes. Bun installs a `file:`
  folder as symlinks, so `tsconfig.json` sets `preserveSymlinks`: without it TypeScript resolves the packed types'
  `drizzle-orm` to Doop's own `node_modules`, a second copy whose classes this repo's tables do not match.

## Model

- **Languages**, per canvas: a `source` (what the designs are written in) and `targets`, BCP 47 tags
  (`LANGUAGE_TAG`), at most 40 targets. Until they are set every write but setting them answers 409.
- **Unit**: an element with a `data-doop-id` that someone made translatable. Its source is its content (inner HTML,
  inline formatting kept), read from the frame's source. It must hold HTML content and have an end tag in the source
  (`holdsContent`: not `script`, `style`, `textarea`, `title`, `template`, a void element, or `<li>` with an
  implied end). Keyed `(frameId, elementId)`; at most 1,000 per frame. A unit remembers its source as last seen
  (`sourceHtml`, `sourceHash`) and whether the frame still has the element (`missing`; its strings are kept for
  when it comes back).
- **String**: one translation of a unit into one target language: HTML for the element's content, normalised when
  stored (parsed in the element's context and serialized, the package's marks removed), at most 20,000 characters,
  with `sourceHash` (the unit's source it was made against), `htmlHash`, `updatedBy`, `updatedAt`.
- **Outdated**: a string whose `sourceHash` is not its unit's current `sourceHash`. It is still shown. Saving the
  string again makes it current. `sourceHash` `''` (`NEEDS_REVIEW`) is a string imported as needing review: never
  current until saved again.
- **Shown**: per frame, the language it is flipped to (`shown`, null = source), and per element, a layer flip
  (`layers[elementId]`, which may be the source language). An element shows the nearest layer flip around it, itself
  included, else its frame's. Flipping a page or a frame resets the layer flips inside it. Flips are canvas state,
  shared by everyone and every render; editors make them.
- **Source hash** (`contentHash`, shared, identical on both sides): FNV-1a (32 bits, UTF-16 code units, 8 hex
  digits) of the content parsed as a fragment and serialized again, without any `data-doop-*` or `data-l10n-*`
  attribute, every run of whitespace one space, trimmed. So re-quoting, re-indenting or Doop stamping an element id
  into a sentence does not make its translations outdated; a changed word does.
- People are recorded by display name (as Doop's `updatedBy`), not account id, so nothing here names an account and
  there is no `onUserDeleted`.

### Tables (`src/tables.ts`, `migrations/0000_l10n_tables.sql`)

| table            | key                                    | columns                                                                          |
| ---------------- | -------------------------------------- | -------------------------------------------------------------------------------- |
| `l10n_languages` | `canvas_id`                            | `source`, `targets` (jsonb), `updated_at`                                        |
| `l10n_units`     | `(frame_id, element_id)`               | `canvas_id`, `source_html`, `source_hash`, `missing`, `created_by`, `created_at` |
| `l10n_strings`   | `(frame_id, element_id, language)`     | `canvas_id`, `html`, `html_hash`, `source_hash`, `updated_by`, `updated_at`      |
| `l10n_shown`     | `(frame_id, element_id)` (`''`: frame) | `canvas_id`, `language`                                                          |

Every row carries `canvas_id` (indexed): a canvas's rows go in one statement each and the room's `init` reads them
in one query each. Times are milliseconds. Doop runs the migrations at boot under `drizzle.__integration_l10n`.

## The compose / strip contract (`src/shared/compose.ts`)

`apply(html, data: ComposeData)` and `strip(html, frameId)` are string-level and pure, and edit only the byte ranges
parse5 reports for the elements concerned: every other byte of the document is left as it was.

```ts
interface ComposeData {
  source: string // the canvas's source language
  frame: string | null // the frame's flip (null: source)
  layers: Record<string, string> // layer flips by element id
  strings: Record<string, Record<string, { html: string; hash: string }>> // by element id, then language
}
```

`apply` walks the document; an element whose language is not the source and whose id has a string in it is
translated, and what is inside it is not looked at (an outer unit's translation replaces an inner one whole; an
inner unit is translated when its outer one is not). A translated element's content becomes the translation and its
start tag gains, right after the tag name:

| attribute            | holds                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------- |
| `data-l10n-lang`     | the language shown: this is the mark                                                  |
| `data-l10n-hash`     | the translation's `contentHash`, for `editedUnits`                                    |
| `data-l10n-src`      | the source content exactly as written (attribute-escaped, `\r` as `&#13;`)            |
| `data-l10n-was-lang` | only when the element had its own `lang`: that attribute's source text (`lang=en-GB`) |
| `lang`               | the language shown, added, or replacing the element's own `lang` in place             |

`strip` finds marked elements (outermost; not inside another), removes those attributes (each with the one space
before it), puts `data-l10n-was-lang` back in place of `lang` (or removes `lang`), and replaces the content with
`data-l10n-src`. Any other attribute change survives: a style edited on a translated element while it was flipped
is kept. A document without `data-l10n-lang` is returned as given without parsing.

Properties (tests/unit/compose.test.ts): `strip(apply(x)) === x`; `apply` is idempotent (it strips first); a
missing translation leaves the source; nested units; a layer flip overrides the frame's, and can flip back to the
source inside a flipped frame; a document without marks is unchanged by `strip`; quotes, `<`, `&`, scripts, `&nbsp;`,
CRLF and hostile translations round-trip; an element worn twice is translated twice.

A translation whose markup would not stay inside its element (`<p>` in a `<p>`, a stray `</p>`) would make the
composed document unrecoverable, so `apply` checks `strip(result) === source` and, when not, keeps the translations
one by one that pass, leaving the others out. Writes refuse such a translation up front (`fittingTranslations`, 409).

`editedUnits(composedHtml)` answers the marked elements whose content no longer hashes to `data-l10n-hash`: text a
person edited in place while flipped, `{ elementId, language, html }`. `unitSources(html, ids)` reads units' current
source and hash from a frame. `textLeaves(html)` finds the bulk candidates (below).

## Server (`src/server.ts`)

- `compose.frameData(canvasId, frameId)`: synchronous, from memory (`src/server/data.ts`); undefined unless a flip
  on the frame shows another language than the source (`composeDataOf`), so Doop skips `apply`.
  `compose.renderKeys(frame)` is `frame:<frameId>`.
- `loadPages(canvasId, pageIds, frameIds)` reads the rows of the frames on those pages (and `frameIds`) not in memory
  yet, plus the canvas's languages, and waits for a read already on its way; it answers at once when it holds them.
  `evictPages` forgets those frames, and the canvas's languages once none is left. Overlapping reads of one frame are
  numbered: only the newest-started lands.
- Every write (`src/server/service.ts`, shared by routes and MCP) writes its rows, then `publish`: reads the frames
  back into memory, `doop.bumpRender(canvasId, 'frame:<id>')` and `doop.restyle(canvasId, ids)` for the frames whose
  `ComposeData` changed (a languages change watches every frame in memory), and `doop.broadcast` the new state
  (after the request's commit).
- `onFrameWritten`, in order per frame: a written frame's units are compared with the frame's HTML; units whose
  source moved get their new `sourceHtml`/`sourceHash` (their strings now read outdated), units whose element is gone
  are marked `missing`, and only then is the frame published. A deleted frame's rows go, and the room is told
  `{ [frameId]: null }`.
- `onCanvasDeleted`: every row of the canvas goes.
- `initData(canvasId)`: the whole canvas's `CanvasState` from the database (frames no longer on the canvas left out).
  v1 sends every string of the canvas to every person joining; a canvas with thousands of long strings in many
  languages makes a large `init`. If that bites, send languages and shown state only and fetch strings per page.

### Routes: `/api/canvases/:id/l10n/…`

View access reads; edit access writes. Refusals answer `{ error }` (400 bad body, 403 no access, 404, 409).

| method + path                                   | body / query                                                                                                                       | answer                                          |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `GET /`                                         |                                                                                                                                    | `CanvasState`                                   |
| `PUT /languages`                                | `{ source, targets[] }` (the source is dropped from targets, duplicates merged)                                                    | `{ languages }`                                 |
| `POST /units`                                   | `{ frameId, elementId }` or `{ frameId, selector, like? }` (the editor's pick)                                                     | 201 `{ elementId, frame }` (200 if already one) |
| `POST /units/text`                              | `{ frameId }`: every text leaf                                                                                                     | `{ added[], skipped[{pick, reason}], frame }`   |
| `DELETE /units/:frameId/:elementId`             | its strings go too                                                                                                                 | `{ frame }`                                     |
| `PUT /strings`                                  | `{ frameId, elementId, language, html }`                                                                                           | `{ frame }`; 409 with why when refused          |
| `DELETE /strings/:frameId/:elementId/:language` |                                                                                                                                    | `{ frame }`                                     |
| `PUT /shown`                                    | `{ pageId, language }`, `{ frameId, language }` or `{ frameId, elementId, language }`; `language` null = source (a layer: inherit) | `{ frames }`                                    |
| `GET /export`                                   | `?format=json\|xliff&language=fr[,de]&frameIds=a,b` (XLIFF needs a language)                                                       | the file, as an attachment                      |
| `POST /import`                                  | `{ format: 'json'\|'xliff', content }`                                                                                             | `{ imported, refused[{…, reason}] }`            |

`frame` / `frames` values are `FrameState | null` (null: the frame keeps nothing).

### Room

- `init.integrations.l10n` is a `CanvasState`:

  ```ts
  interface CanvasState {
    languages: { source: string; targets: string[] } | null
    frames: Record<string, FrameState>
  }
  interface FrameState {
    shown: string | null
    layers: Record<string, string>
    units: Record<string, { sourceHtml; sourceHash; missing; createdBy; createdAt }>
    strings: Record<string, Record<string, { html; htmlHash; sourceHash; outdated; updatedBy; updatedAt }>>
  }
  ```

- `integration` messages (`onRoomMessage` payloads) are `RoomMessage`s, applied with `applyRoomMessage` (shared):
  `{ type: 'languages', languages }` replaces the languages; `{ type: 'frames', frames: { [frameId]: FrameState |
null } }` replaces each named frame's state whole (null removes it). Every write sends the full state of each frame
  it touched, so a client never merges partial state.
- A client that cannot compose gets the flipped frames composed again (`restyle`); the editor gets only the message.

### MCP tools (`src/server/mcp.ts`)

All `openWorldHint: false`; refusals come back as tool errors; attribution is `actorFrom(agent_name).name`.

| tool                | does                                                                                                                       | readOnly | destructive | idempotent |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------- | ----------- | ---------- |
| `get_translations`  | languages; per frame its flips and units with source, translations, `missing` languages (`frame_id`, `language` narrow it) | yes      | no          | yes        |
| `set_languages`     | the whole language list (a removed target resets what showed it)                                                           | no       | yes         | yes        |
| `make_translatable` | `all_text: true` or `element_ids` on one frame                                                                             | no       | no          | yes        |
| `set_translation`   | one language, up to 500 `{ frame_id, element_id, html }`, replacing                                                        | no       | yes         | yes        |
| `show_language`     | flip a `page_id`, a `frame_id`, or a `frame_id` + `element_id`; null = source                                              | no       | no          | yes        |

`mcpGuideLines` adds one bullet to the agent guide. Agents read frames as their source (`get_frame`), never the
translation. The built-in Doop Agent will see these tools once Doop's platform change letting the resident agent use
extension tools lands; nothing here needs to change for it.

### Exchange (`src/shared/exchange.ts`)

- JSON: `{ format: 'doop-l10n', version: 1, canvasId, source, languages, units: [{ frameId, frameName, elementId,
source, sourceHash, translations: { [lang]: { html, outdated } } }] }`. Import reads `translations[lang]` as the
  HTML or `{ html, outdated? }`; it is made against the unit's `source` in the file (else `sourceHash`), and
  `outdated: true` imports as needing review.
- XLIFF 1.2: a `<file source-language target-language datatype="html">` per target language, a `<group id=frameId
resname=frameName>` per frame, `<trans-unit id="frameId/elementId">` with `<source>` and, when translated,
  `<target state="translated|needs-review-translation">`; HTML is escaped text. Import reads every `<file>`'s
  `target-language`, reads `<g>`, `<mrk>`, `<sub>` through and takes `<ph>`/`<bpt>`/`<ept>`/`<it>` code as HTML,
  CDATA included; a `needs-*`/`new` state imports as needing review; a DOCTYPE is skipped, never expanded.
- Import writes through `setStrings` (same checks as one string: target language, unit exists, the element is
  there, the markup fits), the last of duplicates winning.

### Making text translatable in bulk: possible

`POST /units/text` and `make_translatable all_text`: `textLeaves` walks the frame's source from `<body>` and takes
the outermost elements that hold text themselves and contain only inline formatting (`a`, `b`, `em`, `span`, `code`,
`br`, … but not `img`, `svg`, controls), skipping `script`/`style`/`svg`/`template`/… and component instances
(`data-doop-instance`, whose text is their props). A leaf already wearing a `data-doop-id` is used as it is;
the others get a positional selector in Doop's format (`body:nth-of-type(1) > main:nth-of-type(1) > p:nth-of-type(2)`,
the runtime's `cssPath` from the root, every step `tag:nth-of-type(n)` counted by lower-cased tag as
`server/elementIds.ts` resolves it). All of them are stamped in one annotation write,
`doop.runCanvasWrite(canvasId, { type: 'stamp-element-ids', frameId, selectors })` (sign-off stands, no version);
one selector alone goes through `doop.ensureElementId`. Not found: loose text beside blocks
(`<div>Hi <p>…</p></div>`), a label beside an icon (`<button><svg/> Save</button>`), text in an instance. See the
durability gap below.

## What the client does

`src/client.ts` already exports the `ClientIntegration` with `onRoomData`/`onRoomMessage` feeding `roomStore`
(`src/client/store.ts`) and `compose` (`frameData` from the store, the same object while a frame's state and the
languages are the same objects; `subscribe`; shared `apply` and `strip`). So the editor already shows a flipped frame
as the server renders it. The client stage adds:

1. **Edit capture (first, it is a correctness gap today):** while flipped, the runtime's edit of a translated
   element comes back marked; `strip` restores the source and the edit is lost. Wrap `compose.strip`: run
   `editedUnits(html)` first, and for each `{ elementId, language, html }` `PUT /strings` with that frame
   (`canvasIntegrationFetch(canvasId, 'l10n', '/strings', …)`), deduplicated per frame, element, language and
   content (strip can be called more than once for one save), then `recordIntegration({ label, undo, redo })` with
   the previous string (or its deletion) and the new one. Then return `strip(html)`.
2. **Controls**, all gated on `canEditOpenCanvas` for writes (a reader sees languages but cannot flip: flips are
   shared state): `topBar` language switcher for the current page (`PUT /shown { pageId }`), `pageMenu` and
   `frameMenu` "Show in …", `elementMenu` "Make translatable" (`POST /units { frameId, selector }` from
   `ElementMenuProps.selector`, or `elementId` when it has one) and "Show this layer in …", a frame action "Make all
   text translatable" (`POST /units/text`), `elementSection` editing the selected unit's strings per language with
   outdated badges, `layersTab` listing units/strings with export/import, `layerBadge` for units (and outdated or
   missing ones), `useMarkers` for outdated or missing translations on the frame.
3. **Overflow:** Doop's `measureOverflow(frameId, elementIds)` tells which translated elements overflow their box;
   worth a marker.
4. Languages settings (`PUT /languages`), and the export download (`GET /export`) / import (`POST /import`).
5. A browser end-to-end test: flip in the editor and see the frame composed; edit a translated text and see the
   string change (and not the source); undo it.

Optional: a per-person preview flip could live only in the client store (overlaying `frameData`), leaving canvas
state alone; server renders would not follow it.

## Platform gaps and limitations

- **Bulk stamping is not durable before it answers.** `ensureElementId` waits for its stamp to be stored;
  `runCanvasWrite({ type: 'stamp-element-ids' })` does not (the frame row is written on Doop's 400 ms debounce), and
  the server API has no bulk `ensureElementIds`. A crash in that window leaves unit rows naming ids the stored frame
  lacks; they read `missing` at the frame's next write. The command is also documented in Doop as the boot backfill's.
- **Package canvas routes always load the whole canvas.** Doop's `HTML_FREE_CANVAS_ROUTES` is core-only, so
  `GET /l10n`, `/export` and the like read every page's frame HTML though they need none.
- **Frame identity:** undoing a frame deletion recreates the frame under a fresh id (`src/lib/history.ts`), and
  duplicating a frame, page or canvas makes new ids, with no "copied from" signal to a package. Translations do not
  follow either (and a deleted frame's rows are deleted, as asked).
- Agents' translations are not checked for inline `data:` payloads as frame writes are (they are capped at 20,000
  characters).
- No `dir` handling for right-to-left languages; `lang` only.
- A person's edit of a translation made by a client that cannot compose is lost (spec: such a client gets the
  composed document and Doop strips what it sends back).
