# EasySwitch contributor guide

## Working safely

- Keep changes narrowly scoped and preserve existing user-facing behavior and native launch options.
- Do not write real credentials, personal data, private links, conversation excerpts, or internal engineering decisions into this public repository. Never read or modify a user's installed clients, keychains, or live accounts for a routine code change.
- Use synthetic fixtures and loopback endpoints for automated tests. Do not run real providers or use personal subscriptions as test dependencies.
- Do not bypass origin, loopback, secret-storage, authentication, or release checks. Publishing changes, installing software, modifying a user's machine, and issuing releases are separate from local development and testing.

## Public roadmap

- Record only public functional summaries in [BACKLOG.md](BACKLOG.md). Keep existing item IDs and statuses; never reuse an archived ID.
- Closed items should retain only verification details safe to publish. Move completed summaries with `npm run backlog -- --archive` to [BACKLOG-DONE.md](BACKLOG-DONE.md).
- Do not include transcripts, internal engineering decisions, private URLs, account details, or private testing records in either file.

## Development checks

Use [README.md](README.md) and [the testing guide](docs/testing.md) to pick the appropriate locally runnable checks. For a typical change:

```sh
npm run typecheck
npm run test:local
npm run backlog -- --check
git diff --check
```

Report controlled local verification separately from any native or live-client steps that were not run. See [HANDOVER.md](HANDOVER.md) for the public project entry points.
