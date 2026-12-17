// Registers a hidden .desktop entry for a subprocess window so GNOME Shell's
// top bar shows a proper name instead of the raw application id.
// Must run before the window is mapped. Pure gi:// imports only.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function registerAppEntry(appId, name, icon = 'accessories-text-editor') {
    try {
        const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
        GLib.mkdir_with_parents(dir, 0o755);
        const path = GLib.build_filenamev([dir, `${appId}.desktop`]);
        const clean = String(name).replace(/[\r\n]/g, ' ');
        const text = `[Desktop Entry]\nType=Application\nName=${clean}\nIcon=${icon}\nNoDisplay=true\nStartupWMClass=${appId}\nExec=true\n`;
        const file = Gio.File.new_for_path(path);
        try {
            const [, old] = file.load_contents(null);
            if (new TextDecoder().decode(old) === text)
                return;
        } catch (_e) { /* missing: create it */ }
        file.replace_contents(new TextEncoder().encode(text), null, false, Gio.FileCreateFlags.NONE, null);
    } catch (e) {
        console.warn(`[desktop-widgets] appEntry: ${e.message}`);
    }
}
