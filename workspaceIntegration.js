import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { warn } from './logger.js';

/**
 * Bridges desktop widgets with GNOME workspace-switch animations.
 *
 * When the user switches workspaces, GNOME animates the window group; our
 * widget layer sits above it and would stay static/snap abruptly. This module
 * locks onto the workspace animation monitor groups and moves the widget
 * layer along with them, then restores it when the animation ends. The
 * workspaceAnimation.js module is loaded lazily: it may not exist yet when
 * the extension enables (and it is not exported on all GNOME versions).
 */
let WorkspaceAnimationMonitorGroup = null;
let animationModulePromise = null;

async function loadWorkspaceAnimationModule() {
  if (animationModulePromise === null) {
    animationModulePromise = import('resource:///org/gnome/shell/ui/workspaceAnimation.js')
      .then(workspaceAnimationModule => {
        WorkspaceAnimationMonitorGroup = workspaceAnimationModule.MonitorGroup ?? null;
        return WorkspaceAnimationMonitorGroup;
      })
      .catch(error => {
        warn('workspace-animation-import', `Workspace animation module unavailable: ${error.message}`);
        WorkspaceAnimationMonitorGroup = null;
        return null;
      });
  };

  return animationModulePromise;
};

function animateMonitorGroups() {
  return WorkspaceAnimationMonitorGroup
    ? Main.uiGroup.get_children().filter(child => child instanceof WorkspaceAnimationMonitorGroup)
    : [];
};

function destroyActor(actor) {
  if (!actor) {
    return;
  };

  actor.destroy();
};

const WorkspacePreviewLayout = GObject.registerClass(
class WorkspacePreviewLayout extends Clutter.LayoutManager {
  _init(clone) {
    super._init();
    this._clone = clone;
  };

  vfunc_get_preferred_width(_container, _forHeight) {
    return [0, 0];
  };

  vfunc_get_preferred_height(_container, _forWidth) {
    return [0, 0];
  };

  vfunc_allocate(_container, box) {
    const clone = this._clone;
    const source = clone?.source;
    const monitor = Main.layoutManager.primaryMonitor;
    const width = box.x2 - box.x1;
    const height = box.y2 - box.y1;

    if (!source || !monitor || !monitor.width || !monitor.height || width <= 0 || height <= 0) {
      return;
    };

    // The preview background is the full monitor scaled uniformly; GNOME's
    // WorkspaceBackground clips it to the work area. Map the full monitor the
    // same way so the union-sized layer lines up with the wallpaper and windows.
    const scale = width / monitor.width;
    const childBox = new Clutter.ActorBox();

    childBox.set_origin(
      box.x1 - (monitor.x - source.x) * scale,
      box.y1 - (monitor.y - source.y) * scale
    );
    childBox.set_size(source.width * scale, source.height * scale);
    clone.allocate(childBox);
  };
});

export class WorkspaceIntegration {
  constructor() {
    this._enabled = false;
    this._source = null;
    this._signals = [];
    this._overviewClones = new Map();
    this._overviewSyncId = 0;
    this._workspaceAnimationClones = new Set();
  };

  enable(source) {
    this._enabled = true;
    this.setSource(source);

    this._signals.push([
      Main.uiGroup,
      Main.uiGroup.connect('child-added', (_group, child) => {
        if (WorkspaceAnimationMonitorGroup && child instanceof WorkspaceAnimationMonitorGroup) {
          this._addWorkspaceAnimationMonitorGroup(child)
        };
      }),
    ]);

    this._signals.push([
      Main.overview,
      Main.overview.connect('showing', () => {
        this._syncOverviewPreviews();
        this.queueSync();
      }),
    ]);

    this._signals.push([
      Main.overview,
      Main.overview.connect('shown', () => {
        this._syncOverviewPreviews();
      }),
    ]);

    // A swipe into the overview rebuilds workspace views before the overview's
    // `showing` signal is emitted. Reattach previews when that rebuild starts.
    const stateAdjustment = Main.overview._overview?.controls?._stateAdjustment;

    if (stateAdjustment) {
      this._signals.push([
        stateAdjustment,
        stateAdjustment.connect('notify::gesture-in-progress', () => {
          if (!this._enabled || !this._source || !stateAdjustment.gestureInProgress) {
            return;
          };

          this._syncOverviewPreviews();
          this.queueSync();
        }),
      ]);
    };

    this._signals.push([
      Main.overview,
      Main.overview.connect('hidden', () => {
        this._clearOverviewClones();
      }),
    ]);

    this._signals.push([
      global.workspace_manager,
      global.workspace_manager.connect('notify::n-workspaces', () => {
        this.queueSync();
      }),
    ]);

    this._signals.push([
      global.workspace_manager,
      global.workspace_manager.connect('workspaces-reordered', () => {
        this.queueSync();
      }),
    ]);

    if (Main.overview.visible || Main.overview.visibleTarget) {
      this.queueSync();
    };

    loadWorkspaceAnimationModule().then(() => this._beginAnimationTracking());
  };

