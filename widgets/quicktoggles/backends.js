// Quick Toggles: live system state and switching, shared by every Quick
// Toggles widget. Each backend reports {available, active, detail} and
// switches the same way GNOME Shell's own Quick Settings do (see
// ui/status/*.js in the Shell). Started on the first subscriber, stopped
// one idle after the last one leaves (a refill unsubscribes and
// resubscribes immediately, so keep-awake is not dropped by a re-render).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {warn} from '../../logger.js';
import {POWER_PROFILES, nextPowerProfile} from '../../lib/quickToggles.js';

const CONFIRM_TIMEOUT_MS = 4000;

function settingsIfExists(schemaId) {
    const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);
    return schema ? new Gio.Settings({settings_schema: schema}) : null;
}

function dbusProxy(bus, name, path, iface, onChange) {
    return new Promise(resolve => {
        Gio.DBusProxy.new_for_bus(bus, Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES, null,
            name, path, iface, null, (_o, res) => {
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(res);
                    proxy.connect('g-properties-changed', onChange);
                    proxy.connect('notify::g-name-owner', onChange);
                    resolve(proxy);
                } catch (e) {
                    qtWarn(`${name}: ${e.message}`);
                    resolve(null);
                }
            });
    });
}

function prop(proxy, name) {
    return proxy?.g_name_owner ? proxy.get_cached_property(name)?.recursiveUnpack() : undefined;
}

function setProp(proxy, iface, name, variant) {
    return new Promise((resolve, reject) => {
        proxy.call('org.freedesktop.DBus.Properties.Set',
            new GLib.Variant('(ssv)', [iface, name, variant]),
            Gio.DBusCallFlags.NONE, 3000, null, (p, res) => {
                try {
                    p.call_finish(res);
                    resolve();
                } catch (e) {
                    reject(e);
                }
            });
    });
}

// One throttled warning per message (logger.js), not raw console output.
function qtWarn(message) {
    warn(`quicktoggles:${message}`, `[desktop-widgets quick toggles] ${message}`);
}

// ── GSettings toggles ─────────────────────────────────────────────────────
function settingsBackend(schemaId, key, read, write) {
    let settings = null;
    let handlerId = 0;
    return {
        start(changed) {
            settings = settingsIfExists(schemaId);
            handlerId = settings ? settings.connect(`changed::${key}`, changed) : 0;
        },
        stop() {
            if (settings && handlerId)
                settings.disconnect(handlerId);
            handlerId = 0;
            settings = null;
        },
        state() {
            if (!settings)
                return {available: false, active: false};
            return {available: true, active: read(settings)};
        },
        async set(active) {
            write(settings, active);
        },
    };
}

const dark = settingsBackend('org.gnome.desktop.interface', 'color-scheme',
    s => s.get_string('color-scheme') === 'prefer-dark',
    (s, on) => s.set_string('color-scheme', on ? 'prefer-dark' : 'default'));

const nightlight = settingsBackend('org.gnome.settings-daemon.plugins.color', 'night-light-enabled',
    s => s.get_boolean('night-light-enabled'),
    (s, on) => s.set_boolean('night-light-enabled', on));

// Do Not Disturb = banners off.
const dnd = settingsBackend('org.gnome.desktop.notifications', 'show-banners',
    s => !s.get_boolean('show-banners'),
    (s, on) => s.set_boolean('show-banners', !on));

