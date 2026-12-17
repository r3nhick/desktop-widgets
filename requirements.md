# Quick Toggles widget — Requirements

## Summary
A new widget for the Desktop Widgets GNOME Shell extension: one-click system toggles (Wi‑Fi, Bluetooth, Do Not Disturb, dark style, night light, keep awake, microphone, sound, power mode) placed on the desktop with their state always visible. Built for the extension's author as the primary user; other users of the extension are a bonus. It removes the extra click (and the hidden state) of GNOME's Quick Settings menu.

## Problem framing
### Problem statement
A GNOME user who flips network, audio and appearance toggles several times a day needs one-click access with constantly visible state, because the system menu hides both state and controls behind an extra click.

### Primary user snapshot
The author: an experienced GNOME user who customises the desktop. Works on a laptop or PC. Wants the desktop to be beautiful and useful. Frustrated by extra clicks; worried about switching something off by accident.

### Key scenarios
1. **Call** — a video call starts → one click mutes the microphone; the crossed-out mic stays visible for the whole call.
2. **Evening** — it gets dark → dark style and night light on in two clicks; when night light turns on by schedule, the widget shows it immediately.
3. **Focus** — sitting down to work → Do Not Disturb and Keep Awake for a long task; both visibly on.
4. **On battery** — laptop unplugged → a click on power mode cycles to power saver.
5. **Headphones** — Bluetooth is off → one click turns it on; right-click opens Bluetooth settings to pick the device.

### How might we
- …make each toggle's state readable at a glance on any background and in any tint?
- …keep one-click speed without accidental switches?
- …show an unavailable or failing toggle without cluttering the widget?
- …fit 1 to 9 toggles into widgets of different sizes?
- …make it feel like part of the desktop rather than a copy of the system menu?

## Problem
Routine toggles live in GNOME Quick Settings (top-right). Checking or changing them always costs opening the menu first, and their state is invisible while the menu is closed. Today the user copes by opening the menu each time.

## Goals and success metrics
- **Primary success:** the user stops opening Quick Settings for routine toggles — they are done from the widget.
- State always matches the real system state (no stale display).
- Signals: no accidental toggles reported; no "wrong state shown" bugs.

## Users
### Primary user
The extension author (see snapshot).
### Secondary users
Other users of Desktop Widgets with arbitrary hardware (no Bluetooth, no power-profiles service, etc.) — must not break for them.
### Roles and permissions
Single local user. Toggles act with the user's normal permissions; no password prompts are part of the flow.
### Context of use
Desktop, glanced at between tasks; mouse/touchpad; sometimes keyboard. Light/dark themes, glass/solid/tint/gradient backgrounds.

## Core jobs (ranked)
1. Toggle a setting with one click.
2. See the current state of each toggle at a glance.
3. Choose which toggles appear and in what order (extension preferences).
4. Jump to the matching GNOME Settings panel for details (right-click / long press).
5. Trust it: no accidental toggles, honest state, clear failure.

## Scope
### Must have
- Toggles: Wi‑Fi, Bluetooth, Do Not Disturb, Dark style, Night light, Keep awake (inhibit sleep/lock), Microphone mute, Sound mute, Power mode.
- Click = toggle; Power mode cycles power saver → balanced → performance on each click.
- Each toggle shows on/off plus a short status where meaningful (network name, number of connected Bluetooth devices, current power mode).
- Choice of shown toggles and their order in extension preferences.
- Right-click / long press on a toggle opens the matching GNOME Settings panel.
- Live state: external changes (system menu, hardware keys, night-light schedule) appear immediately.
- Toggles are locked in desktop edit mode.
- Unavailable toggle: greyed out, inactive, keeps its place, tooltip "unavailable"; comes alive when the hardware/service appears.
- Failure: revert to the real state + a short in-widget signal (no system notification).
- On/off distinguishable not only by colour (shape/fill/icon variant), so it reads in tint and on gradients.
- Follows the extension's looks: Glass, Solid, tint, background gradients, grid sizes.
### Should have
- Keyboard access (focus + Enter/Space) consistent with other widgets.
### Won't have (this version)
- Airplane mode, VPN.
- Volume / brightness sliders.
- Choosing a Wi‑Fi network or Bluetooth device inside the widget.
- Custom user-defined command toggles.
- Keep-awake timer or auto mode (it stays on until turned off; resets after re-login).

