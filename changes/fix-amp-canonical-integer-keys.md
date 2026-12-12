### Fixed
- **Signed AMP messages with number-like payload keys verify everywhere** — the canonical payload JSON put
  integer-like keys (`"2"`, `"10"`) first in numeric order, because a plain JavaScript object always does, so
  hashes disagreed with the AMP spec, `jq -S`, Python and Crabmail (spec test vector hash-004). The JSON is now
  written by hand in spec order. Signing uses the new form only; verification also accepts the old order until
  2027-03-01, so hosts can upgrade one at a time.
