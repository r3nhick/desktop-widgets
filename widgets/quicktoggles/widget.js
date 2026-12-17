// Quick Toggles: one-click system toggles with their state always visible.
// Design: designs/round-3/a1-hierarchy-fixed.html (A1 · Hierarchy + fixes).
// Requirements: requirements.md, design-brief.md.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {Extension, gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';

import {COMPACT_NAMES, SIZE_LAYOUT, SUPPORTED_SIZES, gridRows, parseItems, tileLayout, toggleInfo, visibleItems} from '../../lib/quickToggles.js';
import {cssColorToRgba} from '../../utils/ported.js';
import {boxLayoutProps} from '../../utils/gnomeCompat.js';
import {getHub} from './backends.js';

export const type = 'quicktoggles';
export const label = 'Quick Toggles';
export const defaultSize = 'medium';
export const supportedSizes = SUPPORTED_SIZES;

const ITEMS_KEY = 'quicktoggles-items';
const PREFS_PAGE = 'quick-toggles-widget';
const LONG_PRESS_MS = 600;
const FAILURE_SHOW_MS = 3000;

const EXTENSION_DIR = GLib.path_get_dirname(GLib.path_get_dirname(
    GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])));
const KEEP_AWAKE_ICON = Gio.FileIcon.new(Gio.File.new_for_path(
    GLib.build_filenamev([EXTENSION_DIR, 'icons', 'quicktoggles', 'keep-awake-symbolic.svg'])));

function iconFor(id, state) {
    const on = state.active;
    switch (id) {
    case 'wifi': return on ? 'network-wireless-signal-excellent-symbolic' : 'network-wireless-disabled-symbolic';
    case 'bluetooth': return on ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic';
    case 'dnd': return on ? 'notifications-disabled-symbolic' : 'preferences-system-notifications-symbolic';
    case 'dark': return 'weather-clear-night-symbolic';
    case 'nightlight': return on ? 'night-light-symbolic' : 'night-light-disabled-symbolic';
    case 'keepawake': return KEEP_AWAKE_ICON;
    case 'mic': return on ? 'microphone-disabled-symbolic' : 'audio-input-microphone-symbolic';
    case 'sound': return on ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic';
    case 'power': return `power-profile-${state.detail ?? 'balanced'}-symbolic`;
    default: return 'dialog-question-symbolic';
    }
}

function nameFor(id) {
    return {
        wifi: _('Wi‑Fi'), bluetooth: _('Bluetooth'), dnd: _('Do Not Disturb'), dark: _('Dark Style'),
        nightlight: _('Night Light'), keepawake: _('Keep Awake'), mic: _('Microphone'), sound: _('Sound'),
        power: _('Power Mode'),
    }[id] ?? toggleInfo(id)?.name ?? id;
}

function profileName(profile) {
    return {'power-saver': _('Power Saver'), balanced: _('Balanced'), performance: _('Performance')}[profile] ?? profile;
}

function statusFor(id, state, flags) {
    if (!state.available)
        return _('Unavailable');
    if (flags.failed)
        return id === 'power' ? _('Couldn’t switch') : (state.active ? _('Couldn’t turn off') : _('Couldn’t turn on'));
    if (flags.pending)
        return id === 'power' ? _('Switching…') : (state.active ? _('Turning off…') : _('Turning on…'));
    switch (id) {
    case 'wifi': return state.active ? (state.detail ?? _('Not connected')) : _('Off');
    case 'bluetooth':
        if (!state.active)
            return _('Off');
        return state.detail > 0 ? ngettext('%d device', '%d devices', state.detail).format(state.detail) : _('On');
    case 'dark': return state.active ? _('Dark') : _('Light');
    case 'mic':
    case 'sound': return state.active ? _('Muted') : _('On');
    case 'power': return profileName(state.detail);
    default: return state.active ? _('On') : _('Off');
    }
}

function openSettingsPanel(id) {
    const panel = toggleInfo(id)?.panel;
    try {
        Util.spawn(['gnome-control-center', ...(panel ? [panel] : [])]);
    } catch (e) {
        console.warn(`[desktop-widgets quick toggles] settings: ${e.message}`);
    }
}

