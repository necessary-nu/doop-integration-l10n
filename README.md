# Localisation for Doop

An integration package for [Doop](https://github.com/doop-design/doop) (id `l10n`) that flips a page, a frame or a
single layer between languages.

Translations live in the package's own tables, not in the frames. A flip changes what Doop shows wherever it composes
a frame (the editor, server renders, exports) without writing the frame, so it creates no version and keeps sign-off.
Editing translated text in a flipped frame edits that language's string, not the design. A translation whose source
text has changed since it was made is shown as outdated.

What it adds to Doop:

- **Canvas bar:** a language switch for the page.
- **Menus:** "Show in ▸" on page, frame and element menus, plus "Make translatable" and "Make all text translatable".
- **Element panel:** a section with each language's string and its state: missing, outdated or overflowing.
- **Layers panel:** a Strings tab, with source and target languages and JSON and XLIFF 1.2 import and export.
- **Layers badges and frame markers:** for missing, outdated and overflowing translations.
- **⌘K:** "Show page in next language".
- **MCP tools** for agents, the built-in Doop Agent included: `l10n_get_translations`, `l10n_set_languages`,
  `l10n_make_translatable`, `l10n_set_translation` and `l10n_show_language`.

The design as built is in [DESIGN.md](DESIGN.md).

## Requirements

This package needs a Doop server with integration packages:
[doop-design/doop#782](https://github.com/doop-design/doop/pull/782), branch
[`feat/integration-packages`](https://github.com/necessary-nu/doop/tree/feat/integration-packages). It is built
against the types of Doop 0.17.0, so its manifest's `apiVersion` is `"0.17.0"`, and Doop loads it from 0.17.0 up to
the last 0.17 release (a caret range, `^0.17.0`: while Doop is 0.x, a new minor is a breaking change).

## Install

Build the package, copy `dist/l10n` into the Doop server's integrations directory (`DOOP_INTEGRATIONS_DIR`, which
Doop's `docker-compose.yml` mounts from `./integrations`), and restart the server. The Integrations page lists it as
"Localisation 0.1.0".

## Build

The types come from `@doop-design/integration-api`, which isn't published yet. Until it is, build them from a Doop
checkout beside this repo:

```sh
git -C ../doop switch feat/integration-packages
(cd ../doop && bun install && bun run pack:integration-api)
rm -rf node_modules/@doop-design/integration-api && bun install
bun run build        # writes dist/l10n
bun run typecheck
```

Bun links the packed folder's files one by one, so a re-pack that adds a file is picked up only by installing the
folder afresh, as above. The build reads the version of the types installed and refuses a `manifest.json` whose
`apiVersion` is another: the manifest names the Doop the package was built for.

## Tests

```sh
bun run test         # unit
bun run test:e2e     # boots a real Doop server from ../doop (or DOOP_DIR) with the package mounted
bun run test:browser # Doop's production client in Chrome (CHROME_PATH, or the browser Doop's tests find)
```

## License

Copyright 2026 Necessary Innovations AB.

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT), at your
option.
