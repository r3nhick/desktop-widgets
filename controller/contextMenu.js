import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Cairo from 'cairo';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as PhotosWidget from '../widgets/photos/widget.js';
import { warn } from '../logger.js';
import { EXTENSION_PATH } from '../paths.js';
import { DIRECTION_GRID, PRESETS as GRADIENT_PRESETS, hexToRgb, linearEndpoints, parseGradient } from '../lib/gradient.js';
import { WIDGET_TYPE_LABELS, GALLERY_HINTS, MAX_STACK_PAGES as STACK_PAGE_LIMIT } from '../lib/widgetTypes.js';
import { WIDGETS, WIDGET_MODULES, WIDGET_SIZE_KEYS, sizeLabel, orderedSizes } from './shared.js';

// Widget type → prefs sidebar page id (derived from the page title in
// prefs.js: 'Calendar Widget' → 'calendar-widget'). Widgets without their
// own settings page fall back to the Appearance page.
const WIDGET_PREFS_PAGES = new Map([
  ['applauncher', 'app-launcher-widget'],
  ['battery', 'battery-widget'],
  ['binaryclock', 'binary-clock-widget'],
  ['calendar', 'calendar-widget'],
  ['clock', 'analog-clock-widget'],
  ['digitalclock', 'digital-clock-widget'],
  ['folder', 'folder-launcher-widget'],
  ['github', 'github-widget'],
  ['lava', 'lava-lamp-widget'],
  ['music', 'music-widget'],
  ['notes', 'notes-widget'],
  ['photos', 'photos-widget'],
  ['pomodoro', 'pomodoro-widget'],
  ['quicktoggles', 'quick-toggles-widget'],
  ['screentime', 'screen-time-widget'],
  ['system', 'system-monitor-widget'],
  ['weather', 'weather-widget'],
]);

// A round preview of a gradient spec (same mapping as the glass shader).
function paintGradientSwatch(cr, spec, w, h) {
  let pattern;
  if (spec.dir === 'radial') {
    pattern = new Cairo.RadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) / 2);
  } else {
    pattern = new Cairo.LinearGradient(...linearEndpoints(spec.dir, w, h));
  }
  spec.colors.forEach((hex, i) => {
    const c = hexToRgb(hex);
    pattern.addColorStopRGB(i / (spec.colors.length - 1), c.r, c.g, c.b);
  });
  cr.arc(w / 2, h / 2, Math.min(w, h) / 2, 0, 2 * Math.PI);
  cr.setSource(pattern);
  cr.fill();
}

