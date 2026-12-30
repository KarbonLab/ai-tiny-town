# AI Tiny Town

AI Tiny Town is an experimental, Tamagotchi-inspired village simulation. A small pixel-art town runs on its own: residents follow daily routines, walk between places, meet, and talk. Language models can suggest what they say. The simulation still decides what actually happens.

**v0.2.0 — Memories & Relationships** is an experimental prerelease from [KarbonLab](https://karbonlab.dev). It adds browser-local saves and lets residents build directed relationships and remember earlier replies. See [GitHub Releases](https://github.com/KarbonLab/ai-tiny-town/releases) for published versions.

Official website: [https://karbonlab.dev](https://karbonlab.dev)

## Quick Demo

1. Start Ollama, the decision server, and the game using the [start instructions](#start-and-stop).
2. Select **Ollama** as the conversation provider.
3. Select **Schedule**.
4. Run at **10x** until about **12:30** village time.
5. Return to **1x**.
6. Watch Oliver and Arthur meet at the **Inn**. Their scheduled lunch encounter usually falls around **12:44–13:00** village time. Travel and inference timing can affect what you see.

In **Manual** mode, send two residents to the same place. Pause and select a resident to edit their mood, intensity, and opinion in the inspector before they meet. **Rules** mode works without Ollama. Faster speeds can expire a model request and trigger a rules-based line.

### Resident schedules

These are planned time windows. Residents travel when each window opens.

| Resident | Work | Lunch at the Inn | Evening |
|---|---|---|---|
| Oliver, farmer | Farm 07:00–12:00 and 13:00–17:00 | 12:00–13:00 | Town square 17:00–20:00 |
| Clara, merchant | Market 09:00–13:00 and 14:00–18:00 | 13:00–14:00 | Fountain 18:00–21:00 |
| Arthur, blacksmith | Smithy 08:00–12:00 and 13:00–18:00 | 12:00–13:00 | Inn 18:00–21:00 |

## What the village does

The town is closer to watching a tiny autonomous household than to playing a conventional RPG. You can pause the clock, inspect a resident, send someone to a place, or leave the schedules running and watch the day unfold.

Currently implemented:

- A Tiled village map with terrain, buildings, props, and looping animations
- Three residents with names, occupations, homes, workplaces, and spawn points
- Deterministic daily schedules and automatic walking between locations
- Pathfinding, collision, and standing slots so residents can share a destination
- Encounters when residents stay near each other
- Short three-line conversations with speech bubbles, speaker animations, and a journal
- Occupational animations for Oliver at the farm, Arthur at the smithy, and Clara at the market
- Brief Happy and Angry expressions for all three residents
- Personality profiles used for dialogue wording
- Editable moods, intensity, and a short personal opinion
- Directed relationships that change through conversation, with read-only inspection
- Individual memories of spoken replies, with read-only inspection and Ollama recall
- A single browser-local village save slot with explicit Save, Load, and Delete Save controls
- An inspector, activity labels, map overlays, and clock controls
- Three conversation modes: **Rules**, **Simulated**, and **Ollama**

Oliver sows, Arthur hammers at a decorative anvil, and Clara offers goods. These animations illustrate existing scheduled activities. Farming, crafting, trading, and inventory mechanics are future work.

The current speaker animates while their line is visible. Talk and emotional clips cover down, left, and right. When facing up, the resident keeps their facing and uses idle when eligible for the unsupported pose. Positive Happy and Angry moods can trigger one gesture per continuous mood. Finishing a gesture leaves the mood in place.

Rules mode is the default and does not need a language model. The page polls `/api/health` to check decision protocol compatibility and Ollama availability. Simulated mode uses a fixed development line. Ollama mode asks a local decision server for each conversation line. If the model is late, missing, or returns invalid text, the simulation speaks a rules fallback and keeps going.

Not implemented, and not part of this preview:

- LLM movement or schedule decisions
- A backend simulation server or SQLite persistence

## Technology

| Component | Role |
|-----------|------|
| [Phaser](https://docs.phaser.io) 4.0.0 | Browser rendering and input |
| TypeScript 5.7 | Simulation, client, and decision server |
| Vite 6.4 | Development server and production build |
| Vitest | Automated tests |
| [Ollama](https://ollama.com) | Optional local LLM runtime |
| [Tiled](https://www.mapeditor.org/) | Map editing |

The project uses Phaser 4. Prefer the [Phaser 4 documentation](https://docs.phaser.io) over Phaser 3 examples.

## Requirements

- [Node.js](https://nodejs.org) 24 with npm. The launch scripts were checked with Node.js 24 on Windows.
- A current desktop browser.
- Optional, for Ollama conversations: [Ollama](https://ollama.com) and a machine that can run a small local model such as `qwen2.5:3b`.

Rules mode runs without Ollama.

Windows launch scripts are included. Manual `npm` commands are documented for Windows, macOS, and Linux. Only the Windows path was exercised for this preparation. macOS and Linux have not been tested here.

Contributor setup, checks, and pull request notes are in [`CONTRIBUTING.md`](CONTRIBUTING.md). Public changes are summarized in [`CHANGELOG.md`](CHANGELOG.md).

## Install from a fresh clone

```bash
git clone https://github.com/KarbonLab/ai-tiny-town.git
cd ai-tiny-town
npm ci
```

### Optional: install the Ollama model

Install Ollama from [https://ollama.com](https://ollama.com), start it, then:

```bash
ollama pull qwen2.5:3b
```

The decision server defaults to `qwen2.5:3b` on `http://127.0.0.1:11434`. Another model can be selected with `OLLAMA_MODEL`. Conversation lines are short, but a cold model can still miss the in-game deadline and fall back to rules text.

## Configuration

There are two configuration paths.

**Manual `npm run decisions`** reads process environment variables. It does not load `.env` or `ai-town.config.json`.

| Setting | Default | Purpose |
|---------|---------|---------|
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Ollama HTTP endpoint |
| `OLLAMA_MODEL` | `qwen2.5:3b` | Model name |

Copy values from [`.env.example`](.env.example) into the shell that starts the decision server.

**Windows launchers** read `ai-town.config.json` when that file exists. They then set `OLLAMA_BASE_URL` and `OLLAMA_MODEL` for the decision server they start. Shell variables are not required for the launchers.

```bash
copy ai-town.config.example.json ai-town.config.json
```

On macOS or Linux, use `cp` instead of `copy`. `ai-town.config.json` is ignored by Git.

[`ai-town.config.example.json`](ai-town.config.example.json) documents:

- Ollama endpoint and model
- Decision server port `8787`
- Optional SSH tunnel settings for a remote Ollama host. `sshTunnel.enabled` must be the JSON boolean `true` or `false`

This preview keeps the decision server on `127.0.0.1:8787`, because the development proxy is fixed to that port. Vite prefers `8080`. If that port is already taken, Vite may start on the next free port, and the launcher will look for the game on ports `8080` to `8090`.

### Local Ollama

The normal setup is Ollama on the same machine as the game. No SSH tunnel is required.

```text
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen2.5:3b
```

### Optional remote Ollama

If Ollama runs on another computer, keep that service on loopback and forward it. One common pattern is an SSH local forward:

```bash
ssh -N -L 127.0.0.1:11435:127.0.0.1:11434 USERNAME@HOST
```

Then point the decision server at the local tunnel port:

```text
OLLAMA_BASE_URL=http://127.0.0.1:11435
```

On Windows, the public launcher can open that tunnel if `ai-town.config.json` sets `sshTunnel.enabled` to the JSON boolean `true` and provides `sshUser` and `sshHost`. If a launcher-owned tunnel is already running, a later start reuses it only when the SSH user, host, port, and local and remote forward ports still match. The launcher uses existing SSH keys and will not prompt for a password. Do not put a password or private key in the config file.

If Ollama is already reachable from this machine without a tunnel, set `ollamaBaseUrl` or `OLLAMA_BASE_URL` to that address, for example `http://OLLAMA_HOST:11434`. Keep Ollama off the public internet.

## Start and stop

### Windows launchers

From the repository root:

| Launcher | What it does |
|----------|----------------|
| `start-ai-town.bat` | Checks local Ollama and the configured model, warms the model, starts the decision server and Vite if needed, and opens the game. Starts an SSH tunnel only when the local config enables one. |
| `start-rules-only.bat` | Starts Vite and opens the game. Ollama is not required. |
| `ai-town-status.bat` | Shows Ollama, the model, the decision server, Vite, and the optional tunnel. |
| `stop-ai-town.bat` | Stops only the processes the public launchers started. It does not stop Ollama or unrelated Node or SSH processes. If a recorded process cannot be verified, shutdown is reported as incomplete and that record is kept. |

The first full start needs `npm ci` to have been run already.

The full launcher checks for decision protocol v2 before reusing a running
server. After upgrading, restart an older decision server from the updated checkout.
If the public launcher owns it, use **stop-ai-town.bat** and then
**start-ai-town.bat**. If you started the decision server manually,
stop that server in its terminal and rerun `npm run decisions`.
The Rules-only launcher can still start the game without the bridge.

### Manual start on Windows, macOS, or Linux

Rules mode:

```bash
npm ci
npm run dev
```

Open the URL printed by Vite, usually `http://localhost:8080`.

Ollama mode, in two terminals:

```bash
npm run decisions
```

```bash
npm run dev
```

On Windows PowerShell, set a non-default endpoint before `npm run decisions` if needed:

```powershell
$env:OLLAMA_BASE_URL = "http://127.0.0.1:11434"
$env:OLLAMA_MODEL = "qwen2.5:3b"
npm run decisions
```

On macOS or Linux:

```bash
export OLLAMA_BASE_URL=http://127.0.0.1:11434
export OLLAMA_MODEL=qwen2.5:3b
npm run decisions
```

Stop the decision server and Vite with Ctrl+C in those terminals. If a Windows launcher started them, use `stop-ai-town.bat`.

The production build is a static site:

```bash
npm run build
```

`dist/` can be served as static files. Rules mode still works. Ollama mode needs the development proxy, so a plain static host cannot reach the decision server.

## Controls

### Clock

| Action | Button | Key |
|--------|--------|-----|
| Play / pause | `Pause` / `Play` | `Space` |
| Advance one tick while paused | `Step` | `N` |
| Speed 1x / 2x / 5x / 10x | `1x` â€¦ `10x` | `1` â€“ `4` |
| Reset to Day 1, 08:00:00 | `Reset` | `R` |

At 1x the world advances 10 ticks per real second. Each tick is 15 simulated seconds, so one real second is 2 minutes 30 seconds of village time. A full day takes 9 minutes 36 seconds. At 10x a day takes 57.6 seconds.

### Save and load

The toolbar holds one browser-local village save. **Save** captures the current tick and authoritative village state while the game is running or paused. Confirm before replacing an existing save. The slot shows its saved day, time, tick, and local save timestamp.

**Load** asks before replacing the current village. The restored village opens paused at the saved tick. Use **Step** to advance one tick or **Play** to resume. **Delete Save** removes the saved checkpoint after confirmation and leaves the live village in place.

**Reset** starts a new run and keeps the saved checkpoint. A page refresh also starts the regular initial village and displays any existing save for explicit loading.

The slot uses IndexedDB and belongs to the current browser profile and origin, including the scheme, host, and port. Clearing site data removes it. Browser storage permissions and quota can prevent saving. If another tab changes the slot, review the updated save before retrying an overwrite or deletion. Loading requires a supported checkpoint version and a compatible village configuration. Exportable save files and cloud sync are outside this preview.

Checkpoint schema v3 saves memories, their speech provenance, and any recall
already captured for a pending reply. Compatible v1 and v2 saves start with
empty memories. V1 also starts with neutral relationships, while v2 preserves
its scores. Loading preserves the original slot. Confirm the upgrade on the
next Save to store the current format.

### Map and inspection

| Action | Button | Key |
|--------|--------|-----|
| Pan | | Arrow keys or `W` `A` `S` `D`, or middle-mouse drag |
| Zoom 1Ã— / 2Ã— / 3Ã— / 4Ã— | | Mouse wheel |
| Reset camera | `Reset cam` | `Home` |
| Fit the whole map | `Fit map` | `F` |
| Tile grid, collision, markers, path | `Grid`, `Collision`, `Markers`, `Path` | `G`, `H`, `M`, `P` |
| Demonstration routes | `Demo` | |
| Daily schedules | `Schedule` | |
| Activity labels | `Activities` | |

Click a resident to inspect them. The inspector can send that resident to a destination. To edit mood, intensity, or opinion, pause the village and use **Apply** to commit the change. An amber Apply button and **Unapplied changes** indicate that the editor still holds a draft. Save captures the applied values. The journal shows who spoke to whom, the reply source, and the recorded tone when available. A separate relationship entry shows the direction, old and new scores, and the signed change. For example, when Arthur replies to Oliver, a score change is listed from Oliver toward Arthur.

#### Relationships

The read-only **Relationships** section shows how the selected resident feels
toward each other resident. Each direction has its own score. Scores start
at 0 and range from -10 to +10. Bands are **Wary** (-10 to -3), **Neutral**
(-2 to +2), and **Warm** (+3 to +10).

When a reply is spoken, a friendly reply adds one point to the listener's
score toward the speaker, a neutral reply leaves it alone, and an unpleasant
reply subtracts one point. Rules replies are friendly. Timeout and rejected
model responses use a neutral fallback. Greetings leave scores alone.
Ollama can suggest a tone label for its reply. The label can misread the
words even when it passes validation. Save and Load preserve the scores,
and Reset starts them at 0.

#### Memories

The read-only **Memories** section shows the selected resident's three most
recent live memories. Each row displays the counterpart and what they said,
the in-game age since the first hearing, the latest hearing for reinforced
memories, and the recorded reply tone and source. A quote records an experience
of hearing someone speak. Claims in the quote are unverified.

The listener keeps eligible committed Rules and model replies. Greetings,
fallback replies, and unspoken drafts are excluded. The simulation keeps at
most 24 memories per resident and four per counterpart. Initial importance is
2 for Rules and 4 for model replies. It decays by one point per elapsed in-game
day since the latest hearing. An exact repeat of live memory text, tone, and
source from the same counterpart reinforces that record up to 5. Expired
memories are hidden. The weakest eligible record is discarded when a limit
would be exceeded.

Decision protocol v2 gives an Ollama reply up to three relevant memories of
the current counterpart. The game selects and freezes them when the reply
request opens, alongside the current transcript. This uses the existing
per-turn inference call. Recall has no direct relationship or emotional
effect. Reply deadlines are unchanged. See the [architecture guide](docs/html/index.html#individual-memories).

Map editing is described in [`docs/TILED.md`](docs/TILED.md). After changing `maps/village.tmx`, export with `npm run map:export`. That command needs Tiled installed.

## Known limitations

- Ollama can misclassify tone or misattribute a speaker. Semantic recall remains experimental. Remembered dialogue records what was heard, and its claims remain unverified.
- Combined request fields can exceed the 8,192-byte transport limit even when each field is valid.
- The memory store was tested with 100 synthetic residents. Full-village performance at that size remains unmeasured.
- The game runs locally. A hosted playable web release remains deferred.

## Checks

```bash
npm run validate:repository
npm run typecheck
npm test
```

`npm run validate:repository` checks tracked files, and untracked files that
Git would not ignore, for private planning documents, local configuration,
credential-like content, unauthorized artwork, and artwork hash mismatches.
To inspect the proposed staged commit instead of the working tree:

```bash
npm run validate:repository:staged
```

An optional local pre-commit hook can run that staged check:

```bash
npm run hooks:install
```

The installer does not replace an existing unrelated hook and does not change
global Git configuration. Pushing remains a separate explicit step.

Tests run in Node.js and do not need Phaser, a browser, or Ollama. The launcher
regression test uses Windows PowerShell and is skipped on non-Windows runners. See
[`CONTRIBUTING.md`](CONTRIBUTING.md) for the full contributor check list.

## Troubleshooting

### Decision server status

- **Ollama ready** means the server reports the expected decision protocol and Ollama is reachable.
- **Ollama unavailable** means the protocol matches but Ollama is unreachable.
- **Decision server outdated — restart required.** means the protocol is missing or different. Restart the decision server from the current checkout after updating code that changes the contracts.
- **Decision server unreachable** means the health request failed. Check that the server is running and that the development proxy can reach it.
- **Decision server health invalid** means the bridge returned a malformed health payload.

The game keeps simulating and uses its existing deterministic fallback while
Ollama requests are blocked. The next successful health poll restores Ollama
requests automatically once the server and model are available.

**The page opens, but nobody uses a model.**
Rules mode is the default. Click **Ollama** after the decision server is running.

**Ollama is down or unreachable.**
Start Ollama and confirm `http://127.0.0.1:11434/api/version` answers. Then start `npm run decisions`. The village continues with fallback lines if a request fails.

**The model is missing.**
Run `ollama pull qwen2.5:3b`, or set `OLLAMA_MODEL` to a model you already have.

**The first conversation uses fallback lines.**
A cold model can take longer than the greeting deadline. Wait for warmup, stay at 1x, and try the next meeting.

**Port 8080 or 8787 is already in use.**
Stop the leftover AI Tiny Town process, or the other program using that port. The Windows stop script only ends processes it started.

**`npm run decisions` fails on an older Node.js.**
The decision server uses Node's TypeScript stripping. Use Node.js 24.

**The map looks empty or the scene shows a map error.**
Confirm `public/assets/maps/village.json` exists. If you edited the `.tmx` file, run `npm run map:export`.

## Known limitations

- Experimental preview. Expect rough edges.
- Three residents, one village, and one save slot per browser profile and origin.
- Walking sprites can pass through each other.
- Moods do not change on their own.
- Conversation text is capped at 60 characters.
- Live model conversations are reliable mainly at 1x.
- A production static build cannot call the decision server.
- Valid Ollama output can still misread tone, repeat an old quote, or invent continuity. Correct memory delivery does not establish reliable recall.
- Combined request fields can meet their individual limits and exceed the 8,192-byte request cap. This can also happen with protocol v1.
- Follow-up action planning and belief extraction are outside this preview.
- The memory store was tested with 100 synthetic residents. Full simulation performance at that size remains unqualified.

## Planned experiments

The current development build includes browser-local persistence,
relationships, and individual memories. Later directions include:
- Needs, motivations, and autonomous decisions
- Village economy and player influence
- More activity animations and furniture interactions, including eating and sleeping
- Recorded decisions and deterministic replay

A public playable web prototype is deferred.

See [`docs/ROADMAP.md`](docs/ROADMAP.md) for the public roadmap and
[`CHANGELOG.md`](CHANGELOG.md) for published changes.

Open the [architecture guide](docs/html/index.html) locally in a browser. After editing the Markdown, run `npm run docs:build` to refresh the linked HTML pages. The build uses the public document allowlist in `scripts/build-docs.mjs`.

## Project layout

| Path | Purpose |
|------|---------|
| `src/game/` | Phaser client |
| `src/simulation/` | Authoritative village rules |
| `src/agent/` | Conversation providers and orchestration |
| `server/` | Local decision server |
| `maps/` | Tiled project and village map |
| `public/` | Static assets and exported map |
| `docs/` | Project documentation |
| `docs/html/index.html` | Standalone architecture and developer guide |
| `CONTRIBUTING.md` | Contributor setup, checks, and pull requests |
| `CHANGELOG.md` | Public release notes |

## Asset credits

**Art by TheTogi.** The village map and resident idle and walk strips use
Starter Village 2.0.1. The resident talk, work, and expression strips and the smithy anvil use TheTogi’s
Starter Village 4.1 update at the native 16 px scale. TheTogi granted AI Tiny Town permission to include
the artwork files used by the project.
The artwork is not covered by the project's MIT license. Do not redistribute
it as a separate asset pack or use it for AI training.
[Original asset page](https://thetogi.itch.io/starter-village-top-down-rpg-pack)
· [Public permission thread](https://thetogi.itch.io/starter-village-top-down-rpg-pack#comments)
· [Artwork notice](public/ARTWORK-NOTICE.txt)

## License

Original AI Tiny Town software and documentation are licensed under the
[MIT License](LICENSE). Copyright (c) 2026 Guillaume Letaeron (KarbonLab).
See the [third-party notices](docs/ASSETS.md) for the original artwork terms
and the Phaser template and runtime licenses.
