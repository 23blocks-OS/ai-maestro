### Security
- **A canvas page opened by its raw address runs sandboxed** (B052) — in its own tab, the page's script ran with the dashboard's rights and could call every API. Both servers now send it with a sandbox policy. The Canvas tab also accepts clicks only from the page it shows, not from any other window.
