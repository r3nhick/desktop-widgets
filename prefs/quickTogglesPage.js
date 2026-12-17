// Prefs: Quick Toggles page (S4) — which toggles the widget shows and in
// what order. Selected toggles come first in their display order and can
// be dragged to reorder; the rest follow, switched off.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {DEFAULT_ITEMS, TOGGLE_IDS, capacityHints, moveItem, parseItems} from '../lib/quickToggles.js';

const KEY = 'quicktoggles-items';

const NAMES = () => ({
    wifi: _('Wi‑Fi'), bluetooth: _('Bluetooth'), dnd: _('Do Not Disturb'), dark: _('Dark Style'),
    nightlight: _('Night Light'), keepawake: _('Keep Awake'), mic: _('Microphone'), sound: _('Sound'),
    power: _('Power Mode'),
});
const ICONS = {
    wifi: 'network-wireless-signal-excellent-symbolic', bluetooth: 'bluetooth-active-symbolic',
    dnd: 'notifications-disabled-symbolic', dark: 'weather-clear-night-symbolic',
    nightlight: 'night-light-symbolic', keepawake: 'preferences-desktop-screensaver-symbolic',
    mic: 'audio-input-microphone-symbolic', sound: 'audio-volume-high-symbolic',
    power: 'power-profile-balanced-symbolic',
};
const SIZE_NAMES = () => ({mini: _('Mini'), small: _('Small'), medium: _('Medium')});

export function createQuickTogglesPage(settings) {
    const page = new Adw.PreferencesPage();
    const group = new Adw.PreferencesGroup({
        title: _('Quick Toggles Widget'),
        description: _('Choose which toggles the widget shows. Drag to change their order.'),
        margin_top: 12,
    });
    page.add(group);

    const lookGroup = new Adw.PreferencesGroup({title: _('Look')});
    const accentRow = new Adw.SwitchRow({
        title: _('Use accent color'),
        subtitle: _('Fill active toggles with the system or custom accent color'),
    });
    settings.bind('quicktoggles-use-accent-color', accentRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    lookGroup.add(accentRow);
    page.add(lookGroup);

    const hintGroup = new Adw.PreferencesGroup();
    const hint = new Gtk.Label({xalign: 0, wrap: true, css_classes: ['dim-label']});
    hintGroup.add(hint);
    page.add(hintGroup);

    const resetGroup = new Adw.PreferencesGroup();
    const reset = new Gtk.Button({label: _('Reset to Defaults'), halign: Gtk.Align.START});
    reset.connect('clicked', () => settings.set_strv(KEY, DEFAULT_ITEMS));
    resetGroup.add(reset);
    page.add(resetGroup);

    const css = new Gtk.CssProvider();
    css.load_from_string('.dw-qt-drop { box-shadow: inset 0 2px 0 @accent_color; }');
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);

    let rows = [];
    let syncing = false;

    const rebuild = () => {
        syncing = true;
        for (const row of rows)
            group.remove(row);
        rows = [];

        const selected = parseItems(settings.get_strv(KEY));
        const order = [...selected, ...TOGGLE_IDS.filter(id => !selected.includes(id))];
        const names = NAMES();

        order.forEach(id => {
            const isOn = selected.includes(id);
            const index = selected.indexOf(id);
            const row = new Adw.ActionRow({title: names[id]});
            const handle = new Gtk.Image({icon_name: 'list-drag-handle-symbolic', opacity: isOn ? 1 : 0.25});
            // add_prefix prepends: icon first, so the drag handle ends up leftmost.
            row.add_prefix(new Gtk.Image({icon_name: ICONS[id]}));
            row.add_prefix(handle);
            const toggle = new Gtk.Switch({active: isOn, valign: Gtk.Align.CENTER});
            toggle.connect('notify::active', () => {
                if (syncing)
                    return;
                const current = parseItems(settings.get_strv(KEY));
                settings.set_strv(KEY, toggle.active
                    ? [...current.filter(x => x !== id), id]
                    : current.filter(x => x !== id));
            });
            row.add_suffix(toggle);
            row.activatable_widget = toggle;

            if (isOn) {
                // Drag a selected row onto another selected row to move it there.
                const drag = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
                drag.connect('prepare', () => Gdk.ContentProvider.new_for_value(String(index)));
                drag.connect('drag-begin', () => {
                    drag.set_icon(new Gtk.WidgetPaintable({widget: row}), 20, 20);
                    row.set_opacity(0.4);
                });
                drag.connect('drag-end', () => row.set_opacity(1));
                row.add_controller(drag);

                const drop = new Gtk.DropTarget({actions: Gdk.DragAction.MOVE});
                drop.set_gtypes([GObject.TYPE_STRING]);
                drop.connect('enter', () => {
                    row.add_css_class('dw-qt-drop');
                    return Gdk.DragAction.MOVE;
                });
                drop.connect('leave', () => row.remove_css_class('dw-qt-drop'));
                drop.connect('drop', (_t, value) => {
                    row.remove_css_class('dw-qt-drop');
                    const from = Number(value);
                    if (!Number.isInteger(from) || from === index)
                        return false;
                    const next = moveItem(parseItems(settings.get_strv(KEY)), from, index);
                    // Write after the drop completes: the write rebuilds these rows.
                    GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        settings.set_strv(KEY, next);
                        return GLib.SOURCE_REMOVE;
                    });
                    return true;
                });
                row.add_controller(drop);
            }

            group.add(row);
            rows.push(row);
        });

        // Capacity hint, e.g. "Small shows the first 4 of 6."
        const sizeNames = SIZE_NAMES();
        const cuts = capacityHints(selected.length);
        if (selected.length === 0)
            hint.label = _('No toggles selected: the widget will be empty.');
        else if (cuts.length === 0)
            hint.label = _('Every size shows all selected toggles.');
        else
            hint.label = cuts.map(c => _('%s shows the first %d of %d.').format(sizeNames[c.size], c.shown, c.of)).join('\n');
        syncing = false;
    };

    const id = settings.connect(`changed::${KEY}`, rebuild);
    page.connect('destroy', () => settings.disconnect(id));
    rebuild();
    return page;
}

