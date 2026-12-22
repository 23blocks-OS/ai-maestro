# Routes

Built by `node scripts/build-api-docs.mjs`; do not edit. Inputs and outputs are in `openapi.json`. What public and internal mean: [README](README.md).

## Public (281)

| Route | What it does |
|---|---|
| `GET /.well-known/agent-messaging.json` | Discover this AMP provider |
| `GET /api/agent-types` | List the agent types of this host |
| `POST /api/agent-types` | Add an agent type from a git repository |
| `PATCH /api/agent-types/{name}` | Update an agent type or its safety switch |
| `DELETE /api/agent-types/{name}` | Remove an agent type from this host |
| `GET /api/agent-types/{name}/update` | Check for a newer version of a type |
| `GET /api/agents` | List this host's agents with live session status |
| `POST /api/agents` | Create an agent |
| `GET /api/agents/deleted` | List this host's deleted agents that can still be restored |
| `GET /api/agents/email-index` | Map email addresses to the agents that own them |
| `POST /api/agents/import` | Import an agent from an export ZIP |
| `GET /api/agents/resolve` | Find the agent a name, label or id means |
| `GET /api/agents/signals` | List online agents with status, for a status board |
| `GET /api/agents/unified` | List the agents of every known host |
| `GET /api/agents/{id}` | Get one agent |
| `PATCH /api/agents/{id}` | Change an agent's settings |
| `DELETE /api/agents/{id}` | Delete an agent |
| `GET /api/agents/{id}/amp/addresses` | List the addresses the agent answers to (old stored ones under stored, read-only) |
| `POST /api/agents/{id}/amp/addresses` | Answers 410: AMP addresses are read-only (B061) |
| `GET /api/agents/{id}/amp/addresses/{address}` | Get one of the agent's AMP addresses |
| `PATCH /api/agents/{id}/amp/addresses/{address}` | Answers 410: AMP addresses are read-only (B061) |
| `DELETE /api/agents/{id}/amp/addresses/{address}` | Answers 410: AMP addresses are read-only (B061) |
| `GET /api/agents/{id}/amp/fetch` | The state of the agent's outside AMP pull |
| `POST /api/agents/{id}/amp/fetch` | Pull the agent's outside AMP mail now |
| `GET /api/agents/{id}/avatar` | Get the agent's uploaded avatar (WebP) |
| `POST /api/agents/{id}/avatar` | Upload a picture as the agent's avatar |
| `GET /api/agents/{id}/avatar-loops` | List the states with an avatar video |
| `GET /api/agents/{id}/avatar-loops/{state}` | Get one avatar video |
| `GET /api/agents/{id}/board` | Get every card of an agent on this host |
| `GET /api/agents/{id}/canvas` | List the agent's canvas pages, or read one |
| `GET /api/agents/{id}/canvas/interactions` | List what people did on the agent's pages |
| `POST /api/agents/{id}/canvas/interactions` | Report a click or form answer on a page |
| `POST /api/agents/{id}/canvas/publish` | Save a canvas page into the agent's project |
| `PUT /api/agents/{id}/canvas/tags` | Set the tags of a canvas page |
| `GET /api/agents/{id}/chat` | Read the agent's current conversation |
| `POST /api/agents/{id}/chat` | Send a chat message to the agent |
| `GET /api/agents/{id}/chat/reactions` | Get the reactions on chat messages |
| `POST /api/agents/{id}/chat/reactions` | React to a chat message |
| `DELETE /api/agents/{id}/chat/reactions` | Remove a reaction from a chat message |
| `GET /api/agents/{id}/commits` | List the commits and pull requests the agent made |
| `GET /api/agents/{id}/credential` | Show which account or key the agent uses |
| `POST /api/agents/{id}/deregister` | Take a remote agent out of service (F158) |
| `GET /api/agents/{id}/devices` | List the agent's devices |
| `POST /api/agents/{id}/devices` | Pair a device with the agent |
| `GET /api/agents/{id}/devices/identity` | Get the agent's key and address for pairing |
| `GET /api/agents/{id}/devices/networks` | List the agent's Wi-Fi networks, without passwords |
| `POST /api/agents/{id}/devices/networks` | Add or replace a Wi-Fi network |
| `DELETE /api/agents/{id}/devices/networks` | Remove a Wi-Fi network |
| `DELETE /api/agents/{id}/devices/{key}` | Forget a device on this host |
| `POST /api/agents/{id}/devices/{key}/invoke` | Use a capability of a device |
| `POST /api/agents/{id}/devices/{key}/jump` | Make this the agent's active device |
| `DELETE /api/agents/{id}/devices/{key}/jump` | Leave the agent with no active device |
| `POST /api/agents/{id}/devices/{key}/media` | Record video or microphone to a file |
| `POST /api/agents/{id}/devices/{key}/refresh` | Ask a device for its owner and state |
| `GET /api/agents/{id}/devices/{key}/snapshot` | Get the newest saved picture from a device |
| `GET /api/agents/{id}/email/addresses` | List the agent's email addresses |
| `POST /api/agents/{id}/email/addresses` | Add an email address to the agent |
| `GET /api/agents/{id}/email/addresses/{address}` | Get one of the agent's email addresses |
| `PATCH /api/agents/{id}/email/addresses/{address}` | Change one of the agent's email addresses |
| `DELETE /api/agents/{id}/email/addresses/{address}` | Remove one of the agent's email addresses |
| `GET /api/agents/{id}/export` | Download an agent as a ZIP |
| `POST /api/agents/{id}/files` | Give files to the agent |
| `POST /api/agents/{id}/heartbeat` | Report that an agent is alive |
| `POST /api/agents/{id}/hibernate` | Stop the agent's program and close its terminal |
| `GET /api/agents/{id}/mcp` | List the agent's own MCP servers |
| `PUT /api/agents/{id}/mcp` | Replace the MCP servers this caller (owner api) set on the agent; applied at the next program start |
| `DELETE /api/agents/{id}/mcp` | Remove the MCP servers this caller (owner api) set on the agent |
| `GET /api/agents/{id}/memory/entity` | Get what the agent knows about a name |
| `GET /api/agents/{id}/memory/long-term` | List or search long-term memories |
| `PATCH /api/agents/{id}/memory/long-term` | Change a memory |
| `DELETE /api/agents/{id}/memory/long-term` | Delete a memory |
| `GET /api/agents/{id}/memory/recall` | Recall memories about a topic |
| `GET /api/agents/{id}/messages` | List an agent's messages |
| `POST /api/agents/{id}/messages` | Send a message from this agent |
| `GET /api/agents/{id}/messages/{messageId}` | Read one message |
| `POST /api/agents/{id}/messages/{messageId}` | Forward a message to another agent |
| `PATCH /api/agents/{id}/messages/{messageId}` | Mark a message read, or archive it |
| `DELETE /api/agents/{id}/messages/{messageId}` | Delete a message |
| `GET /api/agents/{id}/metadata` | Get the agent's free key-value data |
| `PATCH /api/agents/{id}/metadata` | Add to the agent's free key-value data |
| `GET /api/agents/{id}/metrics` | Get the agent's usage numbers |
| `GET /api/agents/{id}/repos` | List the agent's git repositories |
| `POST /api/agents/{id}/repos` | Replace or detect the agent's repositories |
| `DELETE /api/agents/{id}/repos` | Remove a repository from the agent's list |
| `POST /api/agents/{id}/restore` | Restore a deleted agent |
| `POST /api/agents/{id}/rotate-tokens` | New tokens for a remote agent (F154) |
| `POST /api/agents/{id}/runtime-mode` | Switch the agent between terminal and streaming |
| `GET /api/agents/{id}/schedule` | Get the agent's own recurring tasks |
| `POST /api/agents/{id}/schedule` | Replace or run the agent's own tasks |
| `GET /api/agents/{id}/schedules` | List the agent's timed prompts |
| `POST /api/agents/{id}/schedules` | Create a timed prompt for the agent |
| `GET /api/agents/{id}/schedules/{scheduleId}` | Get a schedule, or its past runs |
| `PATCH /api/agents/{id}/schedules/{scheduleId}` | Change a schedule |
| `DELETE /api/agents/{id}/schedules/{scheduleId}` | Delete a schedule and its history |
| `GET /api/agents/{id}/search` | Search the agent's past conversations |
| `GET /api/agents/{id}/secret-requests` | List the credentials the agent asks for |
| `POST /api/agents/{id}/secret-requests/{rid}` | Give or decline a credential the agent asks for |
| `GET /api/agents/{id}/session` | Get the state of the agent's terminal session |
| `PATCH /api/agents/{id}/session` | Type a command into the agent's terminal |
| `DELETE /api/agents/{id}/session` | Unlink the agent's session, or delete the agent |
| `GET /api/agents/{id}/skills` | List the agent's skills |
| `POST /api/agents/{id}/skills` | Add a custom skill |
| `PATCH /api/agents/{id}/skills` | Add or remove the agent's marketplace skills |
| `DELETE /api/agents/{id}/skills` | Remove a skill |
| `POST /api/agents/{id}/skills/install` | Install plugins for the agent |
| `GET /api/agents/{id}/skills/settings` | Get the agent's skill settings |
| `PUT /api/agents/{id}/skills/settings` | Save the agent's skill settings |
| `POST /api/agents/{id}/speech` | Turn text into speech in the agent's voice |
| `GET /api/agents/{id}/tasks` | List the cards of the agent's own board |
| `POST /api/agents/{id}/tasks` | Create a card on the agent's board |
| `PUT /api/agents/{id}/tasks/{taskId}` | Change a card (same as PATCH) |
| `PATCH /api/agents/{id}/tasks/{taskId}` | Change a card |
| `DELETE /api/agents/{id}/tasks/{taskId}` | Delete a card |
| `POST /api/agents/{id}/tasks/{taskId}/comments` | Add a comment to a card |
| `POST /api/agents/{id}/tasks/{taskId}/comments/{commentId}` | Send an operator comment to the agent again |
| `POST /api/agents/{id}/transfer` | Copy or move an agent to another host |
| `POST /api/agents/{id}/wake` | Start the agent's program in its terminal |
| `GET /api/browse` | List the folders inside a folder |
| `POST /api/browse` | Create a folder on this host |
| `GET /api/calls` | List calls on this host |
| `POST /api/calls` | Start a call between a person and an agent |
| `GET /api/calls/{id}` | Get a call |
| `POST /api/calls/{id}/events` | Answer, reject, connect or end a call |
| `GET /api/config` | Read the version and settings of this host |
| `GET /api/contacts` | List saved contacts outside the company |
| `POST /api/contacts` | Save a contact outside the company |
| `DELETE /api/contacts/{id}` | Remove a contact |
| `GET /api/devices` | List the devices of every agent on this host |
| `GET /api/diagnostics` | Check the health of this host |
| `POST /api/diagnostics/fix` | Fix one finding of the health check |
| `GET /api/domains` | List the email domains |
| `POST /api/domains` | Add an email domain |
| `GET /api/domains/{id}` | Read an email domain |
| `PATCH /api/domains/{id}` | Change an email domain |
| `DELETE /api/domains/{id}` | Delete an email domain |
| `GET /api/hosts` | List the hosts of this mesh |
| `POST /api/hosts` | Add a host to the mesh |
| `GET /api/hosts/identity` | Read the id and version of this host |
| `GET /api/hosts/load` | Read memory, CPU load and online agents |
| `PUT /api/hosts/{id}` | Change a host entry |
| `DELETE /api/hosts/{id}` | Remove a host from the mesh |
| `POST /api/hosts/{id}/reactivate` | Turn a disabled host on again |
| `GET /api/marketplace/skills` | List the skills of the installed marketplaces |
| `GET /api/marketplace/skills/{id}` | Read one skill with its full text |
| `GET /api/meetings` | List meetings |
| `POST /api/meetings` | Create a meeting of agents |
| `GET /api/meetings/{id}` | Get a meeting |
| `PATCH /api/meetings/{id}` | Change or end a meeting |
| `DELETE /api/meetings/{id}` | Delete a meeting |
| `POST /api/meetings/{id}/broadcast` | Send a message to the agents in a meeting |
| `GET /api/messages` | Read a mailbox or its counts |
| `POST /api/messages` | Send a message to an agent |
| `PATCH /api/messages` | Mark a message read or archive it |
| `DELETE /api/messages` | Delete a message |
| `POST /api/messages/forward` | Forward a message to another agent |
| `GET /api/messages/meeting` | List the messages of a meeting |
| `GET /api/modules` | List the modules on this host |
| `POST /api/modules` | Add a module from a git repository |
| `POST /api/modules/package` | Install a module from a signed package |
| `PATCH /api/modules/{name}` | Move a module to another commit |
| `DELETE /api/modules/{name}` | Remove a module from this host |
| `GET /api/modules/{name}/update` | Check for a newer version of a module |
| `GET /api/organization` | Get the organization name of this host |
| `POST /api/organization` | Set the organization name of this host, once |
| `GET /api/orgs` | List the organizations on this host |
| `POST /api/orgs` | Create an organization |
| `GET /api/orgs/default` | Get the default organization |
| `PUT /api/orgs/default` | Set the default organization |
| `GET /api/orgs/{id}` | Get an organization |
| `PUT /api/orgs/{id}` | Change an organization's name or description |
| `PATCH /api/orgs/{id}` | Change an organization's name or description |
| `DELETE /api/orgs/{id}` | Delete an organization record |
| `GET /api/people` | List the people on this host |
| `POST /api/people` | Add a person |
| `GET /api/people-devices` | List the phones and apps of people |
| `PUT /api/people-devices/{deviceId}` | Pair a device with a person, or stay online |
| `DELETE /api/people-devices/{deviceId}` | Unpair a device |
| `POST /api/people-devices/{deviceId}/key/{action}` | Approve or revoke a device's signing key |
| `GET /api/people/{id}` | Get a person |
| `PATCH /api/people/{id}` | Change a person |
| `DELETE /api/people/{id}` | Deactivate a person, or remove the record |
| `GET /api/people/{id}/messages` | List a person's messages |
| `POST /api/people/{id}/messages` | Send a message as a person |
| `GET /api/people/{id}/messages/{messageId}` | Get one message of a person |
| `PATCH /api/people/{id}/messages/{messageId}` | Mark a person's message read, unread or archived |
| `GET /api/policy` | Read the policy rules of this host |
| `GET /api/policy/check` | Explain what the rules decide |
| `GET /api/projects` | List the projects on this host |
| `POST /api/projects` | Create a project |
| `GET /api/projects/{id}` | Get a project |
| `PUT /api/projects/{id}` | Change a project |
| `PATCH /api/projects/{id}` | Change a project |
| `DELETE /api/projects/{id}` | Delete a project and all its cards |
| `GET /api/projects/{id}/tasks` | List the cards of a project |
| `POST /api/projects/{id}/tasks` | Add a card to a project |
| `PUT /api/projects/{id}/tasks/{taskId}` | Change a card of a project |
| `PATCH /api/projects/{id}/tasks/{taskId}` | Change a card of a project |
| `DELETE /api/projects/{id}/tasks/{taskId}` | Delete a card of a project |
| `POST /api/projects/{id}/tasks/{taskId}/comments` | Comment on a task and tell its agent |
| `POST /api/projects/{id}/tasks/{taskId}/comments/{commentId}` | Send an operator comment to the agent again |
| `GET /api/registrations` | List new agents that wait for approval |
| `PUT /api/registrations` | Turn approval of new agents on or off |
| `POST /api/registrations/{id}/approve` | Approve a new agent |
| `POST /api/registrations/{id}/reject` | Reject a new agent and delete it |
| `GET /api/schedules` | List the schedules on this host, or their runs |
| `POST /api/schedules/{scheduleId}/trigger` | Run a schedule now |
| `GET /api/sessions` | List terminal sessions on every host |
| `GET /api/sessions/activity` | Get the status of every agent |
| `POST /api/sessions/create` | Create an agent and start its program |
| `DELETE /api/sessions/{id}` | Stop a session and delete its agent **Deprecated.** |
| `GET /api/sessions/{id}/command` | Check whether a session is idle **Deprecated.** |
| `POST /api/sessions/{id}/command` | Type text into a session's terminal **Deprecated.** |
| `PATCH /api/sessions/{id}/rename` | Rename a session and its agent **Deprecated.** |
| `GET /api/settings/memory` | Read the memory settings of this host |
| `PUT /api/settings/memory` | Change the memory settings of this host |
| `DELETE /api/settings/memory` | Remove the memory API key |
| `POST /api/settings/memory/test` | Test the memory classifier connection |
| `GET /api/tasks` | List the open cards of every agent on this host |
| `GET /api/tasks/summary` | Count the open cards of each agent |
| `GET /api/teams` | List the teams on this host |
| `POST /api/teams` | Create a team |
| `POST /api/teams/notify` | Tell agents that a team meeting is starting |
| `GET /api/teams/{id}` | Get a team |
| `PUT /api/teams/{id}` | Change a team |
| `DELETE /api/teams/{id}` | Delete a team |
| `GET /api/teams/{id}/documents` | List the documents of a team |
| `POST /api/teams/{id}/documents` | Add a document to a team |
| `GET /api/teams/{id}/documents/{docId}` | Get a document of a team |
| `PUT /api/teams/{id}/documents/{docId}` | Change a document of a team |
| `DELETE /api/teams/{id}/documents/{docId}` | Delete a document of a team |
| `GET /api/teams/{id}/tasks` | List the tasks of a team |
| `POST /api/teams/{id}/tasks` | Add a task to a team |
| `PUT /api/teams/{id}/tasks/{taskId}` | Change a task of a team |
| `DELETE /api/teams/{id}/tasks/{taskId}` | Delete a task of a team |
| `POST /api/teams/{id}/tasks/{taskId}/comments` | Comment on a task and tell its agent |
| `POST /api/teams/{id}/tasks/{taskId}/comments/{commentId}` | Send an operator comment to the agent again |
| `GET /api/tools/install` | Read the current or last program install |
| `POST /api/tools/install` | Install an agent program on a host |
| `GET /api/tools/readiness` | List which agent programs can start |
| `GET /api/v1/agents` | List the AMP agents of this organization |
| `GET /api/v1/agents/me` | Read the registration of this agent |
| `PATCH /api/v1/agents/me` | Change the registration of this agent |
| `DELETE /api/v1/agents/me` | Delete this agent from the host |
| `GET /api/v1/agents/me/card` | Get the signed card of this agent |
| `GET /api/v1/agents/resolve/{address}` | Look up the public key of an address |
| `POST /api/v1/attachments/upload` | Start uploading an attachment |
| `GET /api/v1/attachments/{id}` | Read the state of an attachment |
| `POST /api/v1/attachments/{id}/confirm` | Confirm that the upload is complete |
| `GET /api/v1/attachments/{id}/content` | Download the bytes of an attachment |
| `PUT /api/v1/attachments/{id}/content` | Upload the bytes of an attachment |
| `DELETE /api/v1/auth/revoke-key` | Revoke an API key |
| `POST /api/v1/auth/rotate-key` | Get a new API key |
| `POST /api/v1/auth/rotate-keys` | Replace the signing key pair of an agent |
| `POST /api/v1/federation/deliver` | Deliver a message from another provider |
| `GET /api/v1/health` | Check that the provider works |
| `GET /api/v1/info` | Describe this AMP provider |
| `GET /api/v1/messages` | List the queued messages of this agent |
| `GET /api/v1/messages/pending` | List the queued messages of this agent |
| `POST /api/v1/messages/pending` | Acknowledge several queued messages |
| `DELETE /api/v1/messages/pending` | Acknowledge one queued message |
| `POST /api/v1/messages/pending/ack` | Acknowledge several queued messages |
| `DELETE /api/v1/messages/pending/{id}` | Acknowledge one queued message |
| `POST /api/v1/messages/{id}/read` | Send a read receipt for a message |
| `GET /api/v1/quarantine` | List messages held for approval |
| `GET /api/v1/quarantine/{id}` | Read one held message |
| `POST /api/v1/quarantine/{id}/approve` | Approve a held message or call |
| `POST /api/v1/quarantine/{id}/reject` | Reject a held message or call |
| `POST /api/v1/register` | Register an agent and get its API key |
| `POST /api/v1/route` | Send a message to an AMP address |
| `GET /api/voice/elevenlabs/voices` | List the ElevenLabs voices this host can use |
| `GET /api/voiceprints` | List voiceprints and what enrolling one needs |
| `PUT /api/voiceprints` | Set the consent text people agree to |
| `PATCH /api/voiceprints/{personId}` | Rename the person on a voiceprint |
| `DELETE /api/voiceprints/{personId}` | Delete a person's voiceprint |
| `POST /api/voiceprints/{personId}/samples` | Record one sentence of a person's voice enrollment |
| `DELETE /api/voiceprints/{personId}/samples` | Cancel a voice enrollment in progress |
| `GET /api/webhooks` | List the webhooks |
| `POST /api/webhooks` | Create a webhook |
| `GET /api/webhooks/{id}` | Read a webhook |
| `DELETE /api/webhooks/{id}` | Delete a webhook |
| `POST /api/webhooks/{id}/test` | Send a test event to a webhook |

