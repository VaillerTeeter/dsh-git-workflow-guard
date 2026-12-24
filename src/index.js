/**
 * Host entry for the global Git workflow guard bundle.
 *
 * The plugin is intentionally Host-only: it adds an always-on system-prompt
 * section and gates tool calls through DSH's tools service. It does not modify
 * repositories, install Git hooks, or contact the network itself.
 */
export { apply, inject } from './host/plugin.js';
export { POLICY_ERROR } from './host/decisions.js';
