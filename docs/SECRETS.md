# Secrets: let agents use a credential without seeing it

`scripts/aim-secret.mjs` stores a credential in your computer's secure storage and lets an agent run commands that use it. The value never goes through the chat, so it does not end up in the model context, the transcript or agent memory.

## Use

```bash
aim-secret set OPENAI_API_KEY        # you type the value at a hidden prompt (or pipe it with --stdin)
aim-secret list                      # names only
aim-secret exec --use OPENAI_API_KEY -- python embed.py
aim-secret exec --use AWS_ACCESS_KEY_ID --use AWS_SECRET_ACCESS_KEY -- aws s3 ls
aim-secret exec --use OPENAI_API_KEY=MY_KEY -- node job.js   # expose it to the command as OPENAI_API_KEY
```

The agent only needs the name. If a secret is missing, `exec` stops with exit code 3 and tells the agent to ask you to run `aim-secret set NAME`.

## Where the value lives

- macOS: the login Keychain (service `ai-maestro`).
- Linux: libsecret through `secret-tool` (install `libsecret-tools`).
- Linux servers: `secret-tool` needs an unlocked default keyring, which exists only after a desktop login. Over ssh or on a headless host it usually does not, and `aim-secret` fails after 15 seconds with a message saying so. Use the file backend there.
- `AIM_VAULT_BACKEND=file`: an encrypted file in `~/.aimaestro/vault`. The key sits next to the data, so this is only as safe as the file permissions. It is meant for tests and hosts with no keychain. On such a host the agent runs as the same user and can read that file too, so it protects against accidents (a value pasted into a chat, a script that logs its environment), not against an agent that goes looking for it.

**The vault does not separate agents on one host (B021).** Every agent on a host runs as the same OS user as AI Maestro, so any of them can read every secret on that host, whatever the backend: the file (its key is beside it), the Keychain (`security` reads back an item it wrote without a prompt), an unlocked libsecret keyring. It keeps secrets out of chats, logs and process listings; it does not keep one agent from another. To isolate agents, run them in containers (the Docker backend): a container sees none of the host's vault, keychain or agent keys. The same holds for messaging keys: on a shared host a verified signature proves which key signed, not which agent process sent it (SECURITY.md).

The value is written through stdin, never as a command-line argument, so it does not show up in process listings or shell history. `aim-secret set NAME VALUE` is refused.

## AI Maestro's own keys

