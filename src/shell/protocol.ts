/**
 * Version of the backend's private management protocol that the shell speaks. It equals
 * `BACKEND_PROTOCOL_VERSION` in `src/bridge/gateway.ts`; a test pins the two together. The shell
 * keeps its own copy so its import closure stays free of the browser contract and its schema
 * library.
 */
export const BACKEND_PROTOCOL_VERSION = 1;