  _beginAnimationTracking() {
    if (!this._enabled || !WorkspaceAnimationMonitorGroup) {
      return;
    };

    for (const child of animateMonitorGroups()) {
      this._addWorkspaceAnimationMonitorGroup(child);
    };
  };

  destroy() {
    this._enabled = false;
    this._cancelSync();
    this._clearOverviewClones();
    this._clearWorkspaceAnimationClones();

    for (const [actor, id] of this._signals) {
      actor.disconnect(id);
    };

    this._signals = [];
    this._source = null;
  };

  setSource(source) {
    if (source === this._source) {
      return;
    };

    this._clearOverviewClones();
    this._clearWorkspaceAnimationClones();
    this._source = source;

    if (this._enabled && source && (Main.overview.visible || Main.overview.visibleTarget)) {
      this.queueSync();
    };
  };

  queueSync() {
    if (!this._enabled || this._overviewSyncId || (!Main.overview.visible && !Main.overview.visibleTarget)) {
      return;
    };

    this._overviewSyncId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
      this._overviewSyncId = 0;

      if (this._enabled && (Main.overview.visible || Main.overview.visibleTarget)) {
        this._syncOverviewPreviews();
      };

      return GLib.SOURCE_REMOVE;
    });

    GLib.Source.set_name_by_id(this._overviewSyncId, '[widgets] sync overview previews');
  };

  _cancelSync() {
    if (!this._overviewSyncId) {
      return;
    };

    GLib.source_remove(this._overviewSyncId);
    this._overviewSyncId = 0;
  };

  _clearOverviewClones() {
    for (const record of [...this._overviewClones.values()]) {
      destroyActor(record.actor);
    };

    this._overviewClones.clear();
  };

  _clearWorkspaceAnimationClones() {
    for (const actor of [...this._workspaceAnimationClones]) {
      destroyActor(actor);
    };

    this._workspaceAnimationClones.clear();
  };

  _addWorkspaceAnimationClone(workspaceBackground) {
    try {
      const monitor = workspaceBackground?._monitor;

      if (!this._source || monitor?.index !== Main.layoutManager.primaryIndex) {
        return;
      };

      const backgroundGroup = workspaceBackground.get_first_child();

      if (!backgroundGroup) {
        return;
      };

      const source = this._source;
      const wrapper = new Clutter.Actor({
        reactive: false,
        clip_to_allocation: true,
      });
      wrapper.set_position(0, 0);
      wrapper.set_size(monitor.width, monitor.height);

      const clone = new Clutter.Clone({
        source,
        reactive: false,
      });
      // The layer spans the union of all monitors. Keep the clone at its
      // original size so Clutter paints it 1:1, then crop to the primary
      // monitor instead of stretching the union into a single monitor.
      clone.set_position(-(monitor.x - source.x), -(monitor.y - source.y));
      clone.set_size(source.width, source.height);
      wrapper.add_child(clone);

      backgroundGroup.add_child(wrapper);
      backgroundGroup.connectObject('child-added', (_actor, child) => {
        if (child !== wrapper && wrapper.get_parent() === backgroundGroup) {
          backgroundGroup.set_child_above_sibling(wrapper, null);
        };
      }, wrapper);

      wrapper.connect('destroy', () => this._workspaceAnimationClones.delete(wrapper));

      this._workspaceAnimationClones.add(wrapper);
      backgroundGroup.set_child_above_sibling(wrapper, null);
    } catch (error) {
      warn('workspace-animation-clone', `Could not clone layer into animation group: ${error.message}`);
    };
  };

  _addWorkspaceAnimationMonitorGroup(monitorGroup) {
    try {
      if (monitorGroup.index !== Main.layoutManager.primaryIndex) {
        return;
      };

      for (const workspaceGroup of monitorGroup._workspaceGroups ?? []) {
        this._addWorkspaceAnimationClone(workspaceGroup._background);
      };
    } catch (error) {
      warn('workspace-animation-group', `Could not track workspace animation group: ${error.message}`);
    };
  };

  _overviewPreviewTargets() {
    const monitor = Main.layoutManager.primaryMonitor;
    const primaryIndex = Main.layoutManager.primaryIndex;
    const controls = Main.overview._overview?.controls;
    const targets = new Map();

    if (!monitor || !controls || !this._source) {
      return targets;
    };

    const workspaceView = controls._workspacesDisplay?._workspacesViews?.[primaryIndex];

    for (const workspace of workspaceView?._workspaces ?? []) {
      const container = workspace._background?._backgroundGroup;

      if (workspace.monitorIndex === primaryIndex && container) {
        targets.set(container, {
          fillContainer: true,
          aboveSiblings: true,
        });
      };
    };

    for (const thumbnail of controls._thumbnailsBox?._thumbnails ?? []) {
      const container = thumbnail._contents;

      if (thumbnail.monitorIndex === primaryIndex && container) {
        targets.set(container, {
          fillContainer: false,
          aboveSiblings: false,
        });
      };
    };

    return targets;
  };

  _restackOverviewClone(container, actor, aboveSiblings) {
    if (actor.get_parent() !== container) {
      return;
    };

    if (aboveSiblings) {
      container.set_child_above_sibling(actor, null);
    } else {
      container.set_child_below_sibling(actor, null);
    };
  };

  _trackOverviewClone(container, record) {
    container.add_child(record.actor);

    container.connectObject('child-added', (_actor, child) => {
      if (child !== record.actor) {
        this._restackOverviewClone(container, record.actor, record.aboveSiblings);
      };
    }, record.actor);

    record.actor.connect('destroy', () => {
      if (this._overviewClones.get(container) === record) {
        this._overviewClones.delete(container);
      };
    });

    this._overviewClones.set(container, record);
    this._restackOverviewClone(container, record.actor, record.aboveSiblings);
  };

  _addWorkspacePreviewClone(container, target) {
    const clone = new Clutter.Clone({
      source: this._source,
      reactive: false,
    });
    const wrapper = new Clutter.Actor({
      reactive: false,
      clip_to_allocation: true,
      x_expand: true,
      y_expand: true,
      x_align: Clutter.ActorAlign.FILL,
      y_align: Clutter.ActorAlign.FILL,
      layout_manager: new WorkspacePreviewLayout(clone),
    });
    wrapper.add_child(clone);

    const record = {
      actor: wrapper,
      clone,
      wrapper,
      aboveSiblings: target.aboveSiblings,
      update: () => wrapper.queue_relayout(),
    };

    this._trackOverviewClone(container, record);
    wrapper.queue_relayout();
  };

  _updateThumbnailClone(record) {
    const source = this._source;

    if (!source) {
      return;
    };

    // Thumbnail contents use stage coordinates before the viewport's scale
    // transform, so keep the clone at the layer's original stage rect.
    record.clone.set_position(source.x, source.y);
    record.clone.set_size(source.width, source.height);
  };

  _addThumbnailClone(container, target) {
    const clone = new Clutter.Clone({
      source: this._source,
      reactive: false,
    });

    const record = {
      actor: clone,
      clone,
      aboveSiblings: target.aboveSiblings,
      update: () => this._updateThumbnailClone(record),
    };

    this._trackOverviewClone(container, record);
    record.update();
  };

  _addOverviewClone(container, target) {
    if (target.fillContainer) {
      this._addWorkspacePreviewClone(container, target);
      return;
    };

    this._addThumbnailClone(container, target);
  };

  _syncOverviewPreviews() {
    const targets = this._overviewPreviewTargets();

    for (const [container, record] of [...this._overviewClones]) {
      if (!targets.has(container) || record.clone.source !== this._source) {
        destroyActor(record.actor);
      };
    };

    for (const [container, target] of targets) {
      const record = this._overviewClones.get(container);

      if (!record) {
        this._addOverviewClone(container, target);
        continue;
      };

      record.aboveSiblings = target.aboveSiblings;
      record.update();
      this._restackOverviewClone(container, record.actor, record.aboveSiblings);
    };
  };
};
