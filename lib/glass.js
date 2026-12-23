// Liquid-glass backdrop for GNOME Shell. Port of the liquidglass-widgets
// lib/glass.js + shaders/liquidglass.frag.
//
// Actor tree:
//   LiquidGlass            clip_to_allocation, LiquidGlassEffect (refraction,
//   │                      chroma, tint, specular, squircle mask)
//   └─ _blurBox            widget size + BLUR_PAD on each side, Shell.BlurEffect
//      └─ _wallpaper       offset so the monitor's wallpaper lines up with
//         └─ Meta.BackgroundActor   the screen (own BackgroundManager, so it
//                                   follows wallpaper changes by itself)
//
// _blurBox is larger than the widget so the blur has real pixels to pull in
// at the edges instead of fading to transparent; LiquidGlass clips it back
// to the widget, so the effect samples a texture that maps 1:1 to the widget.
//
// Unlike the KDE version, nothing here is polled: the widget calls
// setGeometry() whenever it moves or resizes, and Clutter's offscreen
// effects cache their result until a child actually changes.

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {warn} from '../logger.js';

// Shader problems are reported once per message (logger.js throttles repeats).
function glassWarn(message, error = null) {
    warn(`glass:${message}`, `[desktop-widgets glass] ${message}${error ? ` ${error}` : ''}`);
}

export const BLUR_PAD = 48;
// The KDE blur is a Dual Kawase pyramid whose reach roughly doubles per
// level; Shell.BlurEffect takes a Gaussian radius. This keeps the default
// (6) close to the KDE look.
export const BLUR_RADIUS_SCALE = 3;
export const MAX_BLUR_RADIUS = 200;

const UNIFORMS = [
    'size', 'radius', 'roundness', 'refractThickness', 'refractIOR',
    'refractScale', 'lens', 'chromaStrength', 'tint', 'tintBottom', 'mousePos',
    'mouseFade', 'specStrength', 'frame', 'vibrancy', 'adapt',
    'grad', 'stop0', 'stop1', 'stop2', 'stop3', 'stop4', 'stop5',
];

// Where an actor sits inside its offscreen effect's texture, as normalized
// [x, y, width, height]. Mutter pads effect framebuffers (see
// clutter_actor_box_enlarge_for_effects): the size is rounded and grows by
// 3 px, with the far edge pushed out by 0.75 px and rounded up, so an
// integer-placed actor gets 2 px of padding before it and 1 px after.
// Sampling the texture as if it were exactly the actor reads that empty
// padding at the edges.
export function effectFrame(x, y, width, height) {
    const axis = (start, size) => {
        const padded = Math.round(size) + 3;
        const paddedStart = Math.ceil(start + size + 0.75) - padded;
        return [(start - paddedStart) / padded, size / padded];
    };
    const [fx, fw] = axis(x, width);
    const [fy, fh] = axis(y, height);
    return [fx, fy, fw, fh];
}

