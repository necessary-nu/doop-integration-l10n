/* `@doop-design/integration-api` in the unit tests: the packed package holds declarations only (the editor page's
   import map resolves the name to Doop's own module), so tests that load client code alias it here and `vi.mock`
   what they use. */
export {}