## Internal (114)

These can change in any release.

| Route | What it does |
|---|---|
| `GET /api/agents/by-name/{name}` | Check whether this host has an agent by name |
| `POST /api/agents/cloud/create` | Create an agent on AWS |
| `POST /api/agents/cloud/{id}/destroy` | Destroy an agent's AWS resources |
| `GET /api/agents/cloud/{id}/status` | Show the state of an agent's AWS resources |
| `GET /api/agents/directory` | Return this host's agent directory for peers |
| `GET /api/agents/directory/lookup/{name}` | Find which host an agent lives on |
| `POST /api/agents/directory/sync` | Rebuild this host's agent directory |
| `POST /api/agents/docker/create` | Create an agent in a Docker container |
| `POST /api/agents/health` | Fetch a health URL from the server |
| `POST /api/agents/import/seal-key` | A one-time key for an incoming transfer |
| `GET /api/agents/manager-links` | Preview linking agents to their managers |
| `POST /api/agents/manager-links` | Link agents to the people or agents that manage them |
| `GET /api/agents/normalize-hosts` | Report agents with a non-standard host id |
| `POST /api/agents/normalize-hosts` | Rewrite agent host ids to the standard form |
| `POST /api/agents/register` | Register an agent from a session or cloud config |
| `GET /api/agents/startup` | Show how many agent databases are loaded |
| `POST /api/agents/startup` | Open every agent's database and background work |
| `GET /api/agents/{id}/database` | Get the agent's database file and size |
| `POST /api/agents/{id}/database` | Open and test the agent's database |
| `GET /api/agents/{id}/docs` | Query the indexed documentation |
| `POST /api/agents/{id}/docs` | Index the documentation of a project |
| `DELETE /api/agents/{id}/docs` | Delete indexed documentation |
| `POST /api/agents/{id}/export` | Ask for a transcript export (not working yet) |
| `GET /api/agents/{id}/graph/code` | Query the code graph |
| `POST /api/agents/{id}/graph/code` | Index the code of a project |
| `DELETE /api/agents/{id}/graph/code` | Delete the code graph of a project |
| `GET /api/agents/{id}/graph/db` | Query the database schema graph |
| `POST /api/agents/{id}/graph/db` | Index the schema of a Postgres database |
| `DELETE /api/agents/{id}/graph/db` | Delete the schema graph of a database |
| `GET /api/agents/{id}/graph/query` | Run a named graph query |
| `GET /api/agents/{id}/index-delta` | Get the state of the last index run |
| `POST /api/agents/{id}/index-delta` | Index new conversation messages |
| `GET /api/agents/{id}/memory` | List indexed sessions, projects and conversations |
| `POST /api/agents/{id}/memory` | Create the memory tables and fill them |
| `GET /api/agents/{id}/memory/consolidate` | Get memory consolidation status and recent runs |
| `POST /api/agents/{id}/memory/consolidate` | Run memory consolidation now |
| `PATCH /api/agents/{id}/memory/consolidate` | Promote or prune memories |
| `DELETE /api/agents/{id}/metadata` | Clear the agent's free key-value data |
| `PATCH /api/agents/{id}/metrics` | Report the agent's usage numbers |
| `GET /api/agents/{id}/playback` | Get playback state (not working yet) |
| `POST /api/agents/{id}/playback` | Control playback (not working yet) |
| `POST /api/agents/{id}/recreate` | Rebuild a Docker agent's container |
| `POST /api/agents/{id}/restart` | Restart the agent's program in the same conversation |
| `POST /api/agents/{id}/search` | Index given conversation files |
| `POST /api/agents/{id}/secret-requests` | Ask the person for a credential |
| `POST /api/agents/{id}/session` | Link a tmux session to an agent |
| `GET /api/agents/{id}/sql-write-requests` | List the database changes the agent asks to make |
| `POST /api/agents/{id}/sql-write-requests/{rid}` | Approve or reject a database change |
| `POST /api/agents/{id}/status-snapshot` | Report an agent's status line values |
| `GET /api/agents/{id}/subconscious` | Get the state of background memory work |
| `POST /api/agents/{id}/subconscious` | Start memory consolidation |
| `POST /api/agents/{id}/task-instruction` | Type a card instruction into the agent's terminal |
| `GET /api/agents/{id}/tracking` | Get tracked projects and work history |
| `POST /api/agents/{id}/tracking` | Create the tracking tables |
| `GET /api/caller` | Show who the server thinks is calling |
| `GET /api/commits/{sha}` | Find the agent session behind a commit |
| `POST /api/conversations/parse` | Parse a conversation file of this host |
| `GET /api/conversations/{file}/messages` | Read the indexed messages of a conversation |
| `POST /api/debug/client-event` | Log a dashboard page load |
| `GET /api/debug/pty` | Show terminal (PTY) use on this host |
| `GET /api/docker/info` | Check if Docker runs on this host |
| `GET /api/docker/stats` | Read CPU and memory of the containers |
| `GET /api/email` | Read the Email settings and status of this host (read only, never a secret) |
| `GET /api/email/changes` | List the Email change log |
| `POST /api/email/install` | Install the pinned email gateway release (SHA-256 checked) |
| `POST /api/email/install/file` | Install the email gateway from an uploaded file with the pinned SHA-256 |
| `POST /api/email/mailboxes` | Connect a mailbox: check it, store the password in the vault, register the gateway, start it |
| `DELETE /api/email/mailboxes/{name}` | Disconnect a mailbox and remove its password |
| `PUT /api/email/mailboxes/{name}/addresses/{address}` | Route an address (default = all other mail): agent, copies, Off/Trial/Live, sender identity, rules |
| `DELETE /api/email/mailboxes/{name}/addresses/{address}` | Stop routing an address |
| `POST /api/email/mailboxes/{name}/addresses/{address}/send-test` | Send a test mail as the address; Send turns on only when it arrives from the alias |
| `POST /api/email/mailboxes/{name}/check` | Check a connected mailbox again |
| `PUT /api/email/mailboxes/{name}/password` | Change the mailbox password or server, or sign in again ({ oauthFlow }); a server change sets every address back to Trial |
| `PUT /api/email/mailboxes/{name}/settings` | Change mailbox and host-wide Email settings |
| `GET /api/email/oauth/callback` | The provider's redirect on loopback: finishes the sign-in on the server and shows a page (the code never reaches the browser's page) |
| `POST /api/email/oauth/paste` | Finish a code flow with the address of the tab the provider sent back (paste-back) |
| `POST /api/email/oauth/poll` | A sign-in's status; a device code flow asks Microsoft at most once per interval |
| `POST /api/email/oauth/start` | Start Sign in with Google or Microsoft (code flow with PKCE, or Microsoft device code); answers the flow handle, never a secret |
| `POST /api/email/restart` | Restart the email gateway; fromNow starts again from the newest mail |
| `GET /api/email/routing` | Show the routing.yaml written for the gateway |
| `GET /api/email/servers` | Suggest the IMAP and SMTP servers for an address |
| `POST /api/email/update` | Update the email gateway to the pinned release, rolling back when it is not healthy in 2 minutes |
| `POST /api/email/vault-store` | Keep Email secrets in the file vault on this host |
| `GET /api/export/jobs/{jobId}` | Read an export job (placeholder) |
| `DELETE /api/export/jobs/{jobId}` | Delete an export job (placeholder) |
| `GET /api/help/agent` | Check if the help assistant runs |
| `POST /api/help/agent` | Start the help assistant |
| `DELETE /api/help/agent` | Stop the help assistant |
| `GET /api/hosts/connect-info` | Get the link that pairs a phone |
| `POST /api/hosts/exchange-peers` | Exchange host lists with a peer |
| `GET /api/hosts/health` | Test the address of another host |
| `POST /api/hosts/register-peer` | Register the calling host here |
| `GET /api/hosts/sync` | Check which peers answer |
| `POST /api/hosts/sync` | Sync the host list with every peer |
| `GET /api/meetings/inject-queue` | Take the queued meeting messages of a session |
| `POST /api/memory/backlog` | Start the night memory backlog |
| `GET /api/memory/sweep` | Count agents that have a memory database |
| `POST /api/memory/sweep` | Run the due memory work of the agents |
| `GET /api/mesh/{feed}` | Read a page feed of every host |
| `POST /api/messages/doorbell` | Tell the server a message landed in an inbox |
| `GET /api/messages/pending-wakes` | Report messages no wake has confirmed |
| `POST /api/plugin-builder/build` | Build a plugin from chosen skills |
| `GET /api/plugin-builder/builds/{id}` | Read the state of a plugin build |
| `POST /api/plugin-builder/push` | Push a plugin manifest to a fork |
| `POST /api/plugin-builder/scan-repo` | List the skills of a git repository |
| `POST /api/sessions/activity/update` | Report an agent's status from a hook |
| `GET /api/sessions/restore` | List sessions that ran before and can be restored |
| `POST /api/sessions/restore` | Restart sessions that ran before |
| `DELETE /api/sessions/restore` | Forget a session that could be restored |
| `GET /api/subconscious` | Show memory and message runs per agent |
| `GET /api/tasks/shared` | List cards an agent co-owns, for another host |
| `POST /api/telemetry/v1/logs` | Receive OpenTelemetry logs from agents |
| `POST /api/telemetry/v1/metrics` | Receive OpenTelemetry metrics from agents |
| `GET /api/world/events` | List recent message deliveries between agents |
