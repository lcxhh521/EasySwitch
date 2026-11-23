# EasySwitch public contributor handoff

Start with the [README](README.md) for setup, usage, and compatibility information. The [public roadmap](BACKLOG.md) tracks work by stable ID; completed statuses are retained in the [archive](BACKLOG-DONE.md) and do not by themselves establish that a feature has been released.

## Working on the project

- Check [contributor guidance](AGENTS.md) before changing code. Keep native launch and existing configuration available unless a change explicitly covers them.
- Use [local test instructions](docs/testing.md). Automated tests use controlled fixtures; a local check is not a statement about an installed client or account.
- The CLI and gateway are exercised locally. Credentials, production settings, and any real client setup belong outside public files and test fixtures.
- For release tooling, see [the release guide](tools/release/README.md). A local development or test run does not publish a release.

## Code and documents

- `core/`: TypeScript application and tests.
- `web/`: browser-facing application.
- `bin/`: development and CLI entry points, including the public roadmap checker.
- `docs/`: public technical usage and verification notes.
