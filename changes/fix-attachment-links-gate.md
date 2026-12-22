### Fixed

- Attachments work on a host that keeps AMP behind the access gate (`AIMAESTRO_ACCESS_TOKEN_AMP=require`): the gate accepts the signed link of an upload or a download, for that attachment only. The upload got `401` before. Such a host also needs `AIMAESTRO_PUBLIC_URL` when its agents reach it at another address than its own.