// Same math as liquidglass.frag, rewritten for a Cogl snippet: uniforms are
// prefixed lg_ to stay clear of Cogl's names, and the texture is passed in
// as a parameter because only the snippet body can name cogl_sampler0.
const DECLARATIONS = `
uniform vec2  lg_size;
uniform float lg_radius;
uniform float lg_roundness;
uniform float lg_refractThickness;
uniform float lg_refractIOR;
uniform float lg_refractScale;
uniform float lg_lens;  // negative: classic, otherwise fractional centre magnification
uniform float lg_chromaStrength;
uniform vec4  lg_tint;
uniform vec4  lg_tintBottom;  // a > 0: vertical gradient from lg_tint to this
uniform vec2  lg_mousePos;
uniform float lg_mouseFade;
uniform float lg_specStrength;
uniform vec4  lg_frame;  // the actor's rect in the effect texture (effectFrame)
uniform float lg_vibrancy;  // saturation boost of what is behind (0 = none)
uniform float lg_adapt;     // +1 light content, -1 dark content, 0 = off
// Background gradient (lib/gradient.js): grad = (dx, dy, radial, count);
// count >= 2 replaces the tint colour. Stops are separate uniforms, not an
// array: setUniform passes the value count as n_components (max 4).
uniform vec4  lg_grad;
uniform vec4  lg_stop0;
uniform vec4  lg_stop1;
uniform vec4  lg_stop2;
uniform vec4  lg_stop3;
uniform vec4  lg_stop4;
uniform vec4  lg_stop5;

// Even stops: each segment mixes toward the next stop over its own range.
vec3 lg_gradientColor(vec2 q) {
    float t;
    if (lg_grad.z > 0.5) {
        t = clamp(length(q) / 1.41421356, 0.0, 1.0);
    } else {
        vec2 d = lg_grad.xy;
        t = clamp((dot(q, d) / max(abs(d.x) + abs(d.y), 1e-3) + 1.0) * 0.5, 0.0, 1.0);
    }
    float seg = t * (lg_grad.w - 1.0);
    vec3 c = lg_stop0.rgb;
    c = mix(c, lg_stop1.rgb, clamp(seg, 0.0, 1.0));
    c = mix(c, lg_stop2.rgb, lg_grad.w > 2.5 ? clamp(seg - 1.0, 0.0, 1.0) : 0.0);
    c = mix(c, lg_stop3.rgb, lg_grad.w > 3.5 ? clamp(seg - 2.0, 0.0, 1.0) : 0.0);
    c = mix(c, lg_stop4.rgb, lg_grad.w > 4.5 ? clamp(seg - 3.0, 0.0, 1.0) : 0.0);
    c = mix(c, lg_stop5.rgb, lg_grad.w > 5.5 ? clamp(seg - 4.0, 0.0, 1.0) : 0.0);
    return c;
}

const vec3 LG_LUMA = vec3(0.2126, 0.7152, 0.0722);

// Squircle SDF with analytic outward normal: vec3(d, nx, ny).
vec3 lg_sdfAndNormal(vec2 p) {
    vec2 b = lg_size * 0.5;
    float n = max(lg_roundness, 2.0);
    float r = clamp(lg_radius, 0.0, min(b.x, b.y));

    vec2 q = abs(p) - b + vec2(r);
    float qx = max(q.x, 0.0);
    float qy = max(q.y, 0.0);

    float d;
    vec2 nrm;

    if (qx <= 0.0 && qy <= 0.0) {
        d = max(q.x, q.y) - r;
        nrm = q.x >= q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    } else if (qx == 0.0) {
        d = qy - r;
        nrm = vec2(0.0, 1.0);
    } else if (qy == 0.0) {
        d = qx - r;
        nrm = vec2(1.0, 0.0);
    } else {
        float arc = pow(pow(qx, n) + pow(qy, n), 1.0 / n);
        float gx = pow(qx / arc, n - 1.0);
        float gy = pow(qy / arc, n - 1.0);
        float gradLen = sqrt(gx * gx + gy * gy);
        d = (arc - r) / max(gradLen, 1e-3);
        nrm = vec2(gx, gy) / max(gradLen, 1e-3);
    }

    nrm *= sign(p + vec2(1e-20));
    return vec3(d, nrm);
}

// uv is actor-relative; stay half a texel inside the actor's own pixels.
vec3 lg_sample(sampler2D tex, vec2 uv) {
    vec2 inset = 0.5 / lg_size;
    return texture2D(tex, lg_frame.xy + clamp(uv, inset, vec2(1.0) - inset) * lg_frame.zw).rgb;
}

// Average brightness behind the widget: 9 taps of the blurred backdrop.
float lg_meanLuma(sampler2D tex) {
    float s = 0.0;
    for (int i = 0; i < 3; i++) {
        for (int j = 0; j < 3; j++)
            s += dot(lg_sample(tex, vec2(0.2 + 0.3 * float(i), 0.2 + 0.3 * float(j))), LG_LUMA);
    }
    return s / 9.0;
}

// Adaptive glass (like Apple's): the AVERAGE brightness behind the widget
// sets one uniform dim (light text) or lift (dark text), so the backdrop
// keeps its detail; a soft knee then tames what still sticks out.
vec3 lg_adaptive(float m, vec3 col) {
    if (lg_adapt > 0.0) {
        float target = 0.40;
        float k = clamp((m - target) / 0.08, 0.0, 1.0) * lg_adapt;
        col *= 1.0 + (target / max(m, 1e-3) - 1.0) * k;
        float l = dot(col, LG_LUMA);
        float knee = 0.52;
        if (l > knee)
            col *= 1.0 + ((knee + (l - knee) * 0.45) / l - 1.0) * lg_adapt;
    } else if (lg_adapt < 0.0) {
        float a = -lg_adapt;
        float target = 0.66;
        float k = clamp((target - m) / 0.08, 0.0, 1.0);
        float lift = (target - m) * k * a;
        col += (vec3(1.0) - col) * (lift / max(1.0 - m, 0.05));
        float l = dot(col, LG_LUMA);
        float knee = 0.5;
        if (l < knee)
            col += vec3((knee - l) * 0.55 * a);
    }
    return col;
}

// Soften distracting details where the backdrop competes with text.
// Keep the curved perimeter clear. Sample around the refracted position
// so contrast follows the wallpaper through the lens.
vec3 lg_localContrast(sampler2D tex, vec2 uv, vec3 col, float depth) {
    float inside = smoothstep(1.0, 19.0, depth);
    if (lg_adapt == 0.0 || inside <= 0.0)
        return col;
    vec2 r = vec2(2.5, 1.5) / lg_size;
    vec2 q = vec2(1.5, -2.5) / lg_size;
    vec3 soft = (lg_sample(tex, uv + r) + lg_sample(tex, uv - r)
               + lg_sample(tex, uv + q)
               + lg_sample(tex, uv - q)) * 0.25;
    bool dark = lg_adapt > 0.0;
    float luma = dot(soft, LG_LUMA);
    float risk = smoothstep(0.22, 0.73, dark ? luma : 1.0 - luma);
    col = mix(col, soft, 0.45 * risk * inside);
    vec3 c = dark ? col : vec3(1.0) - col;
    float l = dot(c, LG_LUMA);
    // Soft shoulder compresses highlights without flattening dark detail.
    float excess = max(0.0, l - 0.26);
    float compression = excess * excess / (excess + 0.30);
    c *= 1.0 - inside * compression / max(l, 0.001);
    return dark ? c : vec3(1.0) - c;
}

// A narrow directional rim, internal reflections and a broader highlight
// from the opposite side. The pointer adds light without replacing ambient.
vec3 lg_reflections(vec3 col, vec2 p, vec2 n, float depth, float t) {
    vec2 b = lg_size * 0.5;
    vec2 light = vec2(-0.58, -0.815);
    float a = dot(n, light);
    float edge = 1.0 - smoothstep(0.0, 2.1, depth);
    float inner = 1.0 - smoothstep(0.0, 12.0, depth);
    float fresnel = (1.0 - t) * (1.0 - t);
    float side = dot(p / b, light);
    float rim = 0.26 + 0.56 * a * a + 0.26 * max(side, 0.0);
    vec2 corner = b - min(vec2(lg_radius * 0.46), b);
    float reach = min(b.x, b.y) * 0.56;
    float glint = exp(-length(p + corner) / reach)
                + 0.68 * exp(-length(p - corner) / reach);
    float reflection = edge * rim + inner * (0.05 + 0.26 * glint)
                     + fresnel * (0.04 + 0.06 * max(a, 0.0));
    if (lg_mouseFade > 0.0) {
        vec2 cursor = (lg_mousePos - vec2(0.5)) * lg_size;
        float spot = exp(-length(p - cursor) / reach);
        float echo = exp(-length(p + cursor) / reach);
        reflection += lg_mouseFade * (spot + 0.36 * echo)
                    * (0.13 + 0.48 * inner + 0.85 * edge);
    }
    float shade = (inner - edge) * (0.12 - 0.07 * a);
    col *= 1.0 - shade * lg_specStrength;
    return mix(col, vec3(1.0), clamp(reflection * lg_specStrength, 0.0, 1.0));
}

// Light on the glass. A far light at the top-left — the cursor takes its
// place while hovering — makes: a crisp rim along the edge (bright where
// it faces the light and again on the far side, where light leaves the
// glass), a glow just inside it (thick glass), a soft glint on the curved
// corners, and a touch of Fresnel reflection across the bezel.
vec3 lg_light(vec3 col, vec2 p, vec2 ndir, float depthPx, float t) {
    if (lg_specStrength <= 0.0)
        return col;

    vec2 b = lg_size * 0.5;
    bool hovering = lg_mouseFade > 0.0 && lg_mousePos.x >= 0.0 && lg_mousePos.y >= 0.0;
    float fade = hovering ? lg_mouseFade : 0.0;
    vec2 cursorPx = (lg_mousePos - vec2(0.5)) * lg_size;
    vec2 lightPx = mix(-b * 3.0, cursorPx, fade);
    vec2 toLight = lightPx - p;
    float a = dot(ndir, toLight / max(length(toLight), 1e-3));

    float rimLine = 1.0 - smoothstep(0.0, 1.6, depthPx);
    float rimI = 0.28 + 0.72 * pow(max(a, 0.0), 1.5) + 0.42 * pow(max(-a, 0.0), 1.5);

    float gw = max(6.0, min(16.0, lg_refractThickness * 0.45));
    float inner = 1.0 - smoothstep(0.0, gw, depthPx);
    float glow = inner * inner * (0.30 + 0.70 * max(a, 0.0));

    float reach = 0.22 * min(lg_size.x, lg_size.y);
    vec2 corner = -b + vec2(lg_radius * 0.6);
    float glint = (exp(-distance(p, corner) / reach)
        + 0.45 * exp(-distance(p, -corner) / reach)) * inner * (1.0 - fade);

    float fres = pow(1.0 - t, 3.0);
    vec3 white = vec3(1.0, 0.99, 0.97);
    col += white * (lg_specStrength * (0.80 * rimLine * rimI + 0.14 * glow + 0.30 * glint));
    col += (white - col) * (fres * lg_specStrength * 0.10);
    return col;
}

vec4 lg_glass(sampler2D tex, vec2 uv) {
    vec2 p = (uv - vec2(0.5)) * lg_size;
    vec3 dn = lg_sdfAndNormal(p);
    float d = dn.x;
    vec2 ndir = dn.yz;

    if (d > 1.5)
        return vec4(0.0);

    float depthPx = -d;
    bool modern = lg_lens >= 0.0;
    float th = modern ? min(lg_refractThickness, 0.42 * min(lg_size.x, lg_size.y))
                      : lg_refractThickness;
    float t = th > 0.0 ? clamp(depthPx / th, 0.0, 1.0) : 1.0;
    vec3 col;

    // A shallow convex lens extends across the whole pane. Work in
    // normalized coordinates so wide and tall widgets magnify equally.
    // The radial falloff eases the bend towards the rounded bezel.
    vec2 offset = uv - vec2(0.5);
    float bend = 1.0 - 1.0 / max(lg_refractIOR, 1.0);
    float lens = clamp(bend * lg_refractScale * 0.01, 0.0, 0.45)
        * smoothstep(0.0, 30.0, th);
    // A magnification of M samples at 1/M. The legacy profiles retain
    // their scale-dependent zoom and original edge displacement.
    if (modern)
        lens = th > 0.0 && bend > 0.0 ? lg_lens / (1.0 + lg_lens) : 0.0;
    vec2 lensUV = uv - offset * lens * (1.0 - 1.1 * dot(offset, offset));

    vec2 sampleUV = lensUV;
    if (th <= 0.0 || depthPx >= th || bend <= 0.0 || lg_refractScale <= 0.0) {
        col = lg_sample(tex, lensUV);
    } else {
        // Add the sharper Snell bend at the rim. Its displacement and
        // slope go to zero where it meets the continuous lens.
        float s = 1.0 - t;
        float sinThetaI = clamp(s * s * (3.0 - 2.0 * s), 0.0, 1.0);
        float thetaI = asin(sinThetaI);
        float thetaT = asin(clamp(sinThetaI / lg_refractIOR, 0.0, 1.0));
        float edgeMag = tan(thetaI - thetaT);

        float displacement = edgeMag * lg_refractScale;
        if (modern) {
            // Limit the grazing-angle spike that folds a large strip of
            // wallpaper back over small widgets. Keep the join at t=1 flat.
            float limit = 1.18 * th;
            displacement *= limit / (limit + displacement);
        }
        sampleUV = lensUV - ndir * displacement / lg_size;
        float chromaPx = lg_chromaStrength * th * 0.35 * s * s;
        vec2 chromaUV = -ndir * chromaPx / lg_size;

        col.r = lg_sample(tex, sampleUV + chromaUV).r;
        col.g = lg_sample(tex, sampleUV).g;
        col.b = lg_sample(tex, sampleUV - chromaUV).b;
    }

    // Vibrancy: what is behind the glass comes through a little richer.
    float l = dot(col, LG_LUMA);
    col = clamp(vec3(l) + (col - vec3(l)) * (1.0 + lg_vibrancy), 0.0, 1.0);

    float mean = lg_meanLuma(tex);
    col = modern ? lg_localContrast(tex, sampleUV, col, depthPx) : lg_adaptive(mean, col);

    vec3 tintColor = mix(lg_tint.rgb, lg_tintBottom.rgb, lg_tintBottom.a > 0.0 ? uv.y : 0.0);
    if (lg_grad.w > 1.5)
        tintColor = lg_gradientColor(p / max(lg_size * 0.5, vec2(1.0)));
    vec3 base = mix(col, tintColor, lg_tint.a);

    vec3 lit = modern ? lg_reflections(base, p, ndir, depthPx, t)
                      : clamp(lg_light(base, p, ndir, depthPx, t), 0.0, 1.0);

    // Empty backdrop (pure black behind the glass): the shell's own wallpaper
    // is not what is on screen, e.g. a live-wallpaper window or an app paints
    // the desktop. Opaque glass would then be a black slab, so it turns into
    // a see-through tint (plus the light rim) instead.
    float missing = 1.0 - smoothstep(0.002, 0.012, mean);
    float baseA = clamp(lg_tint.a + 0.10, 0.0, 1.0);
    vec3 delta = max(lit - base, vec3(0.0));
    float rim = clamp(max(max(delta.r, delta.g), delta.b), 0.0, 1.0);
    vec4 see = vec4(tintColor * baseA + delta, clamp(baseA + rim, 0.0, 1.0));
    vec4 res = mix(vec4(lit, 1.0), see, missing);

    // ~1px AA feather on the silhouette; output is premultiplied.
    float mask = 1.0 - smoothstep(-0.5, 0.5, d);
    return res * mask;
}
`;

