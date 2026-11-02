---
type: spec
title: "Add Hume AI Decision Model API capability registry entry"
created: 2026-11-02
source: "[[sources/2026-11-02-integrate-hume-ai-decision-model-api-for-audio-analysis]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add Hume AI Decision Model API capability registry entry** · builds in **harbor-edge** · effort M

Create a capability registry entry for the Hume AI Decision Model API with required metadata for integration into NEXUS Prime.

**Acceptance criteria**
- [ ] File 'src/capabilities/hume.ts' exists with schema, perms, cost, risk, provider, and health details
- [ ] The registry entry includes 'name', 'description', 'provider', 'type', 'cost', 'risk', 'healthCheck' fields
- [ ] The 'healthCheck' function returns a boolean indicating API availability

**Evidence the PR must attach**
- Output of 'cat src/capabilities/hume.ts'
- Output of 'node scripts/check-embeds.mjs'

**Data contract**
```ts
interface CapabilityRegistryEntry {
  name: string;
  description: string;
  provider: string;
  type: 'api';
  cost: number;
  risk: 'low' | 'medium' | 'high';
  healthCheck: () => Promise<boolean>;
}
```

**Out of scope**
- Implementing the API adapter
- Writing conformance tests
- Integrating with NEXUS Prime pipeline

**Source:** [Decision Model API \| Hume AI](https://www.hume.ai/products/decision-model-api)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
