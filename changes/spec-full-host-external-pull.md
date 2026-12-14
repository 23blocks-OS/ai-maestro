### Added
- **Spec: the host pulls outside AMP mail for its agents** — a proposal, nothing built yet: the host pulls each agent's external provider registrations every minute, after a wake and when a gateway asks, and delivers the mail through the same checks and notifications as federated mail (F169, `docs/design/full-host-external-pull.md`).