// Full shader source, split into declarations and a fragment snippet below.
const SHADER_SOURCE = DECLARATIONS + `
void main() {
    cogl_color_out = lg_glass(cogl_sampler0, (cogl_tex_coord_in[0].xy - lg_frame.xy) / lg_frame.zw) *
        cogl_color_in.a;
}
`;

function splitFragmentShader(source) {
    const mainMatch = source.match(/void\s+main\s*\(\s*\)\s*\{/);
    if (!mainMatch)
        return null;

    const mainIndex = source.indexOf(mainMatch[0]);
    const declarations = source.slice(0, mainIndex).trim();
    const braceIndex = source.indexOf('{', mainIndex);
    
    let depth = 0;
    for (let i = braceIndex; i < source.length; i++) {
        if (source[i] === '{')
            depth++;
        else if (source[i] === '}') {
            depth--;
            if (depth === 0) {
                return {
                    declarations,
                    body: source.slice(braceIndex + 1, i).trim(),
                };
            }
        }
    }
    return null;
}

function createFragmentShaderSnippet(source) {
    if (!Cogl || !source)
        return null;

    const parts = splitFragmentShader(source);
    if (!parts) {
        glassWarn('could not split shader source');
        return null;
    }

    try {
        const snippet = Cogl.Snippet.new(
            Cogl.SnippetHook.FRAGMENT,
            parts.declarations,
            null
        );
        snippet.set_replace(parts.body);
        return snippet;
    } catch (e) {
        glassWarn(`could not create shader snippet: ${e}`);
        return null;
    }
}

const USES_SHADER_SNIPPET_API =
    typeof Clutter?.ShaderEffect?.new_with_snippet === 'function';

// Primary path: EXACTLY the original registration (vfunc declared in the
// class body). It is what renders the rounded glass on GNOME builds that
// have ClutterShaderEffect::get_static_snippet.
function defineLiquidGlassEffect() {
    return GObject.registerClass(
        // Explicit GTypeName: the automatic one is derived from the module
        // path and would collide with other extensions that also ship a
        // lib/glass.js (e.g. liquidglass-widgets).
        {GTypeName: 'DesktopWidgets_LiquidGlassEffectV4'},
        class LiquidGlassEffect extends Clutter.ShaderEffect {
            constructor() {
                super();
                if (!USES_SHADER_SNIPPET_API) {
                    try {
                        this.set_shader_source(SHADER_SOURCE);
                    } catch (e) {
                        glassWarn(`set_shader_source failed: ${e}`);
                    }
                }
            }

            vfunc_get_static_snippet() {
                if (!USES_SHADER_SNIPPET_API)
                    return null;
                return createFragmentShaderSnippet(SHADER_SOURCE);
            }

            setUniform(name, values) {
                const count = Array.isArray(values) ? values.length : 1;
                const arr = Array.isArray(values) ? values : [values];
                try {
                    this.set_uniform_float(`lg_${name}`, count, arr);
                } catch (e) {
                    glassWarn(`set_uniform_float failed for lg_${name}:`, e);
                }
            }
        }
    );
}

// Fallback ONLY for Clutter builds without the get_static_snippet vfunc
// (e.g. GNOME 50 on Ubuntu 26.04): there the primary registration throws
// "Could not find definition of virtual function get_static_snippet" and
// the whole extension failed to load. Same shader, attached without the
// vfunc; a separate GType name because the failed attempt may have
// claimed the first one.
function defineLiquidGlassEffectCompat() {
    return GObject.registerClass(
        {GTypeName: 'DesktopWidgets_LiquidGlassEffectV4Compat'},
        class LiquidGlassEffectCompat extends Clutter.ShaderEffect {
            constructor() {
                super();
                try {
                    if (typeof this.set_shader_source === 'function') {
                        this.set_shader_source(SHADER_SOURCE);
                        return;
                    }
                    const snippet = createFragmentShaderSnippet(SHADER_SOURCE);
                    const pipeline = snippet ? this.get_pipeline?.() : null;
                    pipeline?.add_snippet(snippet);
                } catch (e) {
                    glassWarn(`could not attach the glass shader: ${e}`);
                }
            }

            setUniform(name, values) {
                const count = Array.isArray(values) ? values.length : 1;
                const arr = Array.isArray(values) ? values : [values];
                try {
                    this.set_uniform_float(`lg_${name}`, count, arr);
                } catch (e) {
                    glassWarn(`set_uniform_float failed for lg_${name}:`, e);
                }
            }
        }
    );
}

// Register the effect class only once, store in globalThis to survive reloads
// V4: a fresh key, so an enable/disable cycle cannot reuse a class cached by
// an earlier build in this shell session.
const EFFECT_CLASS_KEY = 'DesktopWidgets_LiquidGlassEffectV4';
if (!globalThis[EFFECT_CLASS_KEY]) {
    try {
        globalThis[EFFECT_CLASS_KEY] = defineLiquidGlassEffect();
    } catch (e) {
        glassWarn(`get_static_snippet vfunc unavailable, using fallback: ${e}`);
        globalThis[EFFECT_CLASS_KEY] = defineLiquidGlassEffectCompat();
    }
}
const LiquidGlassEffect = globalThis[EFFECT_CLASS_KEY];

// ── Rounded clip ─────────────────────────────────────────────────────────
// clip_to_allocation clips to a RECTANGLE, so anything sliding inside a
// widget (widget-in-widget page flights) showed square corners at the
// widget's edge. This effect masks the actor it is attached to with a
// rounded rect of the widget's own border-radius (1 px AA feather).
// Used only while a page flight runs, so idle rendering is untouched.
const CLIP_SHADER_SOURCE = `
uniform vec2  rc_size;
uniform float rc_radius;
uniform vec4  rc_frame;

void main() {
    vec2 uv = (cogl_tex_coord_in[0].xy - rc_frame.xy) / rc_frame.zw;
    vec2 b = rc_size * 0.5;
    vec2 p = uv * rc_size - b;
    float r = clamp(rc_radius, 0.0, min(b.x, b.y));
    vec2 q = abs(p) - b + vec2(r);
    float d = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - r;
    float m = 1.0 - smoothstep(-0.5, 0.5, d);
    cogl_color_out = texture2D(cogl_sampler0, cogl_tex_coord_in[0].xy) * (m * cogl_color_in.a);
}
`;

function clipSetUniform(effect, name, values) {
    try {
        effect.set_uniform_float(`rc_${name}`, values.length, values);
    } catch (e) {
        glassWarn(`rounded clip uniform rc_${name} failed: ${e}`);
    }
}

function clipSetRect(effect, x, y, width, height, radius) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    clipSetUniform(effect, 'size', [w, h]);
    clipSetUniform(effect, 'radius', [Math.max(0, radius)]);
    clipSetUniform(effect, 'frame', effectFrame(x, y, w, h));
    effect.queue_repaint();
}

