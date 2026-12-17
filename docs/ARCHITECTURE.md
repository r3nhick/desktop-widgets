# Project map

Read this before exploring the code. Line numbers drift; grep the names given here.
Update this file (`/map`) when structure changes.

## Runtime
- GNOME Shell 50–51 extension, GJS ES modules, no build. UUID `desktop-widgets@r3nhick`, version in `metadata.json`.
- Two separate processes: **shell** (`extension.js`) and **prefs** (`prefs.js`, GTK4/Adwaita). They talk only through GSettings.
- Two standalone GTK4/Adwaita scripts run as separate `gjs -m` subprocesses (never imported by the shell): `subprocess/pagesEditor.js` (Widget pages window, spawned from `extension.js` `_openPagesWindow`) and `subprocess/notesEditor.js` (notes editor, spawned from `widgets/notes/widget.js` `launchEditor`). They must not import shell libs; they may only import relative modules that are pure (e.g. `../layoutDoc.js`) and `gi://`.
- Settings schema: `schemas/org.gnome.shell.extensions.desktop-widgets-r3nhick.gschema.xml` (86 keys). Recompile after edits: `glib-compile-schemas schemas/`.

## Data flow
1. All widgets are stored as one JSON string in the `layout-json` key: `{version: 3, widgets: [...]}`.
   Write it **only** through `layoutDoc.js` (`writeLayout`, `clearLayout`), both sides use it.
2. `extension.js` → `WidgetController._parseWidgets / _loadWidgets / _saveWidgets`.
3. Per-widget `background` in layout: `'none'` | gradient spec | absent (= global `style-background-gradient`). Editing the global gradient in prefs clears all per-widget overrides.
4. Other keys (`style-*`, `glass`/`refract-*`, `<widget>-*`) are read by the controller or by widgets via `settings`.
5. Prefs → shell commands go through trigger keys: `open-widget-picker`, `open-prefs-page`, `gradient-edit-target`, `arrange-widgets`, `drag-active`.

