// Registers a hidden .desktop entry for a GTK editor window so GNOME Shell's
// top bar shows a proper name instead of the raw application id.
// Used by the shell (at enable, so the shell's app cache has it before the
// window opens) and by the subprocesses. Async IO only; gi:// imports only.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');

export async function registerAppEntry(appId, name, icon = 'accessories-text-editor') {
    try {
        const dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']);
        const file = Gio.File.new_for_path(GLib.build_filenamev([dir, `${appId}.desktop`]));
        const clean = String(name).replace(/[\r\n]/g, ' ');
        const text = `[Desktop Entry]\nType=Application\nName=${clean}\nIcon=${icon}\nNoDisplay=true\nStartupWMClass=${appId}\nExec=true\n`;

        try {
            const [old] = await file.load_contents_async(null);
            if (new TextDecoder().decode(old) === text)
                return;
        } catch (_e) { /* missing: create it */ }

        const bytes = new GLib.Bytes(new TextEncoder().encode(text));
        try {
            await file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.NONE, null);
        } catch (_e) {
            // The applications directory may not exist yet.
            GLib.mkdir_with_parents(dir, 0o755);
            await file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.NONE, null);
        }
    } catch (e) {
        console.warn(`[desktop-widgets] appEntry: ${e.message}`);
    }
}
