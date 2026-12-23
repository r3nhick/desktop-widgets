import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { warn } from '../logger.js';

/**
 * Helpers ported from the upstream Widgets project, kept here so widget
 * modules can share them: per-extension data dir + JSON persistence
 * (loadJsonFromFileAsync / saveJsonToFile), actor-death checks, and CSS
 * color parsing used to recolor rendered content to the theme.
 */
const DATA_DIR_NAME = 'desktop-widgets@r3nhick';
const ensuredDirectories = new Set();

function ensureDirectory(dirPath) {
	if (ensuredDirectories.has(dirPath)) {
		return;
	}

	try {
		const file = Gio.File.new_for_path(dirPath);

		if (!file.query_exists(null)) {
			file.make_directory_with_parents(null);
		}

		ensuredDirectories.add(dirPath);
	} catch (error) {
		warn('data-dir', `Error creating data directory ${dirPath}: ${error}`);
	}
}

export function getDataDir(subFolder = '') {
	const parts = [GLib.get_user_data_dir(), DATA_DIR_NAME];

	if (subFolder) {
		parts.push(subFolder);
	}

	const dir = GLib.build_filenamev(parts);
	ensureDirectory(dir);
	return dir;
}

export function loadJsonFromFileAsync(filePath, callback) {
	const file = Gio.File.new_for_path(filePath);

	file.load_contents_async(null, (fileObj, res) => {
		let contents = null;

		try {
			const [, bytes] = fileObj.load_contents_finish(res);

			if (bytes) {
				contents = bytes;
			}
		} catch (error) {
			if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
				callback(null);
			} else {
				warn('json-load', `Error reading ${filePath}: ${error}`);
				callback(null, error);
			}
			return;
		}

		if (!contents || contents.length === 0) {
			callback(null);
			return;
		}

		let parsed;
		try {
			parsed = JSON.parse(new TextDecoder('utf-8').decode(contents));
		} catch (parseError) {
			warn('json-load', `Corrupt JSON in ${filePath}; ignoring saved data: ${parseError}`);
			callback(null, parseError);
			return;
		}
		callback(parsed);
	});
}

function encodeJson(data) {
	return new TextEncoder().encode(JSON.stringify(data, null, 2));
}

// Writes a recoloured copy of a bundled SVG into the cache without blocking
// the shell: callers use the cached file from the next render on.
export function cacheTintedSvg(sourcePath, cachePath, transform) {
	const source = Gio.File.new_for_path(sourcePath);
	source.load_contents_async(null, (_file, result) => {
		try {
			const [, contents] = source.load_contents_finish(result);
			const svg = transform(new TextDecoder().decode(contents));
			GLib.mkdir_with_parents(GLib.path_get_dirname(cachePath), 0o755);
			const target = Gio.File.new_for_path(cachePath);
			target.replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(svg)),
				null, false, Gio.FileCreateFlags.NONE, null, (_t, res) => {
					try {
						target.replace_contents_finish(res);
					} catch (error) {
						warn('svg-cache', `Cannot write ${cachePath}: ${error}`);
					}
				});
		} catch (error) {
			warn('svg-cache', `Cannot tint ${sourcePath}: ${error}`);
		}
	});
}

function ensureParent(filePath) {
	const parent = Gio.File.new_for_path(filePath).get_parent();

	if (parent) {
		ensureDirectory(parent.get_path());
	}
}

// Per-file write queues: while an async write is in flight, later saves
// coalesce into a single follow-up with the latest payload, so writes stay
// ordered (last write wins) and the main loop never blocks on disk I/O.
const writeQueues = new Map();

function flushWriteQueue(filePath) {
	const entry = writeQueues.get(filePath);

	if (!entry || entry.running) {
		return;
	}

	if (entry.data === null) {
		writeQueues.delete(filePath);
		return;
	}

	const data = entry.data;
	entry.data = null;
	entry.running = true;

	ensureParent(filePath);
	Gio.File.new_for_path(filePath).replace_contents_bytes_async(
		GLib.Bytes.new(encodeJson(data)), null, false, Gio.FileCreateFlags.NONE, null,
		(file, res) => {
			try {
				file.replace_contents_finish(res);
			} catch (error) {
				warn('json-save', `Error saving JSON to ${filePath}: ${error}`);
			}

			// A synchronous flush may have overtaken this write. Restore that
			// snapshot before processing any newer queued saves.
			if (entry.afterSync) {
				try {
					Gio.File.new_for_path(filePath).replace_contents(
						entry.afterSync, null, false, Gio.FileCreateFlags.NONE, null);
				} catch (error) {
					warn('json-save', `Error restoring ${filePath}: ${error}`);
				}
				entry.afterSync = null;
			}
			entry.running = false;
			flushWriteQueue(filePath);
		});
}

export function saveJsonToFile(filePath, data) {
	let entry = writeQueues.get(filePath);

	if (!entry) {
		entry = {running: false, data: null};
		writeQueues.set(filePath, entry);
	}

	entry.data = data;
	flushWriteQueue(filePath);
}

export function saveJsonToFileSync(filePath, data) {
	try {
		ensureParent(filePath);
		const bytes = encodeJson(data);
		const entry = writeQueues.get(filePath);
		if (entry?.running) {
			entry.data = null;
			entry.afterSync = bytes;
		}
		Gio.File.new_for_path(filePath).replace_contents(
			bytes, null, false, Gio.FileCreateFlags.NONE, null);
	} catch (error) {
		warn('json-save', `Error saving JSON to ${filePath}: ${error}`);
	}
}

export function isActorDestroyed(actor) {
	try {
		actor.get_stage();
		return false;
	} catch (e) {
		return true;
	}
}

export function parseCssColor(cssColor) {
	if (cssColor.startsWith('#')) {
		const hex = cssColor.slice(1);
		const r = parseInt(hex.slice(0, 2), 16) / 255;
		const g = parseInt(hex.slice(2, 4), 16) / 255;
		const b = parseInt(hex.slice(4, 6), 16) / 255;
		return { r, g, b };
	}
	const rgbaMatch = cssColor.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\s*\)$/);
	if (rgbaMatch) {
		return {
			r: parseFloat(rgbaMatch[1]) / 255,
			g: parseFloat(rgbaMatch[2]) / 255,
			b: parseFloat(rgbaMatch[3]) / 255,
			a: rgbaMatch[4] !== undefined ? parseFloat(rgbaMatch[4]) : 1,
		};
	}
	return { r: 0, g: 0, b: 0 };
}

export function cssColorToRgba(cssColor, alpha = 1) {
	const { r, g, b } = parseCssColor(cssColor);
	return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${alpha})`;
}