## Content and data
- All data is live system state read from GNOME/system services; nothing is created by the user except the toggle selection/order (stored in extension settings).
- Nothing sensitive stored; nothing sent anywhere.

## Platform and integrations
- GNOME Shell 50–51, Wayland (same as the extension). No special X11 work.
- Integrates with: GNOME settings (dark style, night light, notifications banners), NetworkManager (Wi‑Fi), BlueZ / GNOME Bluetooth (Bluetooth), power-profiles-daemon (power mode), PulseAudio/PipeWire mixer via Shell (mic, sound), session inhibitor (keep awake), GNOME Settings panels (deep links).

## Constraints
- Must fit the existing widget module contract and extension architecture (see docs/ARCHITECTURE.md).
- No new runtime dependencies beyond what GNOME Shell provides.

## Brand and tone
- Personality: native, calm, precise, glanceable.
- Must never feel: like a copy of the system menu; noisy; risky.
- References (liked / disliked): the rest of Desktop Widgets (liked). Not discussed further.
- Competitors: GNOME Quick Settings, third-party quick-settings extensions.

## Lifecycle
- First add: default set — Wi‑Fi, Bluetooth, Do Not Disturb, Dark style, Night light, Sound. Others enabled in preferences.
- Keep awake resets after re-login.
- Removing the widget leaves system state untouched (and releases keep-awake).

## Edge cases and states
- Hardware/service missing → greyed, inactive, tooltip.
- Toggle fails / needs authorisation → revert + short signal.
- External change → immediate update.
- Edit mode → toggles locked.
- Tint / gradient backgrounds → state not colour-only.
- Zero toggles selected → (to be decided in UX; see open questions).
- Localisation: uk, ru, tr like the rest of the extension.

## Assumptions (signed off)
1. 9 toggles; mic and sound are separate.
2. Default set on first add: Wi‑Fi, Bluetooth, DND, Dark style, Night light, Sound.
3. GNOME 50–51, Wayland.
4. Won't have: airplane, VPN, sliders, in-widget network/device pickers, custom commands.
5. Look: "native" — supports all existing looks and sizes.
6. Translations: uk, ru, tr.
7. Privacy: read/change system state only; nothing stored or sent.
8. A toggle that needs a password counts as a failure (revert + signal).

## Open questions
- What the widget shows when no toggles are selected.
- How many toggles fit each grid size, and what happens when more are selected than fit.

## Decision log
| Decision | Options considered | Chosen | Why |
|---|---|---|---|
| Main pain | extra clicks / hidden state / missing toggles / aesthetics | Extra clicks | User's choice |
| Primary user | self / all extension users | Self | User's choice |
| Toggle set | 8 offered | All 8 (+ mic/sound split = 9), selectable in prefs | User's choice |
| Configurability | configurable / fixed | Configurable set and order | User's choice |
| Depth | toggle+status / toggle only / full control | Toggle + status | User's choice |
| Power mode | cycle / pick list / 2 modes | Cycle on click | One click like the rest |
| Mic / sound | two toggles / mic only / sound+volume | Two separate toggles | User's choice |
| Keep awake | until off / timer / auto fullscreen | Until turned off | Simplest |
| Details | open Settings / nothing / in-widget list | Open GNOME Settings panel | Keeps widget simple |
| Edit mode | locked / always active | Locked | Avoid accidental toggles |
| Unavailable | greyed / hidden | Greyed, keeps place | Layout doesn't jump |
| External change | immediate / lazy | Immediate | Honest state |
| Failure | revert+signal / notification / silent | Revert + short signal | Visible but not annoying |
| State visual | not colour-only / accent | Not colour-only | Works in tint/gradients |
| Success | stop opening menu / readable state / native look | Stop opening the menu | User's choice |
