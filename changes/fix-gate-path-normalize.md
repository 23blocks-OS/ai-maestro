### Security
- **Access token: no dot segments past the gate** — the F058 gate opened `/api/v1/*` and `/.well-known/*` by their raw
  prefix, so `/api/v1/../agents` or `/api/v1/%2e%2e/config` counted as open. Next.js and the headless router answered
  404 to these (checked live, both modes), so no closed route was reached, but the gate no longer relies on that: a path
  with a `.` or `..` segment, an encoded dot, slash or backslash, a backslash or a doubled slash is never open, and never
  takes an AMP key. Such a request now needs the token like any closed route.
