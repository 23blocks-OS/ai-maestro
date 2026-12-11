### Fixed
- **The page no longer piles up requests while a host list fetch fails.** Each failed refresh of the hosts list started another retry chain and never ended the old one, so after N minutes down about 2N chains kept polling (444 requests in 10 minutes in the test). Now one retry chain runs at a time, with its back-off, and the 30-second refresh waits while a retry is pending.