function defineRoundedClipEffect() {
    return GObject.registerClass(
        {GTypeName: 'DesktopWidgets_RoundedClipEffectV1'},
        class RoundedClipEffect extends Clutter.ShaderEffect {
            constructor() {
                super();
                if (!USES_SHADER_SNIPPET_API) {
                    try {
                        this.set_shader_source(CLIP_SHADER_SOURCE);
                    } catch (e) {
                        glassWarn(`rounded clip shader failed: ${e}`);
                    }
                }
            }

            vfunc_get_static_snippet() {
                if (!USES_SHADER_SNIPPET_API)
                    return null;
                return createFragmentShaderSnippet(CLIP_SHADER_SOURCE);
            }

            // x, y: the actor's stage position; width/height: its size.
            setRect(x, y, width, height, radius) {
                clipSetRect(this, x, y, width, height, radius);
            }
        }
    );
}

function defineRoundedClipEffectCompat() {
    return GObject.registerClass(
        {GTypeName: 'DesktopWidgets_RoundedClipEffectV1Compat'},
        class RoundedClipEffectCompat extends Clutter.ShaderEffect {
            constructor() {
                super();
                try {
                    if (typeof this.set_shader_source === 'function') {
                        this.set_shader_source(CLIP_SHADER_SOURCE);
                        return;
                    }
                    const snippet = createFragmentShaderSnippet(CLIP_SHADER_SOURCE);
                    const pipeline = snippet ? this.get_pipeline?.() : null;
                    pipeline?.add_snippet(snippet);
                } catch (e) {
                    glassWarn(`could not attach the rounded clip shader: ${e}`);
                }
            }

            setRect(x, y, width, height, radius) {
                clipSetRect(this, x, y, width, height, radius);
            }
        }
    );
}

