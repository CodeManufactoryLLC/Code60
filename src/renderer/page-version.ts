declare const __CODE60_VERSION__: string;

/**
 * The Code60 version this page was built from. `vite.config.ts` (and `vitest.config.ts` for tests)
 * replace `__CODE60_VERSION__` with the version in `package.json`. The page sends it when it
 * connects, and the backend refuses a page from another version (VER-3.1.1).
 */
export const PAGE_VERSION: string = __CODE60_VERSION__;
