import * as pgCore from 'drizzle-orm/pg-core'
import { tables } from './src/tables.ts'

/* drizzle-kit's schema: the package's tables built from this repo's own drizzle (server.js builds them from Doop's) */
export const { languages, units, strings, shown, deleted } = tables(pgCore)
