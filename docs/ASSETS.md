# Assets and third-party notices

## Village artwork

**Art by TheTogi.** This project includes the Starter Village 2.0.1 files used
by the village map and its three residents. TheTogi granted AI Tiny Town
permission to include those files in its public project, with attribution and
a link to the original asset page. The artwork is not covered by the
project's MIT software license. Do not redistribute it as a separate asset
pack or use it for AI training.

- [Original Starter Village asset page](https://thetogi.itch.io/starter-village-top-down-rpg-pack)
- [Public permission thread](https://thetogi.itch.io/starter-village-top-down-rpg-pack#comments)
- [Project-specific permission notice](../public/ARTWORK-NOTICE.txt)
- [Original artwork license](../public/assets/village/LICENSE.txt), preserved verbatim with its other applicable terms

The artwork directory contains 29 map PNGs, 24 resident animation strips,
character animation metadata, and the original artwork license. The approved
v0.1.0 inventory and SHA-256 hashes are recorded in
[`docs/approved-artwork.json`](approved-artwork.json). The game uses system
fonts. The release has no bundled audio or model weights.

## Software

The original project software and documentation are covered by the
[root MIT license](../LICENSE). The [Phaser template notice](licenses/PHASER_TEMPLATE_MIT.txt)
and [Phaser runtime notice](licenses/PHASER_RUNTIME_MIT.txt) preserve the
respective copyright and license terms.

| Dependency | Role | License |
|---|---|---|
| Phaser | Browser rendering | MIT |
| TypeScript | Type checking | Apache-2.0 |
| Vite | Development and build | MIT |
| Vitest | Tests | MIT |
| Terser | Production minification | BSD-2-Clause |
| Marked | Markdown rendering for the HTML guide | MIT |
| github-slugger | Heading IDs for the HTML guide | ISC |

Transitive dependencies retain their own license terms. Ollama and its model
are installed separately. Static builds include the project and Phaser
notices, the artwork credit and permission notice, and the original artwork
license.