The service keeps its own keys in the same vault (B020): `AIM_MEMORY_CLASSIFIER_KEY` (Settings > Memory), `AIM_ATTACHMENT_TOKEN_KEY` (signs attachment download links) and, if you set it, `ANTHROPIC_API_KEY` for the memory fallback (the vault first, then the server's environment). They are read once when the server starts (`lib/service-secrets.ts`). Copies left in the old plain files (`memory-settings.json`, `attachment-token.key`) are moved into the vault at start, read back, and only then removed; when the vault cannot be read they stay where they are and are used from there. `~/.aimaestro/claude-oauth-token` stays a file on purpose: it is for a server that cannot reach the login Keychain.

## Choosing the store for a machine

```bash
aim-secret backend file     # headless server with no keyring (remembered for every later command)
aim-secret backend auto     # back to automatic
aim-secret status           # shows the store and where the choice came from
```

The environment variable `AIM_VAULT_BACKEND` overrides the saved setting. `scripts/install-aim-secret.sh` (run by `update-aimaestro.sh`) puts `aim-secret` on the PATH.

## When saving a secret fails

The card (or `aim-secret set`) shows what the machine said and what to do. Run `aim-secret doctor` on the machine that runs AI Maestro to test it: it saves and removes a throwaway item (never one of your secrets) and says what is wrong.

| What you see | What it means | What to do |
|---|---|---|
| macOS: `Write permissions error` (-61) | AI Maestro's pm2 daemon was started outside your desktop login session (for example from ssh or a background job), so macOS will not let it write to your keychain. | On that Mac, in a Terminal you opened yourself: `pm2 save && pm2 kill && pm2 resurrect`. This restarts AI Maestro; tmux sessions are not touched. Run `aim-secret doctor` to confirm. |
| macOS: `User interaction is not allowed` (-25308) | The login keychain is locked and nobody can answer its prompt. Typical after a reboot with no one signed in. | Unlock it on that Mac: `security unlock-keychain ~/Library/Keychains/login.keychain-db`, or sign in at its screen. On a host nobody signs in to, use `aim-secret backend file`. |
| macOS: `User canceled` or an authorization error | The keychain refused access. | Unlock it, approve the prompt if one appears on that Mac, and try again. |
| Linux: `did not answer within 15s` | The keyring is locked or missing, usually on a server or over ssh. Nothing can answer its password prompt. | Unlock it in a desktop session, or `aim-secret backend file` (encrypted file, only as safe as its permissions). |
| `no secure store found` | Linux without `libsecret-tools`, or a server nobody logs in to. | `aim-secret backend file` on a server; `libsecret-tools` on a desktop. The installer and the updater do this by themselves when the store is automatic (0.106.257). |

A failed save stores nothing, so enter the value again after the fix. AI Maestro never needs your keychain password and will not ask for it.

## What the scrubbing does and does not do

`exec` replaces the value in the command's output (stdout and stderr) with `[secret:NAME]`, including the base64, URL-encoded, JSON-escaped and hex forms, and values split across output chunks.

This stops accidents: a script that logs its environment, an error message that echoes a header. It does not stop an agent that wants the value and can run commands, because that agent can transform the value in ways no scrubber predicts. Treat a secret you hand to an agent as something that agent can use, not something it cannot misuse. Use a narrowly scoped key.

## Asking for a secret from the AI Maestro chat

An agent that needs a credential runs:

```bash
aim-secret request OPENAI_API_KEY --note "for the embedding job"
```

It returns at once and the agent ends its turn. A card appears in that agent's chat (desktop and mobile): the name is already filled in, the value field is masked, and there are **Store it** and **No thanks** buttons. The value goes to the AI Maestro server and straight into the vault on the agent's own host (a request for an agent on another machine is forwarded there). The agent is then woken with a line that carries only the name: "The user stored OPENAI_API_KEY in the vault. Use it with `aim-secret exec --use OPENAI_API_KEY -- <command>`."

**An agent on a machine of its own** (a remote agent, run by `agent-container/agent-server.js`) needs no setup. The agent server puts `AIM_URL=http://127.0.0.1:<its port>` on the program's start line, so `aim-secret request` asks the agent server on loopback. The agent server forwards the request to its AI Maestro host with the agent's host token (`AIMAESTRO_HOST_TOKEN`), which the pane never holds; the host knows the agent by that token, never by a name in the body, and accepts it on that one path. The card shows in the host's chat as for any agent. The person's answer goes from the host to the agent server (`POST /api/secret-answer`, with the agent server's own bearer), which stores the value in the vault of the agent's machine, where `aim-secret exec` reads it, and refuses a name that is already stored there. The agent's machine needs a vault backend (`aim-secret backend file` on a server with no keychain).

What keeps the value away from the model and from disk:

- It is not a chat message. It is posted to its own endpoint (`POST /api/agents/:id/secret-requests/:request`), not through the chat, the pane or the wake chain, so it is not in any transcript.
- The request record holds only the id, agent, name and an optional note. It expires after 30 minutes and is lost on a restart.
- The server never logs it, never puts it in an error or a response, and the page clears it after the request, whether it worked or not.
- A browser can mask the field (the Claude Code mod cannot).

Tests cover the store, the service (including that the value is not in the response, the wake message, or any console output), the command, and the card's markup. A run against an isolated headless server found no copy of the value in the server log, the home folder or the vault folder.

Agents learn to do this from the `aim-secret-management` skill (plugin 1.6.0, shipped with AI Maestro).

## Asking for a secret from Claude Code

The mod in `mods/ai-maestro-secrets` lets an agent request a secret by name; you type the value into a form in Claude Code instead of the chat. See `docs/CLAUDE-CODE-MODS.md`.

## Not done yet

Scopes (one agent, a host, the organization), sharing across hosts, and permissions per agent: see `docs/SPEC-SHARED-SECRETS.md` (F065).