## extension.js (~2800 lines) + controller/ mixins
Top: constants (`GRID_SIZE`, `CELL_SIZE`, `WIDGET_GAP`), `WIDGET_MODULES` list, size tables (`WIDGET_SIZE_SHAPES`, `WIDGET_CELL_SIZES`), geometry helpers (`rectForWidget`, `rectsOverlap`, `snap`).
`class WidgetController` — lifecycle, rendering, sizes, stacks, tint, weather/battery; the rest lives in `controller/*.js` and is mixed into the prototype at the bottom of extension.js with `Object.assign(WidgetController.prototype, xMethods)` (so every `this._method()` call keeps working). Modules in `controller/` must NEVER import extension.js (no cycles); constants/helpers shared by both sides live in `controller/shared.js`.
- `controller/contextMenu.js` — right-click menu, background menu, pages-window launcher (`_showContextMenu`, `_addBackgroundMenu`, `_openPagesWindow`).
- `controller/editMode.js` — edit mode, edit buttons, drag, snap, guides, placement grid.
- `controller/glass.js` — Liquid Glass sync/params/geometry.
- `controller/arrange.js` — auto-arrange (`_arrangeWidgets`, `_spaceOut`).
Method groups (grep `  _name(` in extension.js and controller/):
- Lifecycle: `enable`, `destroy`, `_createLayer`, `_destroyLayer`, `_placeLayerAboveDesktopIcons` (DING compatibility), `_syncLayerGeometry`.
- Rendering: `_rebuildWidgets`, `_refreshWidgets`, `_createWidget`, `_fillWidgetBody`, `_renderWidgetModule` (passes the render context, see below), `_restyleWidgets`, `_styleForWidget`.
- Theme/tint: `_tint`, `_applyTint`, `_widgetDark`, `_gnomeTheme`, `_contentTheme`.
- Background gradient: `_gradientFor(widget)`, `_widgetUsesBackdrop` (glass mode OR gradient → LiquidGlass pane; solid gradient uses the shader's `solid` path), `_addBackgroundMenu` (context menu: 3×3 direction grid + presets), `_setWidgetBackground`.
- Liquid Glass: `_syncGlass`, `_glassParamsFor`, `_updateGlassGeometryForView`, `_attachGlassListeners`, `_resyncAllGlass` (uses `lib/glass.js`, `lib/widgetGlass.js`).
- Sizes: `_setWidgetSize`, `_onWidgetSizeChange`, `_getEffectiveSize`, `_sizeFor`, `_rectFor`, `_clampWidget`.
- Edit mode / drag: `setEditMode`, `_addEditControls`, `_syncEditControls`, `_makeDraggable`, `_alignDraggedWidget`, `_snapEdges`, drag guides, placement grid (`_showPlacementGrid`…).
- Arrange: `_arrangeWidgets`, `_spaceOut`, `_spaceAxis`, `_tightRun`.
- Stacks (widget-in-widget pages, max `MAX_STACK_PAGES`): `_ensureStack`, `_openStackPanel`, `_openStackGallery`, `_applyStackChange` (uses `widgets/widgetStack.js`, `lib/pager.js`).
- Context menu: `_showContextMenu`, `_destroyContextMenu`.
- Clicks → apps: `_handleAppClickEvent`, `_openWidgetApp`, `_launchCustomApp`.
- Weather/battery data: `_refreshWeather`, `_startWeatherTimer`, `_watchBatteryChanges`.
- Fullscreen pause: `_checkFullscreen`, `_pauseAnimations`, `_resumeAnimations`.
`export default class DesktopWidgetsExtension` at the end: thin enable/disable wrapper.

## Widget module contract (`widgets/<type>/widget.js`)
Required exports: `type`, `label`, `defaultSize`, `supportedSizes`, `style(theme)`, `render(ctx)`.
Optional: `stylesheet` (path to css), `appIds` / `customAppKey` (click opens app), `cleanup`, `setAnimationsPaused`, `preferredSize`, `settingsSchema`.
`render(ctx)` gets: `body, widget, theme, weather, weatherLocation, createLabel, sizeForWidget, settings, events, paneRoot, onPhotoChange, suppressAppClick`.
Register disposers on body; controller runs them in `_runBodyDisposers`.

Widgets: applauncher, battery, binaryclock, calendar, clock, digitalclock, folder, github, lava, music, notes, photos, pomodoro, screentime, stopwatch, system, timer, todo, weather, quicktoggles.

### Adding a widget — touch all of these
1. `widgets/<type>/widget.js` (+ optional `stylesheet.css`).
2. `extension.js`: import + add to `WIDGET_MODULES` (and `WIDGET_PREFS_PAGES` if it has a prefs page).
3. `lib/widgetTypes.js`: `WIDGET_TYPE_LABELS`, `GALLERY_HINTS`.
4. `prefs.js`: `WIDGET_TYPES`, `DEFAULT_SIZES`, optional `_create<Name>Page` + sidebar registration.
5. `prefs/widgetPickerDialog.js` if it needs a picker icon/preview.
6. Schema keys `<type>-*` → recompile. 7. Strings → `po/*.po`.

### Quick Toggles (`widgets/quicktoggles/`)
- `backends.js` — shared hub: live state + switching for wifi (NM), bluetooth (GnomeBluetooth + rfkill), dnd/dark/nightlight (GSettings), keepawake (SessionManager inhibit), mic/sound (Shell mixer), power (UPower PowerProfiles). `switch()` confirms or reports failure after 4 s.
- `widget.js` — tiles per `lib/quickToggles.js` SIZE_LAYOUT; exports `contextMenuItems()` (generic hook used by `_showContextMenu`).
- Prefs: `prefs/quickTogglesPage.js`, key `quicktoggles-items`. Design docs: requirements.md, ux-brief.md, design-brief.md, designs/.
- Smoke test without re-login: headless nested shell with a copied dconf (see git history / docs/HANDOFF.md if present).

## prefs.js (~4200 lines)
`class WidgetsPrefs`: sidebar of pages, one `_create<Widget>Page(settings)` per widget, plus appearance/glass (`GLASS_PRESETS`), style, shortcuts (`isValidBinding`), updates. Widget picker: `prefs/widgetPickerDialog.js`. Gradient editor (target: all / one widget): `prefs/gradientEditor.js`.

## lib/ and utils/
- Pure (testable with bun): `colors.js` (rgba, macColors, weatherGradient), `tintPalette.js`, `todoEditorKeys.js`, `squircle.js`, `widgetTypes.js`, `utils/actorLifecycle.js`.
- Cairo/St: `musicControls.js` (icons), `canvasButton.js`, `buttonBounce.js`, `marquee.js`, `seekBar.js`, `pageIndicator.js`, `pager.js`.
- `gradient.js` (pure) — gradient spec `{dir, colors[2..6]}`, presets, `effectiveGradient`, shader uniforms (`lg_grad`, `lg_stop0..5`).
- `glass.js` / `widgetGlass.js` — Liquid Glass shader effect. `widgetState.js` — per-widget persisted state. `lyrics.js` — music lyrics fetch. `updates.js` — update check (`update-*` keys).
- `utils/screenTimeEngine.js` — screen-time data. `utils/ported.js` — misc ported helpers.
- `workspaceIntegration.js` — workspace/overview behaviour. `paths.js` — `assetPath`. `logger.js` — logging.

## Translations
`po/` (uk, ru, tr) → compiled into `locale/`. Domain `desktop-widgets@r3nhick`.

## Ignore
`*.bak`, `widget-preview-*.html`, `schemas/gschemas.compiled`, `assets/` (images).
