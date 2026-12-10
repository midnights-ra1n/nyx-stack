# Contributing

Thank you for helping. Bug reports, ideas and code are all welcome.

## Reporting

- **A bug or an idea:** open an [issue](https://github.com/midnights-ra1n/nyx-stack/issues/new/choose).
  For a bug, give the version, how Nyx is installed and the log lines. Remove addresses,
  tokens and names you would not publish.
- **A security problem:** never an issue. Use
  [private reporting](https://github.com/midnights-ra1n/nyx-stack/security/advisories/new).

## Changing the code

1. Branch from `dev`, and open the pull request against `dev`. `beta` and `stable` publish a
   release on each push.
2. [docs/development.md](docs/development.md) says how to build, run a simulated homelab and
   where things are.
3. Before a large change, open an issue to agree on it.

What a change must keep:

- **Light:** live data stays in memory. No write to disk for each report, no polling that
  nobody watches.
- **Private:** the browser talks to Nyx only. No CDN, font, script or telemetry from
  elsewhere, and nothing contacted that the user did not turn on.
- **Separate:** the monitor and the manager each work without the other.
- **Documented:** update the matching page of `docs/`, in English, in the same pull request.
  A new route goes in `docs/api.md`, then run `node dev/openapi.mjs`.
- **Translated:** a new text of the interface needs its French in `web/src/ui/fr.ts`. A test
  fails without it.
- **Tested:** logic that can go wrong comes with a small test. Run `make test`.

Add a line under *Unreleased*, at the top of [CHANGELOG.md](CHANGELOG.md) when users will notice.

Contributions are accepted under the project's licence, GPL-3.0 or later.
