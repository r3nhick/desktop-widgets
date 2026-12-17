# Quick Toggles widget — Design brief

Self-contained handoff for the UI phase. Details: `requirements.md`, `ux-brief.md`.

## Product
A new widget for **Desktop Widgets**, a GNOME Shell extension that places widgets (clock, weather, music, system monitor…) on the desktop in a snapping grid. Quick Toggles gives one-click access to system toggles with their state always visible.

**Problem statement:** a GNOME user who flips network, audio and appearance toggles several times a day needs one-click access with constantly visible state, because the system menu hides both state and controls behind an extra click.

## Primary user and context
The extension author: experienced GNOME user, customises the desktop, laptop or PC, mouse/touchpad and keyboard. Glances at the desktop between tasks. Hates extra clicks; fears accidental toggles.

## Concept and mental model
**Switchboard + summary (hybrid).** A grid of tiles, one per toggle, like physical light switches: "what's lit is on". At larger sizes each tile also carries a short status line.

## Toggles (9)
Wi‑Fi · Bluetooth · Do Not Disturb · Dark style · Night light · Keep awake · Microphone mute · Sound mute · Power mode (3 states: power saver / balanced / performance, cycled by click).
Default set on first add: Wi‑Fi, Bluetooth, DND, Dark style, Night light, Sound.

## Core flows (condensed)
- **Toggle:** click tile → new state + pending mark at once → confirmed (mark clears) or failed (revert to real state + brief in-tile failure signal, no notification). Power mode advances one step per click.
- **External change:** tile updates live.
- **Edit mode (desktop):** tiles locked; widget drags.
- **Unavailable:** tile greyed, keeps its place, tooltip "Unavailable".
- **Details:** right-click a tile → widget context menu with top item "<Toggle> settings…"; long press → that GNOME Settings panel directly.
- **Choose set/order:** context menu "Choose toggles…" → prefs page: switches + drag to reorder + reset.

## Navigation and screens (journey order)
| # | Screen | Primary action | Content priority | Type |
|---|---|---|---|---|
| S1 | Widget: toggle grid | click a tile | on/off → icon → name + status (larger sizes) | **Key (hero)** |
| S2 | Toggle tile (component) | click | states: off, on, pending, failure, unavailable, locked; power mode ×3 | Key component |
| S3 | Empty widget | "Choose toggles" | "No toggles selected" | Supporting |
| S4 | Prefs: Quick Toggles page | switch a toggle on | list of 9 (name, switch, drag handle, "not available" mark) → capacity hint → reset | Supporting |
| S5 | Context menu additions | "<Toggle> settings…" | top item + "Choose toggles…" | Supporting |

**Capacity per size:** mini 2×1 (mini cells, 120 px) and small 1×1 (190 px) → 4, icons only · medium 2×1 → 4 with name + status · large 2×2 → 8 with name + status · wide 4×2 → 9 with name + status. More selected than fit → the first N in user order; prefs show "Small shows the first 4 of 6".

**Status line content:** Wi‑Fi → network name / "Off" · Bluetooth → "2 devices" / "On" / "Off" · DND, Night light, Keep awake → "On"/"Off" · Dark style → "Dark"/"Light" · Mic, Sound → "Muted"/"On" · Power → mode name.

## Hero screen to design first
**S1 at medium 2×1** (4 tiles with name + status), with all S2 tile states. Then derive small/mini (icons only), large, wide.

## UX principles
1. One click, no surprises.
2. Honest state.
3. Tiles don't jump (unavailable greys, never disappears).
4. Not colour alone — on/off readable by shape/fill/icon variant, including in single-colour tint and on bright gradients.
5. Native, not system — part of this widget collection, not a Quick Settings clone.

Voice: short, factual, no exclamation marks.

## Brand and tone
- Personality: native, calm, precise, glanceable.
- Must never feel: like a copy of GNOME Quick Settings; noisy; risky.
- References: the existing Desktop Widgets look (macOS-like widgets, Liquid Glass).
- Competitors: GNOME Quick Settings, quick-settings extensions.
- **Existing design constraints (must support):** Glass (blurred refracting backdrop, Clear/Regular/Frosted), Solid, single-colour **tint** (whole widget drawn in one colour on a dark tile, brightness = intensity), background **gradients** (2–6 colours), light/dark, user accent colour, user border radius. Text/icon colours come from the widget theme (`text`, `muted`, `accent`). Font: system (Cantarell/Adwaita Sans). Icons: GNOME symbolic icons.

## Platform and accessibility
- GNOME Shell 50–51, Wayland. Rendering: St/Clutter (CSS subset + Cairo), not web.
- Grid cells: 190 px main, 120 px mini; gap 15 px default.
- Keyboard: tiles focusable, Enter/Space toggles. Tooltips with toggle name + state. State never by colour alone. Translations: uk, ru, tr.

## Must-have vs won't-have
**Must:** the 9 toggles, click toggle, power cycle, status line on larger sizes, prefs selection + order, Settings via context menu / long press, live state, unavailable/failure/pending/locked states, all existing looks.
**Won't (v1):** airplane mode, VPN, volume/brightness sliders, in-widget network/device pickers, custom command toggles, scenes, keep-awake timer, sizes other than mini/small/medium/large/wide, "+N" overflow tile.
