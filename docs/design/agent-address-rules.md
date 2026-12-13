# Agent address rules (B061)

**Status: Completed in v0.107.98 (2026-12-11), steps 1 to 5.** Approved by Juan on 2026-12-11, second version, after two independent reviews of the code and of the AMP spec (agentmessaging/protocol).

An AMP address is `name@tenant.aimaestro.local`. AMP says a short address is the **whole** agent name, that a provider expands it to a full address before it routes the message, and that addresses must be unique (spec 02, Short Addresses and Uniqueness; spec 06a). AI Maestro does more than the spec allows, and it can deliver a message to the wrong agent.

## What the code does today

Each point was checked twice.

1. **Partial name match.** In `checkMeshAgentExists` (`lib/agent-registry.ts`) the computer looks in this order: the exact name on this computer, then the alias, then the name and alias of any agent in its registry, then **the last part of a name** (`lola` finds `pas-lola`). Only after that does it look at the other computers, and there it also matches the last part. So with `pas-lola` here and `lola` on another computer, a message to `lola` goes to `pas-lola`. The off-mesh route `/api/agents/by-name` matches the last part too.
2. **The receiving computer chooses again.** A forwarded message carries only the bare name (`forwardToHost`, `services/amp-service.ts`), not the agent that the sender chose. The receiver searches again, partial match included. So the two computers can choose different agents. An explicit `lola@mac-mini.aimaestro.local` is also matched partly when it arrives.
3. **The same name on two computers.** Create, rename, import and AMP registration check only this computer, and they do not compare a new name with existing aliases. When two connected computers share a name, the first one in connection order gets the message. The directory lookup by address (`lookupAddress`) takes the first entry that matches. That bypasses the "a clash is shown, never guessed" rule that `lookupAgentName` already has.
4. **A pending agent hides an approved one.** A pending local `lola` answers `recipient_pending` and stops the search. An approved `lola` on another computer never gets the message.
5. **The tenant and scope are ignored.** For `name@tenant...` and `name@scope.tenant...` only the name is used.
6. **The extra addresses in Settings do nothing.** `POST /api/agents/{id}/amp/addresses` stores the address in `tools.amp.addresses`. Delivery, signature checks and the directory never read that list (`lib/agent-addresses.ts`). AMP already allows one key with several addresses at different providers (spec 02), and AI Maestro already reads those addresses from `registrations/`. What AMP does not have is a second address on the same provider, which is what this list offers.
7. **A recreated Docker agent keeps the old AMP record.** The agent gets a new id and a new key. Then `recreateDockerAgent` copies the old `metadata` back, so `metadata.amp` holds the old fingerprint, DID and API key hash. Signing still works, because the new key is on disk. But every message it sends carries the old `from_did`, the next registration is refused with `409 name_taken`, and the Doctor reports key drift.
8. **Other places that find an agent by a loose name:**
   - `sendFromUI` (`lib/message-send.ts`) matches the sender partly and marks it verified.
   - `/api/v1/agents/resolve` returns the local agent's key for `lola@another-tenant`.
   - The chat policy check reads `build_2` as a session of `build`.
   - `resolveAgent` keeps its answer for 5 minutes, and only a registry change on this computer clears it.

## Proposed rules

1. **Exact names only.** A message goes to the exact name, or to an alias, and nothing else. The last-part match is removed completely, from every resolver: the local search, the mesh copies, `/api/agents/by-name`, the receive path and `sendFromUI`. A session name (`website_1`) finds its agent only by exact parse, and only after names. A name that is not found is answered with AMP's `404 not_found`, with close names suggested in the message (as `name_taken` does in spec 03).
2. **The receiving computer does not choose again.** A forwarded message carries the agent id that the sender resolved. The receiver delivers to that id, or refuses.
3. **A shared name is refused, never guessed.** If a name or full address matches agents on two computers, the message is refused with `404 not_found`. The refusal lists the addresses that are unique: `name@host.aimaestro.local` (spec 06a). The same holds for `lookupAddress`. Pending agents do not hide others: they count for "taken", not for delivery.
4. **New names are checked on all computers.** Create, rename, import and registration answer `409 name_taken`, with suggestions (spec 03), when the directory has the name or an alias on another computer. Entries whose home is this computer are not counted, so recreate and overwrite still work. This is best effort: two computers that cannot see each other can both make `lola`. The directory finds such duplicates later, the Doctor shows them, and rule 3 refuses messages to that name until someone renames one. Nothing is renamed automatically.
5. **A recreated agent keeps one identity.** It keeps its old key pair, so its address, key and DID stay the same. That is what AMP expects of an agent that keeps its name (spec 03: a new key for an existing name needs a key rotation).
6. **The address list shows what is true.** `GET .../amp/addresses` lists `agentAddresses()`. `POST`, `PATCH` and `DELETE` answer `410`, on both the Next routes and the headless router. Addresses stored there before are shown read-only, with a note. A second address on the same provider waits for the AMP spec.
7. **Every refusal is logged once**, with the sender, the `to` as given, the candidates and the resolver step. The Doctor counts these.