function openOwnPrefs(settings) {
    settings?.set_string('open-prefs-page', PREFS_PAGE);
    Extension.lookupByURL(import.meta.url)?.openPreferences();
}

export function style(theme) {
    return `background-color: ${theme.background}; border-color: ${theme.border}; padding: 12px;`;
}

// Widget context menu (right-click): the tile under the pointer gets
// "<Toggle> settings…" on top, plus "Choose toggles…".
export function contextMenuItems({body, settings}) {
    const items = [];
    const [px, py] = global.get_pointer();
    for (const {actor, id} of body?._qtTiles ?? []) {
        try {
            const [x, y] = actor.get_transformed_position();
            const [w, h] = actor.get_transformed_size();
            if (px >= x && px < x + w && py >= y && py < y + h) {
                items.push({label: _('%s settings…').format(nameFor(id)), activate: () => openSettingsPanel(id)});
                break;
            }
        } catch (_e) {}
    }
    items.push({label: _('Choose toggles…'), activate: () => openOwnPrefs(settings)});
    return items;
}

export function render({body, widget, theme, settings, sizeForWidget}) {
    const size = SIZE_LAYOUT[widget.size] ? widget.size : defaultSize;
    const items = settings ? parseItems(settings.get_strv(ITEMS_KEY)) : parseItems(undefined);
    const ids = visibleItems(items, size);
    const hub = getHub();
    const text = theme.text;
    const dark = theme.dark !== false;
    const useAccent = settings?.get_boolean('quicktoggles-use-accent-color') ?? false;
    const accent = theme.accent || '#3584e4';
    // Icon on an accent disc: white or black, whichever reads better.
    const accentIcon = (() => {
        const m = cssColorToRgba(accent, 1).match(/[\d.]+/g) ?? [];
        const [r, g, b] = m.map(Number);
        return (0.299 * r + 0.587 * g + 0.114 * b) > 160 ? 'rgba(0,0,0,0.85)' : '#ffffff';
    })();

    const root = new St.BoxLayout(boxLayoutProps({vertical: true, x_expand: true, y_expand: true, style: 'spacing: 10px;'}));
    body.add_child(root);
    body._qtTiles = [];

    // S3 · empty: nothing selected.
    if (ids.length === 0) {
        root.y_align = Clutter.ActorAlign.CENTER;
        root.add_child(new St.Label({
            text: _('No toggles selected'),
            x_align: Clutter.ActorAlign.CENTER,
            style: `color: ${text}; font-size: 14px; font-weight: bold;`,
        }));
        const choose = new St.Button({
            label: _('Choose toggles'),
            x_align: Clutter.ActorAlign.CENTER,
            can_focus: true,
            style: `color: ${text}; font-size: 13px; padding: 6px 14px; border-radius: 99px;`
                + ` background-color: ${cssColorToRgba(text, 0.14)};`,
        });
        choose.connect('clicked', () => openOwnPrefs(settings));
        root.add_child(choose);
        return;
    }

    const [paneW, paneH] = sizeForWidget ? sizeForWidget(widget) : [395, 190];
    const tl = tileLayout(size, ids.length, paneW, paneH);
    const {mode} = tl;
    const hasPlate = mode === 'card' || mode === 'row';
    const discSize = tl.disc;
    const iconSize = tl.icon;
    const tiles = new Map();
    const flags = new Map(ids.map(id => [id, {pending: false, failed: false}]));
    let failTimers = [];

    const paint = id => {
        const t = tiles.get(id);
        if (!t)
            return;
        const state = hub.state(id);
        const f = flags.get(id);
        const editMode = settings?.get_boolean('edit-mode') ?? false;
        const on = state.available && state.active && !f.failed;

        // Plate: on tiles lift, off tiles recede to a hairline (fix 2).
        let plate = 'transparent';
        if (hasPlate)
            plate = on
                ? cssColorToRgba(useAccent ? accent : text, useAccent ? (t.button.hover ? 0.26 : 0.2) : (t.button.hover ? 0.14 : 0.09))
                : cssColorToRgba(text, t.button.hover ? 0.05 : 0);
        else if (t.button.hover)
            plate = cssColorToRgba(text, 0.08);
        const border = t.button.has_key_focus()
            ? `2px solid ${theme.accent}`
            : (hasPlate ? `1px solid ${cssColorToRgba(text, 0.14)}` : '2px solid transparent');
        t.button.set_style(`border-radius: ${mode === 'card' ? 18 : 14}px; background-color: ${plate}; border: ${border};`
            + (mode === 'card' ? ' padding: 12px;' : (hasPlate ? ' padding: 0 10px;' : '')));

        // Disc: on = filled with the text colour, icon inverted (fix 1).
        const iconColor = useAccent ? accentIcon : (dark ? 'rgba(0,0,0,0.85)' : '#ffffff');
        const discFill = useAccent ? accent : text;
        t.disc.set_style(`width: ${discSize}px; height: ${discSize}px; border-radius: ${discSize / 2}px;`
            + (on ? ` background-color: ${discFill};` : ` border: 1.5px solid ${cssColorToRgba(text, 0.55)};`));
        const icon = iconFor(id, state);
        if (typeof icon === 'string')
            t.icon.icon_name = icon;
        else
            t.icon.gicon = icon;
        t.icon.set_style(`color: ${on ? iconColor : text};`);
        // Pending: the disc dims while the system confirms (fix 4: no colour).
        t.disc.opacity = f.pending ? 128 : 255;

        t.failBadge.visible = f.failed;
        t.failBadge.set_style(`color: ${text}; background-color: ${dark ? '#1d2b33' : '#ffffff'};`
            + ` border-radius: 9px; padding: 2px; border: 1.5px solid ${text};`);
        t.lockBadge.visible = editMode && state.available;
        t.lockBadge.set_style(`color: ${cssColorToRgba(text, 0.75)};`);

        const status = statusFor(id, state, f);
        if (t.name) {
            t.name.text = (mode === 'row' || mode === 'stack') && COMPACT_NAMES[id] ? _(COMPACT_NAMES[id]) : nameFor(id);
            const nameSize = mode === 'stack' ? 13 : (mode === 'card' ? 17 : 15);
            t.name.set_style(`color: ${cssColorToRgba(text, on ? 1 : 0.88)}; font-size: ${nameSize}px; font-weight: 800;`
                + (mode === 'stack' ? ' text-align: center;' : ''));
            if (t.status) {
                t.status.text = status;
                t.status.set_style(`color: ${cssColorToRgba(text, on ? 0.9 : 0.72)}; font-size: ${mode === 'card' ? 14 : 13}px; font-weight: 500;`);
            }
        }
        t.button.accessible_name = `${nameFor(id)}: ${status}`;
        t.button.reactive = state.available;
        t.button.opacity = state.available ? 255 : 97;
    };

    const paintAll = () => ids.forEach(paint);

    const activate = async id => {
        const f = flags.get(id);
        if (settings?.get_boolean('edit-mode') || f.pending || !hub.state(id).available)
            return;
        const plan = hub.plan(id);
        if (plan.target === null)
            return;
        f.pending = true;
        f.failed = false;
        paint(id);
        const ok = await hub.switch(id, plan);
        if (!tiles.has(id))
            return; // re-rendered meanwhile
        f.pending = false;
        if (!ok) {
            // Revert to the real state and say so briefly (fix 3).
            f.failed = true;
            const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FAILURE_SHOW_MS, () => {
                failTimers = failTimers.filter(x => x !== timer);
                f.failed = false;
                paint(id);
                return GLib.SOURCE_REMOVE;
            });
            failTimers.push(timer);
        }
        paint(id);
    };

    const allRows = gridRows(ids, size);
    for (const row of allRows) {
        const rowBox = new St.BoxLayout({x_expand: true, y_expand: true, style: 'spacing: 10px;'});
        // Equal tile widths whatever the label lengths.
        rowBox.layout_manager.homogeneous = true;
        root.add_child(rowBox);
        for (const id of row) {
            const button = new St.Button({
                x_expand: true,
                y_expand: true,
                can_focus: true,
                track_hover: true,
                reactive: true,
            });
            const vertical = mode !== 'row' && mode !== 'icon';
            const content = new St.BoxLayout(boxLayoutProps({
                vertical,
                x_expand: true,
                y_expand: mode === 'card',
                y_align: mode === 'card' ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
                x_align: (mode === 'row' || mode === 'card') ? Clutter.ActorAlign.FILL : Clutter.ActorAlign.CENTER,
                style: `spacing: ${mode === 'stack' ? 5 : 11}px;`,
            }));
            button.set_child(content);

            const discWrap = new St.Widget({
                layout_manager: new Clutter.BinLayout(),
                y_align: Clutter.ActorAlign.CENTER,
                x_align: mode === 'card' ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER,
            });
            const disc = new St.Bin({});
            const icon = new St.Icon({icon_size: iconSize, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            disc.set_child(icon);
            disc.set_pivot_point(0.5, 0.5);
            const failBadge = new St.Icon({
                icon_name: 'dialog-warning-symbolic', icon_size: 12, visible: false,
                x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END,
                x_expand: true, y_expand: true,
            });
            discWrap.add_child(disc);
            discWrap.add_child(failBadge);
            content.add_child(discWrap);

            let name = null, status = null;
            if (mode !== 'icon') {
                // card: labels sit at the bottom under the disc
                if (mode === 'card')
                    content.add_child(new St.Widget({y_expand: true}));
                const labels = new St.BoxLayout(boxLayoutProps({
                    vertical: true,
                    x_expand: true,
                    y_align: mode === 'card' ? Clutter.ActorAlign.END : Clutter.ActorAlign.CENTER,
                }));
                name = new St.Label({x_expand: true});
                if (mode === 'stack')
                    name.x_align = Clutter.ActorAlign.CENTER;
                const parts = [name];
                if (mode !== 'stack') {
                    status = new St.Label({x_expand: true});
                    parts.push(status);
                }
                for (const l of parts)
                    l.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END (fix 6)
                parts.forEach(l => labels.add_child(l));
                content.add_child(labels);
            }
            const lockBadge = new St.Icon({icon_name: 'changes-prevent-symbolic', icon_size: 11, visible: false,
                y_align: Clutter.ActorAlign.START});
            content.add_child(lockBadge);

            // Press: the disc gives (fix 5). Long press opens Settings.
            let pressedAt = 0;
            button.connect('notify::pressed', () => {
                if (button.pressed)
                    pressedAt = GLib.get_monotonic_time();
                disc.ease({scale_x: button.pressed ? 0.94 : 1, scale_y: button.pressed ? 0.94 : 1,
                    duration: button.pressed ? 80 : 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            });
            button.connect('clicked', () => {
                const held = pressedAt && (GLib.get_monotonic_time() - pressedAt) / 1000 >= LONG_PRESS_MS;
                pressedAt = 0;
                if (held && !(settings?.get_boolean('edit-mode')))
                    openSettingsPanel(id);
                else
                    activate(id);
            });
            for (const signal of ['notify::hover', 'key-focus-in', 'key-focus-out'])
                button.connect(signal, () => paint(id));

            rowBox.add_child(button);
            tiles.set(id, {button, disc, icon, failBadge, lockBadge, name, status});
            body._qtTiles.push({actor: button, id});
        }
    }
    // Big sizes with few tiles: empty rows keep tiles at a sane height.
    for (let i = allRows.length; i < tl.rows; i++)
        root.add_child(new St.Widget({x_expand: true, y_expand: true}));

    paintAll();
    const unsubscribe = hub.subscribe(paintAll);
    const editId = settings?.connect('changed::edit-mode', paintAll);

    body.connect('destroy', () => {
        unsubscribe();
        if (editId)
            settings.disconnect(editId);
        for (const timer of failTimers)
            GLib.source_remove(timer);
        failTimers = [];
        tiles.clear();
        body._qtTiles = [];
    });
}
