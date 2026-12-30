import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

/**
 * Desktop Widgets — entry point for GNOME Shell.
 *
 * Layout of this file (top → bottom):
 *   1. Grid math (cell sizes, sizeForWidget)         — how sizes map to cells
 *   2. WIDGET_MODULES registry                       — every widget in one list
 *   3. WidgetController                              — layer, drag & snap,
 *      edit mode, settings sync; knows nothing about widget internals
 *   4. DesktopWidgetsExtension                       — lifecycle (enable/disable)
 *
 * Widgets themselves live in widgets/<type>/widget.js and are self-contained:
 * each exports type, label, defaultSize, supportedSizes, style(theme) and
 * render({body, ...}). Add new widgets by creating the module and registering
 * it in WIDGET_MODULES (and in prefs.js WIDGET_TYPES).
 */

import * as AppLauncherWidget from './widgets/applauncher/widget.js';
import * as BatteryWidget from './widgets/battery/widget.js';
import * as BinaryClockWidget from './widgets/binaryclock/widget.js';
import * as CalendarWidget from './widgets/calendar/widget.js';
import * as ClockWidget from './widgets/clock/widget.js';
import * as DigitalClockWidget from './widgets/digitalclock/widget.js';
import * as MusicWidget from './widgets/music/widget.js';
import * as PhotosWidget from './widgets/photos/widget.js';
import * as WeatherWidget from './widgets/weather/widget.js';
import * as TodoWidget from './widgets/todo/widget.js';
import * as GithubWidget from './widgets/github/widget.js';
import * as ScreenTimeWidget from './widgets/screentime/widget.js';import * as SystemWidget from './widgets/system/widget.js';
import * as NotesWidget from './widgets/notes/widget.js';
import { registerAppEntry } from './subprocess/appEntry.js';
import * as PomodoroWidget from './widgets/pomodoro/widget.js';
import * as QuickTogglesWidget from './widgets/quicktoggles/widget.js';
import * as LavaWidget from './widgets/lava/widget.js';
import * as StopwatchWidget from './widgets/stopwatch/widget.js';
import * as FolderWidget from './widgets/folder/widget.js';
import * as TimerWidget from './widgets/timer/widget.js';
import { configureLogger, resetLogger, warn } from './logger.js';
import { assetPath, EXTENSION_PATH } from './paths.js';
import { LiquidGlass, TintEffect } from './lib/glass.js';
import { resolveTint, TILE as TINT_TILE } from './lib/tintPalette.js';
import { UpdateChecker } from './lib/updates.js';
import { shutdownLyrics } from './lib/lyrics.js';
import { destroyHub } from './widgets/quicktoggles/backends.js';
import { createHoldWatch, BUTTON1_MASK } from './lib/pager.js';
// (The screen-time engine runs inside the screentime widget; extension.js no
// longer pauses it on fullscreen — fullscreen is real screen time.)
import { clamp } from './utils.js';
import { WorkspaceIntegration } from './workspaceIntegration.js';
import { LAYOUT_KEY, LAYOUT_VERSION, layoutJson } from './layoutDoc.js';
import { parseGradient } from './lib/gradient.js';
import { isActorDestroyed } from './utils/ported.js';
// Widget-in-widget stack plumbing (vertical pages under a primary widget).
import { attachWidgetStack } from './widgets/widgetStack.js';
import { MAX_STACK_PAGES as STACK_PAGE_LIMIT } from './lib/widgetTypes.js';
import { contextMenuMethods } from './controller/contextMenu.js';
import { editModeMethods } from './controller/editMode.js';
import { glassMethods } from './controller/glass.js';
import { arrangeMethods } from './controller/arrange.js';
import { EDIT_MODE_BINDING_KEY, WIDGET_CELL_SIZES, WIDGET_GAP, WIDGET_SIZE_SHAPES, WIDGET_SIZE_KEYS, WIDGET_MODULES, WIDGETS, effectiveMonitors, monitorAtStage, orderedSizes, raiseActor, rectsOverlap, sizeLabel, topYFor } from './controller/shared.js';

const GRID_SIZE = 20;
const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const LAYOUT_BACKUP_KEY = 'layout-json-backup';

const DEFAULT_WIDGETS = WIDGET_MODULES.map(widgetModule => ({
  id: `${widgetModule.type}-default`,
  type: widgetModule.type,
  size: widgetModule.defaultSize,
}));
const WIDGET_APP_IDS = Object.fromEntries(WIDGET_MODULES
  .filter(widgetModule => widgetModule.appIds)
  .map(widgetModule => [widgetModule.type, widgetModule.appIds]));
const WIDGET_CUSTOM_APP_KEYS = Object.fromEntries(WIDGET_MODULES
  .filter(widgetModule => widgetModule.customAppKey)
  .map(widgetModule => [widgetModule.type, widgetModule.customAppKey]));
const WIDGET_CLICK_TYPES = new Set([
  ...Object.keys(WIDGET_APP_IDS),
  'github',
]);
// Stacked page palette (main + compact family), ordered small → large: a
// "widget in widget" page is never larger than its host's slot, so the
// gallery chips filter this list by the host's [cols, rows] shape.
const PAGE_SIZE_ORDER = ['small', 'portrait', 'medium', 'compact', 'large'];


function widgetSizeLabel(sizeKey) {
	const [cols, rows] = WIDGET_SIZE_SHAPES[sizeKey] ?? [1, 1];
	return `${cols}×${rows}`;
};


function widgetSizesFor(gap) {
  const sizes = {};

  for (const [key, [cols, rows, family]] of Object.entries(WIDGET_SIZE_SHAPES)) {
    const base = WIDGET_CELL_SIZES[family];

    // Rectangular cell support (COMPACT_FAMILY)
    if (typeof base === 'object') {
      sizes[key] = [
        cols * base.width + (cols - 1) * gap,
        rows * base.height + (rows - 1) * gap,
      ];
    } else {
      sizes[key] = [cols * base + (cols - 1) * gap, rows * base + (rows - 1) * gap];
    }
  };

  return sizes;
};

function defaultSizeKeyFor(type) {
  const widgetModule = WIDGETS.get(type);

  return widgetModule?.defaultSize && WIDGET_SIZE_KEYS.has(widgetModule.defaultSize)
    ? widgetModule.defaultSize
    : 'small';
};

const ACCENT_COLORS = {
  blue: '#3584e4',
  teal: '#2190a4',
  green: '#3a944a',
  yellow: '#c88800',
  orange: '#ed5b00',
  red: '#e62d42',
  pink: '#d56199',
  purple: '#9141ac',
  slate: '#6f8396',
};

function defaultWidgetPositions(gap) {
  const monitors = effectiveMonitors();
  const primary = monitors.find(m => m.isPrimary || m.index === Main.layoutManager.primaryIndex) ?? monitors[0];

  if (!primary) {
    return null;
  }

  // Each preset edge comes from the widget that holds it: the right
  // column is 2x1, the small left widget is 1x1, the mini row is 2x1 mini.
  const sizes = widgetSizesFor(gap);
  const union = unionOfMonitors(monitors);
  const ox = primary.x - union.x;
  const oy = primary.y - union.y;
  const topY = snap(oy + topYFor(primary));
  const row2Y = snap(topY + sizes.small[1] + gap);
  const row3Y = snap(row2Y + sizes.minismall[1] + gap);
  const rightX = snap(Math.max(ox + gap, ox + primary.width - sizes.medium[0] - gap));
  const middleX = snap(Math.max(ox + gap, rightX - sizes.medium[0] - gap));
  const leftSmallX = snap(Math.max(ox + gap, middleX - sizes.small[0] - gap));
  const rightMiniX = snap(Math.max(ox + gap, rightX - sizes.mini[0] - gap));
  const leftMiniX = snap(Math.max(ox + gap, rightMiniX - sizes.mini[0] - gap));

  return {
    weather: {x: middleX, y: topY},
    calendar: {x: rightX, y: topY},
    clock: {x: leftSmallX, y: topY},
    digitalclock: {x: leftSmallX, y: row2Y},
    binaryclock: {x: leftMiniX, y: row2Y},
    battery: {x: rightMiniX, y: row2Y},
    music: {x: rightX, y: row2Y},
    photos: {x: middleX, y: row3Y},
  };
};

function defaultPhotoData() {
  const path = assetPath('photofrwidgets.webp');

  if (path && Gio.File.new_for_path(path).query_exists(null)) {
    return {photo: path};
  };

  return {};
};

function cloneDefaultWidgets(gap) {
  const positions = defaultWidgetPositions(gap);

  return DEFAULT_WIDGETS.map(widget => ({
    id: widget.id,
    type: widget.type,
    size: widget.size,
    x: positions?.[widget.type]?.x ?? gap,
    y: positions?.[widget.type]?.y ?? gap,
    data: widget.type === 'photos' ? defaultPhotoData() : {},
  }));
};



function accentColor(settings) {
  const accent = settings?.get_string('accent-color') ?? 'blue';

  return ACCENT_COLORS[accent] ?? ACCENT_COLORS.blue;
}

function widgetAccentColor(layoutSettings, interfaceSettings) {
  if (layoutSettings?.get_boolean('style-use-custom-accent')) {
    const custom = layoutSettings.get_string('style-accent-color');

    if (custom) {
      return custom;
    }
  }

  return accentColor(interfaceSettings);
}

function darkStyleEnabled(settings) {
  return settings?.get_string('color-scheme') === 'prefer-dark';
};

