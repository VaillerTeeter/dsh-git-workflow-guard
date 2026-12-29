/*
Host entry for the global Git workflow guard bundle.

The plugin is intentionally Host-only: it adds an always-on system-prompt
section and gates tool calls through DSH's tools service. It does not modify
repositories, install Git hooks, or contact the network itself.
 */
import { POLICY_ERROR as policyError } from './host/decisions.js';
import { apply as applyPlugin, inject as pluginInject } from './host/plugin.js';

export function apply(ctx) {
  return applyPlugin(ctx);
}

export const inject = [...pluginInject];

export const POLICY_ERROR = Object.freeze(policyError);
