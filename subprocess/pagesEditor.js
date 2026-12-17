#!@GJS@ -m
// "Widget pages" window (separate GTK4 process). Edits widget.stack inside
// layout-json; the shell notices the change and rebuilds the stack itself.
// Usage: gjs -m subprocess/pagesEditor.js '<json>'
//   json: {schemaDir, widgetId, limit, typeNames{type:label}, sizeLabels{size:label},
//          catalog[{type,label,description,defaultSize}]}

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {writeLayout} from '../layoutDoc.js';
import {registerAppEntry} from './appEntry.js';

const cfg = JSON.parse(ARGV[0] ?? '{}');
const SCHEMA = 'org.gnome.shell.extensions.desktop-widgets-r3nhick';

// Created in main(): nothing is built while the module is merely imported.
let settings = null;

const L = {
    title: 'Widget pages', hint: 'Hold a page and drag it to move it', addAbove: 'Add page above',
    addBelow: 'Add page below', limit: 'Page limit reached', mainWidget: 'Main widget', above: 'Above',
    below: 'Below', moveUp: 'Move up', moveDown: 'Move down', remove: 'Remove page',
    pagesAdded: '%d of %d pages added', gone: 'This widget no longer exists',
    ...(cfg.labels ?? {}),
};

const typeName = t => cfg.typeNames?.[t] ?? t;
const sizeName = s => cfg.sizeLabels?.[s] ?? s;

function readWidgets() {
    try {
        const doc = JSON.parse(settings.get_string('layout-json') || '');
        return Array.isArray(doc?.widgets) ? doc.widgets : [];
    } catch (_e) {
        return [];
    }
}

// Read-modify-write on a fresh copy, so concurrent shell saves are not lost.
function mutate(fn) {
    const widgets = readWidgets();
    const host = widgets.find(w => String(w.id) === String(cfg.widgetId));
    if (!host)
        return false;
    if (!Array.isArray(host.stack))
        host.stack = [];
    fn(host);
    writeLayout(settings, widgets);
    return true;
}

// Widget-type preview (the SVGs shown in the old gallery), or a generic icon.
function preview(type, w, h = Math.round(w * 0.55)) {
    const path = cfg.icons?.[type];
    let pic;
    if (path && GLib.file_test(path, GLib.FileTest.EXISTS)) {
        pic = Gtk.Picture.new_for_filename(path);
        pic.content_fit = Gtk.ContentFit.CONTAIN;
        pic.can_shrink = true;
    } else {
        pic = new Gtk.Image({icon_name: 'view-grid-symbolic', pixel_size: Math.round(h * 0.6)});
    }
    pic.set_size_request(w, h);
    pic.set_valign(Gtk.Align.CENTER);
    pic.add_css_class('qp-preview');
    return pic;
}

const hostWidget = () => readWidgets().find(w => String(w.id) === String(cfg.widgetId));
const pages = host => (host?.stack ?? []).filter(e => e && e.type);

// Order as on the desktop: above pages, the main widget (null), below pages.
function orderOf(host) {
    const all = pages(host);
    return [...all.filter(e => e.side === 'above'), null, ...all.filter(e => (e.side ?? 'below') !== 'above')];
}

function applyOrder(host, order) {
    const mainAt = order.indexOf(null);
    const above = order.slice(0, mainAt).map(e => Object.assign(e, {side: 'above'}));
    const below = order.slice(mainAt + 1).map(e => Object.assign(e, {side: 'below'}));
    const rest = (host.stack ?? []).filter(e => !e || !e.type);
    host.stack = [...above, ...below, ...rest];
}

