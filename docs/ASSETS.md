# Assets and third-party notices

## Village artwork

**Art by TheTogi.** Starter Village 2.0.1 supplies the village map art and the
three residents’ idle and walk strips. Starter Village 4.1 supplies nine talk, three work and 18 expression
strips plus the smithy anvil from TheTogi’s native 16 px update. Talk and
expression strips cover down, left, and right. Work strips depict sowing,
hammering, and offering. The anvil is decorative. TheTogi granted AI Tiny Town permission
to include the artwork it uses in the public project, with attribution and a
link to the original asset page. The artwork is not covered by the
project's MIT software license. Do not redistribute it as a separate asset
pack or use it for AI training.

- [Original Starter Village asset page](https://thetogi.itch.io/starter-village-top-down-rpg-pack)
- [Public permission thread](https://thetogi.itch.io/starter-village-top-down-rpg-pack#comments)
- [Project-specific permission notice](../public/ARTWORK-NOTICE.txt)
- [Starter Village 2.0.1 artwork license](../public/assets/village/LICENSE.txt)
- [Starter Village 4.1 artwork license and FAQ](../public/assets/village/LICENSE-v4.1.txt)

The v4.1 FAQ permits the artwork in a public repository as part of the
playable game, with a separate license notice and no stand-alone sharing.
Both original licenses are included in full.

The artwork directory contains 30 map PNGs, 54 resident animation strips,
character animation metadata, and both artwork licenses. The approved
inventory and SHA-256 hashes are recorded in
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
licenses.
