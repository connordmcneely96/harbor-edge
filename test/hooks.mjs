// Lets Node's test runner load src/*.ts without the Workers runtime.
// - "cloudflare:workers" and "@cloudflare/containers" only exist inside workerd,
//   so they resolve to small stubs (the parsers under test never touch them).
// - src/ uses extensionless relative imports ("./models"), as bundlers allow;
//   Node needs the ".ts", so it is added here.
// Type stripping is built into Node >= 22.18, so no compiler is involved.
import { registerHooks } from "node:module";

const STUBS = {
  "cloudflare:workers": "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
  "@cloudflare/containers": "export class Container {} export class ContainerProxy {} export function getContainer(ns) { if (ns?.testFetch) return { fetch: ns.testFetch }; throw new Error('stub'); }",
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in STUBS) {
      return { url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`, shortCircuit: true };
    }
    const inPackage = context.parentURL?.includes("/node_modules/") ?? false;
    if (!inPackage && /^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