// ── Wi‑Fi (NetworkManager) ────────────────────────────────────────────────
function wifiBackend() {
    let NM = null, client = null, alive = false;
    const ids = [];
    return {
        async start(changed) {
            alive = true;
            try {
                NM = (await import('gi://NM')).default;
                client = await new Promise((resolve, reject) => NM.Client.new_async(null, (_o, res) => {
                    try {
                        resolve(NM.Client.new_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                }));
            } catch (e) {
                qtWarn(`NetworkManager: ${e.message}`);
                return;
            }
            if (!alive) {
                client = null;
                return;
            }
            for (const signal of ['notify::wireless-enabled', 'notify::wireless-hardware-enabled',
                'notify::active-connections', 'notify::primary-connection', 'device-added', 'device-removed'])
                ids.push(client.connect(signal, changed));
            changed();
        },
        stop() {
            alive = false;
            for (const id of ids.splice(0))
                client?.disconnect(id);
            client = null;
        },
        state() {
            const devices = client?.get_devices() ?? [];
            const wifi = devices.filter(d => d.get_device_type() === NM.DeviceType.WIFI);
            if (!client || wifi.length === 0)
                return {available: false, active: false};
            const active = client.wireless_enabled && client.wireless_hardware_enabled;
            let ssid = null;
            for (const dev of wifi) {
                const bytes = dev.active_access_point?.get_ssid();
                if (bytes) {
                    ssid = NM.utils_ssid_to_utf8(bytes.get_data());
                    break;
                }
            }
            return {available: true, active, detail: ssid};
        },
        set(active) {
            return new Promise((resolve, reject) => client.dbus_set_property(NM.DBUS_PATH, NM.DBUS_INTERFACE,
                'WirelessEnabled', new GLib.Variant('b', active), 2000, null, (c, res) => {
                    try {
                        c.dbus_set_property_finish(res);
                        resolve();
                    } catch (e) {
                        reject(e);
                    }
                }));
        },
    };
}

// ── Bluetooth (GnomeBluetooth + rfkill, as the Shell does) ────────────────
function bluetoothBackend() {
    let client = null, rfkill = null, alive = false, changedCb = null;
    const ids = [];
    const watched = new WeakSet();
    const watchDevices = () => {
        const store = client?.get_devices();
        for (let i = 0; store && i < store.get_n_items(); i++) {
            const device = store.get_item(i);
            if (!watched.has(device)) {
                watched.add(device);
                device.connect('notify::connected', () => changedCb?.());
            }
        }
    };
    return {
        async start(changed) {
            alive = true;
            changedCb = () => {
                watchDevices();
                changed();
            };
            try {
                const GnomeBluetooth = (await import('gi://GnomeBluetooth?version=3.0')).default;
                if (!alive)
                    return;
                client = new GnomeBluetooth.Client();
                for (const signal of ['notify::default-adapter', 'notify::default-adapter-powered',
                    'notify::default-adapter-state', 'device-added', 'device-removed'])
                    ids.push(client.connect(signal, changedCb));
            } catch (e) {
                qtWarn(`GnomeBluetooth: ${e.message}`);
            }
            rfkill = await dbusProxy(Gio.BusType.SESSION, 'org.gnome.SettingsDaemon.Rfkill',
                '/org/gnome/SettingsDaemon/Rfkill', 'org.gnome.SettingsDaemon.Rfkill', changedCb);
            changedCb();
        },
        stop() {
            alive = false;
            for (const id of ids.splice(0))
                client?.disconnect(id);
            client = null;
            rfkill = null;
            changedCb = null;
        },
        state() {
            const hasAdapter = !!client?.default_adapter;
            const available = hasAdapter || !!prop(rfkill, 'BluetoothHasAirplaneMode');
            if (!available)
                return {available: false, active: false};
            const active = !!client?.default_adapter_powered;
            let devices = 0;
            const store = client?.get_devices();
            for (let i = 0; store && i < store.get_n_items(); i++)
                devices += store.get_item(i).connected ? 1 : 0;
            return {available: true, active, detail: devices};
        },
        async set(active) {
            if (rfkill?.g_name_owner)
                await setProp(rfkill, 'org.gnome.SettingsDaemon.Rfkill', 'BluetoothAirplaneMode',
                    new GLib.Variant('b', !active));
            if (active && client && client.default_adapter && !client.default_adapter_powered)
                client.default_adapter_powered = true;
            if (!active && client?.default_adapter_powered && !rfkill?.g_name_owner)
                client.default_adapter_powered = false;
        },
    };
}

// ── Power mode (power-profiles-daemon) ────────────────────────────────────
const PP_IFACE = 'org.freedesktop.UPower.PowerProfiles';
function powerBackend() {
    let proxy = null;
    const offered = () => (prop(proxy, 'Profiles') ?? []).map(p => p.Profile).filter(Boolean);
    return {
        async start(changed) {
            proxy = await dbusProxy(Gio.BusType.SYSTEM, PP_IFACE,
                '/org/freedesktop/UPower/PowerProfiles', PP_IFACE, changed);
            changed();
        },
        stop() {
            proxy = null;
        },
        state() {
            const current = prop(proxy, 'ActiveProfile');
            if (!current)
                return {available: false, active: false};
            return {available: true, active: true, detail: current};
        },
        // "Toggling" power mode = the next profile; confirmed by detail.
        target() {
            return nextPowerProfile(prop(proxy, 'ActiveProfile'), offered().length ? offered() : POWER_PROFILES);
        },
        async set(profile) {
            await setProp(proxy, PP_IFACE, 'ActiveProfile', new GLib.Variant('s', profile));
        },
    };
}

// ── Microphone / Sound mute (the Shell's own mixer) ───────────────────────
function mixerBackend(kind) {
    let control = null, stream = null, streamId = 0, Gvc = null;
    const ids = [];
    let changedCb = null;
    const rewire = () => {
        if (stream && streamId)
            stream.disconnect(streamId);
        stream = kind === 'sink' ? control?.get_default_sink() : control?.get_default_source();
        streamId = stream ? stream.connect('notify::is-muted', () => changedCb?.()) : 0;
        changedCb?.();
    };
    return {
        async start(changed) {
            changedCb = changed;
            try {
                const Volume = await import('resource:///org/gnome/shell/ui/status/volume.js');
                Gvc = (await import('gi://Gvc')).default;
                control = Volume.getMixerControl();
            } catch (e) {
                qtWarn(`mixer: ${e.message}`);
                return;
            }
            ids.push(control.connect(kind === 'sink' ? 'default-sink-changed' : 'default-source-changed', rewire));
            ids.push(control.connect('state-changed', rewire));
            rewire();
        },
        stop() {
            if (stream && streamId)
                stream.disconnect(streamId);
            for (const id of ids.splice(0))
                control?.disconnect(id);
            stream = null;
            streamId = 0;
            control = null;
            changedCb = null;
        },
        state() {
            const ready = control && Gvc && control.get_state() === Gvc.MixerControlState.READY;
            if (!ready || !stream)
                return {available: false, active: false};
            return {available: true, active: stream.is_muted};
        },
        async set(muted) {
            if (!stream)
                throw new Error('no stream');
            stream.change_is_muted(muted);
        },
    };
}

// ── Keep awake (session inhibitor; held until turned off or logout) ───────
function keepAwakeBackend() {
    let cookie = 0;
    let changedCb = null;
    const call = (method, params, type) => new Promise((resolve, reject) => {
        Gio.DBus.session.call('org.gnome.SessionManager', '/org/gnome/SessionManager',
            'org.gnome.SessionManager', method, params, type ? new GLib.VariantType(type) : null,
            Gio.DBusCallFlags.NONE, 3000, null, (conn, res) => {
                try {
                    resolve(conn.call_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
    return {
        start(changed) {
            changedCb = changed;
        },
        stop() {
            // The last widget left: let the computer sleep again.
            if (cookie)
                call('Uninhibit', new GLib.Variant('(u)', [cookie])).catch(() => {});
            cookie = 0;
            changedCb = null;
        },
        state() {
            return {available: true, active: cookie !== 0};
        },
        async set(active) {
            if (active && !cookie) {
                // 4 = suspend, 8 = idle (screen blank / lock)
                const result = await call('Inhibit', new GLib.Variant('(susu)',
                    ['desktop-widgets@r3nhick', 0, 'Keep Awake (Desktop Widgets)', 4 | 8]), '(u)');
                [cookie] = result.deepUnpack();
            } else if (!active && cookie) {
                const old = cookie;
                cookie = 0;
                await call('Uninhibit', new GLib.Variant('(u)', [old]));
            }
            changedCb?.();
        },
    };
}

// ── Hub ───────────────────────────────────────────────────────────────────
class Hub {
    constructor() {
        this._backends = {
            wifi: wifiBackend(),
            bluetooth: bluetoothBackend(),
            dnd,
            dark,
            nightlight,
            keepawake: keepAwakeBackend(),
            mic: mixerBackend('source'),
            sound: mixerBackend('sink'),
            power: powerBackend(),
        };
        this._subscribers = new Set();
        this._started = false;
        this._startPromise = null;
        this._destroyed = false;
        this._stopSource = 0;
        this._emitSource = 0;
    }

    subscribe(callback) {
        if (this._destroyed)
            return () => {};

        this._subscribers.add(callback);
        if (this._stopSource) {
            GLib.source_remove(this._stopSource);
            this._stopSource = 0;
        }
        if (!this._started) {
            this._started = true;
            const starts = Object.values(this._backends).map(backend => {
                try {
                    return Promise.resolve(backend.start(() => this._queueEmit()))
                        .catch(e => qtWarn(`start: ${e.message}`));
                } catch (e) {
                    qtWarn(`start: ${e.message}`);
                    return Promise.resolve();
                }
            });
            this._startPromise = Promise.all(starts).then(() => {
                this._startPromise = null;
                if (this._destroyed)
                    this._stop(true);
                else if (this._started && this._subscribers.size === 0)
                    this._stop();
            });
        }
        return () => {
            this._subscribers.delete(callback);
            if (this._subscribers.size === 0 && this._started && !this._stopSource) {
                this._stopSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._stopSource = 0;
                    if (this._subscribers.size === 0)
                        this._stop();
                    return GLib.SOURCE_REMOVE;
                });
            }
        };
    }

    // Drop every source and backend; the hub is not reusable afterwards.
    destroy() {
        if (this._stopSource) {
            GLib.source_remove(this._stopSource);
            this._stopSource = 0;
        }
        this._destroyed = true;
        this._subscribers.clear();
        this._stop(true);
    }

    _stop(force = false) {
        if (!force && (!this._started || this._startPromise))
            return;
        this._started = false;
        if (this._emitSource) {
            GLib.source_remove(this._emitSource);
            this._emitSource = 0;
        }
        for (const backend of Object.values(this._backends)) {
            try {
                backend.stop();
            } catch (_e) {
                // One broken backend must not block the others.
            }
        }
    }

    // Many signals arrive in bursts; repaint once per main-loop pass.
    _queueEmit() {
        if (this._emitSource || !this._started)
            return;
        this._emitSource = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._emitSource = 0;
            for (const callback of [...this._subscribers]) {
                try {
                    callback();
                } catch (e) {
                    qtWarn(`update: ${e.message}`);
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    state(id) {
        try {
            return this._backends[id]?.state() ?? {available: false, active: false};
        } catch (_e) {
            return {available: false, active: false};
        }
    }

    // What a click should switch to: the opposite state, or the next power
    // profile. Returns {target, confirm(state) → bool}.
    plan(id) {
        const backend = this._backends[id];
        if (id === 'power') {
            const target = backend.target();
            return {target, confirm: s => s.detail === target};
        }
        const target = !this.state(id).active;
        return {target, confirm: s => s.active === target};
    }

    // Resolves true when the system reports the requested state, false on
    // refusal or when it does not arrive within CONFIRM_TIMEOUT_MS.
    switch(id, {target, confirm}) {
        const backend = this._backends[id];
        return new Promise(resolve => {
            let done = false, timeoutId = 0;
            const finish = ok => {
                if (done)
                    return;
                done = true;
                unsubscribe();
                if (timeoutId)
                    GLib.source_remove(timeoutId);
                resolve(ok);
            };
            const unsubscribe = this.subscribe(() => {
                if (confirm(this.state(id)))
                    finish(true);
            });
            timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIRM_TIMEOUT_MS, () => {
                timeoutId = 0;
                finish(confirm(this.state(id)));
                return GLib.SOURCE_REMOVE;
            });
            Promise.resolve()
                .then(() => backend.set(target))
                .then(() => {
                    this._queueEmit();
                    if (confirm(this.state(id)))
                        finish(true);
                })
                .catch(e => {
                    qtWarn(`${id}: ${e.message}`);
                    finish(false);
                });
        });
    }
}

let hub = null;
export function getHub() {
    hub ??= new Hub();
    return hub;
}

// GNOME review rule: the shell drops everything enable() created.
export function destroyHub() {
    if (!hub)
        return;
    hub.destroy();
    hub = null;
}