const CLIP_CLASS_KEY = 'DesktopWidgets_RoundedClipEffectV1';
if (!globalThis[CLIP_CLASS_KEY]) {
    try {
        globalThis[CLIP_CLASS_KEY] = defineRoundedClipEffect();
    } catch (_e) {
        try {
            globalThis[CLIP_CLASS_KEY] = defineRoundedClipEffectCompat();
        } catch (e) {
            glassWarn(`rounded clip unavailable: ${e}`);
            globalThis[CLIP_CLASS_KEY] = null;
        }
    }
}
export const RoundedClipEffect = globalThis[CLIP_CLASS_KEY];

// ── Tint ─────────────────────────────────────────────────────────────────
// macOS-style tinted widgets, the way the Tahoe icons are made: content is
// redrawn in ONE colour whose OPACITY is the content's brightness. White
// text becomes the full tint; grey text a fainter tint; dark fills fade out
// so the tile shows through them (instead of turning into black holes).
// Brightness leans on the strongest channel so a saturated orange ring
// stays as bright as white text. Attached to a widget's content (its body)
// only — the card, its border and the glass backdrop stay untouched.
const TINT_SHADER_SOURCE = `
uniform vec3 tn_color;

void main() {
    vec4 c = texture2D(cogl_sampler0, cogl_tex_coord_in[0].xy);
    float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
    float v = max(c.r, max(c.g, c.b));
    float k = clamp(mix(l, v, 0.5), 0.0, c.a);
    cogl_color_out = vec4(tn_color * k, k) * cogl_color_in.a;
}
`;

