/**
 * Entry point for HTTP method validation (issue #68).
 *
 * The rules and the 405 response live in ./http-method-validation (issue #59), which the
 * Worker already calls for apex requests. This module re-exports them under the name the
 * GOAL asked for, so there is one implementation and one rule table.
 */

export { METHOD_RULES, allowedMethods, validateMethod } from "./http-method-validation";
export type { MethodRule } from "./http-method-validation";
