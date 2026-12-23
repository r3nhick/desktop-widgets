// A negative lens setting keeps the original scale-dependent shader.
// Customising another slider must not switch the optical model.
export const GLASS_PRESETS = {
    clear: {
        'blur-radius-px': 1, 'refract-thickness': 30, 'refract-ior-x100': 170,
        'refract-scale': 65, 'chroma-strength-pct': 30, 'tint-alpha-pct': 0,
        'glass-lens-pct': -1, 'spec-strength-pct': 90,
    },
    regular: {
        'blur-radius-px': 3, 'refract-thickness': 30, 'refract-ior-x100': 170,
        'refract-scale': 60, 'chroma-strength-pct': 25, 'tint-alpha-pct': 6,
        'glass-lens-pct': -1, 'spec-strength-pct': 85,
    },
    frosted: {
        'blur-radius-px': 8, 'refract-thickness': 26, 'refract-ior-x100': 150,
        'refract-scale': 45, 'chroma-strength-pct': 15, 'tint-alpha-pct': 12,
        'glass-lens-pct': -1, 'spec-strength-pct': 75,
    },
    crystal: {
        'blur-radius-px': 1, 'refract-thickness': 22, 'refract-ior-x100': 145,
        'refract-scale': 26, 'chroma-strength-pct': 3, 'tint-alpha-pct': 0,
        'glass-lens-pct': 5, 'spec-strength-pct': 72,
    },
    liquid: {
        'blur-radius-px': 3, 'refract-thickness': 30, 'refract-ior-x100': 150,
        'refract-scale': 35, 'chroma-strength-pct': 5, 'tint-alpha-pct': 6,
        'glass-lens-pct': 8, 'spec-strength-pct': 65,
    },
};

export function matchGlassPreset(readInt) {
    return Object.keys(GLASS_PRESETS).find(id =>
        Object.entries(GLASS_PRESETS[id]).every(([key, value]) => readInt(key) === value)) ?? null;
}
