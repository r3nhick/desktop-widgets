# Quick Toggles widget — UX brief

Source: `requirements.md`. Problem: one-click access with always-visible state for 9 system toggles, because GNOME Quick Settings hides state and controls behind an extra click. Primary user: the extension author, an experienced GNOME user customising their desktop.

## Concepts considered (Develop)

### A. Switchboard — tile grid
Each toggle is a tile with an icon and short state, like a row of light switches. Mental model: "these are my switches; what's lit is on".
Journey: glance → state visible per tile → click → tile flips → system confirms → on failure revert + signal → secondary action opens Settings.
Optimises for one-click speed, fixed positions, scaling by size. Sacrifices detail at small sizes. Risk: 9 tiles don't fit small sizes.

### B. Scenes — mode-first
Scenes ("Call", "Evening", "Focus", "On battery") apply several toggles at once; single toggles are secondary.
Optimises for the phase-1 scenarios in one click. Sacrifices single-toggle speed (2 clicks = the original pain). Risk: scenes are out of scope; "restore previous" semantics unclear after manual changes. **Rejected:** reintroduces the extra click and expands scope. Parked as a future idea.

### C. Summary — state-first
Text rows ("Wi‑Fi · Home_5G", "Bluetooth · 2 devices"), each row a toggle.
Optimises for information and honest state. Sacrifices glanceability; needs large sizes; resembles the system menu. **Rejected as a standalone**: fails small sizes and "must not feel like the system menu"; its status line is kept in the hybrid.

### Comparison
| Criterion | A | B | C |
|---|---|---|---|
| Time to value | ✅ | ⚠️ setup | ✅ |
| Effort per toggle | ✅ 1 click | ❌ 2 | ✅ 1 |
| Must-have coverage | ✅ | ⚠️ needs out-of-scope scenes | ✅ |
| Glanceable | ✅ | ⚠️ | ⚠️ |
| Small sizes | ✅ | ✅ | ❌ |
| Build complexity | ✅ low-mid | ❌ high | ✅ low-mid |
| Day 1 vs day 100 | ✅ | ✅ | ⚠️ noise |
| Differs from system menu | ✅ | ✅ | ❌ |

**Chosen: hybrid A + C** — tiles everywhere; at larger sizes tiles also carry a status line.

## User journey map
| Stage | Goal | Actions | Thoughts / feelings | Pain points | Opportunities |
|---|---|---|---|---|---|
| Discovery | find the widget | widget gallery → Quick Toggles | "that's what I need" | unclear what's included | gallery hint "Wi‑Fi, sound, theme… in one click" |
| First add | instant value | widget appears with default set | "already works" | small size shows only some | sensible defaults, real state at once |
| Setup | own set | right-click → choose toggles → prefs | "mic first" | how many fit? | "this size shows N" hint |
| Daily use | flip and forget | glance → click | "fast, I see what's on" | accidental click, unclear failure | edit-mode lock, honest revert |
| Habit (day 100) | no thinking | hand goes to the widget | stopped opening the system menu (success) | stale state → distrust | live state updates |

## User flows

### J1 Toggle (core)
1. Click a tile → tile shows the new state + a "pending" mark immediately.
2. System confirms → pending mark clears.
- Alt: Power mode → advances power saver → balanced → performance → power saver.
- Alt: external change → tile updates without a click.
- Failure: system refuses / needs a password → tile reverts to the real state + short in-tile failure signal. No system notification.
- Locked: desktop edit mode → click does not toggle (widget drags as usual).
- Unavailable: tile greyed; click does nothing; tooltip "Unavailable".

```mermaid
flowchart LR
  A[Click tile] --> B{Edit mode?}
  B -- yes --> X[Nothing; widget drags]
  B -- no --> C{Available?}
  C -- no --> Y[Tooltip: unavailable]
  C -- yes --> D[New state + pending]
  D --> E{Confirmed?}
  E -- yes --> F[Done]
  E -- no --> G[Revert + short failure signal]
```

### J2 Read state
Glance. Larger sizes add a status line under each tile ("Home_5G", "2 devices", "Balanced").

