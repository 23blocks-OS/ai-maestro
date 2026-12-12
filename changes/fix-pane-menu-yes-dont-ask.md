### Fixed
- **"Yes, and don't ask again" is a yes on a question card read from the pane** — the parser called any option
  containing "don't" a refusal, so that option was greyed out and clicking it focused the chat box instead of
  answering. Only a label that starts with a refusal (No, Decline, Cancel, Don't) is a no now.
