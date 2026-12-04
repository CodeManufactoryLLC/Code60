/**
 * Version of the backend's private management protocol that the shell speaks. It equals the
 * gateway's `GATEWAY_VERSION`; a test pins the two together. The shell keeps its own copy so its
 * import closure stays free of the browser contract and its schema library.
 */
export const BACKEND_PROTOCOL_VERSION = 1;
