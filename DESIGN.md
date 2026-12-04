# Localisation (`l10n`): design as built

A Doop integration package (contract: Doop's `.context/specs/integration-packages.md`). Designers flip a whole page,
a frame, or one layer between languages. Translations live in this package's tables, not in frame HTML: flipping
writes no frame, so no version is made and sign-off stands. Doop composes a frame wherever it is shown (the editor,
server renders, exports, clients that cannot compose) and this package's `compose.apply` swaps the translations in
there; its `strip` takes them out of anything sent back.

Built: the repo, the build, the shared logic, the server side, the editor's controls
([What the client does](#what-the-client-does)), and end-to-end tests on a real Doop server, through its API and in
its real editor.

## Repo

```
manifest.json          id l10n, name Localisation, 0.1.0, apiVersion "0.17.0" (the build checks both: its version
                       against package.json, its apiVersion against the @doop-design/integration-api installed)
src/shared/            bundled into server.js and client.js
  compose.ts           apply, strip, editedUnits, unitSources, fitsElement, fittingTranslations
  leaves.ts            textLeaves: the bulk "make every text translatable" finder
  markup.ts            parse5 helpers, normalisation, contentHash
  hash.ts              FNV-1a
  model.ts             wire types, composeDataOf, applyRoomMessage, limits
  direction.ts         which way a language is written, from its tag
  inlineData.ts        base64 a translation adds (data: URIs, long blocks), refused as Doop refuses it in frames
  exchange.ts, xml.ts  JSON and XLIFF 1.2 export/import
src/tables.ts          the tables, as a function of drizzle's pg-core
src/server.ts          server.js: the IntegrationFactory
src/server/            data.ts (cache and reads), service.ts (every write), routes.ts, mcp.ts
src/client.tsx         client.js: the ClientIntegration
src/client/            store.ts (room store), api.ts (routes), edits.ts (undoable writes, edit capture),
                       hooks.ts, i18n.ts (English, Portuguese), status.ts, overflow.ts, ui/ (the slots)
src/client.css         client.css: the controls' layout on Doop's design tokens
migrations/            drizzle-kit output (`bun run migrations` after changing src/tables.ts)
tests/unit/            vitest: the shared logic, the client store, the edit capture (Doop's client API mocked)
tests/e2e/             vitest: the package on a real Doop server, over HTTP, the room, MCP and a Doop Agent run
tests/browser/         vitest + puppeteer-core: the package in Doop's real editor, in Chrome
```

- `bun run build` writes `dist/l10n/` (manifest without `$schema`, `server.js` with everything bundled and nothing
  imported, `client.js` with `react`, `react/jsx-runtime`, `react-dom` and `@doop-design/integration-api` external,
  `client.css`, `migrations/`). Install by copying `dist/l10n` into Doop's `DOOP_INTEGRATIONS_DIR` and restarting.
- `bun run typecheck` (tsc against the packed types), `bun run test` (unit), `bun run test:e2e` (builds, then boots
  Doop from `DOOP_DIR`, default `../doop`), `bun run test:browser` (builds the package and Doop's client with
  `bun run build` there, `L10N_DOOP_BUILT=1` to keep a client already built; boots Doop in production serving it, as
  Doop's own browser tests do, and drives Chrome found as Doop's renderer finds it, `CHROME_PATH` first;
  `L10N_SHOTS` is where a failing step's screenshots go, `L10N_SNAPSHOTS` a directory to screenshot every step
  into), `bun run format`.
- Unit tests that load client code alias `@doop-design/integration-api` to a stub (`vitest.config.ts`): the packed
  package has declarations only, so a test `vi.mock`s what it uses.
- Types come from `"@doop-design/integration-api": "file:../doop/integration-api/dist"`: run
  `bun run pack:integration-api` in Doop, then `rm -rf node_modules/@doop-design/integration-api && bun install`
  here, when Doop's API changes (a plain `bun install` keeps the files it linked, and misses ones the pack added).
  Bun installs a `file:` folder's files as symlinks, so `tsconfig.json` sets `preserveSymlinks`: without it
  TypeScript resolves the packed types' `drizzle-orm` to Doop's own `node_modules`, a second copy whose classes this
  repo's tables do not match.
- The manifest's `apiVersion` is the Doop the package was built for, which is the version of the types installed:
  `bun run build` reads it from `@doop-design/integration-api/package.json` and refuses a `manifest.json` naming
  another. Doop loads the package as a caret range reads it (`^0.17.0`: 0.17.0 and later 0.17 releases).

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
- **Deleted frames**: a deleted frame's rows stay a day (`KEEP_DELETED_MS`) with a row in `l10n__deleted`, for the
  editor's undo to bring the frame back with them (`onFramesCopied`, `restore`); they are not the canvas's state
  meanwhile (no frame of the canvas has that id). Each deletion prunes what is older.

### Tables (`src/tables.ts`, `migrations/0000_l10n_tables.sql`)

| table             | key                                    | columns                                                                          |
| ----------------- | -------------------------------------- | -------------------------------------------------------------------------------- |
| `l10n__languages` | `canvas_id`                            | `source`, `targets` (jsonb), `updated_at`                                        |
| `l10n__units`     | `(frame_id, element_id)`               | `canvas_id`, `source_html`, `source_hash`, `missing`, `created_by`, `created_at` |
| `l10n__strings`   | `(frame_id, element_id, language)`     | `canvas_id`, `html`, `html_hash`, `source_hash`, `updated_by`, `updated_at`      |
| `l10n__shown`     | `(frame_id, element_id)` (`''`: frame) | `canvas_id`, `language`                                                          |
| `l10n__deleted`   | `frame_id`                             | `canvas_id`, `deleted_at`                                                        |

Every row carries `canvas_id` (indexed): a canvas's rows go in one statement each and the room's `init` reads them
in one query each. Times are milliseconds. Doop runs the migrations at boot under `drizzle.__integration_l10n`, and
refuses a package whose migrations make or drop a table outside its prefix, `l10n__` (the id, then two
underscores); the indexes take the prefix too, as they share the schema's names. The package had no release before
the prefix, so its one migration makes the tables as they are.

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

| attribute            | holds                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `data-l10n-lang`     | the language shown: this is the mark                                                                                        |
| `data-l10n-hash`     | the translation's `contentHash`, for `editedUnits`                                                                          |
| `data-l10n-src`      | the source content exactly as written (attribute-escaped, `\r` as `&#13;`)                                                  |
| `data-l10n-was-lang` | only when the element had its own `lang`: that attribute's source text (`lang=en-GB`)                                       |
| `lang`               | the language shown, added, or replacing the element's own `lang` in place                                                   |
| `data-l10n-was-dir`  | only when the language runs the other way from the source: the element's own `dir`'s source text, or empty when it had none |
| `dir`                | then: the language's direction (`rtl`, `ltr`), added, or replacing the element's own `dir` in place                         |

`strip` finds marked elements (outermost; not inside another), removes those attributes (each with the one space
before it), puts `data-l10n-was-lang` back in place of `lang` (or removes `lang`), does the same for `dir` when
`data-l10n-was-dir` is there (a `dir` the package did not set is the element's own and stays), and replaces the
content with `data-l10n-src`. The direction comes from the tag (`direction.ts`): a script subtag first (`az-Arab`,
`ku-Latn`), else the language (Arabic, Hebrew, Persian, Urdu, Pashto, Sindhi, Uyghur, Yiddish, Dhivehi, Sorani, …). Any other attribute change survives: a style edited on a translated element while it was flipped
is kept. A document without `data-l10n-lang` is returned as given without parsing.

Properties (tests/unit/compose.test.ts): `strip(apply(x)) === x`; `apply` is idempotent (it strips first); a
missing translation leaves the source; nested units; a layer flip overrides the frame's, and can flip back to the
source inside a flipped frame; a document without marks is unchanged by `strip`; quotes, `<`, `&`, scripts, `&nbsp;`,
CRLF and hostile translations round-trip; an element worn twice is translated twice; a composed document streamed in
and cut anywhere comes out as the source.

Doop strips an agent's stream as each chunk arrives, the chunk joined to what was stored before it, so `strip` is
handed documents cut off part way. A marked element whose end tag the text does not hold and which runs to the end
of the text (`unfinished`: parse5 reports no end tag and an end offset at the text's length) is the stream cut inside
it, and is left as it is, marks and all, until a later chunk completes it; one the parser closed early ends before the
text does and is stripped as usual. `strip` edits the string by source offsets and never serializes, so the tags a
cut leaves open stay open for the next chunk.

A translation whose markup would not stay inside its element (`<p>` in a `<p>`, a stray `</p>`) would make the
composed document unrecoverable, so `apply` checks `strip(result) === source` and, when not, keeps the translations
one by one that pass, leaving the others out. Writes refuse such a translation up front (`fittingTranslations`, 409).

`editedUnits(composedHtml)` answers the marked elements whose content no longer hashes to `data-l10n-hash`: text a
person edited in place while flipped, `{ elementId, language, html }`. `unitSources(html, ids)` reads units' current
source and hash from a frame. `textLeaves(html)` finds the bulk candidates (below).

## Server (`src/server.ts`)

- `compose.frameData(canvasId, frameId)`: synchronous, from memory (`src/server/data.ts`); undefined unless a flip
  on the frame shows another language than the source (`composeDataOf`), so Doop skips `apply`. No
  `compose.renderKeys`: a frame's render reads that frame's rows alone, which is Doop's default key, the frame's id.
- `loadPages(canvasId, pageIds, frameIds)` reads the rows of the frames on those pages (and `frameIds`) not in memory
  yet, plus the canvas's languages, and waits for a read already on its way; it answers at once when it holds them.
  `evictPages` forgets those frames, and the canvas's languages once none is left. Overlapping reads of one frame are
  numbered: only the newest-started lands.
- `htmlFreeCanvasRoutes`: `GET /` and `GET /export` read no frame HTML (the rows, and frames' names), so Doop does
  not read every page of the canvas for them. The writing routes compare translations with the frame.
- Notices (`onFramesCopied`, `onFrameWritten`, `onCanvasDeleted`) come from Doop one at a time, in commit order, each
  once what it tells of is stored and the one before it has settled, so the package keeps no queue of its own.
- `onFramesCopied` (`service.framesCopied`), told before `onFrameWritten` of the new frames, so that write sees the
  rows: element ids survive every copy, so a
  unit, its strings and the flips follow as `(to.frameId, elementId)`. `restore` (the editor's undo of a deletion,
  or redo of a creation) moves the deleted frame's rows; `page`, `canvas` and `frame` (⌘D, a paste) copy them as
  attributed; `community` copies them too (the translations are part of the published design, and its renders show
  them) attributed to the copy's author, as Doop attributes the copied canvas's tokens. A canvas with no languages
  takes the source's; a copied flip to a language the destination lacks is dropped.
- Every write (`src/server/service.ts`, shared by routes and MCP) writes its rows, then `publish`: reads the frames
  back into memory, `doop.bumpRender(canvasId, frameId)` and `doop.restyle(canvasId, ids)` for the frames whose
  `ComposeData` changed, and `doop.broadcast` the new state (after the request's commit). A frame that was not in
  memory before counts as changed: its renders from before it left (an image, a thumbnail) composed what it held
  then. A languages change can change every flipped frame, so it also retires every frame with a flip, in memory or
  not (those not in memory are not read in for it).
- `onFrameWritten`: a written frame's units are compared with the frame's HTML (the notice's copy of that version,
  else the frame as it is now; a frame gone since is left to its deletion's notice); units whose source moved get
  their new `sourceHtml`/`sourceHash` (their strings now read outdated), units whose element is gone are marked
  `missing`, and only then is the frame published. A deleted frame's rows are kept (Model, Deleted frames), and the
  room is told `{ [frameId]: null }`.
- Translations are refused (422 on the route, a reason in an import or `l10n_set_translation`) when they add a base64
  `data:` URI or a block of 4,096 or more base64 characters the unit's source does not hold, as Doop refuses them in
  the frame HTML agents write: files go in by URL.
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

All `openWorldHint: false`; refusals come back as tool errors; attribution is `actorFrom(agent_name).name`. Each
name starts with the package's id and an underscore, as Doop asks of a package's tools.

| tool                     | does                                                                                                                       | readOnly | destructive | idempotent |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- | -------- | ----------- | ---------- |
| `l10n_get_translations`  | languages; per frame its flips and units with source, translations, `missing` languages (`frame_id`, `language` narrow it) | yes      | no          | yes        |
| `l10n_set_languages`     | the whole language list (a removed target resets what showed it)                                                           | no       | yes         | yes        |
| `l10n_make_translatable` | `all_text: true` or `element_ids` on one frame                                                                             | no       | no          | yes        |
| `l10n_set_translation`   | one language, up to 500 `{ frame_id, element_id, html }`, replacing                                                        | no       | yes         | yes        |
| `l10n_show_language`     | flip a `page_id`, a `frame_id`, or a `frame_id` + `element_id`; null = source                                              | no       | no          | yes        |

`mcpGuideLines` adds one bullet to the agent guide. Agents read frames as their source (`get_frame`), never the
translation. The built-in Doop Agent has the same tools in its runs (`canvas_id` optional there, its own canvas when
left out; the guide lines in its `# Integration tools` system block), and `l10n_set_translation` and `l10n_show_language` count
as its delivered work: `tests/e2e/agent.test.ts` runs a card through it against a stand-in for the Anthropic API.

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

`POST /units/text` and `l10n_make_translatable all_text`: `textLeaves` walks the frame's source from `<body>` and takes
the outermost elements that hold text themselves and contain only inline formatting (`a`, `b`, `em`, `span`, `code`,
`br`, … but not `img`, `svg`, controls), skipping `script`/`style`/`svg`/`template`/… and component instances
(`data-doop-instance`, whose text is their props). A leaf already wearing a `data-doop-id` is used as it is;
the others get a positional selector in Doop's format (`body:nth-of-type(1) > main:nth-of-type(1) > p:nth-of-type(2)`,
the runtime's `cssPath` from the root, every step `tag:nth-of-type(n)` counted by lower-cased tag as
`server/elementIds.ts` resolves it). All of them are stamped in one annotation write, `doop.ensureElementIds`
(sign-off stands, no version), which answers once the stored frame carries the ids, so the unit rows are written
after it; one selector alone goes through `doop.ensureElementId`. Not found: loose text beside blocks
(`<div>Hi <p>…</p></div>`), a label beside an icon (`<button><svg/> Save</button>`), text in an instance.

## What the client does

`src/client.tsx` is the `ClientIntegration`, named `() => tr('name')` so its name follows the interface language.
Writes are for people who can edit (`useCanEdit`, `canEdit`); a reader sees the languages and what the page shows,
and the controls that would change it are off or absent. The open canvas is read through the client API's hooks and
getters (`useCurrentPageId`, `useFrames`, `useFrame`, `getOpenCanvas`, `getFrames`, `getCurrentPageId`), never the
editor's store.

- **Room store** (`src/client/store.ts`): `onRoomData`/`onRoomMessage` feed it; `compose.frameData` answers the same
  object while a frame's state and the languages are the same objects. Every route's answer is applied to it at once
  (`src/client/api.ts`), as the room message that follows says it, so a frame shows a change without waiting for
  the broadcast and the edit capture sees what was stored. `keep(frameId, elementId, language, html, hash)` lays a
  person's edit of a translation over the frame's `frameData` until it is let go.
- **Edit capture** (`captureEdits` in `src/client/edits.ts`, called by `compose.strip` before the shared `strip`):
  while a frame shows a language, the runtime sends back a person's edit of a translated element still marked; each
  edited unit (`editedUnits`) is `PUT /strings` as that language's string. `strip` runs more than once per save, so
  an edit whose content is the stored string or on its way there is not sent again; saves of one string queue one
  behind another. Before `strip` returns, the edit is kept in the room store (`keep`): Doop compares the runtime's
  document with the stored one composed as soon as `strip` returns, and posts the stored one back in where they
  differ, so an edit kept only once its save landed would show the old string for the length of the save. The edit
  is let go of once its save has landed (the store then holds it) or been refused. Each save begins a step
  (`beginIntegrationEdit`) and files it once it has landed: its undo writes
  back the previous string and its redo the new one, named as a run by
  `coalesce: { integration: 'l10n', key: '<frame>/<element>/<language>' }`, so Doop makes a typing run one step,
  undone back to before it. A refused save (inline data, markup that does not fit) is a toast, and letting the edit
  go composes the frame again with the stored string (a later edit of the same string, still kept, stands). Then
  `strip` puts the source back, keeping any attribute it did not add;
  with nothing else changed, the stripped document is the stored source and Doop saves no frame (no version, the
  sign-off stands).
- **Undo**: every write the controls make is one step, begun with `beginIntegrationEdit()` before the write and
  filed once it has landed (so it goes into the history of the canvas it began on, or nowhere): a string set or
  cleared, a flip (a page's restores each frame's flip and its layers'), a unit made or removed (removing puts its
  strings back on undo), the languages. Undo and redo find each frame by `current(frameId)`, since undoing a frame's
  deletion brings it back under a new id (and its rows with it, `restore`).
- **Canvas bar** (`topBar`, `ui/TopBar.tsx`): the language the page in view shows (`EN`, `DE`, Mixed, Translate before
  languages are set); its menu flips the page to the source or a target and opens the Strings tab
  (`openLayersTab('l10n', 'strings')`).
- **Menus** (`ui/menus.tsx`): page and frame menus "Show in ▸" (frames: each in the selection); the frame menu "Make
  all text translatable" (`POST /units/text` per frame, one undo step); the element menu "Make translatable" (by the
  element's id when it wears one, else its selector), and on a unit "Show this layer in ▸" (as the frame, the source,
  a target) and "Stop translating".
- **Element section** (`ui/ElementSection.tsx`): the picked layer's unit (by the slot's `elementId`): its source,
  and a field per target
  language (saved on blur or ⌘↩, an empty field deletes, Esc puts it back) with its state: missing, outdated,
  overflowing (while the frame shows that language). A layer that is not a unit offers "Make translatable".
- **Strings tab** (`layersTab`, `ui/StringsTab.tsx`): the source language (a pick of a target swaps them), the targets
  (add by tag, remove), the units of the page in view grouped by frame, each with its text in the language picked
  and a dot per target (done, missing, outdated), and Export JSON / Export XLIFF (a download, named as the server
  names it, fetched through `canvasIntegrationFetchResponse`) / Import… (a JSON or XLIFF file). Its label is
  `() => tr('stringsTab')`, so it follows the interface language.
- **Layers badges** (`ui/LayerBadge.tsx`): a dot on a frame's row and on a unit's row (by the slot's `elementId`)
  with a translation missing (ring) or outdated (filled).
- **Markers** (`ui/markers.tsx`): on a frame showing a language, a chip on each unit whose translation overflows its
  box (`measureOverflow`, asked when the frame's units shown or its size change, and each time its runtime shows a
  new document or the shown one finishes loading a font, image or stylesheet, `onFrameShown`), is outdated, or is
  missing. A chip's `title` is `IntegrationText`, a function answering the words the hook read in the language in
  use.
- **⌘K**: "Show page in next language" (`l10n:next-language`, View menu, no chord).
- **Words**: English and Portuguese, following `useLanguage()`; language names from `Intl.DisplayNames`.
- **Look**: Doop's primitives (`Button`, `IconButton`, `Input`, `Textarea`, `Select`, menus, `PropertySection`,
  `PanelBody`) and `client.css` on Doop's tokens, so both themes follow.

## Platform gaps and limitations

- **Copies Doop does not report**: a layer copied (⌘D on a layer, a pasted element) gets new ids and no strings; a
  frame brought back by undo after a Doop restart, or past its ledger of 10,000 deletions, is a new frame. A deleted
  frame's rows are pruned a day after the deletion, by a later deletion.
- **Package canvas routes that write** still read the whole canvas, as they compare translations with frames.
- **Large canvases**: v1 sends every string of the canvas in the room's `init`; `useMarkers` reads its frame's size
  through `useFrame`, which finds the frame in the editor's list once per store change, per frame on screen.
- A person's edit of a translation made by a client that cannot compose is lost (spec: such a client gets the
  composed document and Doop strips what it sends back).