## Cases to know

- **A moved agent.** A transfer (v0.107.107 and v0.107.108) keeps the agent's id, key and its address `name@<org>.aimaestro.local`. A refusal suggests `name@host.aimaestro.local` addresses. These are for one message only. A sender must not store them, because the host part is wrong after the next move.
- **A stale directory entry.** Only the home computer writes a tombstone for its agent. After a move, the old home writes it the next time it publishes, so a computer that sleeps leaves the old entry behind for a while. A computer whose host id changed never writes tombstones for its old id, so its old entries stay.
  - Since v0.107.113 (B063 rule 1), the name checks count an entry only when its home is this computer or is in `hosts.json`. An entry from a retired computer or an old host id no longer answers `409 name_taken` to a create, import, rename or registration (rule 4). The Doctor lists such entries under `address-rules` as information, with no fix to apply.
  - An entry whose home is still in `hosts.json` still counts, for example the old home of a moved agent while that computer sleeps. It can answer `409 name_taken` until the old home publishes its tombstone.
  - Rule 1 did not change delivery: a stale entry can still refuse messages to that name (rule 3).
  - B063 rules 2 to 6: a computer whose id changed tombstones the entries under its old ids that it no longer holds. A move writes the target as the home at move time, so the moved agent is never marked deleted. For a computer that left the mesh, the Doctor's `address-rules` item has the fix **Forget its entries**: it marks every live entry of that computer deleted, and the tombstones travel to every computer. If that computer comes back and still holds an agent, the agent returns within one poll. No computer clears another computer's entries on its own.
- **Computers on different versions.** A computer older than v0.107.98 ignores the `agent_id` in a forwarded message and searches again, with its old rules. Rule 2 holds only when the receiver is up to date.
- **The `resolveAgent` cache.** An answer stays for 5 minutes. A registry change on this computer clears it, a change on another computer does not. For up to 5 minutes, a message can still go where the old answer pointed.

## Not changed

The address format, signatures, how a message moves between computers, and the 7-day retry. An agent whose name is unique behaves as before.

## Migration

Agents that already share a name stay refused until a person renames one of them.

## Risk

- A script or agent that sends to a short name such as `crm` stops working. Rollout step 1 shows who does this before anything is refused.
- AMP has no error code for a name that matches two agents, so rule 3 answers `404 not_found` with the candidates in the message. The proposal for an `ambiguous_recipient` code, and for aligning spec 06a with mesh-wide unique names, is [agentmessaging/protocol#42](https://github.com/agentmessaging/protocol/issues/42).
- Rule 4 depends on the directory, so it cannot stop two computers that never meet from making the same name.
- A rename leaves the old address unused. AMP holds a deleted name for 30 days (spec 03). Here, the directory tombstone does the same. That rule is unchanged.

## Rollout, one PR each

1. **Warn only:** log every delivery that a new rule would refuse, and every duplicate name. Release, then read the logs on our computers for a few days.
2. Rules 1, 2 and 3, in every resolver together. The directory lookups also skip a damaged entry: today a hand-damaged `~/.aimaestro/directory/entries.json` makes `lookupAddress` throw, so a message to an unknown name gets `500` instead of `404`.
3. Rule 5.
4. Rule 4.
5. Rules 6 and 7, finished.

## Tests

- `pas-lola` here and `lola` there: the message goes to `lola`. A message to `crm` with only `api-crm`: `404`, with `api-crm` suggested.
- A forward to a computer whose own search would pick another agent: delivered to the id that was sent, or refused.
- A damaged directory entry: a message to an unknown name gets `404`, not `500`.
- `lola` on two computers: refused, with both host addresses listed. A pending `lola` here does not hide an approved `lola` there.
- `build` and `build_2` are two agents: chat and messages reach the right one.
- Create, import, rename or register a name that a sleeping computer has: `409 name_taken`.
- A recreated Docker agent: same fingerprint and DID, it can register again, and its next signed message is verified.
- The address list: `GET` shows the real addresses. `POST` returns `410` on both route sets.

## Decided (Juan, 2026-12-11)

- The last-part match is removed completely, not kept for a single match.
- A recreated Docker agent keeps its old key pair.

Step 1 (warn only) was #1078. Steps 2 to 5 shipped by v0.107.98.
