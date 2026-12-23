/*
 * Notes widget
 * Adapted for desktop-widgets@r3nhick rendering system
 * Markdown support: bold (**text**), italic (*text*), checkboxes, headers
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Pango from 'gi://Pango';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import { getDataDir, isActorDestroyed, loadJsonFromFileAsync, saveJsonToFile, saveJsonToFileSync, cssColorToRgba } from '../../utils/ported.js';
import { bindHoverShrink } from '../../lib/buttonBounce.js';
import { EXTENSION_PATH } from '../../paths.js';

export const type = 'notes';
export const label = 'Quick Notes';
export const defaultSize = 'medium';
export const supportedSizes = ['small', 'medium', 'large', 'portrait', 'mini', 'minilarge'];

const SECONDARY_OPACITY = 0.55;

// Default sample shown in fresh notes, and its task-flavored predecessor.
const OLD_NOTE_CONTENT_SAMPLE = '- [ ] Task 1\n- [x] Task 2\n\n**Click edit to start**';
const NOTE_CONTENT_SAMPLE = 'Write anything here — plans, ideas, links.\n\n*Markdown is supported*: **bold**, *italic* and # headers.\n\nClick the edit button (top right) to change this note.';

const MARKDOWN_RULES = [
    [/\*\*(.*?)\*\*/g, '<b>$1</b>'],
    [/\*(.*?)\*/g, '<i>$1</i>'],
    [/^- \[ \]/gm, '☐ '],
    [/^- \[x\]/gm, '☑ '],
    [/^### (.*$)/gm, '<span size="large" weight="bold">$1</span>'],
    [/^## (.*$)/gm, '<span size="x-large" weight="bold">$1</span>'],
    [/^# (.*$)/gm, '<span size="xx-large" weight="bold">$1</span>'],
];

function convertMarkdownToPango(text) {
    if (!text) return '';
    let escaped = GLib.markup_escape_text(text, -1);
    for (const [regex, replacement] of MARKDOWN_RULES) {
        escaped = escaped.replace(regex, replacement);
    }
    // Overlapping markers ("*a **b* c**") produce mis-nested tags; Pango
    // then rejects the whole markup and the note rendered EMPTY. Fall back
    // to the plain (escaped) text in that case.
    try {
        Pango.parse_markup(escaped, -1, '\0');
    } catch (_e) {
        return GLib.markup_escape_text(text, -1);
    }
    return escaped;
}

const openEditors = new Map(); // data file → Gio.Subprocess

function launchEditor(file, fontSize, focus) {
    if (openEditors.has(file))
        return; // already open
    try {
        const titleHint = _('Title…');
        const appName = _('Quick Notes');
        const proc = Gio.Subprocess.new(['gjs', '-m', `${EXTENSION_PATH}/subprocess/notesEditor.js`, `${file}`, `${fontSize}`, `${focus}`, `${titleHint}`, `${appName}`],
            Gio.SubprocessFlags.NONE);
        openEditors.set(file, proc);
        proc.wait_async(null, (process, result) => {
            try { process.wait_finish(result); } catch (_error) {}
            if (openEditors.get(file) === proc)
                openEditors.delete(file);
        });
    } catch (e) {
        console.warn(`[desktop-widgets notes] cannot open editor: ${e.message}`);
    }
}

// GNOME review rule: the editor subprocesses outlive the widget, not the
// extension; force them shut on disable (skip any already exited).
export function closeNoteEditors() {
    for (const proc of openEditors.values()) {
        try { proc.force_exit(); } catch (_error) { /* already stopped */ }
    }
    openEditors.clear();
}

export function style(theme) {
    return `background-color: ${theme.background}; border-color: ${theme.border}; color: ${theme.text};`;
}

export function render({ body, widget, theme, settings }) {
    const textColor = theme.text;
    const dataFilePath = GLib.build_filenamev([getDataDir('notes'), `notes-${widget.id}.json`]);

    let titleFontSize = settings?.get_int('notes-title-font-size') ?? 16;
    let contentFontSize = settings?.get_int('notes-content-font-size') ?? 18;

    // Controls get a translucent band derived from the text color instead
    // of the shell theme's solid .button fill, which painted a dark opaque
    // block over the Glass backdrop. Works on Solid cards as well.
    const textRgba = alpha => cssColorToRgba(textColor, alpha);
    const titleStyle = () => `color: ${textColor}; font-size: ${titleFontSize}px; font-weight: 600; opacity: ${SECONDARY_OPACITY};`;

    let noteTitle = _('Quick Notes');
    let noteContent = _(NOTE_CONTENT_SAMPLE);
    let notesLoaded = false;
    const state = { settingsHandlers: [] };

    const mainBox = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
        y_expand: true,
        style: `padding: 8px;`,
    });

    // Header: the title and the edit button. Editing happens in a separate
    // GTK window (subprocess/notesEditor.js): the shell cannot host a reliable
    // text editor.
    const headerBox = new St.BoxLayout({
        x_expand: true,
        style: 'margin-bottom: 6px;',
    });

    const titleLabel = new St.Label({
        text: noteTitle,
        style: titleStyle(),
        x_expand: true,
        y_align: Clutter.ActorAlign.CENTER,
        reactive: true,
    });
    titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

    const editIcon = new St.Icon({
        icon_name: 'document-edit-symbolic',
        icon_size: 16,
        style: `color: ${textColor}; opacity: 0.6;`,
    });

    const editButton = new St.Button({
        child: editIcon,
        style: `background-color: ${textRgba(0.08)}; border: none; box-shadow: none;`
            + ' border-radius: 9px; padding: 6px 10px; margin-left: 6px;',
        can_focus: true,
        track_hover: true,
        y_align: Clutter.ActorAlign.CENTER,
    });
    bindHoverShrink(editButton);

    headerBox.add_child(titleLabel);
    headerBox.add_child(editButton);
    mainBox.add_child(headerBox);

    const scrollView = new St.ScrollView({
        x_expand: true,
        y_expand: true,
    });
    scrollView.set_policy(St.PolicyType.NEVER, St.PolicyType.EXTERNAL);

    const scrollContent = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        x_expand: true,
    });
    scrollView.set_child(scrollContent);
    mainBox.add_child(scrollView);

    const viewerContainer = new St.BoxLayout({
        style: `color: ${textColor};`,
        x_expand: true,
    });

    const displayLabel = new Clutter.Text({
        font_name: `${contentFontSize}px`,
        use_markup: true,
        editable: false,
        selectable: false,
        reactive: true,
        line_wrap: true,
        x_expand: true,
    });
    viewerContainer.add_child(displayLabel);
    viewerContainer.connect('style-changed', () => {
        if (isActorDestroyed(body) || !viewerContainer.get_stage()) return;
        displayLabel.set_color(viewerContainer.get_theme_node().get_foreground_color());
    });
    scrollContent.add_child(viewerContainer);

    const showViewer = () => {
        titleLabel.set_text(noteTitle);
        displayLabel.set_markup(convertMarkdownToPango(noteContent));
    };

    const showEditor = (focus = 'body') => {
        if (!notesLoaded || openEditors.has(dataFilePath))
            return;
        // Make sure the file exists with the current text, then open the window.
        saveJsonToFileSync(dataFilePath, { title: noteTitle, notes: noteContent });
        launchEditor(dataFilePath, contentFontSize, focus);
    };

    // GNOME 51 carries no click-count API on Clutter.Event: a double-click
    // is two quick presses at the same spot.
    const doubleClickListener = () => {
        let lastPress = null;
        return (event) => {
            const [gx, gy] = event.get_coords();
            const now = GLib.get_monotonic_time();
            const near = lastPress !== null && (now - lastPress.time) <= 400000 &&
                Math.abs(gx - lastPress.x) <= 6 && Math.abs(gy - lastPress.y) <= 6;
            lastPress = {time: now, x: gx, y: gy};
            return near;
        };
    };

    const titleDouble = doubleClickListener();
    titleLabel.connect('button-press-event', (_actor, event) => {
        if (event.get_button() !== 1 || !titleDouble(event))
            return Clutter.EVENT_PROPAGATE;
        showEditor('title');
        return Clutter.EVENT_STOP;
    });

    // Double-click in the viewer is caught at the stage capture phase.
    const bodyDouble = doubleClickListener();
    global.stage.connectObject('captured-event', (_stage, event) => {
        if (event.type() !== Clutter.EventType.BUTTON_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const source = event.get_source();
        if (!source || event.get_button() !== 1)
            return Clutter.EVENT_PROPAGATE;
        // Only presses that land on the viewer text count.
        let actor = source;
        while (actor && actor !== displayLabel)
            actor = actor.get_parent();
        if (!actor || !bodyDouble(event))
            return Clutter.EVENT_PROPAGATE;
        showEditor('body');
        return Clutter.EVENT_STOP;
    }, body);

    editButton.connect('clicked', () => showEditor('body'));

    const updateFontSizes = () => {
        const newTitleSize = settings?.get_int('notes-title-font-size') ?? 16;
        const newContentSize = settings?.get_int('notes-content-font-size') ?? 18;
        if (newTitleSize !== titleFontSize) {
            titleFontSize = newTitleSize;
            titleLabel.set_style(titleStyle());
        }
        if (newContentSize !== contentFontSize) {
            contentFontSize = newContentSize;
            displayLabel.set_font_name(`${contentFontSize}px`);
        }
    };

    if (settings) {
        state.settingsHandlers.push(
            settings.connect('changed::notes-title-font-size', updateFontSizes),
            settings.connect('changed::notes-content-font-size', updateFontSizes));
    }

    // The editor window writes the file: follow it live.
    const monitor = Gio.File.new_for_path(dataFilePath).monitor_file(Gio.FileMonitorFlags.NONE, null);
    const monitorId = monitor.connect('changed', (_monitor, _file, _other, event) => {
        if (event !== Gio.FileMonitorEvent.CHANGES_DONE_HINT && event !== Gio.FileMonitorEvent.CREATED)
            return;
        loadJsonFromFileAsync(dataFilePath, saved => {
            if (isActorDestroyed(body) || !saved)
                return;
            noteTitle = saved.title ?? noteTitle;
            noteContent = saved.notes ?? noteContent;
            showViewer();
        });
    });

    body.connect('destroy', () => {
        monitor.disconnect(monitorId);
        monitor.cancel();
        if (settings) {
            for (const handler of state.settingsHandlers)
                settings.disconnect(handler);
            state.settingsHandlers = [];
        }
    });

    showViewer();
    body.add_child(mainBox);

    // Load saved notes
    loadJsonFromFileAsync(dataFilePath, (savedData, loadError) => {
        if (isActorDestroyed(body)) return;
        if (loadError || (savedData !== null && (typeof savedData !== 'object' || Array.isArray(savedData))))
            return;
        notesLoaded = true;
        if (savedData) {
            if (typeof savedData.title === 'string')
                noteTitle = savedData.title;
            if (typeof savedData.notes === 'string') {
                noteContent = savedData.notes;
                // One-time swap: saved notes that still hold the old
                // task-flavored sample never got edited by the user, so
                // replace that text with the notes-flavored default.
                if (noteContent === _(OLD_NOTE_CONTENT_SAMPLE) || noteContent === OLD_NOTE_CONTENT_SAMPLE) {
                    noteContent = _(NOTE_CONTENT_SAMPLE);
                    saveJsonToFile(dataFilePath, { title: noteTitle, notes: noteContent });
                }
            }
            showViewer();
        } else if (!loadError) {
            saveJsonToFile(dataFilePath, { title: noteTitle, notes: noteContent });
        }
    });
}
