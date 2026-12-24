# Multi-tenant rules

One tenant is on today. These rules keep it cheap to add the next one. Sign-up, billing and tenant settings are not built.

1. **A tenant is a Rowboat organization**, named by its host: `<org>.<APEX_DOMAIN>`. Rowboat already keeps members, Spaces and messages apart by organization.
2. **Each tenant gets its own brains.** `src/tenant.ts` is the only file that names a brain's Durable Object. Its database holds one tenant, so no query can cross.
3. **Take the tenant from the host, never from a request body, a message or a model.** An unknown tenant is refused. It never falls back to the home one.
4. **A new setting must be able to differ per tenant.** Don't read a new `env` value deep in the code. Read it in one place and pass it in.
5. **A new background job names its tenant.** A timer or webhook must know whose work it does.
6. **Never collect a tenant's subscription sign-in.** No Claude, ChatGPT or Google plan token is stored in Harbor. An agent on someone's own plan runs on their side and joins with a Harbor agent key. An API key is a different thing and belongs in a vault, never in a log, a message or a Space.
