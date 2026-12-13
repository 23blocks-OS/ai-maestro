# A remote agent created with its own id (F161)

**Status: Approved and built.** Backlog: [F161](../../backlog/F161-remote-agent-given-id.md).

A platform restores agents from a backup as remote agents of an AI Maestro (provider `remote`, each in its own
machine). The machine keeps the agent's key pair, so `ampPublicKey` is the same as before. `createRemoteAgent`
always made a new UUID, so a restored agent lost its id. Now the create request can name the id.

## The request

`POST /api/agents` with `deployment.cloud.provider: "remote"` takes an optional top-level `id`.

- Without `id`: unchanged, AI Maestro makes a new UUID.
- With `id`: it must be a UUID (the shape every registry id has, and the only shape `remoteTokenNames` accepts for
  the vault entry names). It is stored in lower case. Anything else is `400 invalid_field`, field `id`.

## When the id is refused (409)

Checked before anything is written (`givenIdProblem`, `services/agents-core-service.ts`):

1. **This host's registry has the id**, live or soft-deleted: `already_exists`. A soft-deleted agent keeps its folder
   (`~/.aimaestro/agents/<id>`, with its key and memory) and its record until it is purged, and the registry already
   refuses a second record with the same id (`createAgent`). To restore over a deleted agent, purge it first
   (`DELETE /api/agents/<id>?hard=true`), which is a person's decision.
2. **The mesh directory has a live `agent:<id>` entry whose home is another computer**: `already_exists`. One id is
   one agent on one computer at a time. A tombstone (the agent was deleted there) does not refuse. An entry whose home
   is this computer (or an old id of it, `isMyHome`) does not refuse either: the registry check above already
   decided, and the next `syncLocal` writes the entry again.
3. **This host kept a public key for the id that is not `ampPublicKey`** (`keys/public.pem` in the agent folder or in
   the AMP folder `~/.agent-messaging/agents/<id>`, left by an incomplete purge): `key_conflict`. A missing file is no
   key; a file that is there but cannot be read or parsed refuses (fail closed). The directory carries no keys yet (`lib/mesh-directory.ts`, decision 4),
   so the key this host kept is the only key to compare. When the directory has keys, compare them here too.

Same id, same key, and no live home elsewhere: allowed. That is a restore.

## Why the id cannot take over another agent

- A live or deleted agent here keeps its id (rule 1). A live agent elsewhere keeps its id (rule 2).
- Messages: a purge removes the AMP folder for the id, but not the AMP API keys issued for it. A key left over would
  act as the new agent and read its messages. So a create with a given id revokes every API key of that id before it
  registers (`revokeAllKeysForAgent`); the answer carries the only new key.
- Address: the address does not come from the id (below). `registerAgent` keeps its own checks: one key per agent
  (`key_already_registered`), one owner per address (`address_already_registered`), and the name is unique across
  the computers (`name_taken`).

## What is kept and what may change (AMP)

The AMP address is `<name>@<provider domain>`, and the provider domain comes from the organization (`getAMPProviderDomain`, in `registerAgent`, `services/amp-service.ts`). It comes
from the **name** and the **organization**, not from the id. The fingerprint and `did:key` come from the **key**.

| | Kept by | Note |
|---|---|---|
| Agent id | this change | Vault entry names, the agent folder, the AMP folder (`~/.agent-messaging/agents/<id>`) follow it |
| Fingerprint, `did:key` | the same key pair | |
| AMP address | the same name, in an AI Maestro with the same organization | |
| AMP API key, `AGENT_TOKEN`, `AIMAESTRO_HOST_TOKEN` | never | New ones, given once in the answer |

For the address to stay the same, the platform must:

- create the agent with the **same name** it had, in an AI Maestro whose organization is the one in the old address;
- make sure the name is free: the old agent is purged on this host, and is not live on another computer of the mesh;
- place the new tokens and the new AMP API key in the agent's machine (the old ones do not work).

Registrations with other AMP providers, and the mailbox files, live in the agent's machine and come back with its
backup. Messages queued for the agent on this host before the purge were removed with it.

## Tests

`tests/remote-agent-create.test.ts`, "a caller-given id (F161)": a UUID is taken (upper case stored lower case),
an invalid id is refused and writes nothing, an id in the registry (live or soft-deleted) is refused, a live
directory entry elsewhere is refused and a tombstone is not, a kept key that differs (agent folder or AMP folder) or a
key file that cannot be read is refused and the same key is taken, a purged agent comes back with its id, key and address while its old API key stops working, and no id makes a
new UUID.
