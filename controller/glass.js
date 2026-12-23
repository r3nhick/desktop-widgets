import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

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
      if (this._views.get(view.widget.id) !== view || isActorDestroyed(view.actor)) {
        return GLib.SOURCE_REMOVE;
      };
      this._updateGlassGeometryForView(view);
      this._updateStackGlassGeometry(view);
      return GLib.SOURCE_REMOVE;
    }, {idle: true});
  },

  _updateGlassGeometryForView(view) {
    if (!view.glass || !view.actor || this._views.get(view.widget.id) !== view) return;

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
    if (this._views.get(view.widget.id) !== view || !view.glass || !view.actor) {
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

    const params = this._glassParamsFor(view.widget);
    view.glass.setParams(params);
    this._syncGlassShadow(view, params.radius);
    if (!view.glass.modern)
      this._setGlassLift(view, 'idle');
  },

  // The wrapper clips its children to a rectangle for page swipes. Keep
  // the shadow outside that clip and out of the input and layout paths.
  _syncGlassShadow(view, radius) {
    // A smaller stacked page leaves part of the wrapper transparent.
    // A full-size shadow would reveal its empty slot during a swipe.
    const mixedStack = view.widget.stack?.some(page =>
      (page.size && page.size !== view.widget.size) || this._widgetSkipsGlass(page));
    if (!view.glass?.modern || mixedStack || this._layoutSettings.get_string('style-shadow')) {
      view.glassShadow?.destroy();
      return;
    }
    if (view.glassShadow)
      return;
    const actor = view.actor;
    const shadow = new St.Widget({
      reactive: false,
      style: `border-radius: ${radius}px; background-color: rgba(0,0,0,0.01); box-shadow: 0 5px 14px rgba(0,0,0,0.23);`,
    });
    view.glassShadow = shadow;
    shadow.add_constraint(new Clutter.BindConstraint({source: actor, coordinate: Clutter.BindCoordinate.ALL}));
    for (const key of ['visible', 'opacity'])
      actor.bind_property(key, shadow, key, GObject.BindingFlags.SYNC_CREATE);
    shadow.connect('destroy', () => { view.glassShadow = null; });
    this._layer.insert_child_below(shadow, actor);
  },

  _activeGlass(view) {
    return view._stackPrism?.getActivePage() ? view._stackPrism.getActiveGlass() : view.glass;
  },

  _setGlassLift(view, state) {
    if (state !== 'idle' && (!this._activeGlass(view)?.modern || !St.Settings.get().enable_animations))
      state = 'idle';
    if ((view.glassLift ?? 'idle') === state)
      return;
    const wasPressed = view.glassLift === 'pressed';
    view.glassLift = state;
    const pressed = state === 'pressed';
    const raised = state === 'raised';
    const duration = pressed ? 85 : 170;
    const mode = Clutter.AnimationMode.EASE_OUT_CUBIC;
    // Hover changes the apparent elevation without resampling the text.
    if (view.glassShadow) {
      const shadow = view.glassShadow;
      shadow.set_pivot_point(0.5, 0.5);
      const scale = raised ? 1.022 : (pressed ? 0.98 : 1);
      shadow.ease({scale_x: scale, scale_y: scale, translation_y: raised ? 3 : 0, duration, mode});
    }
    if (!pressed && !wasPressed)
      return;
    const actor = view.actor;
    const scale = pressed ? 0.985 : 1;
    actor.set_pivot_point(0.5, 0.5);
    actor.ease({scale_x: scale, scale_y: scale, duration, mode});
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
      lens: s.get_int('glass-lens-pct') / 100,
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
    const {actor: wrapper} = view;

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

    this._updateGlassParamsForView(view);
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
    // Resizing the wallpaper inside an allocation signal invalidates the
    // just-allocated subtree in Mutter. Apply geometry after layout instead.
    track('notify::allocation', () => this._queueGlassGeometrySync(view));

    // Observe events before child controls consume them, without grabbing
    // the pointer or changing the click/scroll behaviour of those controls.
    track('captured-event', (_a, event) => {
      const pane = this._activeGlass(view);
      if (!pane) return Clutter.EVENT_PROPAGATE;
      const type = event.type();
      const press = type === Clutter.EventType.BUTTON_PRESS;
      const release = type === Clutter.EventType.BUTTON_RELEASE;
      if (type !== Clutter.EventType.MOTION && !press && !release)
        return Clutter.EVENT_PROPAGATE;
      // A child (for example a seek bar) may grab the pointer on press.
      // Recover on the next unpressed motion if it consumed the release.
      const missedRelease = type === Clutter.EventType.MOTION && view.glassLift === 'pressed'
        && !(event.get_state() & Clutter.ModifierType.BUTTON1_MASK);
      if (missedRelease || ((press || release) && event.get_button() === Clutter.BUTTON_PRIMARY))
        this._setGlassLift(view, press ? 'pressed' : (wrapper.hover ? 'raised' : 'idle'));
      const [sx, sy] = event.get_coords();
      const [ok, lx, ly] = pane.transform_stage_point(sx, sy);
      const [w, h] = pane.get_size();
      if (ok && w > 0 && h > 0)
        pane.setPointer(lx / w, ly / h, wrapper.hover ? 1 : 0);
      return Clutter.EVENT_PROPAGATE;
    });

    track('notify::hover', () => {
      this._setGlassLift(view, wrapper.hover ? 'raised' : 'idle');
      if (!wrapper.hover)
        this._activeGlass(view)?.setPointer(-1, -1, 0);
    });
    track('notify::mapped', () => {
      if (!wrapper.mapped)
        this._setGlassLift(view, 'idle');
    });
    track('destroy', () => view.glassShadow?.destroy());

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
      view.glassShadow?.destroy();
      this._setGlassLift(view, 'idle');
    }
  },
};
