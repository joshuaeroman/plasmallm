# Contributing to PlasmaLLM

Thanks for your interest in contributing to PlasmaLLM! This document covers guidelines for submitting changes, including adding new provider presets.

## Getting Started

1. Fork the repository and clone your fork
2. Install for widget development: `make install-dev`
3. Restart Plasma to load changes: `plasmashell --replace &`
4. View widget logs: `journalctl --user -u plasma-plasmashell --follow`

Alternatively, run the standalone window without restarting Plasma (requires your distro's PySide6 package and KDE Plasma 6 libraries):

```bash
make run-standalone
```

QML is interpreted at runtime (there is no compile step for dev mode), and the repository includes a Node.js unit test suite for adapter, profile, attribution, and config checks:

```bash
make test
```

> **Note:** Run `make remove` before switching back to a release version from [GitHub](https://github.com/joshuaeroman/plasmallm/releases) or the [KDE Store](https://store.kde.org/p/2348409/) to remove the development symlink.

## Adding a Provider Preset

Most provider contributions only need a single line. Add optional capabilities only when the provider officially documents and supports them.

### 1. Standard OpenAI-compatible provider (most PRs)

Add an entry to `presets` in `package/contents/ui/adapters/openai.js`:

```js
    { name: "Example AI",                    url: "https://api.example.com/v1" },
```

- **Base URL**: Use the base path that `/chat/completions`, `/responses`, and `/models` append to (typically `https://api.<provider>/v1`, with no trailing slash). `GET <url>/models` should return the OpenAI list shape (`{ "data": [{ "id": "..." }] }`).
- **Placement**: Add cloud providers under `// Cloud — Chat Completions only`, local servers under `// Local / self-hosted`, and regional providers under the corresponding section (for example `// Russian providers` with a `(RU)` suffix).
- **`usesResponsesAPI: true`**: Only set this flag when the provider fully supports `POST /v1/responses` across its models and requires it to surface reasoning (such as OpenAI, Poe, OpenRouter, or Azure). Leave it unset for gateways where `/v1/chat/completions` is the primary or broadest endpoint — users can still toggle **Use Responses API** per profile in Settings.

If the provider is a standard OpenAI-compatible chat endpoint with no special headers or secondary APIs, no other files need to be changed.

### 2. Optional capabilities

Only wire the items below if the provider's official documentation confirms support:

- **Anthropic-compatible Messages API (`POST /v1/messages`)**:
  - Add a preset to `presets` in `package/contents/ui/adapters/anthropic.js`. Use the gateway root URL (for example `https://api.example.com`); if the provider's base URL already ends in `/v1`, the adapter avoids doubling `/v1`.
  - `anthropic.js` sends `x-api-key` and `anthropic-version: 2023-06-01` by default. Only send `Authorization: Bearer` as well if the provider requires Bearer auth on Anthropic routes (see Command Code in `anthropic.js`).
  - Add tests in `tests/anthropic_adapter.mjs`.

- **App attribution headers** (`HTTP-Referer`, `X-Title`, or a provider-specific integration header):
  - Only add attribution if the provider officially documents content-free app identification headers.
  - Register an entry in `ATTRIBUTION_PROVIDERS` in `package/contents/ui/utils.js`. Match the exact API host via `ctx.host` (avoid bare substring checks; reject bare/unrelated subdomains and trailing domains). Send only app identity (`APP_ATTRIBUTION_URL`, `APP_ATTRIBUTION_TITLE`, or `APP_ATTRIBUTION_SLUG`), never message content. `attributionHeadersFor()` / `applyAppAttribution()` enforce strict `opts.attribution === true` opt-in gating automatically.
  - Add host-boundary tests and update the provider count in `tests/utils.mjs`, and add the provider to `PROVIDER_CASES` (plus any non-OpenAI transports) in `tests/app_attribution.mjs`.

- **Session-affinity headers** (prompt-cache routing or required per-conversation IDs):
  - Add host/provider matching helpers in `package/contents/ui/utils.js`.
  - Wire `opts.sessionId` in `setHeaders()` of the applicable adapters (`package/contents/ui/adapters/openai_chat.js`, `openai_responses.js`, and/or `anthropic.js`).
  - Add tests in `tests/utils.mjs` and the corresponding `tests/*_adapter.mjs` files.

- **Decisions API** (TypeSafe System One `questions` / `answers` contract):
  - Add a preset, model listing (for example `?output_modalities=decisions`), and fallback model ID in `package/contents/ui/adapters/decisions.js`.
  - Add URL resolution (`decisionsUrl`) and backend detection (`backendFor`) in `package/contents/ui/commandValidator.js`.
  - Add tests in `tests/decisions_adapter.mjs` and `tests/command_validation.mjs`.

- **Speech-to-Text (STT) and Text-to-Speech (TTS)**:
  - Only add presets to `providerPresets()` in `package/contents/ui/stt.js` or `package/contents/ui/tts.js` if the provider actually serves OpenAI-compatible `/audio/transcriptions` or `/audio/speech` endpoints. Many chat gateways return 404 on audio routes — do not add them speculatively.

- **Non-standard wire protocol**:
  - If the provider does not speak OpenAI-compatible or Anthropic-compatible wire formats, open an issue first to discuss adding a new adapter under `package/contents/ui/adapters/` (registered in `adapters/index.js` and `api.js`).

### 3. Testing a provider without setting up PlasmaLLM

You do not need KDE Plasma, Qt, or a full widget install to test a provider preset. `scripts/test-provider.mjs` loads PlasmaLLM's real adapter modules in Node.js (v18+) and runs `fetchModels` plus a live streaming request (or Decisions evaluation) directly against the provider:

```bash
# List all registered presets across every adapter
node scripts/test-provider.mjs --list

# Dry-run: inspect resolved URLs and headers without sending network traffic (no API key needed)
node scripts/test-provider.mjs --provider "OpenRouter" --dry-run

# Live smoke test using OpenRouter as an example (reads key from OPENROUTER_API_KEY)
export OPENROUTER_API_KEY="<your-key>"
node scripts/test-provider.mjs \
  --provider "OpenRouter" \
  --api-key-env OPENROUTER_API_KEY \
  --model openai/gpt-4o-mini \
  --show-headers
```

Example output (API keys are automatically redacted in `--show-headers` output so it is safe to paste into a PR):

```text
Provider:    OpenRouter
Adapter:     openai (responses)
Endpoint:    https://openrouter.ai/api/v1
Attribution: on

[request] GET https://openrouter.ai/api/v1/models
  Content-Type: application/json
  Authorization: Bearer <redacted>
  x-session-id: <uuid>
  HTTP-Referer: https://github.com/joshuaeroman/plasmallm
  X-OpenRouter-Title: PlasmaLLM
[PASS] fetchModels (312 ms): 300+ model(s)
  models: ...

Model:       openai/gpt-4o-mini
[request] POST https://openrouter.ai/api/v1/responses
  Content-Type: application/json
  Authorization: Bearer <redacted>
  x-session-id: <uuid>
  HTTP-Referer: https://github.com/joshuaeroman/plasmallm
  X-OpenRouter-Title: PlasmaLLM
[PASS] sendStreaming (first chunk 420 ms, total 615 ms, 2 text chunk(s))
  response: OK
```

Useful flags for optional capabilities (see `node scripts/test-provider.mjs --help` for the full list):

- `--adapter anthropic` / `--adapter decisions` — test non-OpenAI presets on the same provider
- `--chat` / `--responses` — force `/v1/chat/completions` or `/v1/responses` on the OpenAI-compatible adapter
- `--thinking low|medium|high` — verify reasoning output (`reasoning_content`, Responses reasoning summaries, or Anthropic thinking blocks)
- `--tool-test` — advertise a dummy `plm_echo` tool and verify streamed tool-call parsing
- `--no-attribution` — verify opt-out removes attribution headers

### 4. Provider PR checklist

- **Required for affiliated / vendor PRs:** If you are directly affiliated with the provider being added (founder, employee, contractor, maintainer, or submitting on the provider's behalf), you **must** include proof in your PR description that `scripts/test-provider.mjs` succeeded against your live API — paste the command (with `--show-headers`) and passing output showing both `fetchModels` and `sendStreaming` (or `sendDecisionChat` for Decisions presets). If your PR adds presets across multiple adapters (for example OpenAI + Anthropic), include passing output for each. PRs from affiliated contributors without live test output will not be merged.
- Link the provider's official API documentation in the PR description (base URL, authentication, and any optional headers or endpoints).
- Run `make test` and confirm all unit tests pass.
- Do not modify files under `package/contents/locale/`.
- Community contributors without an API key should still run `make test` and `node scripts/test-provider.mjs --provider "<Name>" --dry-run` (or verify manually in Plasma / standalone mode).

## Submitting Changes

- Create a feature branch from `master` (`feat/<description>`, `feature/<description>`, or `fix/<description>`)
- Keep commits focused — one logical change per PR
- Include SPDX headers on new files:
  - `SPDX-FileCopyrightText: 2026 <Your Name>`
  - `SPDX-License-Identifier: GPL-2.0-or-later`
- Run `make test` and add unit tests for new logic (if you add a new `tests/*.mjs` file, add it to the `test:` target in `Makefile`)
- Verify UI changes by testing in Plasma (`make install-dev`) or standalone mode (`make run-standalone`)

## Code Style

- **QML & QML JS (`package/contents/ui/`)**: Use `var` for variable declarations and the `function` keyword (not arrow functions) for QML JS compatibility
- **Tests (`tests/*.mjs`)**: Standard Node.js ES modules using Node built-ins only (no external npm dependencies)
- Use theme colors from `Kirigami.Theme`, not hardcoded values
- Import order in QML: Qt, KDE Plasma, P5Support, Kirigami, local JS
- Avoid external dependencies

## Translations

Do not modify or commit files under `package/contents/locale/` (`.pot`, `.po`, `.mo`) in regular code PRs, even when adding or editing user-facing `i18n()` strings. The maintainer refreshes translation catalogs at release time together with the version bump.

If you run `make package`, `make translations`, or `make check-translations` locally, they regenerate catalogs as a side effect — use `make package-no-i18n` / `make standalone-no-i18n` for local builds, or revert catalog changes with `git checkout -- package/contents/locale`.

Dedicated translation PRs — especially native speaker corrections to existing strings — are welcome along with an explanation of why the translation is more accurate.

## Release Process

1. **Contribute without localizations**: Regular feature and fix PRs leave `package/contents/locale/` untouched. Dedicated translation PRs (especially corrections from native speakers) are accepted separately.
2. **Prepare the release PR (maintainer)**: Run `make translations`, fill in any missing strings across the `.po` files (so `make check-translations` passes with 0 untranslated and 0 fuzzy strings), compile `.mo` files, and bump `"Version"` in `package/metadata.json` in the same PR.
3. **CI checks on the release PR**: `.github/workflows/release.yml` detects the `"Version"` change in `package/metadata.json` and runs `make test` and `make check-translations`.
4. **Merge to `master`**: When the version bump lands on `master`, the same workflow re-runs checks, builds the `.plasmoid`, standalone tarball, and Flatpak bundle, and creates a **draft GitHub Release** tagged with the new version (carrying all three artifacts and auto-generated notes). Nothing is triggered by pushing a git tag manually.
5. **Create the tag & publish the release**: Create and push the version tag pointing to the merged commit on `master` (e.g., `git tag <version> && git push origin <version>`), then review the draft release notes and assets on GitHub and publish the draft release.

## Reporting Issues

Open an issue on GitHub with steps to reproduce. Include whether you are using the Plasma widget, standalone app, or Flatpak, along with your Plasma version, distribution, and any relevant log output (`journalctl --user -u plasma-plasmashell --follow` for the widget, or terminal output for the standalone app).
