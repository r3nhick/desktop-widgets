import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import * as PhotosWidget from '../widgets/photos/widget.js';
import { LiquidGlass } from '../lib/glass.js';
import { macColors } from '../lib/colors.js';
import { effectiveGradient, gradientUniforms } from '../lib/gradient.js';
import { TILE as TINT_TILE } from '../lib/tintPalette.js';
import { isActorDestroyed, parseCssColor } from '../utils/ported.js';

// The photos widget paints its own picture over the whole widget, so blurring
// the wallpaper behind it would cost a backdrop capture and show nothing.
const NO_GLASS_BACKDROP = new Set(['photos']);

// Liquid Glass: backdrop panes, shader params and geometry sync. Mixed into
// WidgetController.prototype (see extension.js) so every this._method() call
// keeps working.
export const glassMethods = {
  // Re-aligns every glass pane with its widget's stage rect and makes it
  // re-attach its wallpaper (monitor list, layer position may have changed).
  _resyncAllGlass() {
    for (const view of this._views?.values() ?? []) {
      if (view.glass) {
        view.glass._monitorIndex = -1; // forces a fresh wallpaper copy
        this._updateGlassParamsForView(view);
        this._updateGlassGeometryForView(view);
      };
      view._stackPrism?.restyle();
      view._stackPrism?.updateGlassGeometry();
    };
  },

  // Per-widget skip decision for the glass backdrop. Photos is special:
  // glass only behind the empty "Select photo" placeholder, never behind a
  // real photo (the photo frame paints the widget itself).
  _widgetSkipsGlass(widget) {
    if (widget.type === 'photos') {
      return PhotosWidget.hasPhoto?.(widget) ?? true;
    };

    return NO_GLASS_BACKDROP.has(widget.type);
  },

  // The background gradient a widget is drawn with, or null.
  _gradientFor(widget) {
    // Glass uses the gradient only when it was switched to from Gradient.
    const mode = this._layoutSettings.get_int('style-mode');
    const carry = this._layoutSettings.get_boolean('glass-carry-over');
    const follows = mode === 2 || (mode === 0 && carry && this._layoutSettings.get_int('glass-follow') === 2);
    const global = follows ? this._layoutSettings.get_string('style-background-gradient') : '';
    // Plain glass (carry-over off) ignores per-widget gradients too.
    if (mode === 0 && !carry)
      return null;
    return effectiveGradient(widget?.background, global);
  },

  // Whether the widget gets a LiquidGlass pane: always in glass mode, and in
  // solid mode when it has a gradient (the shader's solid path paints it).
  _widgetUsesBackdrop(widget) {
    if (this._widgetSkipsGlass(widget))
      return false;
    return this._layoutSettings.get_int('style-mode') === 0 || !!this._gradientFor(widget);
  },

  // Coalesces a burst of geometry-triggering signals into ONE glass sync.
  // A drag move fires notify::x/y (and sometimes width/allocation) per
  // pointer event; each used to run a full LiquidGlass sweep — uniforms,
  // wallpaper reposition and a queue_repaint — for the wrapper pane AND
  // every stacked page pane. Flushing once per main-loop iteration caps
  // that at one repaint per frame regardless of pointer-event rate.
  _queueGlassGeometrySync(view) {
    if (view._glassSyncQueued) {
      return;
    };
    view._glassSyncQueued = true;
    this._later(0, () => {
      view._glassSyncQueued = false;
      if (!this._views.has(view.widget.id) || isActorDestroyed(view.actor)) {
        return GLib.SOURCE_REMOVE;
      };
      this._updateGlassGeometryForView(view);
      this._updateStackGlassGeometry(view);
      return GLib.SOURCE_REMOVE;
    }, {idle: true});
  },

  _updateGlassGeometryForView(view) {
    if (!view.glass || !view.actor) return;

    const [width, height] = view.actor.get_size();
    const [stageX, stageY] = view.actor.get_transformed_position();

    if (width > 0 && height > 0 && Number.isFinite(stageX) && Number.isFinite(stageY)) {
      // Glass and content box both track the wrapper's size exactly, so the
      // shader's squircle matches the widget's own border-radius footprint.
      view.glass.set_size(width, height);
      if (view.box) view.box.set_size(width, height);
      view.glass.setGeometry(stageX, stageY, width, height);
      return true;
    }

    return false;
  },

  /**
   * Keeps calling _updateGlassGeometryForView until the wrapper has a real
   * allocation (finite stage coords), capped at ~3 s. Without this the glass
   * can stay fully transparent right after shell startup, when the first
   * allocation lands before every notify signal has a listener attached.
   */
  _ensureGlassGeometry(view, attempt = 0) {
    if (!this._views.has(view.widget.id) || !view.glass || !view.actor) {
      return;
    };

    if (this._updateGlassGeometryForView(view)) {
      return;
    };

    if (attempt >= 30) {
      return;
    };

    this._later(100, () => {
      this._ensureGlassGeometry(view, attempt + 1);
      return GLib.SOURCE_REMOVE;
    });
  },

  _updateGlassParamsForView(view) {
    if (!view.glass) return;

    view.glass.setParams(this._glassParamsFor(view.widget));
  },

  // One source of truth for glass parameters: the wrapper panes of primary
  // widgets AND the stacked pages' panes through attachWidgetStack's
  // glassParams() callback. Slider changes stay live for both.
  _glassParamsFor(widget = null) {
    const s = this._layoutSettings;
    const gradient = this._gradientFor(widget);
    const systemIsDark = this._interfaceSettings?.get_string('color-scheme') === 'prefer-dark';
    const dark = this._widgetDark();
    const colors = macColors(0, dark ? 0 : 1, systemIsDark);

    // The custom background colour doubles as the glass tint when set
    const background = s.get_string('style-background').trim();
    let tint = colors.glassTint;
    let tintBottom = null;
    let tintAlpha = s.get_int('tint-alpha-pct') / 100;

    if (s.get_boolean('glass-carry-over') && background && /^(#[0-9a-fA-F]{3,8}|rgba?\(.+\))$/.test(background)) {
      tint = parseCssColor(background);
      // Glass in the colour of the Solid background: the 6% default tint
      // would hide it, so lift it to a clearly coloured glass. The slider
      // still wins when set higher.
      if (s.get_int('glass-follow') === 1)
        tintAlpha = Math.max(tintAlpha, 0.35);
      if (typeof tint.a === 'number')
        tintAlpha *= tint.a;
    } else if (this._tint()) {
      // Tinted: the Tahoe tile as smoked glass — the same top-to-bottom
      // grey gradient, mostly opaque so it reads like the dock icons, with
      // the blurred wallpaper faintly through. The slider still adds to it.
      const tile = this._tint().tile ?? TINT_TILE;
      tint = parseCssColor(tile[0]);
      tintBottom = {...parseCssColor(tile[1]), a: 1};
      tintAlpha = s.get_boolean('tint-dark-card') ? 0.7 : 0.25;
    } else if (colors.glassIsLight) {
      // Light glass must stay a light surface over dark wallpapers: the 10%
      // default white tint alone left near-black text unreadable. Adaptive
      // contrast lifts dark backdrops itself, so its floor is lower. The
      // slider still wins when it is set above the floor.
      tintAlpha = Math.max(tintAlpha, s.get_boolean('glass-adaptive') ? 0.25 : 0.45);
    }

    const params = {
      radius: s.get_int('style-border-radius'),
      roundness: 2, // Match CSS border-radius used by the widget frame.
      refractThickness: s.get_int('refract-thickness'),
      refractIOR: s.get_int('refract-ior-x100') / 100,
      refractScale: s.get_int('refract-scale'),
      chromaStrength: s.get_int('chroma-strength-pct') / 100,
      tint,
      tintBottom,
      tintAlpha,
      specStrength: s.get_int('spec-strength-pct') / 100,
      blurRadius: s.get_int('blur-radius-px'),
      // Liquid glass: what is behind comes through a little richer, and
      // the glass adapts to it so the text on top stays readable (dim for
      // light text, lift for dark text).
      vibrancy: 0.25,
      adapt: s.get_boolean('glass-adaptive') ? (colors.glassIsLight ? -1 : 1) : 0,
      solid: false,
      debugBackdrop: s.get_int('glass-debug-backdrop'),
    };

    if (gradient) {
      params.gradient = gradientUniforms(gradient);
      params.tintBottom = null;
      if (s.get_int('style-mode') !== 0) {
        // Solid: an opaque card painted entirely by the gradient.
        params.solid = true;
        params.solidColor = parseCssColor(gradient.colors[0]);
      } else {
        // Glass: the gradient tints the glass; the tint slider adds to a
        // floor that keeps the colours readable.
        params.tintAlpha = 0.45 + 0.55 * (s.get_int('tint-alpha-pct') / 100);
      }
    }

    return params;
  },

  /**
   * Updates glass parameters for all widgets (used when glass settings change)
   */
  _updateAllGlassParams() {
    for (const view of this._views.values()) {
      if (view.glass) {
        this._updateGlassParamsForView(view);
      }

      // Slider drags reach the stacked pages without a rebuild: restyle()
      // re-derives each page card's skin and re-arms its glass pane params.
      view._stackPrism?.restyle();
    }
  },

  /**
   * Legacy method - now glass is managed per-widget, not globally
   */
  _syncGlass() {
    // Glass is now a child actor of each widget, no sync needed
    this._updateAllGlassParams();
  },

  // Wires size/geometry/pointer plumbing between the wrapper and the
  // view-level LiquidGlass pane. Used at creation and whenever a photo
  // widget gains a glass pane dynamically (placeholder <-> photo switch).
  _attachGlassListeners(view) {
    const {widget, actor: wrapper, box: actor, glass} = view;

    if (!view.glass) {
      return;
    };

    // Re-attaching (the photos widget toggles glass off/on) must not
    // accumulate duplicate geometry handlers: drop the previous set first.
    if (view._glassListenerIds) {
      for (const id of view._glassListenerIds) {
        try {
          wrapper.disconnect(id);
        } catch (error) {
          // Handler already gone with the wrapper.
        };
      };
    };
    view._glassListenerIds = [];
    const track = (signal, callback) => {
      view._glassListenerIds.push(wrapper.connect(signal, callback));
    };

    this._updateGlassParamsForView({glass: view.glass, widget, actor});
    this._updateGlassGeometryForView(view);

    // Stacked pages hang inside the wrapper: when the wrapper moves or is
    // re-laid-out, their glass wallpaper panes must re-align with it. The
    // x/y signals fire per pointer event during a drag; each of them used
    // to run a FULL liquid-glass sync (uniforms + wallpaper reposition +
    // repaint) for the wrapper pane and every stacked page pane — on a
    // stacked widget that is 3–4 blur repaints per motion event, which is
    // exactly what made stacked widgets stutter while being dragged. The
    // queue coalesces such bursts into one pass per main-loop iteration.
    track('notify::x', () => this._queueGlassGeometrySync(view));
    track('notify::y', () => this._queueGlassGeometrySync(view));
    track('notify::width', () => this._queueGlassGeometrySync(view));
    track('notify::height', () => this._queueGlassGeometrySync(view));
    track('notify::allocation', () => {
      this._updateGlassGeometryForView(view);
      this._updateStackGlassGeometry(view);
      this._queueGlassGeometrySync(view);
    });

    // Pointer tracking for specular highlights (reads view.glass late, so it
    // is safe while the pane is being added or removed).
    track('motion-event', (_a, event) => {
      const pane = view.glass;
      if (!pane) return Clutter.EVENT_PROPAGATE;
      const [sx, sy] = event.get_coords();
      const [ok, lx, ly] = wrapper.transform_stage_point(sx, sy);
      const [w, h] = wrapper.get_size();
      if (ok && w > 0 && h > 0) {
        pane.setPointer(lx / w, ly / h, wrapper.hover ? 1 : 0);
      }
      return Clutter.EVENT_PROPAGATE;
    });

    track('notify::hover', () => {
      if (view.glass) view.glass.setPointer(-1, -1, wrapper.hover ? 1 : 0);
    });

    // Shell startup may allocate the layer before the signals above settle;
    // keep polling until valid geometry has been applied at least once.
    this._ensureGlassGeometry(view);
  },

  // Follows the stacked pages' glass panes after wrapper-level moves and
  // size changes (the panes' stage rects derive from the wrapper's own).
  _updateStackGlassGeometry(view) {
    view._stackPrism?.updateGlassGeometry();
  },

  // Adds or removes the view-level glass pane for one widget without a full
  // rebuild — currently used by the photos widget (glass only while the
  // "Select photo" placeholder is showing, never behind a photo frame).
  _syncWidgetGlass(widget) {
    const view = this._views.get(widget.id);

    if (!view?.actor) {
      return;
    };

    const wantsGlass = this._widgetUsesBackdrop(widget);
    const [width, height] = this._sizeFor(widget);

    if (wantsGlass && !view.glass) {
      const glass = new LiquidGlass();
      glass.set_size(width, height);
      view.actor.insert_child_at_index(glass, 0);
      view.glass = glass;
      this._attachGlassListeners(view);
      this._updateAllGlassParams();
    } else if (!wantsGlass && view.glass) {
      view.glass.destroy();
      view.glass = null;
    }
  },
};
