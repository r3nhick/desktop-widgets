// Prefs: "Background Gradient" group on the Appearance page.
// Edits the global gradient (style-background-gradient) or one widget's
// override (widget.background in layout-json). Spec format: lib/gradient.js.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import cairo from 'gi://cairo';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {writeLayout} from '../layoutDoc.js';
import {WIDGET_TYPE_LABELS} from '../lib/widgetTypes.js';
import {
    DIRECTION_GRID, MAX_STOPS, MIN_STOPS, PRESETS,
    averageHex, hexToRgb, insertColor, linearEndpoints, parseGradient, serializeGradient,
} from '../lib/gradient.js';

const GLOBAL_KEY = 'style-background-gradient';
const DEFAULT_SPEC = {dir: 'b', colors: [...PRESETS[0].colors]};

function readWidgets(settings) {
    try {
        const value = JSON.parse(settings.get_string('layout-json') || '');
        return Array.isArray(value?.widgets) ? value.widgets : [];
    } catch (_e) {
        return [];
    }
}

function rgbaToHex(rgba) {
    const c = v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
    return `#${c(rgba.red)}${c(rgba.green)}${c(rgba.blue)}`;
}

// Cairo gradient that matches the shader (lib/gradient.js gradientPosition).
function paintGradient(cr, spec, width, height, radius) {
    const {dir, colors} = spec;
    let pattern;
    if (dir === 'radial') {
        const r = Math.hypot(width, height) / 2;
        pattern = new cairo.RadialGradient(width / 2, height / 2, 0, width / 2, height / 2, r);
    } else {
        pattern = new cairo.LinearGradient(...linearEndpoints(dir, width, height));
    }
    colors.forEach((hex, i) => {
        const c = hexToRgb(hex);
        pattern.addColorStopRGB(i / (colors.length - 1), c.r, c.g, c.b);
    });

    const r = Math.min(radius, width / 2, height / 2);
    cr.newSubPath();
    cr.arc(width - r, r, r, -Math.PI / 2, 0);
    cr.arc(width - r, height - r, r, 0, Math.PI / 2);
    cr.arc(r, height - r, r, Math.PI / 2, Math.PI);
    cr.arc(r, r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
    cr.setSource(pattern);
    cr.fill();
}

export function createGradientGroup(settings, {trackSource = () => {}} = {}) {
    // Drop-target highlight while dragging a colour over another one.
    const css = new Gtk.CssProvider();
    css.load_from_string('.dw-gradient-swatch { border-radius: 6px; margin: 0 2px; } '
        + '.dw-gradient-swatch:focus-visible { outline: 2px solid @accent_color; outline-offset: 2px; } '
        + '.dw-gradient-selected { outline: 2px solid @accent_color; outline-offset: 2px; } '
        + '.dw-gradient-drop { outline: 2px solid @accent_color; outline-offset: 3px; }');
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

    const group = new Adw.PreferencesGroup({
        title: _('Background Gradient'),
        description: _('Paint widget backgrounds with a gradient of 2–6 colours. A widget can also have its own gradient.'),
    });

    // ── Target: all widgets or one widget ────────────────────────────────
    let target = null; // null = global, otherwise a widget id
    const targetIds = [null];
    const targetModel = new Gtk.StringList();
    targetModel.append(_('All widgets'));
    const counts = {};
    for (const w of readWidgets(settings)) {
        counts[w.type] = (counts[w.type] ?? 0) + 1;
        const label = _(WIDGET_TYPE_LABELS[w.type] ?? w.type);
        targetModel.append(counts[w.type] > 1 ? `${label} ${counts[w.type]}` : label);
        targetIds.push(String(w.id));
    }
    const targetRow = new Adw.ComboRow({
        title: _('Apply to'),
        subtitle: _('Changing it for all widgets resets their own gradients'),
        model: targetModel,
    });
    group.add(targetRow);

    // Mode: global → on/off; widget → same as all / own / off.
    const modeModel = new Gtk.StringList();
    const modeRow = new Adw.ComboRow({title: _('Gradient'), model: modeModel});
    group.add(modeRow);
    // The Gradient style card already turns the gradient on, and the
    // per-widget menu is gone: these two rows are not needed in the UI.
    targetRow.visible = false;
    modeRow.visible = false;
    group.description = _('Paint widget backgrounds with a gradient of 2–6 colours.');

    // ── Spec access ──────────────────────────────────────────────────────
    const readMode = () => {
        if (target === null)
            return parseGradient(settings.get_string(GLOBAL_KEY)) ? 'own' : 'none';
        const w = readWidgets(settings).find(x => String(x.id) === target);
        if (w?.background === 'none')
            return 'none';
        return parseGradient(w?.background) ? 'own' : 'global';
    };
    const readSpec = () => {
        if (target === null)
            return parseGradient(settings.get_string(GLOBAL_KEY));
        const w = readWidgets(settings).find(x => String(x.id) === target);
        return parseGradient(w?.background) ?? parseGradient(settings.get_string(GLOBAL_KEY));
    };
    // value: spec | 'none' | null (widget: follow global)
    const write = value => {
        if (target === null) {
            // "All widgets" means all: drop per-widget overrides so every
            // widget follows the global gradient (only write if any exist).
            const widgets = readWidgets(settings);
            if (widgets.some(w => 'background' in w)) {
                for (const w of widgets)
                    delete w.background;
                writeLayout(settings, widgets);
            }
            settings.set_string(GLOBAL_KEY, value && value !== 'none' ? serializeGradient(value) : '');
            return;
        }
        const widgets = readWidgets(settings);
        const w = widgets.find(x => String(x.id) === target);
        if (!w)
            return;
        if (value === null)
            delete w.background;
        else
            w.background = value === 'none' ? 'none' : parseGradient(value);
        writeLayout(settings, widgets);
    };

    let spec = readSpec() ?? {...DEFAULT_SPEC, colors: [...DEFAULT_SPEC.colors]};
    let syncing = false;
    let saveSource = 0;
    const save = () => {
        // Colour drags fire fast; coalesce writes (layout-json rebuilds).
        if (saveSource)
            GLib.source_remove(saveSource);
        saveSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            saveSource = 0;
            write(spec);
            return GLib.SOURCE_REMOVE;
        });
        trackSource(saveSource);
    };

    // ── Preview ──────────────────────────────────────────────────────────
    const preview = new Gtk.DrawingArea({
        content_height: 72,
        hexpand: true,
        margin_top: 6, margin_bottom: 6, margin_start: 12, margin_end: 12,
    });
    preview.set_draw_func((_a, cr, width, height) => paintGradient(cr, spec, width, height, 16));
    const previewRow = new Adw.PreferencesRow({activatable: false});
    previewRow.set_child(preview);
    group.add(previewRow);

    // ── Direction: 3×3 arrows, centre = radial ───────────────────────────
    const dirRow = new Adw.ActionRow({
        title: _('Direction'),
        subtitle: _('Where the colours flow to; the centre spreads them from the middle'),
    });
    const dirGrid = new Gtk.Grid({row_spacing: 4, column_spacing: 4, valign: Gtk.Align.CENTER, margin_top: 6, margin_bottom: 6});
    const dirButtons = new Map();
    let firstToggle = null;
    DIRECTION_GRID.forEach(([dir, arrow], i) => {
        const button = new Gtk.ToggleButton({label: arrow, width_request: 36, height_request: 36});
        button.add_css_class('flat');
        if (firstToggle)
            button.set_group(firstToggle);
        else
            firstToggle = button;
        button.connect('toggled', () => {
            if (syncing || !button.active)
                return;
            spec = {...spec, dir};
            preview.queue_draw();
            redrawPresets();
            save();
        });
        dirGrid.attach(button, i % 3, Math.floor(i / 3), 1, 1);
        dirButtons.set(dir, button);
    });
    dirRow.add_suffix(dirGrid);
    group.add(dirRow);

    // ── Colours ──────────────────────────────────────────────────────────
    const colorsRow = new Adw.ActionRow({title: _('Colors'), subtitle: _('From the first to the last')});
    const colorsBox = new Gtk.Box({spacing: 4, valign: Gtk.Align.CENTER});
    colorsRow.add_suffix(colorsBox);
    group.add(colorsRow);

    let selected = -1; // index of the chosen colour; -1 = last
    const rebuildColors = () => {
        selected = selected < 0 || selected >= spec.colors.length ? spec.colors.length - 1 : selected;
        let child;
        while ((child = colorsBox.get_first_child()))
            colorsBox.remove(child);

        spec.colors.forEach((hex, i) => {
            // A plain drawn swatch, not Gtk.ColorDialogButton: its inner
            // GtkButton claims the press, which cancels any DragSource. Here
            // a GestureClick opens the colour dialog on release and the
            // DragSource takes over once the pointer moves past the
            // threshold (the click is then cancelled, no dialog).
            const swatch = new Gtk.DrawingArea({
                content_width: 40, content_height: 24,
                valign: Gtk.Align.CENTER,
                focusable: true,
                tooltip_text: _('Click to select, double-click to change, drag onto another colour to swap'),
            });
            swatch.set_cursor(Gdk.Cursor.new_from_name('grab', null));
            swatch.add_css_class('dw-gradient-swatch');
            if (i === selected)
                swatch.add_css_class('dw-gradient-selected');
            swatch.set_draw_func((_a, cr, w, h) => {
                const c = hexToRgb(spec.colors[i] ?? hex);
                const r = 6;
                cr.newSubPath();
                cr.arc(w - r, r, r, -Math.PI / 2, 0);
                cr.arc(w - r, h - r, r, 0, Math.PI / 2);
                cr.arc(r, h - r, r, Math.PI / 2, Math.PI);
                cr.arc(r, r, r, Math.PI, 3 * Math.PI / 2);
                cr.closePath();
                cr.setSourceRGB(c.r, c.g, c.b);
                cr.fillPreserve();
                cr.setSourceRGBA(1, 1, 1, 0.18);
                cr.setLineWidth(1);
                cr.stroke();
            });

            const pick = () => {
                const initial = new Gdk.RGBA();
                initial.parse(spec.colors[i]);
                const dialog = new Gtk.ColorDialog({with_alpha: false});
                dialog.choose_rgba(swatch.get_root(), initial, null, (_d, result) => {
                    let rgba;
                    try {
                        rgba = dialog.choose_rgba_finish(result);
                    } catch (_e) {
                        return; // dismissed
                    }
                    const colors = [...spec.colors];
                    colors[i] = rgbaToHex(rgba);
                    spec = {...spec, colors};
                    swatch.queue_draw();
                    preview.queue_draw();
                    save();
                });
            };
            const click = new Gtk.GestureClick({button: Gdk.BUTTON_PRIMARY});
            click.connect('released', (_g, nPress) => {
                if (nPress === 1) {
                    selected = i;
                    let k = 0;
                    for (let w = colorsBox.get_first_child(); w && k < spec.colors.length; w = w.get_next_sibling(), k++) {
                        if (k === i)
                            w.add_css_class('dw-gradient-selected');
                        else
                            w.remove_css_class('dw-gradient-selected');
                    }
                } else if (nPress === 2) {
                    pick();
                }
            });
            swatch.add_controller(click);
            const keys = new Gtk.EventControllerKey();
            keys.connect('key-pressed', (_c, keyval) => {
                if ([Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space].includes(keyval)) {
                    pick();
                    return true;
                }
                return false;
            });
            swatch.add_controller(keys);

            const drag = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
            drag.connect('prepare', () => Gdk.ContentProvider.new_for_value(String(i)));
            drag.connect('drag-begin', () => {
                drag.set_icon(new Gtk.WidgetPaintable({widget: swatch}),
                    swatch.get_width() / 2, swatch.get_height() / 2);
                swatch.set_opacity(0.35);
            });
            drag.connect('drag-end', () => swatch.set_opacity(1));
            swatch.add_controller(drag);

            const drop = new Gtk.DropTarget({actions: Gdk.DragAction.MOVE});
            drop.set_gtypes([GObject.TYPE_STRING]);
            drop.connect('enter', () => {
                swatch.add_css_class('dw-gradient-drop');
                return Gdk.DragAction.MOVE;
            });
            drop.connect('leave', () => swatch.remove_css_class('dw-gradient-drop'));
            drop.connect('drop', (_t, value) => {
                swatch.remove_css_class('dw-gradient-drop');
                const from = Number(value);
                if (!Number.isInteger(from) || from === i || !spec.colors[from])
                    return false;
                const colors = [...spec.colors];
                [colors[from], colors[i]] = [colors[i], colors[from]];
                spec = {...spec, colors};
                selected = i;
                // Rebuild after the drop finishes (we are inside its handler).
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    rebuildColors();
                    return GLib.SOURCE_REMOVE;
                });
                preview.queue_draw();
                save();
                return true;
            });
            swatch.add_controller(drop);

            colorsBox.append(swatch);
        });

        const remove = new Gtk.Button({icon_name: 'list-remove-symbolic', valign: Gtk.Align.CENTER, tooltip_text: _('Remove selected colour')});
        remove.add_css_class('flat');
        remove.sensitive = spec.colors.length > MIN_STOPS;
        remove.connect('clicked', () => {
            const colors = spec.colors.filter((_c, k) => k !== selected);
            spec = {...spec, colors};
            selected = Math.min(selected, colors.length - 1);
            rebuildColors();
            preview.queue_draw();
            save();
        });
        const add = new Gtk.Button({icon_name: 'list-add-symbolic', valign: Gtk.Align.CENTER, tooltip_text: _('Add colour')});
        add.add_css_class('flat');
        add.sensitive = spec.colors.length < MAX_STOPS;
        add.connect('clicked', () => {
            // New stop: the average of the existing colours, right after the selected one.
            spec = {...spec, colors: insertColor(spec.colors, selected, averageHex(spec.colors))};
            selected += 1;
            rebuildColors();
            preview.queue_draw();
            save();
        });
        colorsBox.append(remove);
        colorsBox.append(add);
    };

    // ── Presets ──────────────────────────────────────────────────────────
    // A wrapping grid of named cards: the gradient (in the current
    // direction) with its name under it.
    const presetsRow = new Adw.PreferencesRow({activatable: false});
    const presetsOuter = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL, spacing: 8,
        margin_top: 12, margin_bottom: 12, margin_start: 12, margin_end: 12,
    });
    presetsOuter.append(new Gtk.Label({label: _('Presets'), xalign: 0}));
    const presetsFlow = new Gtk.FlowBox({
        selection_mode: Gtk.SelectionMode.NONE,
        homogeneous: true,
        min_children_per_line: 4,
        max_children_per_line: 8,
        column_spacing: 6,
        row_spacing: 6,
    });
    const presetAreas = [];
    for (const preset of PRESETS) {
        const area = new Gtk.DrawingArea({content_width: 64, content_height: 40});
        area.set_draw_func((_a, cr, w, h) =>
            paintGradient(cr, {dir: spec.dir, colors: preset.colors}, w, h, 10));
        presetAreas.push(area);
        const label = new Gtk.Label({label: _(preset.name), ellipsize: 3});
        label.add_css_class('caption');
        const card = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 4});
        card.append(area);
        card.append(label);
        const button = new Gtk.Button({child: card, tooltip_text: _(preset.name)});
        button.add_css_class('flat');
        button.connect('clicked', () => {
            spec = {...spec, colors: [...preset.colors]};
            rebuildColors();
            preview.queue_draw();
            save();
        });
        presetsFlow.append(button);
    }
    presetsOuter.append(presetsFlow);
    presetsRow.set_child(presetsOuter);
    group.add(presetsRow);
    // Preset cards follow the chosen direction.
    const redrawPresets = () => presetAreas.forEach(a => a.queue_draw());

    // ── Mode + target wiring ─────────────────────────────────────────────
    const modeKeys = () => (target === null ? ['none', 'own'] : ['global', 'own', 'none']);
    const syncAll = () => {
        syncing = true;
        const keys = modeKeys();
        const labels = target === null
            ? [_('Off'), _('On')]
            : [_('Same as all widgets'), _('Own gradient'), _('Off')];
        modeModel.splice(0, modeModel.get_n_items(), labels);
        const mode = readMode();
        modeRow.selected = Math.max(0, keys.indexOf(mode));

        spec = readSpec() ?? {...DEFAULT_SPEC, colors: [...DEFAULT_SPEC.colors]};
        dirButtons.get(spec.dir)?.set_active(true);
        rebuildColors();
        preview.queue_draw();
        redrawPresets();

        // Editing rows only make sense for an own/global gradient.
        const editable = mode === 'own';
        for (const row of [previewRow, dirRow, colorsRow, presetsRow])
            row.visible = editable;
        syncing = false;
    };

    modeRow.connect('notify::selected', () => {
        if (syncing)
            return;
        const mode = modeKeys()[modeRow.selected];
        if (mode === 'own')
            write(readSpec() ?? spec);
        else if (mode === 'none')
            write('none');
        else
            write(null);
        syncAll();
    });

    // External change (Gradient style card, context menu, reset) flips the
    // global gradient on/off: refresh the mode row. Own edits keep the same
    // mode, so colour drags are not disturbed.
    settings.connect(`changed::${GLOBAL_KEY}`, () => {
        if (target === null && (readMode() === 'own') !== (modeRow.selected === 1))
            syncAll();
    });

    targetRow.connect('notify::selected', () => {
        target = targetIds[targetRow.selected] ?? null;
        syncAll();
    });

    // Deep link from a widget's context menu ("Edit colors…").
    const deepTarget = settings.get_string('gradient-edit-target');
    if (deepTarget) {
        settings.set_string('gradient-edit-target', '');
        const index = targetIds.indexOf(deepTarget);
        if (index > 0) {
            target = deepTarget;
            targetRow.selected = index;
        }
    }

    syncAll();
    return group;
}

