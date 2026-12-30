import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

async function listImages(folder, cancellable) {
	const dir = Gio.File.new_for_path(folder);
	const files = await new Promise((resolve, reject) => {
		dir.enumerate_children_async('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE,
			GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
				try {
					resolve(source.enumerate_children_finish(result));
				} catch (error) {
					reject(error);
				}
			});
	});
	const images = [];
	try {
		while (!cancellable.is_cancelled()) {
			const batch = await new Promise((resolve, reject) => {
				files.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
					try {
						resolve(source.next_files_finish(result));
					} catch (error) {
						reject(error);
					}
				});
			});
			if (!batch.length)
				break;
			for (const info of batch) {
				const name = info.get_name();
				if (info.get_file_type() === Gio.FileType.REGULAR && /\.(jpe?g|png|gif|webp|svg|bmp|tiff?)$/i.test(name))
					images.push(dir.get_child(name).get_path());
			}
		}
	} finally {
		files.close_async(GLib.PRIORITY_DEFAULT, null, null);
	}
	return images.sort();
}

// One render owns the scan and its one-shot timer. The next render resumes
// from the displayed path, including after a resize or a theme change.
export function startSlideshow(folder, seconds, current, show) {
	const cancellable = new Gio.Cancellable();
	let timer = 0;
	if (GLib.path_is_absolute(folder)) {
		listImages(folder, cancellable).then(images => {
			if (cancellable.is_cancelled() || !images.length)
				return;
			const index = images.indexOf(current);
			if (index < 0) {
				show(images[0]);
			} else if (images.length > 1) {
				timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
					timer = 0;
					show(images[(index + 1) % images.length]);
					return GLib.SOURCE_REMOVE;
				});
			}
		}).catch(error => {
			if (!cancellable.is_cancelled())
				console.warn(`Photos slideshow: ${error.message}`);
		});
	}
	return () => {
		cancellable.cancel();
		if (timer)
			GLib.source_remove(timer);
		timer = 0;
	};
}
