# Quick Toggles — UI progress

- Canvas: no Design canvas available → HTML files. Compare: `designs/round-1/index.html`
- Design system: not yet (round 4)
- Hero screen: S1 widget at medium 2×1 (+ tile states, small, wide, tint)

## Current round
Round 3 approved. User chose to implement directly: rounds 4 (design system) and 5 (supporting screens) were skipped as separate rounds — S3 empty state, S4 prefs page and S5 menu items were built following the approved A1 screen. Implementation: `widgets/quicktoggles/`, `prefs/quickTogglesPage.js`.

### Round 2 (done)
Was: waiting for the pick. Compare: `designs/round-2/index.html`

| Option | File | Pushed |
|---|---|---|
| A1 · Hierarchy · **picked** | `designs/round-2/a1-hierarchy.html` | bigger disc; off tiles recede, on tiles lift |
| A2 · Orbit | `designs/round-2/a2-orbit.html` | ring around the disc carries the value (signal, power level, device dots) |
| A3 · Craft | `designs/round-2/a3-craft.html` | concentric radii, 4 px rhythm, lit disc, hairlines, tabular figures |

### Round 1 (done)

| Option | File | Idea |
|---|---|---|
| A · Switchboard · **picked** | `designs/round-1/a-switchboard.html` | tiles with a round switch disc; on = filled disc, inverted icon |
| B · Instrument | `designs/round-1/b-instrument.html` | hardware-panel columns with a lamp bar; on = lit lamp |
| C · Ledger | `designs/round-1/c-ledger.html` | status as headline + mini switch (knob position) |

## Picks
- Round 1: **A · Switchboard** — user's choice (over recommended B). Strongest not-colour-only state (filled vs outlined disc).
- Round 2: **A1 · Hierarchy** — user's choice (over recommended A2+A3). Bigger disc; off recedes, on lifts.
- Round 3: all fixes approved — 1 light theme (on disc = dark fill, white icon), 2 off-tile text ≥ .85/.7 + hairline, 3 failure badge ⚠ on disc, 4 pending in text/tint colour, 5 hover/press(.94)/focus ring, 6 ellipsis + minmax grid, 7 tooltip + accessible name, 8 power mode keeps filled disc (icons differ by shape).
- Note: uk "Режим живлення" truncates in medium → consider the shorter label "Живлення".
