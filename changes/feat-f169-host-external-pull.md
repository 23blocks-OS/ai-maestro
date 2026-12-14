### Added
- **Mail from outside providers arrives on its own** — the host now pulls each agent's external AMP registrations
  (for example a provider.example address) every minute and right after a wake, and delivers the mail through the
  same checks and notifications as any other message. Duplicates and lost messages are guarded against when the
  agent also runs amp-fetch. Per-agent switch in the profile; host switch AIM_EXTERNAL_PULL. (F169)