function colorToRgba(color, alpha) {
  let r = 36, g = 36, b = 36;
  const hex = String(color ?? '').trim().replace('#', '');

  if (/^([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex)) {
    const expanded = hex.length === 3
      ? hex.split('').map(ch => ch + ch).join('')
      : hex;
    r = parseInt(expanded.slice(0, 2), 16);
    g = parseInt(expanded.slice(2, 4), 16);
    b = parseInt(expanded.slice(4, 6), 16);
  } else if (/^rgba?\(/.test(color)) {
    const match = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (match) {
      r = Number(match[1]);
      g = Number(match[2]);
      b = Number(match[3]);
    }
  }

  return `rgba(${r}, ${g}, ${b}, ${Number(alpha).toFixed(3)})`;
};

function snap(value) {
  return Math.round(value / GRID_SIZE) * GRID_SIZE;
};

// Resolve the pixel rect of a widget from its layout entry (size key, x, y).
// Size keys look up WIDGET_SIZE_SHAPES for [columns, rows, family]; the family
// picks the base cell size, so "2x1 compact" and "2x1" can differ in height.
function sizeForWidget(widget, gap) {
  const key = widget.size && WIDGET_SIZE_KEYS.has(widget.size)
    ? widget.size
    : defaultSizeKeyFor(widget.type);
  const [cols, rows, family] = WIDGET_SIZE_SHAPES[key];
  const base = WIDGET_CELL_SIZES[family];

  // Rectangular cell support (COMPACT_FAMILY)
  if (typeof base === 'object') {
    return [
      cols * base.width + (cols - 1) * gap,
      rows * base.height + (rows - 1) * gap
    ];
  }

  return [cols * base + (cols - 1) * gap, rows * base + (rows - 1) * gap];
};

function rectForWidget(widget, gap) {
  const [width, height] = sizeForWidget(widget, gap);

  return {
    x: widget.x,
    y: widget.y,
    width,
    height,
  };
};

function unionOfMonitors(monitors) {
  if (!monitors?.length) {
    return {x: 0, y: 0, width: 0, height: 0};
  };

  const left = Math.min(...monitors.map(m => m.x));
  const top = Math.min(...monitors.map(m => m.y));
  const right = Math.max(...monitors.map(m => m.x + m.width));
  const bottom = Math.max(...monitors.map(m => m.y + m.height));

  return {x: left, y: top, width: right - left, height: bottom - top};
};

class WidgetController {
  constructor(extension) {
    this._extension = extension;
    this._active = false;
    this._widgets = [];
    this._views = new Map();
    this._dbusSignalIds = [];
    this._debounceTimers = {};
    this._pendingAppearance = {rebuild: false, refresh: false};
    this._dragSafetyId = 0;
    this._raiseIdleId = 0;
    this._pinEditSyncId = 0;
    this._pinSyncId = 0;
    this._pinStyleIdleId = 0;
    this._layerStackDirty = false;
    this._layerSignals = [];
    this._editMode = false;
    this._dragActor = null;
    this._dragGrab = null;
    this._layerX = null;
    this._layerY = null;
    this._layoutParseFailed = false;
    this._needsLayoutPersist = false;
    this._pendingRepack = false;
    this._eventsClient = new CalendarWidget.CalendarEventsClient();
    this._lastAppLaunchAt = 0;
    this._suppressAppClickUntil = 0;
    this._indicator = null;
    this._workspaceIntegration = new WorkspaceIntegration();
    this._layoutSettings = extension.getSettings();
    this._lastStyleMode = this._layoutSettings.get_int('style-mode');
    this._interfaceSettings = new Gio.Settings({schema_id: INTERFACE_SCHEMA});
    // org.gnome.Weather exists only when the GNOME Weather app is installed
    // (e.g. missing on Fedora 45 / GNOME 51): the widget then falls back to
    // the shell's own city list, so the schema is optional.
    const weatherSchema = Gio.SettingsSchemaSource.get_default()
      ?.lookup(WeatherWidget.settingsSchema, true);
    this._weatherSettings = weatherSchema ? new Gio.Settings({settings_schema: weatherSchema}) : null;
    this._weather = null;
    this._weatherLocation = null;
    this._weatherInfo = null;
    this._weatherUpdating = false;
    this._weatherUpdateTime = 0;
    this._fullscreenMonitorId = null;
    this._isFullscreen = false;
    this._animationsPaused = false;
    // Glass is now managed per-widget in _createWidget()
  };

  enable() {
    this._active = true;
    this._widgetGap = this._readWidgetGap();
    this._widgets = this._loadWidgets();
    if (!this._layoutParseFailed) {
      this._saveWidgets();
    };
    // Clear any stale drag flag left behind by a crashed preferences window.
    this._layoutSettings.set_boolean('drag-active', false);
    this._editMode = this._layoutSettings.get_boolean('edit-mode');
    this._layoutSettings.connectObject(
      'changed::layout-json', () => {
        if (this._suppressLayoutRebuild) {
          return;
        };

        const serialized = this._layoutSettings.get_string(LAYOUT_KEY);

        if (serialized === this._lastSavedJson) {
          return;
        };

        // Track the last external write too; otherwise A → B → A is mistaken
        // for our own save when the final value matches an older controller save.
        this._lastSavedJson = serialized;
        const widgets = this._loadWidgets();

        // Leave the current view and the invalid serialized value untouched.
        if (this._layoutParseFailed) {
          return;
        };

        this._widgets = widgets;
        this._rebuildWidgets();
      },
      'changed::edit-mode', () => this.setEditMode(this._layoutSettings.get_boolean('edit-mode')),
      'changed::widget-gap', () => {
        this._widgetGap = this._readWidgetGap();
        // One layout step per slider stop: rebuild the actors with
        // the new gap, lay them out with animation, and save the result.
        this._debounce('gap-rebuild', () => {
          this._rebuildWidgets();
          this._resolveLayout(null, true, !this._layoutParseFailed);
        }, 200);
      },
      'changed::photo-size', () => this._scheduleAppearance('refresh'),
      'changed::photos-slideshow-dir', () => this._restartPhotoSlideshows(),
      'changed::photos-slideshow-interval', () => this._restartPhotoSlideshows(),
      'changed::battery-icon-size', () => this._scheduleAppearance('refresh'),
      'changed::battery-slot-count', () => this._scheduleAppearance('refresh'),
      'changed::battery-show-percent', () => this._scheduleAppearance('refresh'),
      'changed::battery-use-accent-color', () => this._scheduleAppearance('refresh'),
      'changed::arrange-widgets', () => this._onArrangeRequested(),
      'changed::edit-mode-binding', () => this._registerEditModeBinding(),
      'changed::calendar-weekday-format', () => this._refreshCalendarWeekdays(),
      'changed::calendar-use-accent-color', () => this._refreshCalendarWeekdays(),
      // First day of the week / events lookahead re-render the calendar
      // cards in place, so the change is visible without reloading.
      'changed::calendar-first-day', () => this._scheduleAppearance('refresh'),
      'changed::calendar-lookahead', () => this._scheduleAppearance('refresh'),
      'changed::calendar-show-page-dots', () => this._scheduleAppearance('refresh'),
      'changed::calendar-hide-date-many-events', () => this._scheduleAppearance('refresh'),
      'changed::page-indicator-style', () => this._scheduleAppearance('refresh'),
      'changed::calendar-page-indicator-accent', () => this._scheduleAppearance('refresh'),
      'changed::system-show-page-dashes', () => this._scheduleAppearance('refresh'),
      'changed::system-page-indicator-accent', () => this._scheduleAppearance('refresh'),
      // Re-render the weather cards in place so the temperature flips between
      // accent and neutral text color the moment the toggle flips.
      'changed::weather-use-accent-color', () => this._refreshWeatherViews(),
      'changed::weather-show-page-dots', () => this._refreshWeatherViews(),
      'changed::weather-page-indicator-accent', () => this._refreshWeatherViews(),
      'changed::digitalclock-hour-format', () => this._scheduleAppearance('refresh'),
      'changed::digitalclock-show-seconds', () => this._scheduleAppearance('refresh'),
      'changed::digitalclock-show-ampm', () => this._scheduleAppearance('refresh'),
      'changed::digitalclock-smooth-seconds', () => this._scheduleAppearance('refresh'),
      'changed::clock-smooth-seconds', () => this._scheduleAppearance('refresh'),
      'changed::github-use-green', () => this._scheduleAppearance('refresh'),
      'changed::github-username', () => this._scheduleAppearance('refresh'),
      'changed::binaryclock-use-accent-color', () => this._scheduleAppearance('refresh'),
      'changed::quicktoggles-items', () => this._scheduleAppearance('refresh'),
      'changed::quicktoggles-use-accent-color', () => this._scheduleAppearance('refresh'),
      'changed::style-border-radius', () => this._scheduleAppearance('rebuild'),
      'changed::style-border-width', () => this._scheduleAppearance('rebuild'),
      'changed::style-background', () => this._scheduleAppearance('rebuild'),
      'changed::style-background-gradient', () => this._scheduleAppearance('rebuild'),
      'changed::style-border-color', () => this._scheduleAppearance('rebuild'),
      'changed::style-shadow', () => this._scheduleAppearance('rebuild'),
      'changed::style-widget-opacity', () => this._scheduleAppearance('rebuild'),
      'changed::style-use-custom-accent', () => this._scheduleAppearance('rebuild'),
      'changed::style-accent-color', () => this._scheduleAppearance('rebuild'),
      'changed::style-mode', () => {
        // Glass only carries over the look of the style it was switched
        // from (Solid colour / Gradient), never leftovers from earlier use.
        const mode = this._layoutSettings.get_int('style-mode');
        if (mode === 0 && this._lastStyleMode !== 0)
          this._layoutSettings.set_int('glass-follow', this._lastStyleMode === 2 ? 2 : 1);
        this._lastStyleMode = mode;
        this._scheduleAppearance('rebuild');
      },
      'changed::widget-tint', () => this._scheduleAppearance('rebuild'),
      'changed::widget-tint-custom', () => this._scheduleAppearance('rebuild'),
      'changed::widget-tint-use-accent', () => this._scheduleAppearance('rebuild'),
      'changed::appearance', () => this._scheduleAppearance('rebuild'),
      // Glass parameters can be updated in place without rebuilding widgets.
      // These changes sync the glass backdrop immediately for live slider feedback.
      'changed::glass-lens-pct', () => this._updateAllGlassParams(),
      'changed::refract-thickness', () => this._updateAllGlassParams(),
      'changed::refract-ior-x100', () => this._updateAllGlassParams(),
      'changed::refract-scale', () => this._updateAllGlassParams(),
      'changed::chroma-strength-pct', () => this._updateAllGlassParams(),
      'changed::tint-alpha-pct', () => this._updateAllGlassParams(),
      'changed::spec-strength-pct', () => this._updateAllGlassParams(),
      'changed::blur-radius-px', () => this._updateAllGlassParams(),
      'changed::glass-adaptive', () => this._updateAllGlassParams(),
      'changed::tint-dark-card', () => this._updateAllGlassParams(),
      'changed::glass-carry-over', () => this._scheduleAppearance('rebuild'),
      'changed::use-custom-widget-theme', () => this._scheduleAppearance('rebuild'),
      'changed::use-same-theme-for-both', () => this._scheduleAppearance('rebuild'),
      'changed::widget-theme-unified', () => this._scheduleAppearance('rebuild'),
      'changed::widget-theme-for-light', () => this._scheduleAppearance('rebuild'),
      'changed::widget-theme-for-dark', () => this._scheduleAppearance('rebuild'),
      'changed::drag-active', () => this._onDragActiveChanged(),
      'changed::show-panel-icon', () => this._syncPanelIcon(),
      this
    );
    this._createIndicator();
    // Hidden .desktop entries so the GTK editor windows get a proper name in
    // the top bar (the shell app cache needs ~5 s to see new files, so do it
    // now, not when a window opens).
    registerAppEntry('org.gnome.shell.extensions.desktop_widgets_r3nhick.NotesEditor', _('Quick Notes'), 'accessories-text-editor');
    registerAppEntry('org.gnome.shell.extensions.desktop_widgets_r3nhick.PagesEditor', _('Widget pages'), 'view-paged-symbolic');
    this._createLayer();
    this._rebuildWidgets();

    // A layout saved before the new size formula is repacked once,
    // after the layer and actors already exist.
    if (this._pendingRepack) {
      this._pendingRepack = false;
      this._resolveLayout(null, false, true);
    };

    this._registerEditModeBinding();
    this._workspaceIntegration.enable(this._layer);
    global.stage.connectObject(
      'captured-event', (_stage, event) => this._handleAppClickEvent(event),
      this
    );
    global.stage.connectObject(
      'captured-event', (_stage, event) => this._onStageEventForMenu(event),
      this
    );

    this._interfaceSettings.connectObject(
      'changed::color-scheme', () => this._rebuildWidgets(),
      'changed::accent-color', () => this._rebuildWidgets(),
      this
    );

    this._weatherSettings?.connectObject('changed::locations', () => {
      if (!this._hasWeatherWidget()) {
        return;
      };

      this._weather = null;
      this._weatherUpdateTime = 0;
      this._refreshWeather(true);
      this._refreshWeatherViews();
    }, this);

    this._watchBatteryChanges();

    this._batteryDevicesUnsubscribe = BatteryWidget.onBatteryDevicesChanged(() => {
      this._debounce('battery', () => this._refreshBatteryViews(), 100);
    });

    // Track fullscreen windows to pause animations
    this._fullscreenMonitorId = global.display.connectObject(
      'window-created', () => this._debounce('fullscreen-check', () => this._checkFullscreen(), 100),
      'restacked', () => this._debounce('fullscreen-check', () => this._checkFullscreen(), 100),
      this
    );
    
    global.workspace_manager.connectObject(
      'active-workspace-changed', () => this._checkFullscreen(),
      this
    );

    this._layoutSettings.connectObject(
      'changed::pause-animations-fullscreen', () => this._checkFullscreen(),
      this
    );

    // Check fullscreen state on startup
    this._checkFullscreen();

    if (this._layoutSettings.get_boolean('arrange-widgets')) {
      this._onArrangeRequested();
    };

    Main.layoutManager.connectObject(
      'monitors-changed', () => this._syncLayerGeometry(),
      this
    );

    // Glass after login: the extension is enabled while the shell is still
    // starting up (wallpapers loading, the layer not yet in its final
    // place), and the glass panes built then could stay empty — the widgets
    // showed as plain transparent cards until Glass was toggled. Rebuild
    // once the startup has finished (the same path the toggle takes), and
    // re-sync every pane a few seconds later as a backstop.
    if (Main.layoutManager._startingUp) {
      this._startupCompleteId = Main.layoutManager.connect('startup-complete', () => {
        Main.layoutManager.disconnect(this._startupCompleteId);
        this._startupCompleteId = 0;
        if (this._layoutSettings?.get_int('style-mode') !== 1)
          this._rebuildWidgets();
      });
    };
    this._glassResyncId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 4, () => {
      this._glassResyncId = 0;
      this._resyncAllGlass();
      return GLib.SOURCE_REMOVE;
    });
  };

  // One-shot timers/idles that must not outlive the extension: tracked and
  // removed in destroy(). The callback may return GLib.SOURCE_CONTINUE.
  _later(delayMs, callback, {idle = false} = {}) {
    if (!this._laterSources)
      this._laterSources = new Set();
    const wrapped = () => {
      const result = callback();
      if (result !== GLib.SOURCE_CONTINUE)
        this._laterSources?.delete(id);
      return result ?? GLib.SOURCE_REMOVE;
    };
    const id = idle
      ? GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, wrapped)
      : GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, wrapped);
    this._laterSources.add(id);
    return id;
  };

  destroy() {
    this._active = false;
    for (const proc of this._pagesWindows?.values() ?? [])
      try { proc.force_exit(); } catch (_e) { /* process may already be gone */ }
    this._pagesWindows = null;
    // Glass is now destroyed automatically with widget actors
    if (this._startupCompleteId) {
      Main.layoutManager.disconnect(this._startupCompleteId);
      this._startupCompleteId = 0;
    };
    if (this._glassResyncId) {
      GLib.source_remove(this._glassResyncId);
      this._glassResyncId = 0;
    };
    
    this._eventsClient?.destroy();
    this._eventsClient = null;
    this._workspaceIntegration.destroy();

    this._batteryDevicesUnsubscribe?.();
    this._batteryDevicesUnsubscribe = null;

    // Clean up fullscreen subscriptions
    if (this._fullscreenMonitorId) {
      global.display.disconnectObject(this);
      global.workspace_manager.disconnectObject(this);
      this._fullscreenMonitorId = null;
    }
    // Module-level pause flags outlive disable(): reset them so a re-enable
    // does not start with frozen animations.
    if (this._animationsPaused) {
      this._animationsPaused = false;
      this._setWidgetAnimationsPaused(false);
    }

    for (const id of this._laterSources ?? [])
      GLib.source_remove(id);
    this._laterSources = null;

    if (this._dragGuides) {
      for (const guide of this._dragGuides) {
        if (!isActorDestroyed(guide))
          guide.destroy();
      }
    }
    this._dragGuides = null;

    for (const record of Object.values(this._debounceTimers)) {
      if (record?.id) GLib.source_remove(record.id);
    }
    this._debounceTimers = {};

    if (this._dragSafetyId) {
      GLib.source_remove(this._dragSafetyId);
      this._dragSafetyId = 0;
    };

    if (this._raiseIdleId) {
      GLib.source_remove(this._raiseIdleId);
      this._raiseIdleId = 0;
    };

    if (this._pinEditSyncId) {
      GLib.source_remove(this._pinEditSyncId);
      this._pinEditSyncId = 0;
    };

    if (this._pinSyncId) {
      GLib.source_remove(this._pinSyncId);
      this._pinSyncId = 0;
    };

    if (this._pinStyleIdleId) {
      GLib.source_remove(this._pinStyleIdleId);
      this._pinStyleIdleId = 0;
    };

    global.stage.disconnectObject(this);
    Main.layoutManager.disconnectObject(this);
    this._unregisterEditModeBinding();
    this._layoutSettings.disconnectObject(this);
    this._interfaceSettings.disconnectObject(this);
    this._weatherSettings?.disconnectObject(this);

    for (const id of this._dbusSignalIds) {
      Gio.DBus.system.signal_unsubscribe(id);
    };

    this._dbusSignalIds = [];

    this._cancelActiveDrag();

    this._editModeMenuItem?.destroy();
    this._indicator?.destroy();
    this._indicator = null;
    this._editModeMenuItem = null;

    this._stopWeatherTimer();
    this._clearWeatherInfo();

    this._destroyLayer();
    this._layoutSettings = null;
    this._interfaceSettings = null;
    this._weatherSettings = null;
    this._extension = null;
  };

  // Debounce by key: only the last call within `delay` runs its callback.
  // Used for bursts of GSettings changes / window events that should trigger
  // a single rebuild. Timers are tracked in _debounceTimers and removed in
  // destroy() so nothing fires after disable().
  _debounce(key, callback, delay = 200) {
    if (this._debounceTimers[key]) {
      GLib.source_remove(this._debounceTimers[key].id);
    }

    const record = {since: Date.now(), id: 0};
    record.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
      // Clear BEFORE running: a callback that re-debounces the same key
      // must keep its new record (clearing after it orphaned that timer),
      // and a throwing callback must not leave a dead source id behind
      // (the next source_remove would hit a removed source).
      if (this._debounceTimers[key] === record)
        this._debounceTimers[key] = 0;
      try {
        callback();
      } catch (e) {
        warn('debounce', `Deferred '${key}' failed: ${e}`);
      };
      return GLib.SOURCE_REMOVE;
    });
    this._debounceTimers[key] = record;
  };

  _scheduleAppearance(kind) {
    if (this._layoutSettings.get_boolean('drag-active')) {
      this._pendingAppearance[kind] = true;
      return;
    }

    this._debounce(kind, () => {
      this._pendingAppearance[kind] = false;
      if (kind === 'rebuild') {
        this._rebuildWidgets();
      } else {
        this._refreshWidgets();
      };
    }, 200);
  };

  _onDragActiveChanged() {
    if (this._layoutSettings.get_boolean('drag-active')) {
      // Slider grabbed: drop anything already scheduled, wait for release.
      for (const kind of ['rebuild', 'refresh']) {
        const record = this._debounceTimers[kind];
        if (record?.id) GLib.source_remove(record.id);
        this._debounceTimers[kind] = 0;
        this._pendingAppearance[kind] = false;
      };

      // Safety net: if the preferences window dies mid-drag the flag could
      // stick forever, so clear it after an implausibly long hold.
      if (this._dragSafetyId) GLib.source_remove(this._dragSafetyId);
      this._dragSafetyId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 120, () => {
        this._dragSafetyId = 0;
        if (this._layoutSettings.get_boolean('drag-active')) {
          this._layoutSettings.set_boolean('drag-active', false);
        };
        return GLib.SOURCE_REMOVE;
      });
      return;
    };

    if (this._dragSafetyId) {
      GLib.source_remove(this._dragSafetyId);
      this._dragSafetyId = 0;
    };

    // Handle released: flush any appearance change made during the drag.
    for (const kind of ['rebuild', 'refresh']) {
      if (this._pendingAppearance[kind]) {
        this._scheduleAppearance(kind);
      };
    };
  };

  _createIndicator() {
    if (!this._layoutSettings.get_boolean('show-panel-icon')) {
      return;
    };

    this._indicator = new PanelMenu.Button(0.0, _('Desktop Widgets'));
    this._indicator.add_child(new St.Icon({
      icon_name: 'view-grid-symbolic',
      style_class: 'system-status-icon',
    }));

    const editItem = new PopupMenu.PopupSwitchMenuItem(_('Edit Mode'), this._editMode);
    editItem.connectObject('toggled', (_item, state) => {
      this._layoutSettings.set_boolean('edit-mode', state);
    }, this);

    this._editModeMenuItem = editItem;
    this._indicator.menu.addMenuItem(editItem);
    this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    const addWidgetsItem = new PopupMenu.PopupMenuItem(_('Add Widgets'));
    addWidgetsItem.connectObject('activate', () => {
      this._layoutSettings.set_boolean('open-widget-picker', true);
      this._extension.openPreferences();
    }, this);
    this._indicator.menu.addMenuItem(addWidgetsItem);

    this._indicator.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    const arrangeItem = new PopupMenu.PopupMenuItem(_('Arrange Widgets'));
    arrangeItem.connectObject('activate', () => {
      this._layoutSettings.set_boolean('arrange-widgets', true);
    }, this);
    this._indicator.menu.addMenuItem(arrangeItem);

    Main.panel.addToStatusArea(this._extension.uuid, this._indicator);
  };

  _syncPanelIcon() {
    const shouldShow = this._layoutSettings.get_boolean('show-panel-icon');

    if (shouldShow && !this._indicator) {
      this._createIndicator();
    } else if (!shouldShow && this._indicator) {
      this._indicator.destroy();
      this._indicator = null;
      this._editModeMenuItem = null;
    };
  };

  _updatePanelEditModeState() {
    if (this._editModeMenuItem && !this._editModeMenuItem.is_destroyed?.()) {
      this._editModeMenuItem.setToggleState(this._editMode);
    };
  };

  _parseWidgets(serialized) {
    const fallbackGap = this._widgetGap ?? WIDGET_GAP;
    let parsed;
    try {
      parsed = JSON.parse(serialized);
    } catch (e) {
      this._preserveInvalidLayout(serialized, `Failed to parse widget layout: ${e.message}`);
      return null;
    }

    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.widgets)) {
      this._preserveInvalidLayout(serialized, 'Widget layout must contain a widgets array');
      return null;
    };

    const widgetIds = new Set();
    for (const widget of parsed.widgets) {
      if (!widget || typeof widget !== 'object' || Array.isArray(widget) ||
          !widget.id || !String(widget.id).trim() ||
          typeof widget.type !== 'string' || !widget.type.trim()) {
        this._preserveInvalidLayout(serialized, 'Widget layout contains an invalid widget entry');
        return null;
      };

      if (!WIDGETS.has(widget.type)) {
        this._preserveInvalidLayout(serialized, `Widget layout contains unknown type: ${widget.type}`);
        return null;
      };

      const id = String(widget.id);
      if (widgetIds.has(id)) {
        this._preserveInvalidLayout(serialized, `Widget layout contains duplicate id: ${id}`);
        return null;
      };

      widgetIds.add(id);
    };

    const widgets = parsed.widgets
      .filter(widget => widget.id && widget.type)
      .map(widget => {
        const widgetModule = WIDGETS.get(widget.type);
        const fallback = defaultSizeKeyFor(widget.type);
        const saved = String(widget.size ?? '');
        const supported = widgetModule?.supportedSizes ?? [];
        const size = WIDGET_SIZE_KEYS.has(saved) && (supported.length === 0 || supported.includes(saved))
          ? saved
          : fallback;

        return {
          id: String(widget.id),
          type: String(widget.type),
          size,
          x: Number.isFinite(widget.x) ? widget.x : 24,
          y: Number.isFinite(widget.y) ? widget.y : 80,
          data: widget.data && typeof widget.data === 'object' ? widget.data : {},
          // Widget-in-widget pages: {type, key, data} — added pages hang
          // below the primary one (widgets/widgetStack.js). Types are
          // re-validated there on every load; a stale type simply drops.
          stack: Array.isArray(widget.stack)
            ? widget.stack
              .filter(entry => entry && WIDGETS.has(String(entry?.type)))
              .slice(0, STACK_PAGE_LIMIT)
              .map(entry => {
                // The page size is validated against the host's slot shape:
                // a stacked page equals its host or is smaller, never larger.
                const [hostCols, hostRows] = WIDGET_SIZE_SHAPES[size] ?? [1, 1];
                const entryShape = WIDGET_SIZE_SHAPES[String(entry.size ?? '')];
                const pageSize = entryShape && entryShape[0] <= hostCols && entryShape[1] <= hostRows
                  ? String(entry.size)
                  : null;

                return {
                  type: String(entry.type),
                  key: String(entry.key ?? Math.random().toString(36).slice(2, 9)),
                  data: entry.data && typeof entry.data === 'object' ? entry.data : {},
                  size: pageSize,
                  // Migration: old entries without side default to 'below'
                  side: entry.side === 'above' || entry.side === 'below' ? entry.side : 'below',
                };
              })
            : [],
          pinned: !!widget.pinned,
          // Background gradient override: 'none' = off for this widget,
          // a spec = own gradient, absent = the global one.
          ...(widget.background === 'none' || parseGradient(widget.background)
            ? {background: widget.background === 'none' ? 'none' : parseGradient(widget.background)}
            : {}),
        };
    });

    const savedVersion = parsed.version ?? 1;

    if (savedVersion !== LAYOUT_VERSION) {
      // The primary-monitor shift was already applied on path 1 -> 2, so
      // apply it again only for versionless layouts and version 1.
      if (savedVersion === 1) {
        const union = unionOfMonitors(effectiveMonitors());
        const primary = Main.layoutManager.primaryMonitor;

        if (primary && union.width && union.height) {
          const dX = primary.x - union.x;
          const dY = primary.y - union.y;

          for (const widget of widgets) {
            widget.x += dX;
            widget.y += dY;
          };
        };
      };

      this._needsLayoutPersist = true;
      // A repack is only possible once the layer and widgets exist,
      // so enable() consumes this flag after the first rebuild.
      this._pendingRepack = true;
    };

    return widgets;
  };

  _loadWidgets() {
    const serialized = this._layoutSettings.get_string(LAYOUT_KEY);
    this._layoutParseFailed = false;
    const parsedWidgets = serialized ? this._parseWidgets(serialized) : []; // Start with empty desktop

    if (this._layoutParseFailed) {
      return cloneDefaultWidgets(this._widgetGap ?? WIDGET_GAP);
    };

    const widgets = parsedWidgets;

    if (this._needsLayoutPersist) {
      this._widgets = widgets;
      this._saveWidgets();
      this._needsLayoutPersist = false;
    };

    return widgets;
  };

  _preserveInvalidLayout(serialized, reason) {
    this._layoutParseFailed = true;
    warn('layout-invalid', reason);

    try {
      if (this._layoutSettings.get_string(LAYOUT_BACKUP_KEY) !== serialized) {
        this._layoutSettings.set_string(LAYOUT_BACKUP_KEY, serialized);
      };
    } catch (error) {
      warn('layout-backup', `Could not save invalid layout backup: ${error.message}`);
    };
  };

  _saveWidgets() {
    try {
      // _lastSavedJson is set before writing so that the changed::layout-json
      // handler recognizes its own write and does not rebuild the widgets.
      this._lastSavedJson = layoutJson(this._widgets);
      this._layoutSettings.set_string(LAYOUT_KEY, this._lastSavedJson);
      this._layoutParseFailed = false;
    } catch (e) {
      logError(e, 'desktop-widgets: _saveWidgets failed');
      throw e;
    }
  };

  _clearViews() {
    for (const view of this._views.values()) {
      const sizeMenuToDestroy = view.sizeMenu;
      view.sizeMenu = null; // the button's destroy handler must not destroy it twice
      sizeMenuToDestroy?.destroy();
      this._destroyContextMenu(view);
      view.actor.disconnectObject(this);
    };

    this._views.clear();
  };

  _checkFullscreen() {
    const enabled = this._layoutSettings?.get_boolean('pause-animations-fullscreen') ?? true;
    if (!enabled) {
      if (this._animationsPaused) {
        this._resumeAnimations();
      }
      return;
    }

    const workspace = global.workspace_manager.get_active_workspace();
    const windows = workspace.list_windows();
    const hasFullscreen = windows.some(win => win.is_fullscreen());

    if (hasFullscreen && !this._animationsPaused) {
      this._pauseAnimations();
    } else if (!hasFullscreen && this._animationsPaused) {
      this._resumeAnimations();
    }
  }

  _pauseAnimations() {
    this._animationsPaused = true;

    // 🚨 AGGRESSIVE FULLSCREEN OPTIMIZATION
    // Stop every widget and timer completely

    // Screen time is intentionally NOT paused here: a fullscreen video or a
    // fullscreen app is real screen time, and the old pause dropped it from
    // the totals and stalled the live chart until unpause.

    // 1. Pause SystemMonitor polling
    try {
      if (SystemWidget && SystemWidget.monitor)
        SystemWidget.monitor.pausePolling();
    } catch (e) {
      warn('system-monitor', `Failed to pause SystemMonitor: ${e}`);
    }

    // 2. Pause every animated widget. Views never carried a widgetInstance,
    // so the old per-view pause() loop was a no-op; widget modules expose a
    // module-level setAnimationsPaused() hook instead.
    this._setWidgetAnimationsPaused(true);
  }

  _setWidgetAnimationsPaused(paused) {
    for (const widgetModule of WIDGET_MODULES) {
      if (typeof widgetModule.setAnimationsPaused !== 'function')
        continue;
      try {
        widgetModule.setAnimationsPaused(paused);
      } catch (e) {
        warn(paused ? 'widget-pause' : 'widget-resume', `Failed to ${paused ? 'pause' : 'resume'} widget ${widgetModule.type}: ${e}`);
      }
    }
  }

  _resumeAnimations() {
    this._animationsPaused = false;

    // 🚨 AGGRESSIVE FULLSCREEN OPTIMIZATION
    // Restore every widget and timer

    // Screen time never paused on fullscreen (see _pauseAnimations):
    // tracking continues across fullscreen sessions.

    // 1. Resume SystemMonitor polling
    try {
      if (SystemWidget && SystemWidget.monitor)
        SystemWidget.monitor.resumePolling();
    } catch (e) {
      warn('system-monitor', `Failed to resume SystemMonitor: ${e}`);
    }

    // 2. Resume every animated widget
    this._setWidgetAnimationsPaused(false);
  }

  _destroyLayer() {
    for (const [object, id] of this._layerSignals.splice(0)) {
      try { object.disconnect(id); } catch (_error) { /* already disconnected */ }
    }
    this._layerStackDirty = false;

    if (this._raiseIdleId) {
      GLib.source_remove(this._raiseIdleId);
      this._raiseIdleId = 0;
    };

    this._workspaceIntegration.setSource(null);
    this._cancelActiveDrag();
    this._clearViews();
    const layer = this._layer;
    this._layer = null;
    layer?.destroy();
  };

  _createLayer() {
    const backgroundGroup = Main.layoutManager._backgroundGroup;

    if (!backgroundGroup) {
      warn('background-group-missing', 'Could not find GNOME Shell background group');
      return;
    };

    this._destroyLayer();

    this._layer = new St.Widget({
      style_class: 'widget-layer',
      reactive: false,
      x_expand: true,
      y_expand: true,
    });

    const layer = this._layer;
    layer.connect('destroy', () => {
      if (this._layer !== layer)
        return;
      this._layer = null;
      this._workspaceIntegration.setSource(null);
      if (this._active) {
        this._later(0, () => {
          if (this._active && !this._layer) {
            this._createLayer();
            this._rebuildWidgets();
          }
          return GLib.SOURCE_REMOVE;
        }, {idle: true});
      }
    });
    backgroundGroup.add_child(layer);
    this._keepLayerAboveDesktopIcons(backgroundGroup);
    this._syncLayerGeometry();
    this._workspaceIntegration.setSource(this._layer);
  };

  _isDingWindow(metaWindow) {
    if (!metaWindow) {
      return false;
    };

    // DING's desktop window is titled like "@!0,0;BDHF",this will identify them
    if ((metaWindow.get_title() ?? '').startsWith('@!')) {
      return true;
    };

    const appId = metaWindow.get_gtk_application_id() ?? '';
    const wmClass = metaWindow.get_wm_class() ?? '';
    const dingToken = /(^|[._-])ding($|[._-])/i;

    if (!dingToken.test(appId) && !dingToken.test(wmClass)) {
      return false;
    };

    // DING's dialog properties such as file finding is a part of the
    // same App ID as DING,causing the widgets to
    // teleport over some apps when those properties are called
    // This patch is for fixing them and it is not guaranteed to fix it
    // This patch is still experimental,please report any problems you can find :3
    const monitorIndex = metaWindow.get_monitor();

    if (monitorIndex < 0) {
      return false;
    };

    const rect = metaWindow.get_frame_rect();
    const monitor = global.display.get_monitor_geometry(monitorIndex);

    return rect.width >= monitor.width * 0.9 && rect.height >= monitor.height * 0.9;
  };

  _placeLayerAboveDesktopIcons() {
    const layer = this._layer;
    const windowGroup = global.window_group;
    const backgroundGroup = Main.layoutManager._backgroundGroup;

    if (!layer || !windowGroup || !backgroundGroup) {
      return;
    };

    let topDing = null;

    for (const child of windowGroup.get_children()) {
      if (child !== layer && this._isDingWindow(child.meta_window)) {
        topDing = child;
      };
    };

    const target = topDing ? windowGroup : backgroundGroup;
    const reparented = layer.get_parent() !== target;

    if (reparented) {
      layer.get_parent()?.remove_child(layer);
      target.add_child(layer);
    };

    target.set_child_above_sibling(layer, topDing);

    // Moving the layer between the background group and the window group
    // (a desktop-icons or live-wallpaper window such as DING or Hanabi
    // showing up a few seconds after login) leaves the glass panes built
    // before the move painting nothing: the widgets turn into bare
    // transparent cards until Glass is toggled. Rebuild them in their new
    // parent — the same path the Glass toggle takes.
    if (reparented && this._layoutSettings?.get_int('style-mode') !== 1)
      this._scheduleAppearance('rebuild');
  };

  _keepLayerAboveDesktopIcons(_backgroundGroup) {
    const markDirty = () => {
      this._layerStackDirty = true;

      if (!this._raiseIdleId) {
        this._raiseIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
          this._raiseIdleId = 0;
          this._layerStackDirty = false;
          this._placeLayerAboveDesktopIcons();

          return GLib.SOURCE_REMOVE;
        });
      };
    };

    const track = (object, signal, callback) => {
      this._layerSignals.push([object, object.connect(signal, callback)]);
    };
    track(global.window_group, 'child-added', markDirty);
    track(global.window_group, 'child-removed', markDirty);
    track(global.display, 'restacked', markDirty);
    track(global.stage, 'before-update', () => {
      if (!this._layerStackDirty) {
        return;
      };

      this._layerStackDirty = false;
      this._placeLayerAboveDesktopIcons();
    });

    markDirty();
  };

  _syncLayerGeometry() {
    const monitors = effectiveMonitors();
    const union = unionOfMonitors(monitors);

    if (!this._layer || !union.width || !union.height) {
      return;
    };

    const oldX = this._layerX;
    const oldY = this._layerY;

    if (oldX !== null && oldY !== null && this._widgets.length) {
      const dX = oldX - union.x;
      const dY = oldY - union.y;

      for (const widget of this._widgets) {
        widget.x += dX;
        widget.y += dY;
      };
    };

    this._layerX = union.x;
    this._layerY = union.y;
    this._layer.set_position(union.x, union.y);
    this._layer.set_size(union.width, union.height);

    for (const view of this._views.values()) {
      this._animateWidget(view.widget, false);
    };

    this._resolveLayout(null, false, !this._layoutParseFailed);

    // The layer moved: every glass pane's stage rect (and the wallpaper
    // slice it shows) moved with it.
    this._resyncAllGlass();

    this._workspaceIntegration.queueSync();
  };

  // Effective light/dark palette for widget content. The custom widget theme
  // (when enabled) wins over the glass appearance setting.
  // The active macOS-style tint ({id, color, ...}) or null.
  _tint() {
    const s = this._layoutSettings;
    // 'Use accent color': the custom accent (Widget Styling) when it is
    // on, otherwise the system accent — the same colour widgets use.
    if (s.get_boolean('widget-tint-use-accent'))
      return {id: 'accent', label: 'Accent', color: widgetAccentColor(s, this._interfaceSettings)};
    return resolveTint(s);
  };

  // Tinted widgets are re-coloured to one colour on a dark tile (the shader
  // in lib/glass.js); attached to a widget's BODY, so the card itself (its
  // tile background and rim) is not recoloured.
  _applyTint(actor, type, tint = this._tint()) {
    if (!actor || isActorDestroyed(actor))
      return;
    const old = actor.get_effect('dw-tint');
    if (old)
      actor.remove_effect(old);
    if (!tint || !TintEffect || type === 'photos')
      return;
    try {
      const effect = new TintEffect();
      effect.setColor(tint.color);
      actor.add_effect_with_name('dw-tint', effect);
    } catch (error) {
      warn('tint-failed', `Tint effect failed: ${error.message}`);
    };
  };

  _widgetDark() {
    // The tinted look is always dark, like macOS's tinted widgets.
    if (this._tint())
      return true;

    const systemDark = darkStyleEnabled(this._interfaceSettings);

    if (!this._layoutSettings.get_boolean('use-custom-widget-theme')) {
      const appearance = this._layoutSettings.get_int('appearance');
      if (appearance === 0)
        return true;
      if (appearance === 1)
        return false;
      return systemDark;
    }

    const useSameForBoth = this._layoutSettings.get_boolean('use-same-theme-for-both');
    const themeChoice = useSameForBoth
      ? this._layoutSettings.get_string('widget-theme-unified')
      : (systemDark
        ? this._layoutSettings.get_string('widget-theme-for-dark')
        : this._layoutSettings.get_string('widget-theme-for-light'));

    return themeChoice === 'dark';
  };

  _gnomeTheme() {
    const dark = this._widgetDark();
    const isGlass = this._layoutSettings.get_int('style-mode') === 0;
    const backgroundSetting = this._layoutSettings.get_string('style-background');
    const borderSetting = this._layoutSettings.get_string('style-border-color');

    // Keep theme.background a real colour: nested panels in some widgets use
    // it for their own fills. The root actor is made transparent separately
    // in _styleForWidget when glass is active.
    // Tinted: the card is a Tahoe icon tile (dark grey lit from above, a
    // faint light rim); the content is recoloured by the tint shader.
    const tint = this._tint();
    const tile = tint ? (tint.tile ?? TINT_TILE) : null;
    const background = backgroundSetting
      || (tint ? tile[1] : (dark ? '#242424' : '#ffffff'));
    const border = borderSetting || (tint
      ? 'rgba(255, 255, 255, 0.08)'
      : isGlass
        ? (dark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(0, 0, 0, 0.14)')
        : (dark ? '#3d3d3d' : '#deddda'));

    return {
      dark,
      isGlass,
      isSolid: !isGlass,
      accent: tint ? tint.color : widgetAccentColor(this._layoutSettings, this._interfaceSettings),
      tint,
      tile,
      customBackground: !!backgroundSetting,
      background,
      border,
      text: dark ? '#ffffff' : '#241f31',
      muted: dark ? '#c0bfbc' : '#5e5c64',
      radius: this._layoutSettings.get_int('style-border-radius'),
      borderWidth: this._layoutSettings.get_int('style-border-width'),
      shadow: this._layoutSettings.get_string('style-shadow'),
    };
  };

  // The theme a widget's CONTENT is drawn with. Tinted widgets draw in
  // white/grey and the tint shader turns brightness into tint opacity, so
  // accent-coloured parts must be white to come out as the full tint (a dim
  // accent would come out faint) and fills dark so the tile shows through.
  // Cards, borders and the edit UI keep _gnomeTheme() (accent = the tint).
  _contentTheme() {
    const theme = this._gnomeTheme();
    if (!theme.tint)
      return theme;
    return {
      ...theme,
      accent: '#ffffff',
      text: '#ffffff',
      muted: '#a3a3a3',
      background: '#121214',
      border: 'rgba(255, 255, 255, 0.12)',
    };
  };

  _styleForWidget(widget) {
    const widgetModule = WIDGETS.get(widget.type);

    if (!widgetModule?.style) {
      return null;
    };

    const theme = this._gnomeTheme();
    const glassRoot = theme.isGlass && !this._widgetSkipsGlass(widget);
    let styleStr = widgetModule.style(theme);

    // Solid mode must be fully opaque and clipped to its own rounded edges;
    // otherwise the transparent wrapper + nested widget fills create the
    // visible "glass halo" artifacts on the borders and the corners leak.
    const gradientRoot = theme.isSolid && this._widgetUsesBackdrop(widget);
    if (theme.isSolid) {
      // A solid gradient is painted by the glass pane behind the content.
      styleStr += ` background-color: ${gradientRoot ? 'transparent' : theme.background};`;
      styleStr += ` border-radius: ${theme.radius}px;`;
      styleStr += ' overflow: hidden;';
      styleStr += ' box-shadow: none;';
    } else if (glassRoot) {
      // Glass draws its own squircle backdrop behind the widget. Make only the
      // root actor transparent so the blur/refraction shows; nested elements
      // still get their regular theme.background fills.
      styleStr += ' background-color: transparent;';
      styleStr += ` border-radius: ${theme.radius}px;`;
    }

    // The edit-border text color is set here, not in stylesheet.css: there it was
    // hardcoded for the dark theme, so in the light theme widgets lost their
    // text. Modules that set their own color use the same
    // theme.text, so overriding it is safe.
    styleStr += ` color: ${theme.text};`;

    // Apply custom global styles dynamically
    if (theme.radius !== 16) {
      styleStr += ` border-radius: ${theme.radius}px;`;
    } else if (glassRoot) {
      // For glass, always apply border-radius explicitly so CSS and shader match
      styleStr += ` border-radius: ${theme.radius}px;`;
    }
    if (theme.borderWidth !== 1) {
      styleStr += ` border-width: ${theme.borderWidth}px;`;
    }
    // Tinted solid card: the Tahoe icon tile — a top-to-bottom grey
    // gradient with a faint light rim along the top edge.
    const tintTile = theme.tint && theme.isSolid && !theme.customBackground
      && !this._widgetSkipsGlass(widget) && !gradientRoot;
    if (tintTile) {
      styleStr += ' background-gradient-direction: vertical;';
      styleStr += ` background-gradient-start: ${theme.tile[0]};`;
      styleStr += ` background-gradient-end: ${theme.tile[1]};`;
    }

    if (theme.shadow) {
      styleStr += ` box-shadow: ${theme.shadow};`;
    } else if (tintTile) {
      styleStr += ' box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.07);';
    } else if (theme.isGlass) {
      // Glass carries no shadow: the blur is the whole effect, and a shadow
      // only reads as a halo spilling past the widget's own edges. This also
      // cancels the drop shadow stylesheet.css puts on every widget.
      // It must cover widgets that skip the glass backdrop too (a photo):
      // the wrapper clips to its RECTANGLE, so the stylesheet shadow showed
      // up exactly in the rounded corners and the card looked square.
      styleStr += ' box-shadow: none;';
    }

    return styleStr;
  };

  // Stacked pages (widget-in-widget) share the primary's style pipeline so
  // the Glass switch and dark/light theme changes reach them too. The stub
  // mirrors the page record: photos' skip rule reads the entry's own data.
  _styleForStackPage(entry, host = null) {
    const stub = {
      id: host ? `stack-page-${host.type}` : 'stack-page',
      background: host?.background,
      type: entry.type,
      size: entry.size ?? null,
      data: entry.data && typeof entry.data === 'object' ? entry.data : {},
      pinned: true,
    };

    return this._styleForWidget(stub);
  };

  // Builds (or rebuilds after a host resize) the stacked pages of a view.
  _ensureStack(view, startPage = null) {
    if (!view?.box || isActorDestroyed(view.box))
      return;
    const hasPages = Array.isArray(view.widget.stack) && view.widget.stack.some(e => e?.type);
    const [w, h] = view.box.get_size();
    if (view._stackPrism && (!hasPages || view._stackPrism._hostW !== w || view._stackPrism._hostH !== h))
      this._disposeStack(view);
    if (view._stackPrism || !hasPages)
      return;

    try {
      const prism = attachWidgetStack({
        paneRoot: view.actor,
        baseActor: view.box,
        baseGlass: view.glass ?? null,
        widget: view.widget,
        theme: this._gnomeTheme(),
        styleForEntry: entry => this._styleForStackPage(entry, view.widget),
        decorateBody: (body, entry) => this._applyTint(body, entry?.type),
        wantsGlassEntry: entry => this._wantsGlassForStackPage(entry, view.widget),
        glassParams: () => this._glassParamsFor(view.widget),
        queueGlassSync: () => this._queueGlassGeometrySync(view),
        startPage: startPage ?? view._stackStartPage ?? 0,
        pageSizeFor: sizeKey => widgetSizesFor(this._widgetGap ?? WIDGET_GAP)[sizeKey] ?? null,
        renderPage: (record, pageBody, pageRoot) => this._fillWidgetBody(record, pageBody, pageRoot),
        isEditMode: () => this._editMode,
        onStateSaved: () => this._saveWidgets(),
        onPageChange: (page) => {
          view._stackStartPage = page;
          if (this._editMode && view) {
            this._later(50, () => {
              if (this._views.get(view.widget.id) === view)
                this._syncEditControls(view.widget, false);
              return GLib.SOURCE_REMOVE;
            });
          };
        },
      });
      prism._hostW = w;
      prism._hostH = h;
      view._stackPrism = prism;
    } catch (error) {
      warn('stack-attach-failed', `Stack attach failed: ${error.message}`);
    };
  };

  _disposeStack(view) {
    if (!view?._stackPrism)
      return;
    view._stackStartPage = view._stackPrism.getActivePage() ?? 0;
    try {
      view._stackPrism.dispose();
    } catch (_e) {
      // Teardown must not abort the rest of dispose.
    }
    view._stackPrism = null;
  };

  _wantsGlassForStackPage(entry, host = null) {
    const stub = {
      type: entry.type,
      data: entry.data && typeof entry.data === 'object' ? entry.data : {},
      background: host?.background,
    };

    return this._widgetUsesBackdrop(stub);
  };

  _clearWeatherInfo() {
    const info = this._weatherInfo;

    this._weatherInfo = null;
    this._weatherUpdating = false;

    if (info) {
      info.disconnectObject(this);
      info.abort();
    };
  };

  _refreshWeather(force = false) {
    if (!this._hasWeatherWidget()) {
      return;
    };

    const now = Date.now();

    // A fetch that never reported back (stalled request) must not block
    // every later refresh until the next login.
    if (this._weatherUpdating && now - (this._weatherFetchStartedAt ?? 0) > WeatherWidget.fetchTimeoutMs) {
      this._clearWeatherInfo();
      this._weatherUpdateTime = now - WeatherWidget.cacheTtlMs; // due now
    };

    if (this._weatherUpdating && !force) {
      return;
    };

    if (!force && now - this._weatherUpdateTime < WeatherWidget.cacheTtlMs) {
      return;
    };

    const location = WeatherWidget.locationFromSettings(this._weatherSettings);
    const displayName = WeatherWidget.locationNameFromSettings(this._weatherSettings);
    this._weatherLocation = displayName;

    // Retry soon after a failure instead of waiting out the whole TTL.
    const retrySoon = () => {
      this._weatherUpdateTime = Date.now() - WeatherWidget.cacheTtlMs + WeatherWidget.retryMs;
    };

    if (!location) {
      this._clearWeatherInfo();
      this._weather = null;
      retrySoon();
      return;
    };

    this._clearWeatherInfo();
    const info = WeatherWidget.infoForLocation(location);
    this._weatherInfo = info;
    this._weatherUpdating = true;
    this._weatherFetchStartedAt = now;

    info.connectObject('updated', () => {
      if (info !== this._weatherInfo) {
        return;
      };

      this._weatherUpdating = false;
      this._weatherUpdateTime = Date.now();

      if (info.is_valid()) {
        try {
          this._weather = WeatherWidget.weatherFromInfo(info, location, displayName);
        } catch (error) {
          warn('weather-parse', `Could not read the weather report: ${error.message}`);
          retrySoon();
        };
      } else {
        // Keep the last good report on screen; try again in a minute
        // (network not up yet at login, provider hiccup…).
        retrySoon();
      };

      this._refreshWeatherViews();
    }, this);

    info.update();
  };

  // Weather used to be fetched only at login and on a location change: if
  // the network was not up yet at login (or a fetch failed), the widget
  // stayed «unavailable» until the next login. A cheap once-a-minute check
  // refreshes when the report is due (10 min) or a retry is due (1 min),
  // and a network change fetches right away when there is no report.
  _startWeatherTimer() {
    this._stopWeatherTimer();

    if (!this._hasWeatherWidget()) {
      return;
    };

    this._weatherTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
      try {
        this._refreshWeather(false);
      } catch (error) {
        warn('weather-timer', `Weather refresh failed: ${error.message}`);
      };
      return GLib.SOURCE_CONTINUE;
    });
    try {
      this._networkMonitor = Gio.NetworkMonitor.get_default();
      this._networkMonitorId = this._networkMonitor.connect('network-changed', (_monitor, available) => {
        if (available && !this._weather)
          this._debounce('weather-network', () => this._refreshWeather(true), 3000);
      });
    } catch (_e) {
      this._networkMonitor = null;
    };
  };

  _hasWeatherWidget() {
    return this._widgets.some(widget => widget.type === 'weather' ||
      (Array.isArray(widget.stack) && widget.stack.some(entry => entry?.type === 'weather')));
  };

  _syncWeatherServices() {
    if (this._hasWeatherWidget()) {
      if (!this._weatherTimerId) {
        this._refreshWeather(true);
        this._startWeatherTimer();
      };
      return;
    };

    this._stopWeatherTimer();
    this._clearWeatherInfo();
    this._weather = null;
    this._weatherLocation = null;
  };

  _stopWeatherTimer() {
    if (this._weatherTimerId) {
      GLib.source_remove(this._weatherTimerId);
      this._weatherTimerId = 0;
    };
    if (this._networkMonitor && this._networkMonitorId)
      this._networkMonitor.disconnect(this._networkMonitorId);
    this._networkMonitor = null;
    this._networkMonitorId = 0;
  };

  // Re-renders every widget of `type` — primaries AND pages stacked inside
  // other widgets (widget-in-widget). Stacked pages used to be skipped, so
  // a weather page built at login (before the first report arrived) kept
  // showing «GNOME Weather / unavailable» forever.
  _refreshViewsOfType(type) {
    for (const view of this._views.values()) {
      if (view.widget.type === type && view.body)
        this._safeFillWidgetBody(view.widget, view.body);
      try {
        view._stackPrism?.refill(pageType => pageType === type);
      } catch (error) {
        warn('stack-refill', `Stacked ${type} pages failed to refresh: ${error.message}`);
      };
    };
  };

  _refreshWeatherViews() {
    this._refreshViewsOfType('weather');
  };

  _refreshBatteryViews() {
    this._refreshViewsOfType('battery');
  };

  _watchBatteryChanges() {
    // UPower and BlueZ emit bursts of signals (one per device per property),
    // so coalesce them into a single re-render.
    const refresh = () => this._debounce('battery', () => this._refreshBatteryViews(), 300);
    const refreshBlueZ = (_connection, _sender, _objectPath, _interfaceName, _signalName, parameters) => {
      const [changedInterface] = parameters.deep_unpack();

      if (['org.bluez.Device1', 'org.bluez.Battery1'].includes(changedInterface)) {
        refresh();
      };
    };

    this._dbusSignalIds.push(
      Gio.DBus.system.signal_subscribe('org.freedesktop.UPower', 'org.freedesktop.UPower', 'DeviceAdded', '/org/freedesktop/UPower', null, Gio.DBusSignalFlags.NONE, refresh),
      Gio.DBus.system.signal_subscribe('org.freedesktop.UPower', 'org.freedesktop.UPower', 'DeviceRemoved', '/org/freedesktop/UPower', null, Gio.DBusSignalFlags.NONE, refresh),
      Gio.DBus.system.signal_subscribe('org.freedesktop.UPower', 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, 'org.freedesktop.UPower.Device', Gio.DBusSignalFlags.NONE, refresh),
      Gio.DBus.system.signal_subscribe('org.bluez', 'org.freedesktop.DBus.ObjectManager', 'InterfacesAdded', '/', null, Gio.DBusSignalFlags.NONE, refresh),
      Gio.DBus.system.signal_subscribe('org.bluez', 'org.freedesktop.DBus.ObjectManager', 'InterfacesRemoved', '/', null, Gio.DBusSignalFlags.NONE, refresh),
      Gio.DBus.system.signal_subscribe('org.bluez', 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, null, Gio.DBusSignalFlags.NONE, refreshBlueZ)
    );
  };

  addWidget(type) {
    const widgetModule = WIDGETS.get(type);

    if (!widgetModule) {
      return;
    };

    const index = this._widgets.length;
    const size = defaultSizeKeyFor(type);

    const widget = {
      id: `${type}-${Date.now()}`,
      type,
      size,
      x: snap(32 + (index % 4) * 240),
      y: snap(96 + Math.floor(index / 4) * 250),
      data: {},
    };

    const position = this._findOpenPosition(widget, this._widgets);
    widget.x = position.x;
    widget.y = position.y;
    this._widgets.push(widget);

    this._saveWidgets();
    this._rebuildWidgets();
  };

  removeWidget(id) {
    this._cancelActiveDrag();
    this._widgets = this._widgets.filter(widget => widget.id !== id);
    this._syncWeatherServices();
    this._destroyWidgetView(id);
    this._resolveLayout(null, false, true);
    this._saveWidgets();
  };

  _destroyWidgetView(id) {
    const view = this._views.get(id);

    if (!view) {
      return;
    };

    const sizeMenuToDestroy = view.sizeMenu;
    view.sizeMenu = null; // the button's destroy handler must not destroy it twice
    sizeMenuToDestroy?.destroy();
    this._destroyContextMenu(view);
    view.editBorder?.destroy();
    view.removeButton?.destroy();
    view.pinButton?.destroy();
    view.sizeButton?.destroy();
    view.photoButton?.destroy();
    view.actor.disconnectObject(this);
    view.actor.destroy();

    this._views.delete(id);
  };

  togglePin(id) {
    const widget = this._widgets.find(item => item.id === id);

    if (!widget) {
      return;
    };

    widget.pinned = !widget.pinned;
    this._saveWidgets();
    
    // Sync the visual state after save completes and any potential rebuilds settle.
    if (this._pinSyncId) {
      GLib.source_remove(this._pinSyncId);
    };

    this._pinSyncId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
      this._pinSyncId = 0;
      this._syncPinButtonState(id);
      return GLib.SOURCE_REMOVE;
    });
  };

  _syncPinButtonState(id) {
    const view = this._views.get(id);
    const widget = this._widgets.find(item => item.id === id);
    
    if (!view?.pinButton || !widget) {
      return;
    };
    
    if (widget.pinned) {
      view.pinButton.set_style('background-color: #5b9de0; color: #ffffff; border-color: #5b9de0;');
    } else {
      view.pinButton.set_style(null);
    };
  };

  _rebuildWidgets() {
    if (!this._layer) {
      return;
    };

    this._cancelActiveDrag();
    this._clearViews();
    this._layer.destroy_all_children();

    this._resolveLayout(null, false, !this._layoutParseFailed);

    for (const widget of this._widgets) {
      try {
        this._createWidget(widget);
      } catch (error) {
        warn('widget-create-failed', `Failed to create ${widget.type}: ${error.message}\n${error.stack}`);
      };
    };

    this._syncWeatherServices();

    this._syncGlass();

    // Force layer relayout to ensure actors have allocation before glass updates
    if (this._layer) {
      this._layer.queue_relayout();
    }

    // Glass geometry needs no retry timers: the panes are per-widget child
    // actors now (lib/glass.js) and follow their own allocation signals.
  };

  // Helper: get the currently active stacked page entry, or null if on primary page
  _getActiveStackEntry(view) {
    if (!view?._stackPrism?.getActivePage || !Array.isArray(view.widget.stack)) {
      return null;
    };
    
    const activePage = view._stackPrism.getActivePage();
    if (activePage === 0) {
      return null; // Primary page, not a stack entry
    };
    
    // Map page index back to entry (pages are sorted: above first, then below)
    const entries = view.widget.stack;
    const aboveEntries = entries.filter(e => e.side === 'above');
    const belowEntries = entries.filter(e => (e.side ?? 'below') !== 'above');
    const sortedEntries = [...aboveEntries, ...belowEntries];
    const entryIndex = activePage - 1;
    
    return sortedEntries[entryIndex] ?? null;
  };

  // Get the effective size for edit controls (active stack page or widget size)
  _getEffectiveSize(view) {
    const activeEntry = this._getActiveStackEntry(view);
    return activeEntry?.size || view.widget.size;
  };

  _onWidgetSizeChange(widget, sizeKey) {
    if (!widget || !WIDGET_SIZE_KEYS.has(sizeKey)) {
      return;
    };

    if (widget.size === sizeKey) {
      return;
    };

    const [prevW, prevH] = this._sizeFor(widget);
    widget.size = sizeKey;
    this._syncWidgetSizeClass(widget);
    this._clampWidget(widget);
    this._resolveLayout(widget, true, true);
    this._animateWidget(widget, true);
  };

  // The styled content box carries a size-specific class (widget-<type>-<size>);
  // resizing keeps the same actor, so the class has to follow the new size.
  _syncWidgetSizeClass(widget) {
    const box = this._views.get(widget.id)?.box;

    if (!box) {
      return;
    };

    const base = `widget-${widget.type}`;
    box.set_style_class_name(`widget ${base} ${base}-${widget.size ?? 'default'}`);
  };

  _setWidgetSize(widget, sizeKey) {
    if (!widget || !WIDGET_SIZE_KEYS.has(sizeKey)) {
      return;
    };

    const view = this._views.get(widget.id);
    
    // Check if this is a container with stacked widgets
    const hasStack = Array.isArray(widget.stack) && widget.stack.length > 0;
    
    if (hasStack) {
      // Container mode: change size of ALL widgets (main + stack)
      if (widget.size === sizeKey) {
        // Check if all stack entries already have this size
        const allSameSize = widget.stack.every(entry => entry.size === sizeKey);
        if (allSameSize) {
          return; // Already this size for all widgets
        }
      }
      
      // Change main widget size
      widget.size = sizeKey;
      widget.data = {...(widget.data ?? {}), sizeManual: true};

      // Change ALL stack entries to the same size
      for (const entry of widget.stack) {
        entry.size = sizeKey;
      }
      
      this._syncWidgetSizeClass(widget);
      view?.sizeMenu?.close();
      this._clampWidget(widget);
      this._resolveLayout(widget, true, true);
      this._animateWidget(widget, true);
      this._saveWidgets();
      
      // Completely rebuild the widget and stack with new sizes
      this._later(280, () => {
        const currentView = this._views.get(widget.id);
        if (!currentView || !currentView.body) {
          return GLib.SOURCE_REMOVE;
        };

        // Update box and glass sizes
        const [wrapperW, wrapperH] = currentView.actor?.get_size() ?? [0, 0];
        if (currentView.box && wrapperW > 0 && wrapperH > 0) {
          currentView.box.set_size(wrapperW, wrapperH);
        };

        if (currentView.glass && wrapperW > 0 && wrapperH > 0) {
          currentView.glass.set_size(wrapperW, wrapperH);
          const [gsx, gsy] = currentView.actor.get_transformed_position();
          if (Number.isFinite(gsx) && Number.isFinite(gsy)) {
            currentView.glass.setGeometry(gsx, gsy, wrapperW, wrapperH);
          };
        };

        // Stacked pages follow the new size: drop them here, the refill
        // below re-mounts them (on the page that was showing).
        this._disposeStack(currentView);
        
        // Re-render the main widget with the new size
        this._safeFillWidgetBody(widget, currentView.body);

        return GLib.SOURCE_REMOVE;
      });
      
      return;
    };

    // Single widget: standard size change
    if (widget.size === sizeKey) {
      return;
    };

    // Primary widget size change
    const [prevW, prevH] = this._sizeFor(widget);
    widget.size = sizeKey;
    widget.data = {...(widget.data ?? {}), sizeManual: true};
    this._syncWidgetSizeClass(widget);
    view?.sizeMenu?.close();
    this._clampWidget(widget);
    this._resolveLayout(widget, true, true);
    this._animateWidget(widget, true);
    this._saveWidgets();

    // The old body stays put during the ease (clip_to_allocation makes it
    // reflow smoothly with the box). Re-render once the ease has fully
    // settled so fonts and internals land on final allocations.
    this._later(260, () => {
      const currentView = this._views.get(widget.id);

      if (!currentView || !currentView.body) {
        return GLib.SOURCE_REMOVE;
      };

      const [wrapperW, wrapperH] = currentView.actor?.get_size() ?? [0, 0];
      const [boxW, boxH] = currentView.box?.get_size() ?? [0, 0];

      // Force-sync children to the settled wrapper size (notify hooks miss).
      if (currentView.box && wrapperW > 0 && wrapperH > 0) {
        currentView.box.set_size(wrapperW, wrapperH);
      };

      if (currentView.glass && wrapperW > 0 && wrapperH > 0) {
        currentView.glass.set_size(wrapperW, wrapperH);
        const [gsx, gsy] = currentView.actor.get_transformed_position();

        if (Number.isFinite(gsx) && Number.isFinite(gsy)) {
          currentView.glass.setGeometry(gsx, gsy, wrapperW, wrapperH);
        };
      };

      this._safeFillWidgetBody(widget, currentView.body);

      return GLib.SOURCE_REMOVE;
    });
  };

  _refreshWidgets() {
    if (this._dragActor) {
      return;
    };

    this._refreshWeather(false);

    // Stacked pages of refreshable types are re-rendered in place too.
    const REFRESHABLE = ['battery', 'calendar', 'digitalclock', 'photos', 'weather', 'github', 'system', 'clock', 'binaryclock', 'quicktoggles'];
    for (const view of this._views.values())
      view._stackPrism?.refill(type => REFRESHABLE.includes(type));

    for (const [id, view] of this._views) {
      if (!['battery', 'calendar', 'digitalclock', 'photos', 'weather', 'github', 'system', 'clock', 'binaryclock', 'quicktoggles'].includes(view.widget.type)) {
        continue;
      };

      try {
        // The wrapper refactor moved the body into the styled content box:
        // view.actor is the outer wrapper, view.box is the BoxLayout that
        // owns the body. Comparing body.parent to the wrapper was ALWAYS
        // false, so every refresh dropped 3 of 4 views and left only the
        // last-touched widget editable until a rebuild.
        if (view.actor.get_parent() !== this._layer || view.body.get_parent() !== view.box) {
          view.actor.disconnectObject(this);
          this._views.delete(id);
          continue;
        };

        // A render error is NOT a stale view: log it and keep the view.
        // Dropping it here disconnected its drag/context-menu handlers, so
        // one failing refresh (e.g. after a calendar setting change) left
        // the widget impossible to drag until the next rebuild.
        this._safeFillWidgetBody(view.widget, view.body);
      } catch (error) {
        warn('stale-widget-view', `Dropping stale widget view: ${error.message}`);
        view.actor.disconnectObject(this);
        this._views.delete(id);
      };
    };
  };

  _createWidget(widget) {
    if (widget.type === 'photos' && !widget.data?.sizeManual) {
      widget.size = PhotosWidget.preferredSize(this._layoutSettings, widget);
    };

    const [width, height] = this._sizeFor(widget);
    const actorParams = {
      orientation: Clutter.Orientation.VERTICAL,
      // Size-specific class (widget-system-small …): some widgets style
      // differently per size (system 1x1 reserves room for the page dashes).
      // _syncWidgetSizeClass keeps it in step when the widget resizes.
      style_class: `widget widget-${widget.type} widget-${widget.type}-${widget.size ?? 'default'}`,
      reactive: true,
      can_focus: true,
      track_hover: true,
    };
    const style = this._styleForWidget(widget);

    if (style) {
      actorParams.style = style;
    };

    // Wrapper: a plain St.Widget (fixed layout) so the glass backdrop and the
    // widget content OVERLAP at (0,0). A vertical BoxLayout would hand each
    // of them its own horizontal band instead.
    const wrapper = new St.Widget({
      reactive: true,
      can_focus: true,
      track_hover: true,
      clip_to_allocation: true,
    });

    const actor = new St.BoxLayout(actorParams);
    actor.set_size(width, height);

    const opacity = this._layoutSettings.get_double('style-widget-opacity');
    wrapper.opacity = Math.round(clamp(opacity, 0, 1) * 255);

    // Apply border-radius and clipping to the outer wrapper. In solid mode the
    // wrapper must stay opaque so the card does not leak the wallpaper through
    // the rounded edges; in glass mode it stays transparent so the LiquidGlass
    // backdrop remains visible underneath.
    const theme = this._gnomeTheme();
    const radius = theme.radius;
    if (radius > 0) {
      const wrapperBg = theme.isSolid && !this._widgetUsesBackdrop(widget) ? theme.background : 'rgba(0,0,0,0)';
      wrapper.set_style(`border-radius: ${radius}px; overflow: hidden; background-color: ${wrapperBg};`);
    }

    // Add glass as first child (backdrop) if widget uses glass effect
    const usesGlass = this._widgetUsesBackdrop(widget);
    let glass = null;

    if (usesGlass) {
      glass = new LiquidGlass();
      glass.set_size(width, height);
      wrapper.add_child(glass);
    }

    const body = new St.BoxLayout({
      orientation: Clutter.Orientation.VERTICAL,
      style_class: 'widget-body',
      x_expand: true,
      y_expand: true,
      clip_to_allocation: true,
    });
    actor.add_child(body);

    wrapper.add_child(actor);
    this._applyTint(body, widget.type);

    wrapper.set_size(width, height);
    wrapper.set_position(widget.x, widget.y);
    this._layer.add_child(wrapper);

    const view = {
      widget,
      actor: wrapper,
      box: actor,
      body,
      glass,
      draggable: false,
      editBorder: null,
      removeButton: null,
      pinButton: null,
      sizeButton: null,
      sizeMenu: null,
      photoButton: null,
    };
    this._views.set(widget.id, view);
    wrapper.connect('destroy', () => {
      if (this._views.get(widget.id) !== view)
        return;
      this._views.delete(widget.id);
      const menu = view.sizeMenu;
      view.sizeMenu = null;
      menu?.destroy();
      this._destroyContextMenu(view);
    });

    // Setup glass update listeners (shared with photo glass re-adds)
    if (glass) {
      this._attachGlassListeners(view);
    }

    if (this._editMode) {
      this._makeDraggable(view);
      this._addEditControls(view);
    };

    this._safeFillWidgetBody(widget, body);
  };

  /**
   * Re-applies the actor style of every live widget without rebuilding it, so a
   * glass slider changes the tint while it is still being dragged.
   */
  _restyleWidgets() {
    for (const [id, view] of this._views) {
      if (view.actor.get_parent() !== this._layer) {
        view.actor.disconnectObject(this);
        this._views.delete(id);
        continue;
      };

      const style = this._styleForWidget(view.widget);
      // The visual style lives on the content box, not on the wrapper.
      const styled = view.box ?? view.actor;

      if (style) styled.set_style(style);

      view._stackPrism?.restyle();
    };

    this._updateAllGlassParams();
  };

  _safeFillWidgetBody(widget, body) {
    if (!body) {
      return;
    };

    try {
      this._fillWidgetBody(widget, body);
    } catch (error) {
      logError(error, `Widget fill failed: ${widget.type}/${widget.size ?? 'default'}`);
      warn('widget-render-failed', `Failed to render ${widget.type}: ${error.message}\n${error.stack}`);
    };
  };

  _openWidgetApp(view) {
    const type = view.widget.type;

    if (type === 'github') {
      const url = GithubWidget.getProfileUrl(view.widget.id);

      if (url) {
        Gio.AppInfo.launch_default_for_uri_async(url, null, null, null);
        return true;
      };

      return false;
    };

    const customKey = WIDGET_CUSTOM_APP_KEYS[type];
    const custom = customKey
      ? this._layoutSettings.get_string(customKey).trim()
      : '';

    if (custom && this._launchCustomApp(custom)) {
      return true;
    };

    for (const appId of WIDGET_APP_IDS[type] ?? []) {
      if (this._activateWidgetApp(appId)) {
        return true;
      };
    };

    return false;
  };

  _activateWidgetApp(appId) {
    const desktopId = appId.endsWith('.desktop') ? appId : `${appId}.desktop`;
    const app = Shell.AppSystem.get_default().lookup_app(desktopId) ??
      Shell.AppSystem.get_default().lookup_app(appId);

    if (app) {
      app.activate();
      return true;
    };

    try {
      const appInfo = Gio.DesktopAppInfo.new(appId) ?? Gio.DesktopAppInfo.new(desktopId);

      if (appInfo) {
        appInfo.launch([], null);
        return true;
      };
    } catch (error) {
      warn('desktop-widgets: failed to launch', `${appId}: ${error}`);
    };

    return false;
  };

  _launchCustomApp(value) {
    if (this._activateWidgetApp(value)) {
      return true;
    };

    try {
      const [ok, argv] = GLib.shell_parse_argv(value);

      if (ok && argv && argv.length > 0) {
        Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
        return true;
      };
    } catch (error) {
      warn('desktop-widgets: failed to run custom app', `${value}: ${error}`);
    };

    return false;
  };

  _actorIsInteractiveButton(actor) {
    for (let current = actor; current; current = current.get_parent()) {
      if (current instanceof St.Button) {
        return true;
      };
    };

    return false;
  };

  _actorHandlesOwnClick(actor) {
    for (let current = actor; current; current = current.get_parent()) {
      if (current._desktopWidgetsSelfClick) {
        return true;
      };
    };

    return false;
  };

  _actorIsDescendantOf(actor, ancestor) {
    for (let current = actor; current; current = current.get_parent()) {
      if (current === ancestor) {
        return true;
      };
    }

    return false;
  };

  _viewForPickedActor(actor) {
    if (!actor) {
      return null;
    };

    for (const view of this._views.values()) {
      if (!WIDGET_CLICK_TYPES.has(view.widget.type)) {
        continue;
      };

      if (this._actorIsDescendantOf(actor, view.actor)) {
        return view;
      };
    };

    return null;
  };

  _viewForStagePoint(stageX, stageY) {
    for (const view of this._views.values()) {
      if (!WIDGET_CLICK_TYPES.has(view.widget.type)) {
        continue;
      };

      const [actorX, actorY] = view.actor.get_transformed_position();
      const [actorWidth, actorHeight] = view.actor.get_transformed_size();

      if (stageX >= actorX && stageX <= actorX + actorWidth && stageY >= actorY && stageY <= actorY + actorHeight) {
        return view;
      };
    };

    return null;
  };

  _pickedActorIsOnDesktop(actor) {
    const backgroundGroup = Main.layoutManager._backgroundGroup;

    return this._actorIsDescendantOf(actor, this._layer) || this._actorIsDescendantOf(actor, backgroundGroup);
  };

  _handleAppClickEvent(event) {
    const eventType = event.type();
    
    // Let all key events through so system screenshots (Win+Shift+S) keep working
    if (eventType === Clutter.EventType.KEY_PRESS || 
        eventType === Clutter.EventType.KEY_RELEASE) {
      return Clutter.EVENT_PROPAGATE;
    };
    
    if (this._editMode || eventType !== Clutter.EventType.BUTTON_RELEASE) {
      return Clutter.EVENT_PROPAGATE;
    };

    if ((event.get_button() ?? 1) !== 1) {
      return Clutter.EVENT_PROPAGATE;
    };

    const [stageX, stageY] = event.get_coords();
    const pickedActor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, stageX, stageY);
    const sourceActor = event.get_source();

    if (this._actorIsInteractiveButton(pickedActor) || this._actorIsInteractiveButton(sourceActor)) {
      return Clutter.EVENT_PROPAGATE;
    };

    if (this._actorHandlesOwnClick(pickedActor) || this._actorHandlesOwnClick(sourceActor)) {
      return Clutter.EVENT_PROPAGATE;
    };

    const view = this._viewForPickedActor(pickedActor) ??
      (this._pickedActorIsOnDesktop(pickedActor) ? this._viewForStagePoint(stageX, stageY) : null);

    if (!view) {
      return Clutter.EVENT_PROPAGATE;
    };

    if (Date.now() < this._suppressAppClickUntil) {
      return Clutter.EVENT_STOP;
    };

    const now = Date.now();
    const DOUBLE_CLICK_TIME = 400; // milliseconds

    // Check for double-click
    if (!this._lastClickTime || !this._lastClickWidget || 
        this._lastClickWidget !== view.widget.id || 
        now - this._lastClickTime > DOUBLE_CLICK_TIME) {
      // First click or timeout - just store the time
      this._lastClickTime = now;
      this._lastClickWidget = view.widget.id;
      return Clutter.EVENT_STOP;
    }

    // Second click within double-click time - open app
    this._lastClickTime = 0;
    this._lastClickWidget = null;

    if (now - this._lastAppLaunchAt > 500) {
      this._lastAppLaunchAt = now;

      if (this._openWidgetApp(view)) {
        return Clutter.EVENT_STOP;
      };
    };

    return Clutter.EVENT_PROPAGATE;
  };

  _hideContextMenus() {
    for (const view of this._views.values()) {
      view.contextMenu?.close();
    };
  };

  _onStageEventForMenu(event) {
    let openMenuView = null;

    for (const view of this._views.values()) {
      // PopupMenu exposes open state via isOpen (mapped no longer applies).
      if (view.contextMenu?.isOpen) {
        openMenuView = view;
        break;
      };
    };

    if (!openMenuView) {
      return Clutter.EVENT_PROPAGATE;
    };

    const eventType = event.type();

    if (eventType === Clutter.EventType.KEY_PRESS) {
      if (event.get_key_symbol() === Clutter.KEY_Escape) {
        this._hideContextMenus();
        return Clutter.EVENT_STOP;
      };

      return Clutter.EVENT_PROPAGATE;
    };

    if (eventType !== Clutter.EventType.BUTTON_PRESS) {
      return Clutter.EVENT_PROPAGATE;
    };

    const [stageX, stageY] = event.get_coords();
    const pickedActor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, stageX, stageY);

    const onOwnerWidget = openMenuView.actor && this._actorContains(openMenuView.actor, pickedActor);
    const insideMenu = this._actorContains(openMenuView.contextMenu.actor, pickedActor);

    if (onOwnerWidget || insideMenu) {
      return Clutter.EVENT_PROPAGATE;
    };

    const source = event.get_source();
    const onOtherWidget = !!source && (() => {
      for (const view of this._views.values()) {
        if (view.contextMenu?.isOpen) {
          continue;
        };

        if (view.actor && this._actorContains(view.actor, source)) {
          return true;
        };
      };

      return false;
    })();

    if (onOtherWidget) {
      this._hideContextMenus();
      return Clutter.EVENT_PROPAGATE;
    };

    this._hideContextMenus();
    return Clutter.EVENT_STOP;
  };

  _actorContains(actor, target) {
    if (!actor || !target) {
      return false;
    };

    let node = target;

    while (node) {
      if (node === actor) {
        return true;
      };

      node = node.get_parent();
    };

    return false;
  };

  // Runs (and disconnects) the 'destroy' handlers the previous render hung
  // on this body. A refill (resize, refresh, theme) destroys only the
  // body's CHILDREN — the body survives — so those handlers never fired:
  // a running stopwatch/timer/pomodoro kept ticking into disposed labels
  // after a resize (and persisted stale state), notes kept its settings
  // handlers, etc. This gives every render the teardown it expects.
  _runBodyDisposers(body) {
    const disposers = body._dwDisposers ?? [];
    body._dwDisposers = [];
    for (const {id, handler} of disposers) {
      try {
        body.disconnect(id);
      } catch (_e) {
        // Body may already be finalized.
      }
      try {
        handler(body);
      } catch (e) {
        warn('widget-teardown', `Widget teardown failed: ${e}`);
      };
    };
  };

  _fillWidgetBody(widget, body, paneRootOverride = null) {
    this._runBodyDisposers(body);
    body.destroy_all_children();
    const widgetModule = WIDGETS.get(widget.type);

    if (!widgetModule?.render) {
      body.add_child(this._label(_('Unknown widget'), 'widget-text'));
      return;
    };

    // Record the 'destroy' handlers this render connects on the body, so
    // the next refill can run them (see _runBodyDisposers).
    body._dwDisposers = [];
    const nativeConnect = body.connect;
    let patched = false;
    try {
      body.connect = function (signal, handler, ...rest) {
        const id = nativeConnect.call(this, signal, handler, ...rest);
        if (signal === 'destroy' && typeof handler === 'function')
          this._dwDisposers.push({id, handler});
        return id;
      };
      patched = Object.prototype.hasOwnProperty.call(body, 'connect');
    } catch (_e) {
      // The wrapper refused the override: render without recording
      // (old behaviour) rather than failing the whole refill.
      patched = false;
    };
    try {
      this._renderWidgetModule(widgetModule, widget, body, paneRootOverride);
    } finally {
      if (patched) {
        delete body.connect;
      };
    };
  };

  _renderWidgetModule(widgetModule, widget, body, paneRootOverride) {
    widgetModule.render({
        body,
        widget,
        theme: this._contentTheme(),
        weather: this._weather,
        weatherLocation: this._weatherLocation,
        createLabel: this._label.bind(this),
        sizeForWidget: this._sizeFor.bind(this),
        settings: this._layoutSettings,
        events: this._eventsClient,
        // The pane wrapper (plain fixed layout, unpadded/unclipped) —
        // widgets that need absolute overlays (system monitor page dashes)
        // pin them here, escaping the pane's padding and the body clip.
        // A stacked page passes ITS OWN actor so its overlays travel with
        // the page (paneRootOverride).
        paneRoot: paneRootOverride ?? this._views.get(widget.id)?.actor ?? null,
        onPhotoChange: (path, automatic) => this._setWidgetPhoto(widget, body, path, automatic),
        suppressAppClick: () => {
          this._suppressAppClickUntil = Date.now() + 400;
        },
      });
    // Widget-in-widget: a primary with added pages gets its stack mounted
    // (kept across plain refills; rebuilt when the host's size changed).
    const hostView = paneRootOverride ? null : this._views.get(widget.id);
    if (hostView && hostView.body === body)
      this._ensureStack(hostView);

  };

  _refreshCalendarWeekdays() {
    this._refreshViewsOfType('calendar');
  };

  _restartPhotoSlideshows() {
    for (const host of this._widgets) {
      for (const widget of [host, ...(host.stack ?? [])]) {
        if (widget.type === 'photos' && widget.data)
          delete widget.data.slideshowPaused;
      }
    }
    this._saveWidgets();
    this._scheduleAppearance('rebuild');
  };

  _setWidgetPhoto(widget, body, path, automatic = false) {
    if (!widget || !path || widget.type !== 'photos') {
      return;
    };

    widget.data ??= {};
    widget.data.photo = path;
    if (!automatic && this._layoutSettings.get_string('photos-slideshow-dir'))
      widget.data.slideshowPaused = true;

    if (!widget.data.sizeManual) {
      const sizeKey = PhotosWidget.preferredSize(this._layoutSettings, widget);

      if (sizeKey && widget.size !== sizeKey) {
        this._onWidgetSizeChange(widget, sizeKey);
      };
    };

    this._saveWidgets();
    this._safeFillWidgetBody(widget, body);
    // Glass follows the photo state: placeholder keeps the glass backdrop,
    // a real photo removes it (re-selecting empty state brings it back).
    this._syncWidgetGlass(widget);
  };

  _label(text, styleClass, style = null) {
    const params = {
      text,
      style_class: styleClass,
      x_expand: true,
      x_align: Clutter.ActorAlign.START,
    };

    if (style) {
      params.style = style;
    };

    const label = new St.Label(params);

    label.clutter_text.set_line_wrap(true);
    label.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
    label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);

    return label;
  };

  _readWidgetGap() {
    try {
      const gap = this._layoutSettings.get_int('widget-gap');
      return Number.isFinite(gap) && gap >= 0 ? gap : 15;
    } catch (_error) {
      return 15;
    };
  };

  // The widget size always comes from the current gap so that the actor and
  // its content never disagree on the numbers.
  _sizeFor(widget) {
    return sizeForWidget(widget, this._widgetGap ?? WIDGET_GAP);
  };

  _rectFor(widget) {
    return rectForWidget(widget, this._widgetGap ?? WIDGET_GAP);
  };

  _clampWidget(widget) {
    const layerX = this._layerX ?? 0;
    const layerY = this._layerY ?? 0;
    const [width, height] = this._sizeFor(widget);
    const monitor = monitorAtStage(
      effectiveMonitors(),
      widget.x + layerX + width / 2,
      widget.y + layerY + height / 2);

    if (!monitor) {
      return false;
    };

    const monX = monitor.x - layerX;
    const monY = monitor.y - layerY;
    const gap = this._widgetGap ?? WIDGET_GAP;
    const minX = monX + gap;
    const minY = monY + topYFor(monitor) + gap;
    const maxX = Math.max(minX, monX + monitor.width - width - gap);
    const maxY = Math.max(minY, monY + monitor.height - height - gap);
    const x = clamp(widget.x, minX, maxX);
    const y = clamp(widget.y, minY, maxY);

    if (x === widget.x && y === widget.y) {
      return false;
    };

    widget.x = x;
    widget.y = y;

    return true;
  };

  _animateWidget(widget, animate) {
    const view = this._views.get(widget.id);

    if (!view) {
      return;
    };

    const [width, height] = this._sizeFor(widget);

    if (!animate) {
      view.actor.set_position(widget.x, widget.y);
      view.actor.set_size(width, height);
      // notify::width/height hooks don't reliably track cluster changes, so
      // sync the children we care about right here.
      if (view.box) {
        view.box.set_size(width, height);
      };

      if (view.glass && width > 0 && height > 0) {
        view.glass.set_size(width, height);
        const [gsx, gsy] = view.actor.get_transformed_position();

        if (Number.isFinite(gsx) && Number.isFinite(gsy)) {
          view.glass.setGeometry(gsx, gsy, width, height);
        };
      };

      this._syncEditControls(widget);
      return;
    };

    const [curW, curH] = view.actor.get_size();
    const duration = 200;
    const mode = Clutter.AnimationMode.EASE_OUT_CUBIC;

    // The frame, the styled content box and the glass pane tween together so
    // nothing snaps at the end of the animation; the body keeps reflowing
    // inside the box (clip_to_allocation) instead of popping.
    view.actor.ease({
      x: widget.x,
      y: widget.y,
      width,
      height,
      duration,
      mode,
    });

    if (view.box?.ease) {
      view.box.ease({
        width,
        height,
        duration,
        mode,
      });
    };

    if (view.glass?.ease) {
      view.glass.ease({
        width,
        height,
        duration,
        mode,
      });
    };

    this._syncEditControls(widget, true);
  };

  _positionIsFreeAgainst(widget, x, y, blockingWidgets) {
    const [width, height] = this._sizeFor(widget);
    const rect = {x, y, width, height};
    const gap = this._widgetGap ?? WIDGET_GAP;

    return !blockingWidgets.some(other => other !== widget && rectsOverlap(rect, this._rectFor(other), gap));
  };

  _findOpenPosition(widget, blockingWidgets = []) {
    const layerX = this._layerX ?? 0;
    const layerY = this._layerY ?? 0;
    const [width, height] = this._sizeFor(widget);
    const monitor = monitorAtStage(
      effectiveMonitors(),
      widget.x + layerX + width / 2,
      widget.y + layerY + height / 2);

    if (!monitor) {
      return {x: widget.x, y: widget.y};
    };

    const monX = monitor.x - layerX;
    const monY = monitor.y - layerY;
    const gap = this._widgetGap ?? WIDGET_GAP;
    const minX = monX + gap;
    const minY = monY + topYFor(monitor) + gap;
    const maxX = Math.max(minX, monX + monitor.width - width - gap);
    const maxY = Math.max(minY, monY + monitor.height - height - gap);
    const originX = clamp(widget.x, minX, maxX);
    const originY = clamp(widget.y, minY, maxY);
    const candidates = [];

    for (let y = minY; y <= maxY; y += GRID_SIZE) {
      for (let x = minX; x <= maxX; x += GRID_SIZE) {
        const snappedX = clamp(x, minX, maxX);
        const snappedY = clamp(y, minY, maxY);
        const distance = Math.abs(snappedX - originX) + Math.abs(snappedY - originY);
        candidates.push({x: snappedX, y: snappedY, distance});
      };
    };

    candidates.sort((a, b) => a.distance - b.distance);

    for (const candidate of candidates) {
      if (this._positionIsFreeAgainst(widget, candidate.x, candidate.y, blockingWidgets)) {
        return {x: candidate.x, y: candidate.y};
      };
    };

    return {x: originX, y: originY};
  };

  _resolveLayout(anchor = null, animate = false, save = false) {
    // Reserve pinned positions before placing movable widgets, regardless
    // of their order in the saved layout.
    const pinned = this._widgets.filter(widget => widget.pinned);
    const movable = this._widgets.filter(widget => !widget.pinned);
    const orderedWidgets = [
      ...pinned,
      ...(movable.includes(anchor) ? [anchor] : []),
      ...movable.filter(widget => widget !== anchor),
    ];
    const settled = [];
    const before = new Map(this._widgets.map(widget => [widget.id, {x: widget.x, y: widget.y}]));
    const gap = this._widgetGap ?? WIDGET_GAP;
    let changed = false;

    for (const widget of orderedWidgets) {
      if (widget.pinned) {
        settled.push(widget);
        continue;
      };

      this._clampWidget(widget);

      if (settled.some(other => rectsOverlap(this._rectFor(widget), this._rectFor(other), gap))) {
        // First, try spreading the stack (column/row) around the anchor/middle,
        // and only if that fails and overlap remains — a free cell.
        this._spaceOut(widget, settled, anchor === widget ? widget : null);

        if (settled.some(other => rectsOverlap(this._rectFor(widget), this._rectFor(other), gap))) {
          const position = this._findOpenPosition(widget, settled);
          widget.x = position.x;
          widget.y = position.y;
          this._clampWidget(widget);
        };
      };

      settled.push(widget);
    };

    for (const widget of this._widgets) {
      const was = before.get(widget.id);

      if (was && (was.x !== widget.x || was.y !== widget.y)) {
        changed = true;
        this._animateWidget(widget, animate);
      };
    };

    if (changed && save) {
      this._saveWidgets();
    };

    return changed;
  };

  
};

