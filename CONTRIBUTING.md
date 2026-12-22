# Contributing to Circe

Thanks for your interest. Circe is small and opinionated, and the fastest way
to land a change is to match the shape of what's already there.

## Ground rules

- Circe never reimplements what Hermes already does. If a change duplicates
  runtime install, provider auth, profile creation, or conversation plumbing,
  it belongs in Hermes, not here.
- Every user-facing decision (a fandom, a colour, a persona line) is written
  through the orchestrator, not hard-coded in the app.
- One tile per agent. The desktop is the UI; the app is the shell.

## Getting set up

Follow [Running from source](README.md#running-from-source) for platform and
Node.js requirements, locked dependency installation with `npm ci`, and starting
the development app. See [Development configuration](README.md#development-configuration)
for executable paths and isolated onboarding with a temporary Hermes home.

Circe launches Hermes at the platform default executable path or the absolute
path supplied in `CIRCE_HERMES_BIN`; having `hermes` on `PATH` alone is not enough.
Configure a model provider in the selected `HERMES_HOME` before onboarding, and
fully quit a running Circe instance before launching your development build.

## Before you open a PR

- `npm run typecheck`
- `npm test`
- `npm run lint` if the project has it wired up
- A short note in the PR about what a user would see change

## Release notes

Add a short entry to [CHANGELOG.md](CHANGELOG.md) under **Unreleased** for
user-visible changes. Describe the resulting behavior rather than the internal
implementation.

When publishing an installer, move the shipped entries into a dated version
section and use them in the GitHub release notes. Include supported platforms,
installation caveats, and relevant validation. Leave changes that did not ship
under **Unreleased**.

## Design docs

Larger changes get a spec in `docs/superpowers/specs/` and a plan in
`docs/superpowers/plans/`, dated. Read a couple of the existing ones before
writing a new one - the format is load-bearing.

## Reporting issues

Please include:

- Your OS + Hermes version (`hermes --version`)
- What you expected vs. what happened
- The relevant tile's SOUL.md and skill file if the bug is about persona/behaviour

## Code of conduct

Be kind, be direct, assume good faith. Harassment or bad-faith engagement gets
you removed without a second warning.