### J3 Choose set and order
Widget right-click → "Choose toggles…" (or prefs directly) → Quick Toggles page → switch items on/off, drag to reorder → widget updates live. Alt: "Reset to defaults". Edge: all off → warning "the widget will be empty".

### J4 Details
- Right-click a tile → the normal widget context menu, with a top item "<Toggle> settings…" → opens the matching GNOME Settings panel.
- Long press on a tile → opens that Settings panel directly.
- Right-click elsewhere on the widget → normal widget menu.

## Information architecture
- **Desktop widget** (global, always visible): tile grid; capacity/detail by size.
- **Widget context menu** (contextual, existing): + top item "<Toggle> settings…" when invoked on a tile; + "Choose toggles…".
- **Extension prefs → Quick Toggles page**: selection, order, capacity hint, reset.
- **External**: GNOME Settings panels — Wi‑Fi, Bluetooth, Sound (mic + output), Power, Notifications, Displays (night light), Appearance (dark style).

## Screen inventory (journey order)

### S1 Widget: toggle grid — KEY (hero)
- Purpose: toggle and see state (J1, J2).
- Primary action: click a tile. Secondary: details (J4).
- Content priority: on/off state → which toggle (icon) → name + status line (larger sizes).
- Capacity: mini 2×1 / small 1×1 → 4, icons only · medium 2×1 → 4 with name + status · large 2×2 → 8 with name + status · wide 4×2 → 9 with name + status. Other sizes not supported in v1.
- Overflow: shows the first N in the user's order; no hidden menus. Prefs tell how many are visible.
- States: normal; empty (S3); pending; failure; locked (edit mode).
- Obvious at a glance: what is on — not by colour alone.

### S2 Toggle tile — KEY component
- States: off · on · pending · failure (brief) · unavailable · locked.
- Power mode: three distinct states (icon/label), not just on/off.
- Status line content: Wi‑Fi → network name / "Off"; Bluetooth → "N devices" / "On" / "Off"; DND → "On/Off"; Dark style → "Dark/Light"; Night light → "On/Off" (+"Scheduled" if from schedule, optional); Keep awake → "On/Off"; Mic → "Muted/On"; Sound → "Muted/On"; Power → mode name.

### S3 Empty widget — supporting
- When: zero toggles selected.
- Content: "No toggles selected". Primary action: "Choose toggles" → S4.

### S4 Prefs: Quick Toggles — supporting
- Purpose: J3.
- Primary action: switch a toggle on in the list. Secondary: drag to reorder; "Reset to defaults".
- Content priority: list of 9 (name, switch, drag handle; unavailable ones marked "Not available on this computer") → capacity hint "Small shows the first 4 of 6".
- States: default set; none selected (warning).

### S5 Widget context menu additions — supporting
- "<Toggle> settings…" at the top when opened on a tile; "Choose toggles…".

## Hero screen
**S1 at medium 2×1**: the hybrid in its purest form — tiles (A) with status lines (C). Smaller and larger sizes are the same screen with less or more detail.

## UX principles
1. **One click, no surprises** — a click always flips exactly that tile, and the result shows immediately.
2. **Honest state** — show the real system state, never the hoped-for one.
3. **Tiles don't jump** — order is the user's; unavailable greys out, never disappears.
4. **Not colour alone** — state reads through shape and icon on any background, tint or gradient.
5. **Native, not system** — looks like part of this widget collection, not a cut-out of Quick Settings.

**Voice and tone:** short, factual, no exclamation marks. "Unavailable", "Couldn't turn on Bluetooth", "Home_5G".

## Traceability
All must-haves served (S1/S2: toggle, state, live, unavailable, failure, edit lock, not-colour-only, looks; S4: selection/order; J4: Settings). Phase-1 open questions resolved: empty state (S3), capacity and overflow (S1). No features beyond requirements added.

## Decision log (phase 2)
| Decision | Options | Chosen | Why |
|---|---|---|---|
| Concept | A / B / C / hybrid | Hybrid A+C | Fast + glanceable; status where space allows |
| Right-click conflict | menu with top item / tile→Settings / long press only | Widget menu with top "<Toggle> settings…" + long press → Settings | Keeps the widget menu reachable everywhere |
| Overflow | first N + prefs hint / "+N" tile / pages | First N + prefs hint | No hidden menus, no extra clicks |