// '#rgb', '#rrggbb', 'rgb(r, g, b)' or 'rgba(r, g, b, a)' -> [r, g, b] 0..1
// (the custom accent arrives as Gdk.RGBA.to_string()).
function tintRgb(color) {
    const text = String(color ?? '').trim();
    const m = text.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/);
    if (m)
        return [m[1], m[2], m[3]].map(v => Math.min(1, Math.max(0, Number(v) / 255)));
    let h = text.replace('#', '');
    if (h.length === 3)
        h = h.split('').map(c => c + c).join('');
    if (!/^[0-9a-fA-F]{6}/.test(h))
        return [1, 1, 1];
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
}

function tintSetColor(effect, color) {
    const rgb = tintRgb(color);
    try {
        effect.set_uniform_float('tn_color', 3, rgb);
    } catch (e) {
        glassWarn(`tint uniform failed: ${e}`);
    }
    effect.queue_repaint();
}

function defineTintEffect() {
    return GObject.registerClass(
        {GTypeName: 'DesktopWidgets_TintEffectV1'},
        class TintEffect extends Clutter.ShaderEffect {
            constructor() {
                super();
                if (!USES_SHADER_SNIPPET_API) {
                    try {
                        this.set_shader_source(TINT_SHADER_SOURCE);
                    } catch (e) {
                        glassWarn(`tint shader failed: ${e}`);
                    }
                }
            }

            vfunc_get_static_snippet() {
                if (!USES_SHADER_SNIPPET_API)
                    return null;
                return createFragmentShaderSnippet(TINT_SHADER_SOURCE);
            }

            setColor(hex) {
                tintSetColor(this, hex);
            }
        }
    );
}