// Context menu / background menu / widget-pages window live in
// controller/contextMenu.js; they stay prototype methods so every existing
// this._method() call keeps working.
Object.assign(WidgetController.prototype, contextMenuMethods);
// Edit mode, drag, alignment guides and the placement grid live in
// controller/editMode.js.
Object.assign(WidgetController.prototype, editModeMethods);
// Liquid Glass panes live in controller/glass.js.
Object.assign(WidgetController.prototype, glassMethods);
// "Arrange widgets" and stack spreading live in controller/arrange.js.
Object.assign(WidgetController.prototype, arrangeMethods);

export default class DesktopWidgetsExtension extends Extension {
  // GNOME extension lifecycle. enable() creates the WidgetController (which
  // builds the widget layer) and must be idempotent across lock screens;
  // disable() releases everything (timers, signals, stylesheet themes) so the
  // extension can be re-enabled without restart. Widget actor weights/styles
  // live in the controller, not here.
  _loadWidgetStylesheets() {
    const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
    this._widgetStylesheets = [];

    for (const widgetModule of WIDGET_MODULES) {
      if (!widgetModule.stylesheet) {
        continue;
      };

      const file = Gio.File.new_for_path(GLib.build_filenamev([EXTENSION_PATH, widgetModule.stylesheet]));

      if (!file.query_exists(null)) {
        continue;
      };

      theme.load_stylesheet(file);
      this._widgetStylesheets.push(file);
    };
  };

  _unloadWidgetStylesheets() {
    const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();

    for (const file of this._widgetStylesheets ?? []) {
      theme.unload_stylesheet(file);
    };

    this._widgetStylesheets = [];
  };

  enable() {
    configureLogger(this.getLogger());
    this._loadWidgetStylesheets();
    this._controller = new WidgetController(this);
    this._controller.enable();
    // Opt-in daily "is a newer version out?" check (Settings → About).
    this._updateChecker = new UpdateChecker(this, this.getSettings());
  };

  disable() {
    this._updateChecker?.destroy();
    this._updateChecker = null;
    this._controller?.destroy();
    this._controller = null;
    this._unloadWidgetStylesheets();
    // GNOME review rule: GJS keeps the module cache between disable/enable,
    // so drop every pooled object and module cache enable() may have created.
    shutdownLyrics();
    GithubWidget.shutdownGithub();
    destroyHub();
    NotesWidget.closeNoteEditors();
    BatteryWidget.resetBatteryCache();
    MusicWidget.resetMusicCache();
    CalendarWidget.resetCalendarView();
    resetLogger();
  };
};
