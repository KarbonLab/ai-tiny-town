# Roadmap

This roadmap describes public development directions. It does not set release
dates.

## Completed

The **v0.1.0 Experimental Preview** established the core simulation.

- A deterministic village simulation.
- Daily schedules and encounters.
- Personalities, emotions, and local LLM conversations.

The **v0.1.1 prerelease, Bringing the Village to Life**, adds speaker
animations, occupational poses for the three residents, and one-shot Happy
and Angry gestures. The occupational clips depict existing activities. The
decorative anvil has no collision footprint, and talk and expression clips
cover down, left, and right.

The simulation remains authoritative. A language model may suggest spoken
lines. Rules mode runs without a model.

### v0.2.0 — Memories & Relationships

The browser-local persistence foundation adds one save slot per origin and
browser profile. Save, Load, and Delete Save are explicit actions. Loading
restores a compatible checkpoint paused. Reset and refresh keep the saved slot
available for a later explicit load. Slot revisions detect stale writes from
other tabs. Directed relationships evolve from spoken replies and can be viewed
in the read-only resident inspector.

Individual memories preserve short attributed quotes from eligible replies a
resident heard. The inspector shows recent live quotes and Ollama replies can
use bounded recall of the current counterpart through decision protocol v2.
The client detects older servers and automatically resumes Ollama requests when
health polling finds a compatible bridge with Ollama available. Memories persist
in checkpoint schema v3. Compatible v1 and v2 saves start with empty memories
and require confirmation before the save slot is upgraded.

## Planned

- Emotional influence between residents.
- Needs and motivations.
- Autonomous decisions.
- Village economy and player influence.
- Expanded activity animations, including eating, sleeping, and furniture interactions.
- Recorded decisions and deterministic replay.

## Deferred

- Oliver’s harvesting at a suitable farm placement.
- Workstation occupancy and prop collision.
- Basket carrying and economic activity.
- Public playable web prototype.
