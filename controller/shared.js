// Shared between extension.js and the controller/ mixins: the widget registry
// and the size tables both sides look up.
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as AppLauncherWidget from '../widgets/applauncher/widget.js';
import * as BatteryWidget from '../widgets/battery/widget.js';
import * as BinaryClockWidget from '../widgets/binaryclock/widget.js';
import * as CalendarWidget from '../widgets/calendar/widget.js';
import * as ClockWidget from '../widgets/clock/widget.js';
import * as DigitalClockWidget from '../widgets/digitalclock/widget.js';
import * as MusicWidget from '../widgets/music/widget.js';
import * as PhotosWidget from '../widgets/photos/widget.js';
import * as WeatherWidget from '../widgets/weather/widget.js';
import * as TodoWidget from '../widgets/todo/widget.js';
import * as GithubWidget from '../widgets/github/widget.js';
import * as ScreenTimeWidget from '../widgets/screentime/widget.js';
import * as SystemWidget from '../widgets/system/widget.js';
import * as NotesWidget from '../widgets/notes/widget.js';
import * as PomodoroWidget from '../widgets/pomodoro/widget.js';
import * as QuickTogglesWidget from '../widgets/quicktoggles/widget.js';
import * as LavaWidget from '../widgets/lava/widget.js';
import * as StopwatchWidget from '../widgets/stopwatch/widget.js';
import * as FolderWidget from '../widgets/folder/widget.js';
import * as TimerWidget from '../widgets/timer/widget.js';

// Widget grid: [columns, rows, family]. Single source of truth for size shape.
// An n-cell widget is n * base + (n - 1) * gap wide, so a 2x1 sits flush
// against two 1x1 with one gap between them, not wider than them.
export const MAIN_FAMILY = 'main';
export const MINI_FAMILY = 'mini';
export const COMPACT_FAMILY = 'compact'; // wide but short
export const WIDGET_SIZE_SHAPES = {
  minismall: [1, 1, MINI_FAMILY], // 1x1 mini
  mini: [2, 1, MINI_FAMILY], // 2x1 mini
  portraitmini: [1, 2, MINI_FAMILY], // 1x2 mini
  minilarge: [2, 2, MINI_FAMILY], // 2x2 mini
  compact: [2, 1, COMPACT_FAMILY], // 2x1 compact (wide and short)
  small: [1, 1, MAIN_FAMILY], // 1x1
  medium: [2, 1, MAIN_FAMILY], // 2x1
  portrait: [1, 2, MAIN_FAMILY], // 1x2
  large: [2, 2, MAIN_FAMILY], // 2x2
  tall: [2, 4, MAIN_FAMILY], // 2x4
  wide: [4, 2, MAIN_FAMILY], // 4x2
  huge: [4, 4, MAIN_FAMILY], // 4x4
};
export const WIDGET_SIZE_KEYS = new Set(Object.keys(WIDGET_SIZE_SHAPES));

export const WIDGET_MODULES = [
  AppLauncherWidget,
  ClockWidget,
  DigitalClockWidget,
  BinaryClockWidget,
  CalendarWidget,
  WeatherWidget,
  PhotosWidget,
  BatteryWidget,
  MusicWidget,
  TodoWidget,
  GithubWidget,
  ScreenTimeWidget,
  SystemWidget,
  NotesWidget,
  PomodoroWidget,
  LavaWidget,
  StopwatchWidget,
  FolderWidget,
  TimerWidget,
  QuickTogglesWidget,
];
export const WIDGETS = new Map(WIDGET_MODULES.map(widgetModule => [widgetModule.type, widgetModule]));

export function sizeLabel(sizeKey) {
    switch (sizeKey) {
        case 'minismall':
            return _('1×1 mini');
        case 'mini':
            return _('2×1 mini');
        case 'portraitmini':
            return _('1×2 mini');
        case 'minilarge':
            return _('2×2 mini');
        case 'compact':
            return _('2×1 (compact)');
        case 'small':
            return _('1×1');
        case 'medium':
            return _('2×1');
        case 'portrait':
            return _('1×2');
        case 'large':
            return _('2×2');
        case 'tall':
            return _('2×4');
        case 'wide':
            return _('4×2');
        case 'huge':
            return _('4×4');
        default:
            return sizeKey;
    }
}

export function orderedSizes(sizeKeys) {
  const mini = [];
  const rest = [];

  for (const key of sizeKeys) {
    if (key.includes('mini')) {
      mini.push(key);
    } else {
      rest.push(key);
    };
  };

  return [...mini, ...rest];
};

// Grid geometry shared with extension.js and the controller/ mixins.
export const WIDGET_GAP = 15;
export const CELL_SIZE = 190;
export const MINI_CELL_SIZE = 120;
export const EDIT_MODE_BINDING_KEY = 'edit-mode-binding';
export const WIDGET_CELL_SIZES = {
  [MAIN_FAMILY]: CELL_SIZE,
  [MINI_FAMILY]: MINI_CELL_SIZE,
  [COMPACT_FAMILY]: {width: CELL_SIZE, height: MINI_CELL_SIZE}, // 190×120
};

export function rectsOverlap(a, b, gap = WIDGET_GAP) {
  return a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y;
};

export function raiseActor(actor) {
  const parent = actor.get_parent();

  if (parent?.set_child_above_sibling) {
    parent.set_child_above_sibling(actor, null);
  };
};

export function effectiveMonitors() {
  const monitors = Main.layoutManager.monitors;

  if (!monitors?.length) {
    const primary = Main.layoutManager.primaryMonitor;

    return primary ? [primary] : [];
  };

  return monitors;
};

export function topYFor(monitor) {
  const isPrimary = !!monitor?.isPrimary || monitor?.index === Main.layoutManager.primaryIndex;

  return isPrimary && Main.panel?.height ? Main.panel.height : 0;
};

export function monitorAtStage(monitors, x, y) {
  if (!monitors?.length) {
    return null;
  };

  const hit = monitors.find(m =>
    x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);

  if (hit) {
    return hit;
  };

  let nearest = monitors[0];
  let bestDistance = Infinity;

  for (const m of monitors) {
    const dx = m.x + m.width / 2 - x;
    const dy = m.y + m.height / 2 - y;
    const distance = dx * dx + dy * dy;

    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = m;
    };
  };

  return nearest;
};
