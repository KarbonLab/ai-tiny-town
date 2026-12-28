# Contributing

Thank you for looking at AI Tiny Town. This is an experimental preview, not a
production game engine.

## Development environment

- Node.js 24 with npm
- A current desktop browser
- Optional: [Ollama](https://ollama.com) and a small local model such as
  `qwen2.5:3b`

```bash
git clone https://github.com/KarbonLab/ai-tiny-town.git
cd ai-tiny-town
npm ci
```

Rules mode runs without Ollama. Setup and launch details are in the
[README](README.md).

## Checks

```bash
npm run validate:repository
npm run typecheck
npm test
npm run build
npm run docs:build
```

To inspect the proposed staged commit:

```bash
npm run validate:repository:staged
```

Optional local pre-commit hook:

```bash
npm run hooks:install
```

The installer does not replace an existing unrelated hook and does not change
global Git configuration.

## Simulation principles

The simulation is authoritative and deterministic. Gameplay rules should not
depend on wall-clock time, unseeded randomness, or browser APIs. Tests should
be able to advance the village without waiting in real time.

## Language models

A language model is a suggestion layer. The simulation validates replies and
decides what actually happens. Invalid, late, or missing model output must
fall back to rules behaviour. Do not put credentials, private keys, or local
machine configuration in source, tests, or documentation.

## Public documentation

Public documentation is for users and contributors. After editing Markdown
that belongs to the HTML guide, run `npm run docs:build` and include the
generated pages. Keep internal planning notes, audits, and private
infrastructure details out of this repository.

## Artwork

**Art by TheTogi.** Village artwork is not covered by the project's MIT
license. Use only the approved files listed in
[`docs/approved-artwork.json`](docs/approved-artwork.json). Do not add unused
pack files, redistribute the artwork as a separate asset pack, or use it for
AI training. See [`docs/ASSETS.md`](docs/ASSETS.md).

## Issues and pull requests

Report bugs and suggestions on the
[GitHub issue tracker](https://github.com/KarbonLab/ai-tiny-town/issues).

For a pull request:

1. Keep the change focused.
2. Run the checks above.
3. Describe what changed and how it was tested.
4. Do not include local configuration, credentials, or unapproved artwork.