function defineTintEffectCompat() {
    return GObject.registerClass(
        {GTypeName: 'DesktopWidgets_TintEffectV1Compat'},
        class TintEffectCompat extends Clutter.ShaderEffect {
            constructor() {
                super();
                try {
                    if (typeof this.set_shader_source === 'function') {
                        this.set_shader_source(TINT_SHADER_SOURCE);
                        return;
                    }
                    const snippet = createFragmentShaderSnippet(TINT_SHADER_SOURCE);
                    const pipeline = snippet ? this.get_pipeline?.() : null;
                    pipeline?.add_snippet(snippet);
                } catch (e) {
                    glassWarn(`could not attach the tint shader: ${e}`);
                }
            }

            setColor(hex) {
                tintSetColor(this, hex);
            }
        }
    );
}

const TINT_CLASS_KEY = 'DesktopWidgets_TintEffectV1';
if (!globalThis[TINT_CLASS_KEY]) {
    try {
        globalThis[TINT_CLASS_KEY] = defineTintEffect();
    } catch (_e) {
        try {
            globalThis[TINT_CLASS_KEY] = defineTintEffectCompat();
        } catch (e) {
            glassWarn(`tint unavailable: ${e}`);
            globalThis[TINT_CLASS_KEY] = null;
        }
    }
}
export const TintEffect = globalThis[TINT_CLASS_KEY];

