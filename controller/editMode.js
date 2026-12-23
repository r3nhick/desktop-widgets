import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as PhotosWidget from '../widgets/photos/widget.js';
import { warn } from '../logger.js';
import { clamp } from '../utils.js';
import { isActorDestroyed } from '../utils/ported.js';
import { createHoldWatch, BUTTON1_MASK } from '../lib/pager.js';
import {
  CELL_SIZE, EDIT_MODE_BINDING_KEY, MAIN_FAMILY, WIDGET_CELL_SIZES, WIDGET_GAP, WIDGET_SIZE_SHAPES,
  WIDGETS, effectiveMonitors, monitorAtStage, orderedSizes, raiseActor, rectsOverlap, sizeLabel, topYFor,
} from './shared.js';

const SNAP_DISTANCE = 12;
// Alignment guides while dragging: edges (or centers) within this distance
// of another widget's edge (center) snap to it and show a thin white line.
const ALIGN_SNAP_PX = 6;
const ALIGN_GUIDE_OVERHANG = 6;
const ALIGN_GUIDE_FADE_MS = 110;

// Edit mode (border + remove/pin/size/photo buttons), drag-to-move with
// alignment guides and the placement grid. Mixed into WidgetController.prototype
// (see extension.js) so every this._method() call keeps working.
export const editModeMethods = {
  setEditMode(enabled) {
    this._editMode = enabled;
    this._updatePanelEditModeState();

    for (const view of this._views.values()) {
      // Toggle rail reactivity: in edit mode, panel buttons must catch
      // clicks, so the rail yields (non-reactive). In usage mode, the
      // rail catches drags for flipping between stacked pages.
      // Only refresh widgets that actually have a stack prism attached.
      view._stackPrism?.refresh();

      if (enabled) {
        if (!view.draggable) {
          this._makeDraggable(view);
        };

        if (!view.editBorder) {
          this._addEditControls(view);
        };
      } else {
        this._cancelActiveDrag();
        this._hideContextMenus();
        // A size switch may still be mid-animation; snap the widget to its
        // final size/position so nothing is left at an intermediate state
        // after leaving edit mode.
        this._animateWidget(view.widget, false);
        this._destroyContextMenu(view);
        const sizeMenuToDestroy = view.sizeMenu;
        view.sizeMenu = null; // the button's destroy handler must not destroy it twice
        sizeMenuToDestroy?.destroy();
        view.sizeButton?.destroy();
        view.editBorder?.destroy();
        view.removeButton?.destroy();
        view.pinButton?.destroy();
        view.photoButton?.destroy();
        view.editBorder = null;
        view.removeButton = null;
        view.pinButton = null;
        view.sizeButton = null;
        view.sizeMenu = null;
        view.photoButton = null;
      };
    };

    // After entering edit mode and creating all edit controls, sync the visual
    // state of pinned widgets. Use timeout to ensure buttons are fully constructed.
    if (enabled) {
      if (this._pinEditSyncId) {
        GLib.source_remove(this._pinEditSyncId);
      };

      this._pinEditSyncId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        this._pinEditSyncId = 0;
        for (const view of this._views.values()) {
          if (view.widget.pinned && view.pinButton) {
            this._syncPinButtonState(view.widget.id);
          }
        }
        return GLib.SOURCE_REMOVE;
      });
    }
  },

  _unregisterEditModeBinding() {
    if (!this._editBindingRegistered)
      return;
    Main.wm.removeKeybinding(EDIT_MODE_BINDING_KEY);
    this._editBindingRegistered = false;
  },

  _registerEditModeBinding() {
    this._unregisterEditModeBinding();

    if (!this._layoutSettings.get_strv(EDIT_MODE_BINDING_KEY).length) {
      return;
    };

    Main.wm.addKeybinding(
      EDIT_MODE_BINDING_KEY,
      this._layoutSettings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      Shell.ActionMode.ALL,
      () => this._layoutSettings.set_boolean('edit-mode',
        !this._layoutSettings.get_boolean('edit-mode'))
    );
    this._editBindingRegistered = true;
  },

  _nearestCandidate(value, candidates) {
    let nearest = value;
    let bestDistance = SNAP_DISTANCE;

    for (const candidate of candidates) {
      if (!Number.isFinite(candidate)) {
        continue;
      };

      const distance = Math.abs(value - candidate);

      if (distance <= bestDistance) {
        bestDistance = distance;
        nearest = candidate;
      };
    };

    return nearest;
  },

  _snapEdges(widget, x, y) {
    const [width, height] = this._sizeFor(widget);
    const layerX = this._layerX ?? 0;
    const layerY = this._layerY ?? 0;
    const gap = this._widgetGap ?? WIDGET_GAP;
    const monitor = monitorAtStage(
      effectiveMonitors(),
      x + layerX + width / 2,
      y + layerY + height / 2);

    const xCandidates = [(monitor?.x ?? layerX) - layerX + gap];
    const yCandidates = [(monitor?.y ?? layerY) - layerY + topYFor(monitor) + gap];

    if (monitor) {
      xCandidates.push(monitor.x - layerX + monitor.width - gap - width);
      yCandidates.push(monitor.y - layerY + monitor.height - gap - height);
    };

    for (const other of this._widgets) {
      if (other === widget) {
        continue;
      };

      const [ow, oh] = this._sizeFor(other);

      xCandidates.push(other.x - gap, other.x + ow + gap, other.x + ow - width + gap);
      yCandidates.push(other.y - gap, other.y + oh + gap, other.y + oh - height + gap);
    };

    return {
      x: this._nearestCandidate(x, xCandidates),
      y: this._nearestCandidate(y, yCandidates),
    };
  },

  _snapToNearestEdge(widget) {
    const gap = this._widgetGap ?? WIDGET_GAP;
    const layerX = this._layerX ?? 0;
    const layerY = this._layerY ?? 0;
    const [width, height] = this._sizeFor(widget);
    const widgetRect = this._rectFor(widget);
    const monitor = monitorAtStage(
      effectiveMonitors(),
      widget.x + layerX + width / 2,
      widget.y + layerY + height / 2);

    // Find a widget to intersect with. A pinned widget works as a target:
    // it stays put, so the dragged widget snaps next to it.
    const overlapping = this._widgets.find(other =>
      other !== widget && rectsOverlap(widgetRect, this._rectFor(other), gap));

    if (!overlapping) {
      return {x: widget.x, y: widget.y};
    };

    const [ow, oh] = this._sizeFor(overlapping);

    // Four positions along the snapped widget's edge: left, right, top, bottom.
    const candidates = [
      {x: overlapping.x - width - gap, y: widget.y},
      {x: overlapping.x + ow + gap, y: widget.y},
      {x: widget.x, y: overlapping.y - height - gap},
      {x: widget.x, y: overlapping.y + oh + gap},
    ];

    // A candidate must fit on the monitor with the gap inset: otherwise,
    // after clamping it slides back onto the snapped stack and keeps overlapping.
    const minX = (monitor?.x ?? layerX) - layerX + gap;
    const minY = (monitor?.y ?? layerY) - layerY + topYFor(monitor) + gap;
    const maxX = monitor ? Math.max(minX, monitor.x - layerX + monitor.width - width - gap) : Infinity;
    const maxY = monitor ? Math.max(minY, monitor.y - layerY + monitor.height - height - gap) : Infinity;
    const inBounds = (x, y) => x >= minX && x <= maxX && y >= minY && y <= maxY;

    // Nearest open position by Manhattan distance from the drop point.
    let best = null;
    let bestDistance = Infinity;

    for (const candidate of candidates) {
      if (!inBounds(candidate.x, candidate.y)) {
        continue;
      };

      if (!this._positionIsFreeAgainst(widget, candidate.x, candidate.y, this._widgets)) {
        continue;
      };

      const distance = Math.abs(candidate.x - widget.x) + Math.abs(candidate.y - widget.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      };
    };

    // If all four edges are taken or out of bounds, find any free cell on the monitor grid.
    if (!best) {
      return this._findOpenPosition(widget, this._widgets);
    };

    return {x: best.x, y: best.y};
  },

  _pinButtonPosition(widget) {
    return {
      x: widget.x + 8,
      y: widget.y + 8,
    };
  },

  _sizeButtonPosition(widget, sizeButton) {
    const pin = this._pinButtonPosition(widget);

    if (!sizeButton) {
      return {x: pin.x, y: pin.y};
    };

    sizeButton.ensure_style();
    const [, buttonWidth] = sizeButton.get_preferred_width(-1);

    return {
      x: pin.x + buttonWidth + 8,
      y: pin.y,
    };
  },

  _removeButtonPosition(widget, removeButton) {
    const [width] = this._sizeFor(widget);

    removeButton.ensure_style();
    const [, buttonWidth] = removeButton.get_preferred_width(-1);

    return {
      x: widget.x + width - buttonWidth - 8,
      y: widget.y + 8,
    };
  },

  _photoButtonPosition(widget, photoButton) {
    const pin = this._pinButtonPosition(widget);

    if (!photoButton) {
      return {x: pin.x, y: pin.y};
    };

    photoButton.ensure_style();
    const [, buttonHeight] = photoButton.get_preferred_height(-1);

    return {
      x: pin.x,
      y: pin.y + buttonHeight + 8,
    };
  },

  _syncEditControls(widget, animate = false) {
    const view = this._views.get(widget.id);

    if (!view?.editBorder && !view?.removeButton) {
      return;
    };

    // For stacked widgets, use the active page's size for edit controls
    const effectiveSize = this._getEffectiveSize(view);
    const effectiveWidget = effectiveSize !== widget.size 
      ? {...widget, size: effectiveSize}
      : widget;

    const overlay = this._rectFor(effectiveWidget);
    const button = this._removeButtonPosition(effectiveWidget, view.removeButton);
    const pin = this._pinButtonPosition(effectiveWidget);
    const size = this._sizeButtonPosition(effectiveWidget, view.sizeButton);
    const photo = this._photoButtonPosition(effectiveWidget, view.photoButton);
    
    if (animate) {
      view.editBorder?.ease({
        x: overlay.x,
        y: overlay.y,
        width: overlay.width,
        height: overlay.height,
        duration: 130,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });

      view.removeButton?.ease({
        x: button.x,
        y: button.y,
        duration: 130,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });

      view.pinButton?.ease({
        x: pin.x,
        y: pin.y,
        duration: 130,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });

      view.sizeButton?.ease({
        x: size.x,
        y: size.y,
        duration: 130,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });

      view.photoButton?.ease({
        x: photo.x,
        y: photo.y,
        duration: 130,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      });
    } else {
      view.editBorder?.set_position(overlay.x, overlay.y);
      view.editBorder?.set_size(overlay.width, overlay.height);
      view.removeButton?.set_position(button.x, button.y);
      view.pinButton?.set_position(pin.x, pin.y);
      view.sizeButton?.set_position(size.x, size.y);
      view.photoButton?.set_position(photo.x, photo.y);
    };

    if (view.editBorder) {
      raiseActor(view.editBorder);
    };

    if (view.removeButton) {
      raiseActor(view.removeButton);
    };

    if (view.pinButton) {
      raiseActor(view.pinButton);
    };

    if (view.sizeButton) {
      raiseActor(view.sizeButton);
    };

    if (view.photoButton) {
      raiseActor(view.photoButton);
    };
  },

  _addEditControls(view) {
    const editBorder = new St.Widget({
      style_class: 'widget-edit-border',
      reactive: false,
    });
    editBorder.set_style(
      `border-radius: ${this._layoutSettings.get_int('style-border-radius')}px;` +
      ` border-color: ${this._gnomeTheme().accent};`
    );

    const removeButton = new St.Button({
      style_class: 'icon-button widget-edit-remove',
      icon_name: 'window-close-symbolic',
      reactive: true,
      can_focus: true,
      track_hover: true,
      accessible_name: _('Remove widget'),
    });

    this._layer.add_child(editBorder);

    removeButton.connectObject('clicked', () => this.removeWidget(view.widget.id), this);
    this._layer.add_child(removeButton);

    const pinButton = new St.Button({
      style_class: 'icon-button widget-edit-pin',
      icon_name: 'view-pin-symbolic',
      reactive: true,
      can_focus: true,
      track_hover: true,
      accessible_name: _('Pin widget'),
    });

    // Apply the pinned visual state if the widget is pinned.
    if (view.widget.pinned) {
      if (this._pinStyleIdleId) {
        GLib.source_remove(this._pinStyleIdleId);
      };

      this._pinStyleIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        this._pinStyleIdleId = 0;
        if (pinButton && !isActorDestroyed(pinButton)) {
          pinButton.set_style('background-color: #5b9de0; color: #ffffff; border-color: #5b9de0;');
        }
        return GLib.SOURCE_REMOVE;
      });
    };

    pinButton.connectObject('clicked', () => this.togglePin(view.widget.id), this);
    this._layer.add_child(pinButton);

    const widgetModule = WIDGETS.get(view.widget.type);
    const supportedSizes = widgetModule?.supportedSizes ?? [];
    let sizeButton = null;
    let sizeMenu = null;

    // Show size button if widget supports multiple sizes
    // OR if there are 2+ widgets in stack (main + at least 1 added)
    const hasStack = Array.isArray(view.widget.stack) && view.widget.stack.length > 0;
    const totalWidgets = 1 + (view.widget.stack?.length ?? 0);
    const canResize = supportedSizes.length > 0 || (hasStack && totalWidgets >= 2);

    if (canResize) {
      sizeButton = new St.Button({
        style_class: 'icon-button widget-edit-size',
        icon_name: 'view-grid-symbolic',
        reactive: true,
        can_focus: true,
        track_hover: true,
        accessible_name: _('Widget size'),
      });

      this._layer.add_child(sizeButton);

// The size picker is a real shell PopupMenu — identical to the
// right-click context menu look: popup panel with the arrow, native
// row hover highlight and a DOT ornament on the current size.
sizeMenu = new PopupMenu.PopupMenu(sizeButton, 0.25, St.Side.TOP);
Main.uiGroup.add_child(sizeMenu.actor);
sizeMenu.actor.hide();

// A manager gives the menu the stock dismissal: a press anywhere outside
// the menu (that isn't the picker button) closes it.
const sizeMenuManager = view.sizeMenuManager ?? new PopupMenu.PopupMenuManager(view.actor);
sizeMenuManager.addMenu(sizeMenu);
view.sizeMenuManager = sizeMenuManager;

let lastAutoClose = 0;
sizeMenu.connect('open-state-changed', (_menu, isOpen) => {
  if (!isOpen) {
    lastAutoClose = Date.now();
  };
});

// Collect all possible sizes from main widget and stack
// For stacked widgets, show all sizes but disable those not supported by all widgets
const allSizes = new Set();
const widgetTypes = [view.widget.type];
if (hasStack) {
  for (const entry of view.widget.stack) {
    if (entry?.type) {
      widgetTypes.push(entry.type);
    }
  }
}

// If widget has native sizes, use them; otherwise use all standard sizes
if (supportedSizes.length > 0) {
  for (const size of supportedSizes) {
    allSizes.add(size);
  }
} else if (hasStack) {
  // For stacked widgets without native sizes, show common sizes
  for (const size of ['small', 'medium', 'large', 'portrait', 'compact']) {
    allSizes.add(size);
  }
}

const sizeMenuItems = new Map();
for (const sizeKey of orderedSizes([...allSizes])) {
  // Check if ALL widgets in the container support this size
  let allSupport = true;
  for (const type of widgetTypes) {
    const mod = WIDGETS.get(type);
    const modSizes = mod?.supportedSizes ?? [];
    if (modSizes.length > 0 && !modSizes.includes(sizeKey)) {
      allSupport = false;
      break;
    }
  }

  const menuItem = new PopupMenu.PopupMenuItem(sizeLabel(sizeKey));
  menuItem.setSensitive(allSupport);
  menuItem.connectObject('activate', () => {
    if (allSupport) {
      this._setWidgetSize(view.widget, sizeKey);
    }
  }, this);
  sizeMenu.addMenuItem(menuItem);
  sizeMenuItems.set(sizeKey, menuItem);
};

sizeButton.connectObject('clicked', () => {
  this._hideContextMenus();

  // Only one menu open at a time.
  for (const otherView of this._views.values()) {
    if (otherView.sizeMenu && otherView.sizeMenu !== sizeMenu && otherView.sizeMenu.isOpen) {
      otherView.sizeMenu.close();
    };
  };

  if (sizeMenu.isOpen) {
    sizeMenu.close();
    return;
  };

  // The manager's own dismissal ran for this same press: reopening here
  // would fight it — treat the press as the close.
  if (Date.now() - lastAutoClose < 300) {
    return;
  };

  // Dot ornament marks the current size
  // For stacked widgets, show the active page's size instead of host widget size
  const currentSize = this._getEffectiveSize(view);
  
  for (const [sizeKey, menuItem] of sizeMenuItems) {
    menuItem.setOrnament(currentSize === sizeKey
      ? PopupMenu.Ornament.DOT
      : PopupMenu.Ornament.NONE);
  };

  sizeMenu.open();
}, this);

sizeButton.connectObject('destroy', () => {
  // The menu may already be gone (view teardown destroys it first); touching
  // a disposed actor makes the shell log a warning each time.
  if (sizeMenu && view.sizeMenu === sizeMenu) {
    view.sizeMenu = null;
    sizeMenu.destroy();
  };
  sizeMenu = null;
}, this);
    };

    let photoButton = null;

    if (view.widget.type === 'photos') {
      photoButton = new St.Button({
        style_class: 'icon-button widget-edit-photo',
        icon_name: 'image-x-generic-symbolic',
        reactive: true,
        can_focus: true,
        track_hover: true,
        accessible_name: _('Change photo'),
      });

      photoButton.connectObject('clicked', () => {
        PhotosWidget.openPhotoChooser(view.widget, path => this._setWidgetPhoto(view.widget, view.body, path));
      }, this);

      this._layer.add_child(photoButton);
    };

    view.editBorder = editBorder;
    view.removeButton = removeButton;
    view.pinButton = pinButton;
    view.sizeButton = sizeButton;
    view.sizeMenu = sizeMenu;
    view.photoButton = photoButton;
    this._syncEditControls(view.widget);
  },

  _makeDraggable(view) {
    const {actor, widget} = view;
    let drag = null;

    const finishDrag = () => {
      if (!drag) {
        return;
      };

      drag = null;

      // Placement grid on: the widget lands on the highlighted cells.
      const gridTarget = this._placementGridTarget(widget);
      if (gridTarget?.valid) {
        widget.x = gridTarget.x;
        widget.y = gridTarget.y;
      };
      this._clampWidget(widget);

      // If a widget overlaps others, snap it to the nearest free
      // edge. While dragging, only the dragged widget moves.
      const gap = this._widgetGap ?? WIDGET_GAP;
      const widgetRect = this._rectFor(widget);
      const hasOverlap = this._widgets.some(other =>
        other !== widget && rectsOverlap(widgetRect, this._rectFor(other), gap)
      );

      if (hasOverlap) {
        const snapped = this._snapToNearestEdge(widget);
        widget.x = snapped.x;
        widget.y = snapped.y;
        this._clampWidget(widget);

        // Failsafe: if the widget still overlaps after snap+clamp,
        // drop it into the nearest free cell so it never stays stuck.
        if (this._widgets.some(other =>
          other !== widget && rectsOverlap(this._rectFor(widget), this._rectFor(other), gap))) {
          const open = this._findOpenPosition(widget, this._widgets);
          widget.x = open.x;
          widget.y = open.y;
          this._clampWidget(widget);
        };
      }
      
      delete widget.oldX;
      delete widget.oldY;
      
      this._animateWidget(widget, true);
      this._cancelActiveDrag();
      this._saveWidgets();
    };

    const moveDrag = event => {
      if (!drag) {
        return;
      };

      const [stageX, stageY] = event.get_coords();
      const [width, height] = this._sizeFor(widget);
      const monitor = monitorAtStage(effectiveMonitors(), stageX, stageY);

      if (!monitor) {
        return;
      };

      const gap = this._widgetGap ?? WIDGET_GAP;
      const minX = monitor.x + gap;
      const minY = monitor.y + topYFor(monitor) + gap;
      const maxX = Math.max(minX, monitor.x + monitor.width - width - gap);
      const maxY = Math.max(minY, monitor.y + monitor.height - height - gap);

      const layerX = this._layerX ?? 0;
      const layerY = this._layerY ?? 0;
      widget.x = clamp(drag.baseStageX + stageX - drag.stageX, minX, maxX) - layerX;
      widget.y = clamp(drag.baseStageY + stageY - drag.stageY, minY, maxY) - layerY;
      this._alignDraggedWidget(widget, {
        minX: minX - layerX, maxX: maxX - layerX,
        minY: minY - layerY, maxY: maxY - layerY,
      });

      // Move freely during drag (no snap-to-edges quantization — that made
      // the widget feel sluggish/unresponsive). Snapping to neighbours and
      // clamping happen on release (finishDrag).
      const pane = this._activeGlass(view);
      if (pane?.modern) {
        const dx = widget.x - actor.x;
        const dy = widget.y - actor.y;
        const distance = Math.max(8, Math.hypot(dx, dy));
        pane.setPointer(0.5 + 0.46 * dx / distance, 0.5 + 0.46 * dy / distance, 1);
      }
      actor.set_position(widget.x, widget.y);
      this._syncEditControls(widget);
      this._updatePlacementGrid(widget);
    };

    // CAPTURE phase press: a press picked on ANY reactive inner element
    // (todo checkboxes, notes text…) would otherwise be consumed on the
    // way up and never reach this handler — that is why the drag used to
    // work «once in a while». In edit mode any press starts the drag.
    actor.connectObject('captured-event', (_source, event) => {
      if (event.type() !== Clutter.EventType.BUTTON_PRESS) {
        return Clutter.EVENT_PROPAGATE;
      };
      const button = event.get_button() ?? 1;

      if (button === 3 && this._editMode) {
        this._showContextMenu(view, event);
        return Clutter.EVENT_STOP;
      };

      if (button !== 1) {
        return Clutter.EVENT_PROPAGATE;
      };

      // Check edit mode and pinned status - pinned widgets cannot be dragged
      if (!this._editMode) {
        return Clutter.EVENT_PROPAGATE;
      };

      if (widget.pinned) {
        return Clutter.EVENT_PROPAGATE;
      };

      // Don't start a drag when the press lands on an edit-mode overlay button
      // (remove/pin/size/photo) — let the button handle its own click.
      const pressTarget = event.get_source() ?? event.get_target?.();
      const editButtons = [view.removeButton, view.pinButton, view.sizeButton, view.photoButton].filter(Boolean);
      if (pressTarget && editButtons.some(btn => pressTarget === btn || btn.contains(pressTarget))) {
        return Clutter.EVENT_PROPAGATE;
      };

      // Ignore BUTTON_PRESS if a drag is already active on this widget
      if (drag) {
        return Clutter.EVENT_STOP;
      };

      this._cancelActiveDrag();
      view.sizeMenu?.close();
      view.contextMenu?.close();

      const [stageX, stageY] = event.get_coords();
      widget.oldX = widget.x;
      widget.oldY = widget.y;
      drag = {
        stageX,
        stageY,
        baseStageX: widget.x + (this._layerX ?? 0),
        baseStageY: widget.y + (this._layerY ?? 0),
        hold: createHoldWatch(BUTTON1_MASK),
      };

      raiseActor(actor);
      this._syncEditControls(widget);
      this._showPlacementGrid(widget);

      // Capture pointer events globally while dragging. A stage
      // captured-event alone is NOT enough: without a Clutter grab, Mutter
      // routes pointer events over a window straight to that Wayland
      // client. Dragging a widget across a window then lost the release
      // (the widget kept following the cursor forever) and the window got
      // a stray press/release pair (it locked up or started moving with
      // the pointer). A stage grab keeps every event inside the shell for
      // the whole drag — same approach as the music seek bar.
      this._dragActor = actor;
      this._setGlassLift(view, 'raised');
      this._dragGrab?.dismiss();
      this._dragGrab = null;
      try {
        this._dragGrab = global.stage.grab(global.stage);
      } catch (e) {
        warn('widget-drag', `Could not grab the pointer for a drag: ${e}`);
      }
      global.stage.connectObject('captured-event', (_stage, capturedEvent) => {
        if (!drag) {
          return Clutter.EVENT_PROPAGATE;
        };

        const eventType = capturedEvent.type();
        const isMotion = eventType === Clutter.EventType.MOTION || eventType === Clutter.EventType.MOTION_NOTIFY;
        const isRelease = eventType === Clutter.EventType.BUTTON_RELEASE;
        const isKeyPress = eventType === Clutter.EventType.KEY_PRESS;

        if (isMotion) {
          // Safety net: if the release was ever lost, the first motion
          // without the primary button ends the drag instead of leaving
          // the widget glued to the cursor.
          if (!drag.hold.held(capturedEvent)) {
            finishDrag();
            return Clutter.EVENT_STOP;
          };
          moveDrag(capturedEvent);
          return Clutter.EVENT_STOP;
        };

        if (isRelease) {
          if (capturedEvent.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_STOP;
          finishDrag();
          return Clutter.EVENT_STOP;
        };

        if (isKeyPress && capturedEvent.get_key_symbol() === Clutter.KEY_Escape) {
          drag = null;
          widget.x = widget.oldX;
          widget.y = widget.oldY;
          delete widget.oldX;
          delete widget.oldY;
          actor.set_position(widget.x, widget.y);
          this._cancelActiveDrag();
          return Clutter.EVENT_STOP;
        };

        return Clutter.EVENT_PROPAGATE;
      }, actor);

      return Clutter.EVENT_STOP;
    }, this);

    view.draggable = true;
  },

  // Figma-style alignment while dragging: snaps the dragged widget's edges
  // (start/end) and center to the matching lines of the other widgets and
  // draws thin white guides along every line that ends up aligned.
  _alignDraggedWidget(widget, bounds) {
    const [width, height] = this._sizeFor(widget);
    const others = [];
    for (const view of this._views.values()) {
      if (view.widget && view.widget !== widget)
        others.push(this._rectFor(view.widget));
    };

    // [offset of the line inside the widget, kind]; edges only pair with
    // edges and centers with centers, so guides stay meaningful.
    const linesOf = (pos, size) => [[pos, 'edge'], [pos + size, 'edge'], [pos + size / 2, 'center']];

    const bestShift = (pos, size, key, sizeKey) => {
      let best = null;
      for (const [line, kind] of linesOf(pos, size)) {
        for (const other of others) {
          for (const [target, otherKind] of linesOf(other[key], other[sizeKey])) {
            if (kind !== otherKind)
              continue;
            const delta = target - line;
            if (Math.abs(delta) <= ALIGN_SNAP_PX && (best === null || Math.abs(delta) < Math.abs(best)))
              best = delta;
          };
        };
      };
      return best;
    };

    const dx = bestShift(widget.x, width, 'x', 'width');
    if (dx !== null)
      widget.x = clamp(widget.x + dx, bounds.minX, bounds.maxX);
    const dy = bestShift(widget.y, height, 'y', 'height');
    if (dy !== null)
      widget.y = clamp(widget.y + dy, bounds.minY, bounds.maxY);

    // Collect the aligned lines (after snapping) and the span they cover.
    const me = {x: widget.x, y: widget.y, width, height};
    const collect = (key, sizeKey, crossKey, crossSizeKey) => {
      const lines = new Map();
      for (const [line, kind] of linesOf(me[key], me[sizeKey])) {
        for (const other of others) {
          for (const [target, otherKind] of linesOf(other[key], other[sizeKey])) {
            if (kind !== otherKind || Math.abs(target - line) > 0.5)
              continue;
            const at = Math.round(line);
            const from = Math.min(me[crossKey], other[crossKey]) - ALIGN_GUIDE_OVERHANG;
            const to = Math.max(me[crossKey] + me[crossSizeKey], other[crossKey] + other[crossSizeKey]) + ALIGN_GUIDE_OVERHANG;
            const prev = lines.get(at);
            lines.set(at, prev ? [Math.min(prev[0], from), Math.max(prev[1], to)] : [from, to]);
          };
        };
      };
      return lines;
    };

    const guides = [];
    for (const [x, [from, to]] of collect('x', 'width', 'y', 'height'))
      guides.push({x: x === Math.round(me.x + width) ? x - 1 : x, y: from, w: 1, h: to - from});
    for (const [y, [from, to]] of collect('y', 'height', 'x', 'width'))
      guides.push({x: from, y: y === Math.round(me.y + height) ? y - 1 : y, w: to - from, h: 1});
    this._showDragGuides(guides);
  },

  _showDragGuides(guides) {
    if (!this._layer)
      return;
    // The pool lives in the layer; a layer refill destroys it.
    this._dragGuides = (this._dragGuides ?? []).filter(g =>
      !isActorDestroyed(g) && g.get_parent() === this._layer);

    while (this._dragGuides.length < guides.length) {
      // Apple-style smart guide: a crisp 1px hairline (no blurry glow)
      // with a faint dark rim so it stays visible on light wallpapers.
      const guide = new St.Widget({
        reactive: false,
        visible: false,
        opacity: 0,
        style: 'background-color: rgba(255, 255, 255, 0.95);'
          + ' box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.22);',
      });
      this._layer.add_child(guide);
      this._dragGuides.push(guide);
    };

    this._dragGuides.forEach((guide, i) => {
      const g = guides[i];
      if (!g) {
        this._fadeOutGuide(guide);
        return;
      };
      guide.set_position(Math.round(g.x), Math.round(g.y));
      guide.set_size(Math.max(1, Math.round(g.w)), Math.max(1, Math.round(g.h)));
      this._layer.set_child_above_sibling(guide, null);
      if (!guide.visible || guide._fadingOut) {
        guide._fadingOut = false;
        guide.remove_transition('opacity');
        guide.show();
        guide.ease({
          opacity: 255,
          duration: ALIGN_GUIDE_FADE_MS,
          mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
      };
    });
  },

  _fadeOutGuide(guide) {
    if (isActorDestroyed(guide) || !guide.visible || guide._fadingOut)
      return;
    guide._fadingOut = true;
    guide.remove_transition('opacity');
    guide.ease({
      opacity: 0,
      duration: ALIGN_GUIDE_FADE_MS,
      mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      onStopped: () => {
        if (guide._fadingOut && !isActorDestroyed(guide)) {
          guide._fadingOut = false;
          guide.hide();
        }
      },
    });
  },

  // ── Placement grid (edit-mode drag) ──────────────────────────────────
  // While a widget is dragged, the monitor under it shows its 1×1 cells
  // (of the dragged widget's own family: regular, mini or compact): free
  // cells as faint tiles, cells covered by other widgets hidden, and the
  // cells the widget would land on highlighted — accent when it fits, red
  // when it would overlap. On release the widget drops onto those cells.
  _placementGridEnabled() {
    try {
      return this._layoutSettings?.get_boolean('show-placement-grid') ?? false;
    } catch (_e) {
      return false;
    };
  },

  _placementCellFor(widget) {
    const family = WIDGET_SIZE_SHAPES[widget.size]?.[2] ?? MAIN_FAMILY;
    const base = WIDGET_CELL_SIZES[family] ?? CELL_SIZE;
    return typeof base === 'object' ? [base.width, base.height] : [base, base];
  },

  // Grid geometry (layer coordinates) for the monitor under the widget.
  _placementGridGeometry(widget) {
    const [width, height] = this._sizeFor(widget);
    const layerX = this._layerX ?? 0;
    const layerY = this._layerY ?? 0;
    const monitor = monitorAtStage(effectiveMonitors(),
      widget.x + layerX + width / 2, widget.y + layerY + height / 2);
    if (!monitor)
      return null;
    const gap = this._widgetGap ?? WIDGET_GAP;
    const [cellW, cellH] = this._placementCellFor(widget);
    const usableW = monitor.width - 2 * gap;
    const usableH = monitor.height - topYFor(monitor) - 2 * gap;
    const cols = Math.max(0, Math.floor((usableW - cellW) / (cellW + gap)) + 1);
    const rows = Math.max(0, Math.floor((usableH - cellH) / (cellH + gap)) + 1);
    const pitchX = cellW + gap;
    const pitchY = cellH + gap;
    // The cells rarely fill the monitor exactly, so a grid hung from the
    // top-left corner left no cell flush with the right / bottom edge (where
    // «Arrange» and most layouts put widgets). The grid hangs from the
    // corner of the quarter the widget is in: every corner gets a flush
    // cell, and widgets placed against either edge line up with it.
    const left = monitor.x - layerX + gap;
    const top = monitor.y - layerY + topYFor(monitor) + gap;
    const right = monitor.x - layerX + monitor.width - gap;
    const bottom = monitor.y - layerY + monitor.height - gap;
    const centerX = widget.x + width / 2;
    const centerY = widget.y + height / 2;
    const fromRight = centerX > (left + right) / 2;
    const fromBottom = centerY > (top + bottom) / 2;
    const originX = fromRight ? right - cellW - (cols - 1) * pitchX : left;
    const originY = fromBottom ? bottom - cellH - (rows - 1) * pitchY : top;
    return {monitor, gap, cellW, cellH, originX, originY, cols, rows, pitchX, pitchY,
      key: `${monitor.x},${monitor.y},${monitor.width},${monitor.height},${cellW},${cellH},${gap},${fromRight},${fromBottom}`};
  },

  // Where the dragged widget would land: the cell-aligned spot nearest to
  // its current position, and whether that spot is free.
  _placementGridTarget(widget) {
    if (!this._placementGrid || !this._placementGridEnabled())
      return null;
    const geo = this._placementGrid.geo;
    if (!geo || geo.cols <= 0 || geo.rows <= 0)
      return null;
    const [width, height] = this._sizeFor(widget);
    const spanX = Math.max(1, Math.round((width + geo.gap) / geo.pitchX));
    const spanY = Math.max(1, Math.round((height + geo.gap) / geo.pitchY));
    const col = clamp(Math.round((widget.x - geo.originX) / geo.pitchX), 0, Math.max(0, geo.cols - spanX));
    const row = clamp(Math.round((widget.y - geo.originY) / geo.pitchY), 0, Math.max(0, geo.rows - spanY));
    const x = geo.originX + col * geo.pitchX;
    const y = geo.originY + row * geo.pitchY;
    const rect = {x, y, width, height};
    const fits = spanX <= geo.cols && spanY <= geo.rows;
    const valid = fits && !this._widgets.some(other =>
      other !== widget && rectsOverlap(rect, this._rectFor(other), geo.gap));
    return {x, y, col, row, spanX: Math.min(spanX, geo.cols), spanY: Math.min(spanY, geo.rows), valid};
  },

  _showPlacementGrid(widget) {
    this._hidePlacementGrid(false);
    if (!this._editMode || !this._layer || !this._placementGridEnabled())
      return;
    const container = new St.Widget({
      layout_manager: new Clutter.FixedLayout(),
      reactive: false,
      opacity: 0,
    });
    // Under every widget: the dragged one floats over its target cells.
    this._layer.insert_child_at_index(container, 0);
    this._placementGrid = {container, geo: null, cells: [], widget};
    this._updatePlacementGrid(widget);
    container.ease({opacity: 255, duration: 140, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
  },

  _buildPlacementCells(grid, geo) {
    grid.container.destroy_all_children();
    grid.cells = [];
    grid.geo = geo;
    const theme = this._gnomeTheme();
    const radius = Math.max(4, Math.round(theme.radius * Math.min(geo.cellW, geo.cellH) / CELL_SIZE));
    grid.radius = radius;
    for (let row = 0; row < geo.rows; row++) {
      for (let col = 0; col < geo.cols; col++) {
        const cell = new St.Widget({
          x: geo.originX + col * geo.pitchX,
          y: geo.originY + row * geo.pitchY,
          width: geo.cellW,
          height: geo.cellH,
          reactive: false,
        });
        cell._state = null;
        grid.container.add_child(cell);
        grid.cells.push({cell, col, row});
      };
    };
  },

  _updatePlacementGrid(widget) {
    const grid = this._placementGrid;
    if (!grid || isActorDestroyed(grid.container))
      return;
    const geo = this._placementGridGeometry(widget);
    if (!geo) {
      grid.container.hide();
      return;
    };
    grid.container.show();
    if (!grid.geo || grid.geo.key !== geo.key)
      this._buildPlacementCells(grid, geo);

    const theme = this._gnomeTheme();
    const others = this._widgets.filter(other => other !== widget).map(other => this._rectFor(other));
    const target = this._placementGridTarget(widget);
    const shape = `border-radius: ${grid.radius}px;`;
    const line = theme.dark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.22)';
    const fill = theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)';
    const STYLES = {
      free: `${shape} border: 1px dashed ${line}; background-color: ${fill};`,
      target: `${shape} border: 2px solid ${theme.accent}; background-color: ${theme.dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.10)'};`,
      blocked: `${shape} border: 2px solid rgba(224,27,36,0.9); background-color: rgba(224,27,36,0.22);`,
    };

    for (const {cell, col, row} of grid.cells) {
      const cx = geo.originX + col * geo.pitchX;
      const cy = geo.originY + row * geo.pitchY;
      const inTarget = target
        && col >= target.col && col < target.col + target.spanX
        && row >= target.row && row < target.row + target.spanY;
      // Covered by another widget (no gap: touching neighbours stay free).
      const occupied = others.some(r =>
        cx < r.x + r.width && cx + geo.cellW > r.x && cy < r.y + r.height && cy + geo.cellH > r.y);
      const state = inTarget ? (target.valid ? 'target' : 'blocked') : (occupied ? 'hidden' : 'free');
      if (cell._state === state)
        continue;
      cell._state = state;
      if (state === 'hidden') {
        cell.hide();
        continue;
      };
      cell.set_style(STYLES[state]);
      cell.show();
    };
  },

  _hidePlacementGrid(animate = true) {
    const grid = this._placementGrid;
    this._placementGrid = null;
    if (!grid || isActorDestroyed(grid.container))
      return;
    const container = grid.container;
    if (!animate) {
      container.destroy();
      return;
    };
    container.remove_all_transitions();
    container.ease({
      opacity: 0,
      duration: 160,
      mode: Clutter.AnimationMode.EASE_OUT_QUAD,
      onStopped: () => {
        if (!isActorDestroyed(container))
          container.destroy();
      },
    });
  },

  _hideDragGuides() {
    for (const guide of this._dragGuides ?? []) {
      this._fadeOutGuide(guide);
    };
  },

  _cancelActiveDrag() {
    this._hideDragGuides();
    this._hidePlacementGrid();

    // Always drop the pointer grab first: a leaked grab would freeze every
    // window's input until the shell restarts.
    if (this._dragGrab) {
      try {
        this._dragGrab.dismiss();
      } catch (_e) {
        // Grab may already be released.
      }
      this._dragGrab = null;
    };

    if (!this._dragActor) {
      return;
    };

    // Disconnect the stage capture handler installed for the drag.
    global.stage.disconnectObject(this._dragActor);
    for (const view of this._views.values()) {
      if (view.actor === this._dragActor) {
        this._activeGlass(view)?.setPointer(-1, -1, 0);
        this._setGlassLift(view, 'idle');
        break;
      }
    }
    this._dragActor = null;
  },
};
