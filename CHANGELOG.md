# Changelog

All notable public changes to AI Tiny Town are recorded here.

## v0.2.0 — Memories & Relationships (prerelease)

- Residents retain attributed quotes from eligible Rules and model replies they
  heard. The read-only Memories inspector shows up to three recent live entries
  with in-game age, source and recorded tone. Exact repeats reinforce a record
  and importance decays in simulation time. Storage is capped at 24 records per
  resident and four per counterpart. Greetings and fallback replies are
  excluded.
- Decision protocol v2 carries up to three frozen counterpart memories in an
  existing Ollama reply request. Greetings, inference call counts, and reply
  deadlines stay the same. Restart an older decision server after updating.
- The browser and Windows launcher now check the decision protocol version.
  The HUD distinguishes an outdated server from an unreachable server or
  Ollama outage. Incompatible requests use the existing fallback until a
  compatible bridge with reachable Ollama is available. Health polling then
  restores Ollama requests automatically.

- Added directed relationships and a read-only section in the resident
  inspector with signed scores and Wary, Neutral, or Warm bands.
- Spoken replies can change how the listener feels toward the speaker.
  Rules replies are friendly and deadline fallbacks are neutral. Model
  replies include a validated tone label alongside the text.
- Checkpoint schema v3 preserves individual memory records, pending recall,
  relationship scores and accepted reply tones. Compatible v1 and v2 saves
  start with empty memories. V1 also starts with neutral relationships. The
  original slot is kept until Save successfully writes the upgraded format
  after explicit confirmation.
- The journal shows committed reply sources and recorded tones. Relationship
  entries show the listener-to-speaker direction, scores, and signed change.

- Added one browser-local village save slot with explicit Save, Load, and
  Delete Save controls. The slot displays its saved tick, in-game time, and
  local timestamp. Revisions detect changes from another tab.
- Load restores the saved village paused. Step or Play releases the restored
  inference host. Reset keeps the saved checkpoint, and refresh shows the
  saved slot while starting the initial village.
- The emotional inspector marks unapplied changes and highlights Apply.
  Save captures the resident's applied emotional state.

Ollama tone and speaker attribution can be imperfect, and semantic recall is
experimental. Claims in remembered dialogue are unverified. Combined field-valid
requests can exceed the existing 8,192-byte transport limit. The bounded memory
store was tested with 100 synthetic residents. Full-village performance at that
size remains unmeasured.

## v0.1.1 — Bringing the Village to Life (prerelease)

- The current speaker animates during visible lines in Rules, Simulated, and
  Ollama conversations, with idle fallback for up-facing speakers.
- Oliver sows at the farm, Arthur hammers at a decorative anvil at the smithy,
  and Clara offers goods at the market. These animations illustrate existing
  scheduled activities.
- Happy and Angry can each play a brief gesture when the mood is active.
  Movement, visible speech, and work take priority. Gesture completion leaves the
  mood intact.
- Added an animation catalog with per-clip frame sizes, frame rates, origins,
  and directions. Resident movement, selection footprints, and schedules
  retain their existing behavior.
- Added selected native 16 px Starter Village 4.1 artwork by TheTogi. The
  artwork retains its separate licenses and attribution.


- Added repository publication safeguards: ignore rules, an approved artwork
  manifest, repository validation, an optional pre-commit hook, and GitHub CI.
- Updated the public roadmap and added contribution and changelog documents.

Harvesting, solid workstation collision, and economic gameplay remain deferred.
Persistence, relationships, and individual memories remain planned.

## v0.1.0 Experimental Preview

First public experimental release.

Included:

- A Tiled village with terrain, buildings, props, and looping animations
- Three residents with daily schedules, pathfinding, and encounters
- Deterministic simulation clock and village rules
- Short conversations with speech bubbles and a journal
- Personality profiles and editable moods, intensity, and opinions
- Rules, Simulated, and optional local Ollama conversation modes
- Inspector, activity labels, map overlays, and clock controls

Not included: saved world state, evolving relationships, persistent memories,
or a public playable web prototype.