export function monitorIndexAt(x, y) {
    const {monitors, primaryIndex} = Main.layoutManager;
    const index = monitors.findIndex(m =>
        x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
    return index >= 0 ? index : primaryIndex;
}

// Register the LiquidGlass class only once, store in globalThis to survive reloads
const GLASS_CLASS_KEY = 'DesktopWidgets_LiquidGlassV4';
if (!globalThis[GLASS_CLASS_KEY]) {
    globalThis[GLASS_CLASS_KEY] = GObject.registerClass(
        // Same as the effect class: collision-proof GType name.
        {GTypeName: 'DesktopWidgets_LiquidGlassV4'},
        class LiquidGlass extends St.Widget {
            constructor() {
                super({clip_to_allocation: true, style: 'background-color: transparent;'});

                this._effect = new LiquidGlassEffect();
                this.add_effect(this._effect);

                this._blurEffect = new Shell.BlurEffect({
                    mode: Shell.BlurMode.ACTOR,
                    brightness: 1.0,
                    radius: 6 * BLUR_RADIUS_SCALE,
                });
                this._blurBox = new St.Widget({clip_to_allocation: true, style: 'background-color: transparent;'});
                // During startup and Overview the box may still be 0×0.
                // Shell.BlurEffect needs a nonempty texture for its first paint.
                this._blurAllocated = false;
                this._blurEffect.enabled = false;
                this._blurBox.add_effect(this._blurEffect);
                this._blurBox.connect('notify::allocation', box => {
                    const [width, height] = box.get_size();
                    this._blurAllocated = width > 0 && height > 0;
                    this._blurEffect.enabled = this._blurAllocated && this._blurEffect.radius > 0;
                });
                this.add_child(this._blurBox);

                this._wallpaper = new St.Widget({style: 'background-color: transparent;'});
                this._blurBox.add_child(this._wallpaper);

        this._bgManager = null;
        this._monitorIndex = -1;
        this._screenX = 0;
        this._screenY = 0;
        this._width = 1;
        this._height = 1;

        this._pointer = [0.5, 0.5, 0];
        this._resetPointer();
        this.connect('notify::mapped', () => {
            if (!this.mapped)
                this._resetPointer();
        });

        Main.layoutManager.connectObject('monitors-changed', () => {
            // Monitor indices may now point elsewhere; rebuild the wallpaper.
            this._monitorIndex = -1;
            this._syncWallpaper();
        }, this);

        this.connect('destroy', () => {
            this._stopReflection();
            this._bgManager?.destroy();
            this._bgManager = null;
        });
    }

    // Screen position and size of the widget, in stage (logical) pixels.
    setGeometry(x, y, width, height) {
        this._screenX = x;
        this._screenY = y;
        this._width = Math.max(1, width);
        this._height = Math.max(1, height);

        this.set_size(this._width, this._height);
        this._blurBox.set_position(-BLUR_PAD, -BLUR_PAD);
        this._blurBox.set_size(this._width + 2 * BLUR_PAD, this._height + 2 * BLUR_PAD);
        this._syncWallpaper();

        this._effect.setUniform('size', [this._width, this._height]);
        this._effect.setUniform('frame', effectFrame(x, y, this._width, this._height));
        this._effect.queue_repaint();
    }

    // p: {radius, roundness, refractThickness, refractIOR, refractScale,
    //     chromaStrength, tint, tintAlpha, tintBottom, specStrength,
    //     blurRadius, vibrancy, adapt, lens,
    //     solid, solidColor, solidColorBottom (optional: gradient to it)}
    setParams(p) {
        const e = this._effect;
        const lens = p.solid ? -1 : (p.lens ?? -1);
        const modern = lens >= 0;
        if (this.modern !== modern) {
            this.modern = modern;
            this._resetPointer();
        }
        e.setUniform('lens', [lens]);
        e.setUniform('radius', [p.radius]);
        e.setUniform('roundness', [p.roundness]);
        e.setUniform('refractIOR', [p.refractIOR]);
        e.setUniform('specStrength', [p.specStrength]);
        // Liquid-glass extras: a richer backdrop and adaptive contrast
        // (+1 for light text, -1 for dark text, 0 = off).
        e.setUniform('vibrancy', [p.solid ? 0 : (p.vibrancy ?? 0.25)]);
        e.setUniform('adapt', [p.solid ? 0 : (p.adapt ?? 0)]);

        // Update CSS border-radius for rounded corner clipping
        if (p.radius > 0) {
            this.set_style(`border-radius: ${p.radius}px; overflow: hidden; background-color: transparent;`);
        }

        // Solid: an opaque squircle with the same silhouette and specular,
        // no refraction and no wallpaper behind it.
        e.setUniform('refractThickness', [p.solid ? 0 : p.refractThickness]);
        e.setUniform('refractScale', [p.solid ? 0 : p.refractScale]);
        e.setUniform('chromaStrength', [p.solid ? 0 : p.chromaStrength]);
        e.setUniform('tint', p.solid
            ? [p.solidColor.r, p.solidColor.g, p.solidColor.b, 1]
            : [p.tint.r, p.tint.g, p.tint.b, p.tintAlpha]);
        // A vertical gradient: solid's optional bottom colour, or tintBottom
        // (the tinted look's tile gradient) in the translucent style too.
        const bottom = p.tintBottom ?? (p.solid ? p.solidColorBottom : null);
        e.setUniform('tintBottom', bottom
            ? [bottom.r, bottom.g, bottom.b, 1]
            : [0, 0, 0, 0]);

        // Multi-stop background gradient (p.gradient from gradientUniforms).
        const g = p.gradient ?? null;
        e.setUniform('grad', g ? g.grad : [0, 0, 0, 0]);
        for (let i = 0; i < 6; i++)
            e.setUniform(`stop${i}`, g ? g.stops[i] : [0, 0, 0, 0]);

        this._blurBox.visible = !p.solid;
        this._blurEffect.radius =
            Math.min(MAX_BLUR_RADIUS, Math.round(p.blurRadius * BLUR_RADIUS_SCALE));
        this._blurEffect.enabled = this._blurAllocated && this._blurEffect.radius > 0;

        e.queue_repaint();
    }

    _paintPointer() {
        const [u, v, fade] = this._pointer;
        this._effect.setUniform('mousePos', [u, v]);
        this._effect.setUniform('mouseFade', [fade]);
        this._effect.queue_repaint();
    }

    _stopReflection() {
        this._reflection?.stop();
        this._reflection = null;
    }

    _resetPointer() {
        this._stopReflection();
        this._pointer = [0.5, 0.5, 0];
        this._paintPointer();
    }

    setPointer(u, v, fade) {
        if (!this.modern) {
            this._pointer = [u, v, fade];
            this._paintPointer();
            return;
        }
        // Keep the last light position through fade-out. A single timeline
        // follows the latest motion event and stops once the light settles.
        if (!this.mapped)
            return;
        if (fade <= 0 || u < 0 || v < 0) {
            [u, v] = this._pointer;
            fade = 0;
        } else if (this._pointer[2] === 0) {
            this._pointer = [u, v, 0];
        }
        this._target = [u, v, fade];
        if (!St.Settings.get().enable_animations) {
            this._stopReflection();
            this._pointer = this._target;
            this._paintPointer();
            return;
        }
        if (this._reflection)
            return;
        let last = GLib.get_monotonic_time();
        this._reflection = new Clutter.Timeline({actor: this, duration: 250, repeat_count: -1});
        this._reflection.connect('new-frame', () => {
            const now = GLib.get_monotonic_time();
            const k = 1 - Math.exp(-(now - last) / 35000);
            last = now;
            const done = this._target.every((v, i) => Math.abs(v - this._pointer[i]) < 0.005);
            if (done) {
                this._pointer = this._target;
                this._stopReflection();
            } else {
                this._pointer = this._pointer.map((v, i) => v + (this._target[i] - v) * k);
            }
            this._paintPointer();
        });
        this._reflection.start();
    }

    _syncWallpaper() {
        const index = monitorIndexAt(
            this._screenX + this._width / 2, this._screenY + this._height / 2);
        const monitor = Main.layoutManager.monitors[index];
        if (!monitor)
            return;

        if (index !== this._monitorIndex) {
            this._bgManager?.destroy();
            // controlPosition: false leaves each background actor at (0, 0)
            // of _wallpaper, including the replacements it creates when the
            // wallpaper changes, so only _wallpaper itself needs positioning.
            this._bgManager = new Background.BackgroundManager({
                container: this._wallpaper,
                monitorIndex: index,
                controlPosition: false,
                vignette: false,
            });
            this._monitorIndex = index;
        }

        this._wallpaper.set_position(
            monitor.x - this._screenX + BLUR_PAD,
            monitor.y - this._screenY + BLUR_PAD);
    }
        }
    );
}
const LiquidGlass = globalThis[GLASS_CLASS_KEY];

export { LiquidGlass };