function main() {
    const source = Gio.SettingsSchemaSource.new_from_directory(
        cfg.schemaDir, Gio.SettingsSchemaSource.get_default(), false);
    settings = new Gio.Settings({settings_schema: source.lookup(SCHEMA, false)});

    const appId = 'org.gnome.shell.extensions.desktop_widgets_r3nhick.PagesEditor';
    registerAppEntry(appId, L.title, 'view-paged-symbolic');
    const app = new Adw.Application({
        application_id: appId,
        flags: Gio.ApplicationFlags.NON_UNIQUE,
    });

    app.connect('activate', () => {
        const css = new Gtk.CssProvider();
        css.load_from_string('.qp-page, .qp-page:hover, .qp-page:active { background: none; } .qp-drop { box-shadow: inset 0 3px 0 @accent_bg_color; } .qp-card { padding: 10px; border-radius: 18px; } .qp-preview { margin: 4px 0; } .qp-card:hover { background: alpha(@accent_bg_color, 0.14); }');
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        GLib.set_application_name(L.title);
        const win = new Adw.ApplicationWindow({application: app, title: L.title, default_width: 760, default_height: 780});
        const toolbar = new Adw.ToolbarView();
        const header = new Adw.HeaderBar();
        const heading = new Adw.WindowTitle({title: L.title, subtitle: ''});
        header.set_title_widget(heading);
        toolbar.add_top_bar(header);

        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({description: L.hint});
        page.add(group);
        toolbar.set_content(page);
        win.set_content(toolbar);

        let rows = [];

        const openGallery = side => {
            const dialog = new Adw.Dialog({title: side === 'above' ? L.addAbove : L.addBelow,
                content_width: 900, content_height: 700});
            const tb = new Adw.ToolbarView();
            tb.add_top_bar(new Adw.HeaderBar());
            const flow = new Gtk.FlowBox({
                selection_mode: Gtk.SelectionMode.NONE, homogeneous: true, activate_on_single_click: true,
                min_children_per_line: 2, max_children_per_line: 3, row_spacing: 12, column_spacing: 12,
                margin_top: 14, margin_bottom: 14, margin_start: 14, margin_end: 14, valign: Gtk.Align.START,
            });
            for (const rec of cfg.catalog ?? []) {
                const card = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6,
                    margin_top: 10, margin_bottom: 10, margin_start: 8, margin_end: 8});
                const thumb = preview(rec.type, 250, 140);
                thumb.set_halign(Gtk.Align.CENTER);
                card.append(thumb);
                const name = new Gtk.Label({label: rec.label, css_classes: ['title-4'], ellipsize: 3});
                const hint = new Gtk.Label({label: rec.description ?? '', css_classes: ['dim-label'],
                    wrap: true, justify: Gtk.Justification.CENTER, lines: 2, ellipsize: 3, max_width_chars: 28});
                card.append(name);
                card.append(hint);
                const button = new Gtk.Button({child: card, css_classes: ['qp-card']});
                button.connect('clicked', () => {
                    mutate(host => {
                        if (pages(host).length >= cfg.limit)
                            return;
                        const entry = {type: rec.type, key: Math.random().toString(36).slice(2, 9), data: {},
                            size: rec.defaultSize ?? null, side};
                        if (side === 'above')
                            host.stack.unshift(entry);
                        else
                            host.stack.push(entry);
                    });
                    dialog.close();
                    rebuild();
                });
                flow.append(button);
            }
            tb.set_content(new Gtk.ScrolledWindow({child: flow, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER}));
            dialog.set_child(tb);
            dialog.present(win);
        };

        const addRow = side => {
            const full = pages(hostWidget()).length >= cfg.limit;
            const row = new Adw.ActionRow({
                title: full ? L.limit : (side === 'above' ? L.addAbove : L.addBelow),
                activatable: !full, sensitive: !full,
            });
            row.add_prefix(new Gtk.Image({icon_name: 'list-add-symbolic'}));
            row.connect('activated', () => openGallery(side));
            return row;
        };

        const iconButton = (icon, tip, sensitive, onClick, css = null) => {
            const b = new Gtk.Button({icon_name: icon, tooltip_text: tip, sensitive, valign: Gtk.Align.CENTER});
            b.add_css_class('flat');
            if (css)
                b.add_css_class(css);
            b.connect('clicked', onClick);
            return b;
        };

        // Hold a page and drag it onto another to move it there (the main widget
        // takes part: moving a page past it switches the page's side).
        const makeDraggable = (row, key) => {
            row.add_css_class('qp-page');
            row.set_activatable(false);
            const drag = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
            drag.connect('prepare', () => Gdk.ContentProvider.new_for_value(key));
            drag.connect('drag-begin', () => {
                drag.set_icon(new Gtk.WidgetPaintable({widget: row}), 24, 24);
                row.set_opacity(0.4);
            });
            drag.connect('drag-end', () => row.set_opacity(1));
            row.add_controller(drag);

            const drop = new Gtk.DropTarget({actions: Gdk.DragAction.MOVE});
            drop.set_gtypes([GObject.TYPE_STRING]);
            drop.connect('enter', () => {
                row.add_css_class('qp-drop');
                return Gdk.DragAction.MOVE;
            });
            drop.connect('leave', () => row.remove_css_class('qp-drop'));
            drop.connect('drop', (_t, value) => {
                row.remove_css_class('qp-drop');
                if (typeof value !== 'string' || value === key)
                    return false;
                // Write after the drop completes: the write rebuilds these rows.
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    mutate(h => {
                        const o = orderOf(h);
                        const keyOf = e => (e === null ? '__main__' : e.key);
                        const from = o.findIndex(e => keyOf(e) === value);
                        const to = o.findIndex(e => keyOf(e) === key);
                        if (from < 0 || to < 0)
                            return;
                        const [item] = o.splice(from, 1);
                        o.splice(to, 0, item);
                        applyOrder(h, o);
                    });
                    rebuild();
                    return GLib.SOURCE_REMOVE;
                });
                return true;
            });
            row.add_controller(drop);
        };

        const rebuild = () => {
            for (const r of rows)
                group.remove(r);
            rows = [];
            const host = hostWidget();
            if (!host) {
                heading.subtitle = L.gone;
                return;
            }
            const count = pages(host).length;
            heading.subtitle = `${typeName(host.type)} · ${L.pagesAdded.replace('%d', count).replace('%d', cfg.limit)}`;

            const order = orderOf(host);
            const add = row => {
                group.add(row);
                rows.push(row);
            };
            add(addRow('above'));
            order.forEach((entry, pos) => {
                if (entry === null) {
                    const row = new Adw.ActionRow({title: typeName(host.type),
                        subtitle: `${L.mainWidget} · ${sizeName(host.size)}`});
                    row.add_prefix(preview(host.type, 130, 72));
                    row.add_suffix(new Gtk.Image({icon_name: 'view-pin-symbolic', opacity: 0.6, tooltip_text: L.mainWidget}));
                    makeDraggable(row, '__main__');
                    add(row);
                    return;
                }
                const row = new Adw.ActionRow({title: typeName(entry.type),
                    subtitle: `${entry.side === 'above' ? L.above : L.below} · ${sizeName(entry.size || host.size)}`});
                row.add_prefix(preview(entry.type, 130, 72));
                const move = delta => mutate(h => {
                    const o = orderOf(h);
                    const from = o.findIndex(e => e && e.key === entry.key);
                    const to = from + delta;
                    if (from < 0 || to < 0 || to >= o.length)
                        return;
                    [o[from], o[to]] = [o[to], o[from]];
                    applyOrder(h, o);
                }) && rebuild();
                row.add_suffix(iconButton('go-up-symbolic', L.moveUp, pos > 0, () => move(-1)));
                row.add_suffix(iconButton('go-down-symbolic', L.moveDown, pos < order.length - 1, () => move(1)));
                row.add_suffix(iconButton('user-trash-symbolic', L.remove, true, () => {
                    mutate(h => {
                        h.stack = h.stack.filter(e => !(e && e.key === entry.key));
                    });
                    rebuild();
                }, 'destructive-action'));
                makeDraggable(row, entry.key);
                add(row);
            });
            add(addRow('below'));
        };

        // Follow outside changes (e.g. the widget is removed or moved in the shell).
        const id = settings.connect('changed::layout-json', () => rebuild());
        win.connect('close-request', () => {
            settings.disconnect(id);
            return false;
        });

        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_c, keyval) => {
            if (keyval === 0xff1b) {
                win.close();
                return true;
            }
            return false;
        });
        win.add_controller(keys);

        rebuild();
        win.present();
    });

    app.run([]);
}

main();