// Context menu + background submenu + the widget-pages window launcher.
// Mixed into WidgetController.prototype (see extension.js).
export const contextMenuMethods = {
  _showContextMenu(view, event) {
    view.sizeMenu?.close();
    this._hideContextMenus();

    // Menus are disposable; the manager persists per view (it has no
    // destroy() in GNOME 51 and auto-removes menus on their 'destroy').
    view.contextMenu?.destroy();
    view.contextMenu = null;

    if (!view.contextMenuManager) {
      view.contextMenuManager = new PopupMenu.PopupMenuManager(view.actor);
    };

    // Reference-style context menu (liquidglass desktopWidget): the standard
    // GNOME PopupMenu attached to the widget wrapper, manager for dismissal,
    // and Switch rows — 1:1 with the reference look.
    const menu = new PopupMenu.PopupMenu(view.actor, 0.5, St.Side.TOP);
    view.contextMenuManager.addMenu(menu);
    Main.uiGroup.add_child(menu.actor);
    menu.actor.hide();

    const widgetModule = WIDGETS.get(view.widget.type);
    const supportedSizes = widgetModule?.supportedSizes ?? [];
    const menuSizes = orderedSizes(supportedSizes);

    // Widget-specific items on top (Quick Toggles: "<Toggle> settings…").
    let moduleItems = [];
    try {
      moduleItems = widgetModule?.contextMenuItems?.({
        widget: view.widget, body: view.body, settings: this._layoutSettings,
      }) ?? [];
    } catch (e) {
      warn('context-menu-items', `Widget menu items failed: ${e.message}`);
    };
    for (const {label, activate} of moduleItems) {
      const item = new PopupMenu.PopupMenuItem(label);
      item.connectObject('activate', () => activate(), this);
      menu.addMenuItem(item);
    };
    if (moduleItems.length > 0)
      menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    if (menuSizes.length > 0) {
      const sizeItem = new PopupMenu.PopupSubMenuMenuItem(_('Widget size'), false);

      for (const sizeKey of menuSizes) {
        const subItem = new PopupMenu.PopupMenuItem(sizeLabel(sizeKey));

        if (view.widget.size === sizeKey) {
          subItem.setOrnament(PopupMenu.Ornament.DOT);
        };

        subItem.connectObject('activate', () => {
          this._setWidgetSize(view.widget, sizeKey);
        }, this);
        sizeItem.menu.addMenuItem(subItem);
      };

      menu.addMenuItem(sizeItem);

      if (!menu.isEmpty()) {
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
      };
    };

    if (view.widget.type === 'photos') {
      const photoItem = new PopupMenu.PopupMenuItem(_('Change photo'));
      photoItem.connectObject('activate', () => {
        PhotosWidget.openPhotoChooser(view.widget, path => this._setWidgetPhoto(view.widget, view.body, path));
      }, this);
      menu.addMenuItem(photoItem);
    };

    this._addBackgroundMenu(menu, view);

    // Widget-in-widget: add / remove pages above or below this widget.
    const stackItem = new PopupMenu.PopupMenuItem(_('Widget pages'));
    stackItem.connectObject('activate', () => {
      this._openPagesWindow(view);
    }, this);
    menu.addMenuItem(stackItem);

    // Switch rows mirror the reference's Glass/Lock toggles. Glass is the
    // global style-mode (0 = glass, 1 = solid) — the same switch that lives
    // in preferences, now quickly reachable from the widget itself; the
    // 'changed::appearance' listener above rebuilds styles live.
    const glassItem = new PopupMenu.PopupSwitchMenuItem(_('Glass'), this._layoutSettings.get_int('style-mode') === 0);
    glassItem.connectObject('toggled', (_item, on) => {
      const mode = on ? 0 : 1;
      if (this._layoutSettings.get_int('style-mode') !== mode)
        this._layoutSettings.set_int('style-mode', mode);
    }, this);
    menu.addMenuItem(glassItem);

    const lockItem = new PopupMenu.PopupSwitchMenuItem(_('Lock Position'), Boolean(view.widget.pinned));
    lockItem.connectObject('toggled', (_item, on) => {
      if (Boolean(view.widget.pinned) !== on) {
        this.togglePin(view.widget.id);
      };
    }, this);
    menu.addMenuItem(lockItem);

    const settingsItem = new PopupMenu.PopupMenuItem(_('Widget settings'));
    settingsItem.connectObject('activate', () => {
      // Deep link: prefs opens straight on this widget's own page; widgets
      // without one land on Appearance.
      this._layoutSettings.set_string(
        'open-prefs-page',
        WIDGET_PREFS_PAGES.get(view.widget.type) ?? 'appearance',
      );
      this._extension.openPreferences();
    }, this);
    menu.addMenuItem(settingsItem);

    // Destructive action: set apart by a separator, red text + trash icon,
    // and a red highlight on hover (stylesheet.css).
    menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    const removeItem = new PopupMenu.PopupImageMenuItem(_('Remove widget'), 'user-trash-symbolic');
    removeItem.add_style_class_name('desktop-widgets-destructive-item');
    if (!this._gnomeTheme().dark)
      removeItem.add_style_class_name('desktop-widgets-destructive-item-light');
    removeItem.connectObject('activate', () => {
      this.removeWidget(view.widget.id);
    }, this);
    menu.addMenuItem(removeItem);

    view.contextMenu = menu;
    menu.open();
  },

  // "Background" submenu: Global / Own / Off, a 3×3 direction picker (the
  // arrow says where the gradient runs to; the centre is radial) and preset
  // palettes. Full colour editing lives in prefs (Appearance page).
  _addBackgroundMenu(menu, view) {
    const widget = view.widget;
    const sub = new PopupMenu.PopupSubMenuMenuItem(_('Background'), false);
    const current = () => this._gradientFor(widget)
      ?? {dir: 'b', colors: [...GRADIENT_PRESETS[0].colors]};
    const modeOf = () => widget.background === 'none'
      ? 'none'
      : (parseGradient(widget.background) ? 'own' : 'global');

    const modeItems = [
      ['global', _('Same as all widgets')],
      ['own', _('Own gradient')],
      ['none', _('No gradient')],
    ].map(([mode, text]) => {
      const item = new PopupMenu.PopupMenuItem(text);
      item.connectObject('activate', () => {
        if (mode === 'global')
          this._setWidgetBackground(view, null);
        else if (mode === 'none')
          this._setWidgetBackground(view, 'none');
        else
          this._setWidgetBackground(view, current());
      }, this);
      sub.menu.addMenuItem(item);
      return [mode, item];
    });

    const buttons = [];
    let swatches = [];
    const sync = () => {
      const mode = modeOf();
      for (const [m, item] of modeItems)
        item.setOrnament(m === mode ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE);
      const dir = this._gradientFor(widget)?.dir ?? null;
      for (const [d, button] of buttons)
        button.checked = d === dir;
      for (const area of swatches ?? [])
        area.queue_repaint();
    };

    sub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(_('Direction')));
    const gridItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
    const layout = new Clutter.GridLayout({column_spacing: 6, row_spacing: 6});
    const grid = new St.Widget({layout_manager: layout, x_expand: true, x_align: Clutter.ActorAlign.CENTER});
    DIRECTION_GRID.forEach(([dir, arrow], i) => {
      const button = new St.Button({
        label: arrow,
        style_class: 'desktop-widgets-gradient-dir',
        can_focus: true,
        toggle_mode: false,
      });
      button.connectObject('clicked', () => {
        this._setWidgetBackground(view, {...current(), dir});
        sync();
      }, this);
      layout.attach(button, i % 3, Math.floor(i / 3), 1, 1);
      buttons.push([dir, button]);
    });
    gridItem.add_child(grid);
    sub.menu.addMenuItem(gridItem);

    sub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(_('Colors')));
    const presetItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
    const presetLayout = new Clutter.GridLayout({column_spacing: 6, row_spacing: 6});
    const presetGrid = new St.Widget({layout_manager: presetLayout, x_expand: true, x_align: Clutter.ActorAlign.CENTER});
    swatches = [];
    GRADIENT_PRESETS.forEach((preset, i) => {
      // Drawn with Cairo so every stop shows, in the widget's direction.
      const area = new St.DrawingArea({width: 26, height: 26});
      area.connect('repaint', () => {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        paintGradientSwatch(cr, {dir: current().dir, colors: preset.colors}, w, h);
        cr.$dispose();
      });
      const swatch = new St.Button({
        child: area,
        style_class: 'desktop-widgets-gradient-swatch',
        can_focus: true,
        accessible_name: _(preset.name),
      });
      swatch.connectObject('clicked', () => {
        this._setWidgetBackground(view, {dir: current().dir, colors: [...preset.colors]});
        sync();
      }, this);
      presetLayout.attach(swatch, i % 8, Math.floor(i / 8), 1, 1);
      swatches.push(area);
    });
    presetItem.add_child(presetGrid);
    sub.menu.addMenuItem(presetItem);

    const editItem = new PopupMenu.PopupMenuItem(_('Edit colors…'));
    editItem.connectObject('activate', () => {
      this._layoutSettings.set_string('gradient-edit-target', widget.id);
      this._layoutSettings.set_string('open-prefs-page', 'appearance');
      this._extension.openPreferences();
    }, this);
    sub.menu.addMenuItem(editItem);

    sync();
    menu.addMenuItem(sub);
  },

  // value: a gradient spec (own), 'none' (off for this widget) or null
  // (follow the global gradient). Applied live while the widget keeps its
  // glass pane; a pane appearing/disappearing (solid mode) rebuilds.
  _setWidgetBackground(view, value) {
    const widget = view.widget;
    const hadBackdrop = !!view.glass;

    if (value === null)
      delete widget.background;
    else if (value === 'none')
      widget.background = 'none';
    else
      widget.background = parseGradient(value) ?? undefined;

    this._saveWidgets();

    if (this._widgetUsesBackdrop(widget) !== hadBackdrop) {
      this._hideContextMenus();
      this._scheduleAppearance('rebuild');
      return;
    };

    const style = this._styleForWidget(widget);
    if (style)
      (view.box ?? view.actor).set_style(style);
    this._updateGlassParamsForView(view);
    view._stackPrism?.restyle();
  },

  _destroyContextMenu(view) {
    // PopupMenuManager has no destroy() in GNOME 51; destroying the menu
    // removes it from its manager automatically.
    view.contextMenu?.destroy();
    view.contextMenu = null;
  },

  // ── Widget pages (widget-in-widget) ───────────────────────────────────
  // "Widget pages" as a separate GTK4 window (subprocess/pagesEditor.js): it edits
  // widget.stack in layout-json and the shell rebuilds the stack on change.
  // Widget type → preview SVG path (the same files as the old gallery cards).
  _stackWidgetIconPaths() {
    const names = {
      applauncher: 'app_launcher.svg', battery: 'battery.svg', binaryclock: 'binary_clock.svg',
      calendar: 'calendar.svg', clock: 'clock.svg', digitalclock: 'digidal_clock.svg', folder: 'folder.svg',
      github: 'github.svg', lava: 'lavat.svg', music: 'music.svg', notes: 'notes.svg', photos: 'photo.svg',
      pomodoro: 'pomodoro.svg', quicktoggles: 'quick_toggles.svg', screentime: 'sreen_time.svg',
      stopwatch: 'stopwatch.svg', system: 'system_monitor.svg', todo: 'task.svg', timer: 'timer.svg',
      weather: 'weather.svg',
    };
    return Object.fromEntries(Object.entries(names).map(([type, name]) =>
      [type, GLib.build_filenamev([EXTENSION_PATH, 'icons', 'widgets', name])]));
  },

  _openPagesWindow(view) {
    const id = String(view.widget.id);
    if (this._pagesWindows?.has(id))
      return;
    if (!this._pagesWindows)
      this._pagesWindows = new Map();
    // Make sure the layout on disk is current before the window reads it.
    this._saveWidgets();
    const sizeKeys = [...WIDGET_SIZE_KEYS];
    const sizeLabels = Object.fromEntries(sizeKeys.map(k => [k, sizeLabel(k)]));
    const typeNames = Object.fromEntries(Object.entries(WIDGET_TYPE_LABELS).map(([k, v]) => [k, _(v)]));
    const config = {
      schemaDir: GLib.build_filenamev([EXTENSION_PATH, 'schemas']),
      widgetId: id,
      limit: STACK_PAGE_LIMIT,
      typeNames,
      sizeLabels,
      catalog: this._stackGalleryCatalog(view.widget),
      icons: this._stackWidgetIconPaths(),
      // The pages window is a separate GTK process: it gets the translated texts.
      labels: {
        title: _('Widget pages'),
        hint: _('Hold a page and drag it to move it'),
        addAbove: _('Add page above'),
        addBelow: _('Add page below'),
        limit: _('Page limit reached'),
        mainWidget: _('Main widget'),
        above: _('Above'),
        below: _('Below'),
        moveUp: _('Move up'),
        moveDown: _('Move down'),
        remove: _('Remove page'),
        pagesAdded: _('%d of %d pages added'),
        gone: _('This widget no longer exists'),
      },
    };
    try {
      const configJson = JSON.stringify(config);
      const proc = Gio.Subprocess.new(
        ['gjs', '-m', `${EXTENSION_PATH}/subprocess/pagesEditor.js`, `${configJson}`],
        Gio.SubprocessFlags.NONE);
      this._pagesWindows.set(id, proc);
      proc.wait_async(null, () => this._pagesWindows?.delete(id));
    } catch (e) {
      warn('pages-window', `Cannot open the pages window: ${e.message}`);
    }
  },

  // Catalog for the pages drawer: every module type whose supported sizes
  // intersect the ones that fit the host's slot.
  _stackGalleryCatalog(hostWidget) {
    // Use the HOST widget's size (the first/main widget), not the active page
    const hostSize = hostWidget?.size ?? 'small';

    // Show ONLY widgets that support the EXACT same size as host widget
    // If host is medium (2x1), show only widgets that support medium, not mini
    return WIDGET_MODULES
      .map(widgetModule => {
        const type = widgetModule.type;
        const native = Array.isArray(widgetModule.supportedSizes) && widgetModule.supportedSizes.length > 0
          ? widgetModule.supportedSizes
          : null;
        
        // Check if widget supports host size
        const supportsHostSize = !native || native.includes(hostSize);
        
        // If widget doesn't support host size, exclude it
        if (!supportsHostSize) {
          return null;
        };

        return {
          type,
          label: _(WIDGET_TYPE_LABELS[type] ?? type),
          description: GALLERY_HINTS[type] ? _(GALLERY_HINTS[type]) : '',
          sizes: [hostSize], // Only show host size, no other sizes
          defaultSize: hostSize,
        };
      })
      .filter(record => record !== null); // Remove excluded widgets
  },
};
