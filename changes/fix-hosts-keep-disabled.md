### Fixed
- Hosts: adding, changing or deleting a host no longer erases disabled hosts from `hosts.json`. The write started from the list of enabled hosts only, so a disabled host (such as one kept offline on purpose) vanished at the next change.
