/**
 * Tenant seam (docs/multi-tenant.md). A tenant is one Rowboat organization, named by its host: <org>.<APEX_DOMAIN>.
 * Each tenant gets its own pair of Durable Objects, so its cards, builds, captures and spend sit in its own database and
 * no query can cross over. This file is the only place that names one (test/tenant.test.ts holds that).
 *
 * Today one tenant is on: AGENT_ORG. It keeps the names it was born with ("intake", "brain"), so its data stays put.
 * Any other tenant is refused, not given the home one's data.
 */
import type { AgentBrain } from "./agent";
import type { IntakeBrain } from "./intake";

type Brains = { AGENT_ORG?: string; INTAKE: DurableObjectNamespace<IntakeBrain>; AGENT_BRAIN: DurableObjectNamespace<AgentBrain> };
type Kind = "intake" | "brain";

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The organization a host names, or null for the apex, a deeper or foreign host, or a bad name. */
export function tenantOfHost(hostname: string, apex: string): string | null {
  const host = hostname.toLowerCase(), end = `.${apex.toLowerCase()}`;
  if (!apex || !host.endsWith(end)) return null;
  const slug = host.slice(0, -end.length);
  return SLUG.test(slug) ? slug : null;
}

/** The Durable Object name for a tenant's brain. The home tenant keeps its original names. */
export function brainName(kind: Kind, tenant: string, home: string): string {
  if (tenant === home) return kind;
  if (!SLUG.test(tenant)) throw new Error("bad tenant name");
  return `${kind}:${tenant}`;
}

/** Whether Harbor's own layer runs for a tenant. One today; a signed-up list later. */
export function tenantOn(env: { AGENT_ORG?: string }, tenant: string): boolean {
  return tenant === (env.AGENT_ORG ?? "");
}

function named(env: Brains, kind: Kind, tenant: string): string {
  if (!tenantOn(env, tenant)) throw new Error(`tenant ${JSON.stringify(tenant)} is not on`);
  return brainName(kind, tenant, env.AGENT_ORG ?? "");
}

/** A tenant's intake brain. Calls that carry no tenant yet (timers, the GitHub webhook) use the home one. */
export function intakeOf(env: Brains, tenant: string = env.AGENT_ORG ?? ""): DurableObjectStub<IntakeBrain> {
  return env.INTAKE.get(env.INTAKE.idFromName(named(env, "intake", tenant)));
}

/** A tenant's LLD Agent brain. */
export function agentOf(env: Brains, tenant: string = env.AGENT_ORG ?? ""): DurableObjectStub<AgentBrain> {
  return env.AGENT_BRAIN.get(env.AGENT_BRAIN.idFromName(named(env, "brain", tenant)));
}
