# Agent address rules (B061)

**Status: design for Juan's review. No code yet.** This changes how a message finds its agent, so it needs a review before any code.

An agent's AMP address is `name@tenant.aimaestro.local`. Delivery uses only the `name` part. The rules for which agent owns a name are not the same everywhere. A message can reach the wrong agent.

## What the code does today

1. **A message can reach an agent whose name only partly matches** (`checkMeshAgentExists`, `lib/agent-registry.ts`). The host looks for the name in this order: exact name here, alias here, **last part of a name here** ("lola" finds `pas-lola`), and only then the exact name on other computers. So when `pas-lola` lives here and `lola` lives on another computer, a message to `lola` goes to `pas-lola`. When two agents here end in `-lola`, it goes to the first one.
2. **Two computers can have an agent with the same name.** Creating, importing (`agents-transfer-service.ts`) and AMP registration (`registerAgent`) check only this computer. Then a message to that name goes to whichever agent the search finds first.
3. **The extra AMP addresses do nothing.** Settings, AMP addresses (`POST /api/agents/{id}/amp/addresses`) stores any free address in `tools.amp.addresses`. Delivery, signature checks and the directory never read that list (`lib/agent-addresses.ts` does not include it). The "already claimed" check is on this computer only. A person who adds an address there thinks the agent can be reached at it. It cannot.
4. **Recreating a Docker agent copies the old AMP record over the new one.** `recreateDockerAgent` makes a new key pair, then copies the old `metadata` back, including `metadata.amp` (the old key fingerprint and API key hash). The record then names a key the agent no longer has. A test must first show what breaks: probably the next registration, or a signature check.

## Proposed rules

1. **A name is exact.** Delivery finds an agent by its exact name or alias, first here and then on the other computers. The directory covers a computer that sleeps. The last-part match is kept only when exactly one agent on all the computers matches. If more than one matches, the message is refused, and the error names the matches. No match at all: refused, as today.
2. **A name is unique across the computers.** Creating, importing, registering or renaming an agent is refused when the directory shows the name on another computer. The error names that computer. Agents that already share a name are not renamed. The Doctor lists them, and the person who runs the computers picks new names.
3. **The address list shows what is true.** `GET .../amp/addresses` lists the addresses delivery really uses (`agentAddresses`). `POST`, `PATCH` and `DELETE` answer `410` and say why. Settings shows the list without the add and remove buttons. More than one address per agent needs a change to the AMP spec first. It is not invented here.
4. **A recreated agent keeps its new identity.** `recreateDockerAgent` copies `metadata` without `metadata.amp`.

## What this does not change

- The address format, how addresses are written, how a message moves between computers, and signatures.
- An agent whose name is unique today (almost all of them) behaves the same.

## Risk

- A script or agent that sends to a short name ("crm") stops working when more than one agent ends in "-crm". The error says which names to use.
- Rule 2 depends on the directory being up to date. A computer that has never connected to the others is not seen.
- Rule 3 removes an API that some program could call. No caller is known.

## Tests

- `lola` here and on another computer, and `pas-lola` here: the message goes to the exact `lola`.
- Two agents end in `-crm`: a message to `crm` is refused, and the error names both.
- Creating, importing or registering a name that a sleeping computer has (it is in the directory): refused.
- `POST .../amp/addresses`: `410`. `GET` lists the real addresses.
- Recreating a Docker agent: the new record has the new fingerprint, and the next registration and a signed message work.

## Order of work

Each rule is a separate PR, in this order: 1 (it can deliver to the wrong agent today), 4, 2, then 3.
