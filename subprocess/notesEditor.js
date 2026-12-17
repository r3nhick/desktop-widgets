#!@GJS@ -m
// Notes editor window (separate GTK4 process; the shell cannot load GTK).
// Usage: gjs -m subprocess/notesEditor.js <data-file.json> <font-size> <focus: title|body>
// Reads/writes {title, notes}; the widget watches the file and updates live.

import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {registerAppEntry} from './appEntry.js';

const [file, fontArg = '18', focus = 'body', titleHint = 'Title…', appName = 'Quick Notes'] = ARGV;
if (!file) {
    printerr('usage: subprocess/notesEditor.js <file> [font-size] [title|body]');
    imports.system.exit(2);
}
const fontSize = Math.max(8, parseInt(fontArg, 10) || 18);

function load() {
    try {
        const [, bytes] = GLib.file_get_contents(file);
        const data = JSON.parse(new TextDecoder().decode(bytes));
        return {title: String(data.title ?? ''), notes: String(data.notes ?? '')};
    } catch (_e) {
        return {title: '', notes: ''};
    }
}

function main() {
    const appId = 'org.gnome.shell.extensions.desktop_widgets_r3nhick.NotesEditor';
    registerAppEntry(appId, appName, 'accessories-text-editor');
    const app = new Adw.Application({
        application_id: appId,
        flags: Gio.ApplicationFlags.NON_UNIQUE,
    });

    app.connect('activate', () => {
        const data = load();
        GLib.set_application_name(appName);
        const win = new Adw.ApplicationWindow({application: app, title: appName, default_width: 520, default_height: 460});

        const title = new Gtk.Entry({text: data.title, placeholder_text: titleHint, hexpand: true});
        const view = new Gtk.TextView({
            wrap_mode: Gtk.WrapMode.WORD_CHAR, top_margin: 10, bottom_margin: 10, left_margin: 12, right_margin: 12,
            vexpand: true, hexpand: true,
        });
        const css = new Gtk.CssProvider();
        css.load_from_string(`textview { font-size: ${fontSize}px; }`);
        view.get_style_context().add_provider(css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        view.buffer.text = data.notes;

        const header = new Adw.HeaderBar({title_widget: title});
        const scroll = new Gtk.ScrolledWindow({child: view, vexpand: true});
        const toolbar = new Adw.ToolbarView({content: scroll});
        toolbar.add_top_bar(header);
        win.set_content(toolbar);

        let timer = 0;
        const save = () => {
            if (timer) {
                GLib.source_remove(timer);
                timer = 0;
            }
            const json = JSON.stringify({title: title.text, notes: view.buffer.text});
            try {
                Gio.File.new_for_path(file).replace_contents(
                    new TextEncoder().encode(json), null, false, Gio.FileCreateFlags.NONE, null);
            } catch (e) {
                printerr(`notes editor: save failed: ${e.message}`);
            }
        };
        const schedule = () => {
            if (timer)
                GLib.source_remove(timer);
            timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                timer = 0;
                save();
                return GLib.SOURCE_REMOVE;
            });
        };
        const syncTitle = () => {
            win.title = title.text.trim() || appName;
        };
        syncTitle();
        title.connect('changed', () => {
            syncTitle();
            schedule();
        });
        view.buffer.connect('changed', schedule);
        title.connect('activate', () => view.grab_focus());
        win.connect('close-request', () => {
            save();
            return false;
        });

        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_c, keyval) => {
            if (keyval === 0xff1b) { // Escape
                win.close();
                return true;
            }
            return false;
        });
        win.add_controller(keys);

        win.present();
        (focus === 'title' ? title : view).grab_focus();
    });

    app.run([]);
}

main();
