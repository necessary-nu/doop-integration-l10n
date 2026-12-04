import type * as PgCore from 'drizzle-orm/pg-core'

/**
 * The package's tables, written once as a function of drizzle's `pg-core`: server.js builds them with Doop's drizzle
 * (`doop.drizzle.pgCore`, so they are tables of `doop.db`) and drizzle-kit reads them from this repo's own
 * (drizzle-schema.ts). Each is named `l10n__…`, the prefix Doop holds a package's migrations to (its indexes too, as
 * they share the schema's names). Every row carries its canvas, so a canvas's rows go in one statement when it is deleted and
 * the room's `init` reads them in one query each. Times are milliseconds since the epoch; people are named as Doop
 * names a frame's author (`updatedBy`), not by account.
 */
export const tables = ({ pgTable, text, jsonb, boolean, bigint, primaryKey, index }: typeof PgCore) => ({
  /** a canvas's languages, once someone set them */
  languages: pgTable('l10n__languages', {
    canvasId: text('canvas_id').primaryKey(),
    source: text('source').notNull(),
    targets: jsonb('targets').$type<string[]>().notNull(),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
  }),
  /** the elements made translatable, with their source content as last seen in the frame */
  units: pgTable(
    'l10n__units',
    {
      canvasId: text('canvas_id').notNull(),
      frameId: text('frame_id').notNull(),
      elementId: text('element_id').notNull(),
      sourceHtml: text('source_html').notNull(),
      sourceHash: text('source_hash').notNull(),
      missing: boolean('missing').notNull().default(false),
      createdBy: text('created_by').notNull(),
      createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    },
    (t) => [primaryKey({ columns: [t.frameId, t.elementId] }), index('l10n__units_canvas').on(t.canvasId)],
  ),
  /** one translation of a unit: `source_hash` is the unit's source it was made against */
  strings: pgTable(
    'l10n__strings',
    {
      canvasId: text('canvas_id').notNull(),
      frameId: text('frame_id').notNull(),
      elementId: text('element_id').notNull(),
      language: text('language').notNull(),
      html: text('html').notNull(),
      htmlHash: text('html_hash').notNull(),
      sourceHash: text('source_hash').notNull(),
      updatedBy: text('updated_by').notNull(),
      updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.frameId, t.elementId, t.language] }),
      index('l10n__strings_canvas').on(t.canvasId),
    ],
  ),
  /** the language a frame (`element_id` empty) or one layer of it shows */
  shown: pgTable(
    'l10n__shown',
    {
      canvasId: text('canvas_id').notNull(),
      frameId: text('frame_id').notNull(),
      elementId: text('element_id').notNull().default(''),
      language: text('language').notNull(),
    },
    (t) => [primaryKey({ columns: [t.frameId, t.elementId] }), index('l10n__shown_canvas').on(t.canvasId)],
  ),
  /** a deleted frame whose rows are kept for an undo to bring back (`onFramesCopied` with `restore`), pruned after
   *  `KEEP_DELETED_MS` */
  deleted: pgTable(
    'l10n__deleted',
    {
      frameId: text('frame_id').primaryKey(),
      canvasId: text('canvas_id').notNull(),
      deletedAt: bigint('deleted_at', { mode: 'number' }).notNull(),
    },
    (t) => [index('l10n__deleted_canvas').on(t.canvasId), index('l10n__deleted_at').on(t.deletedAt)],
  ),
})

export type Tables = ReturnType<typeof tables>
