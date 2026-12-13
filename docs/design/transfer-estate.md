# Transfer carries the agent's estate (F168)

An agent moved with Transfer lost every path outside its working folder. Transfer carried the working folder (a tar,
2 GB cap) and the agent's own data, and nothing else. An agent can now describe what it needs in `estate.yaml` at
the root of its working folder; Transfer reads it.

## estate.yaml (what AI Maestro reads)

```yaml
items:
  - path: .venv/                      # relative: inside the working folder
    source: rebuild
    rebuild: "uv venv .venv && uv pip install -r requirements.txt"
    transfer: exclude                 # not in the package, not counted against the cap
  - path: ~/notes/                    # or /home/<user>/notes/: under the user's home
    source: host                      # carried
  - path: ~/.aimaestro/agents/<id>/tasks.json
    source: board                     # the board; always carried with the agent's data
  - path: ~/.agent-files/            # a dot-folder: carried only because it is secret
    source: host
    secret: true                      # carried sealed, in a move only; modes kept; the agent puts it in place
  - path: ~/src/shared-brain
    source: clone                     # git | clone | sync | rebuild: the agent restores it
    origin: https://github.com/acme/shared-brain
```

Read: `items[].path`, `source` (`git | clone | sync | rebuild | host | board`), `origin`, `rebuild`, `transfer:
exclude`, `secret: true`. Other fields (`link_from`, `note`, `file`, top-level keys) are kept for the agent and ignored here. `~`
is the home folder, `<id>` the agent's id, a relative path is inside the working folder. The file is parsed with
the safe YAML loader (no custom tags, no code); a file that does not parse is reported and Transfer goes on
without it.

## What Transfer does with each item

| Item | Transfer |
|---|---|
| inside the working folder, `transfer: exclude` | left out of the tar and of the size count; reported "restored by the agent" |
| inside the working folder | in the tar, as before |
| `~/.aimaestro/agents/<id>/…`, `~/.agent-messaging/agents/<id>/…`, `source: board` there | carried already (agent folder, AMP identity sealed); reported "carried with the agent" |
| `host` or `board` elsewhere under the home folder | carried in the package under `estate/`, counted against the same 2 GB cap |
| `git`, `clone`, `sync`, `rebuild` outside the working folder | not carried; reported "restored by the agent", with its `origin` or `rebuild` |

**Secret items.** For the agent's own tools `secret: true` means "never pack or sync". Transfer is the one channel
that carries them: a `host` or `board` item with `secret: true` goes inside the sealed box of a move (sealed to the
destination's one-time key, like the agent's private key), never in clear, and only in a move (a clone or a plain
export reports it as not carried). Every file goes, with no secret-name filter; the modes of its files and folders
travel too and are applied with owner bits only (600 stays 600, 700 stays 700, nothing comes out wider). The
destination does not write them into place: anyone on the network can ask for a one-time seal key, so a sealed box
proves nothing about its sender, and a crafted one could plant a config that runs (`~/.config/git/config`,
`~/.claude/settings.json`). They land in the agent's own `~/.aimaestro/agents/<id>/estate-secrets/` (0700, laid out as
under home, never exported again in clear), and the message tells the agent to move them into place. The report
names secret items by their item path only, never their files, and nothing logs their contents. A secret item may be
in a dot-folder, but never in `~/.ssh`, `~/.gnupg`, `~/.aimaestro`, `~/.agent-messaging`, `~/.local`,
`~/.config/autostart`, `~/.config/systemd`, `~/.config/environment.d`, nor a file at the top of the home folder
(`.bashrc` and the like): those hold login keys or run at login. The agent's own AMP folder (identity, private key,
provider registrations) is carried by Transfer itself, sealed, whatever estate.yaml says. The secret items share one
64 MB limit (the sealed box is read into memory) and count against the 2 GB cap.

**Crontabs.** Transfer does not touch crontabs. Agents may share one unix user, so a tool that restores one must
merge its lines into the user's crontab, never replace it.

A carried path is refused (and reported) when it is outside the home folder (system folders), has a `..` segment,
passes through a symlink, or is in a dot-folder or `~/Library` (unless secret, above). Inside a carried folder only regular files go: symlinks are skipped, and files that look like
secrets are left out by the same rule as the agent folder. The destination checks every path again (a package can
be crafted) and writes an item only where nothing is yet: an item whose path exists there is kept whole and
reported, never added to. Not through a symlink, not in a `node_modules` (Node loads it for any project above), not
inside a git repository or an agent's working folder (a crafted `CLAUDE.md` or `conftest.py` would be picked up).
Overlapping items are carried once; an item that holds the working folder, the agent's own folders or a secret item
is refused.

**Older hosts and clones.** The seal key of a destination that takes the estate lists the feature `estate`. To an
older destination, and in a clone (which asks no seal key), Transfer does not use estate.yaml: the whole working
folder goes as before, nothing from outside it, and the report says so.

The task board (`tasks.json`), `memory-recalls.jsonl` and `speaking/` travel without any estate.yaml: they are in
the agent folder, which a transfer carries whole (a deny-list of secrets and host state).

## After the move: the agent checks itself

The server does not run `tools/bootstrap.sh` or `tools/estate.sh`. They are files the agent can write; the server
running them would run agent code with the server's own rights, on a host where the agent may not even have been
started. Instead, when the working folder has `estate.yaml` or `tools/estate.sh`, the import leaves the agent a
message in its inbox from AI Maestro (a sender name no agent can have, `aimaestro:transfer`, vouched by the host): you were moved, run `tools/bootstrap.sh` (if you have it), then
`tools/estate.sh check`, and report the result to the operator; it lists the items to restore. The agent reads it
the usual way (Stop hook, inbox poll) when it next runs, in its own session.

## The source is kept

A move never deletes the agent's files on the source. The working folder and the paths outside it stay where they
were; the agent folder and the AMP folder go aside to `.transferred/` (0700). The registry entry is removed, because
only one host may act as the agent (it signs with the same key). When the check passes, the operator deletes the
old copies; nothing deletes them automatically.

## Devices

A device that connects in to the hub (a phone: endpoint `{ reverse: <hub origin> }`) kept the old host's hub
origin after a move, so the new host asked the wrong hub. On load, a saved reverse endpoint is pointed at this
host's hub.
