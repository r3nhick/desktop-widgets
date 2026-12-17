import { clamp } from '../utils.js';
import { WIDGET_GAP, effectiveMonitors, monitorAtStage, rectsOverlap, topYFor } from './shared.js';

// "Arrange widgets" (columns per monitor) and the stack spreading used when a
// widget lands on occupied space. Mixed into WidgetController.prototype (see
// extension.js) so every this._method() call keeps working.
export const arrangeMethods = {
  _onArrangeRequested() {
    if (this._layoutSettings.get_boolean('arrange-widgets')) {
      this._arrangeWidgets();
      this._layoutSettings.set_boolean('arrange-widgets', false);
    };
  },

  _arrangeWidgets() {
    if (!this._layer) {
      return;
    };

    const gap = this._widgetGap ?? WIDGET_GAP;
    const layerX = this._layerX ?? 0;
    const layerY = this._layerY ?? 0;
    const monitors = effectiveMonitors();

    if (!monitors.length) {
      return;
    };

    const movableByMonitor = new Map();

    for (const widget of this._widgets) {
      if (widget.pinned) {
        continue;
      };

      const [width, height] = this._sizeFor(widget);
      const monitor = monitorAtStage(
        monitors,
        widget.x + layerX + width / 2,
        widget.y + layerY + height / 2) ?? monitors[0];

      if (!movableByMonitor.has(monitor)) {
        movableByMonitor.set(monitor, []);
      };

      movableByMonitor.get(monitor).push(widget);
    };

    for (const [monitor, movable] of movableByMonitor) {
      const monX = monitor.x - layerX;
      const monY = monitor.y - layerY;
      const minY = monY + topYFor(monitor) + gap;
      const widths = [...new Set(movable.map(widget => this._sizeFor(widget)[0]))].sort((a, b) => a - b);
      const columns = [];
      let colX = monX + gap;

      for (const width of widths) {
        columns.push({width, x: colX, widgets: []});
        colX += width + gap;
      };

      for (const widget of movable) {
        const column = columns.find(col => col.width === this._sizeFor(widget)[0]);

        if (column) {
          column.widgets.push(widget);
        };
      };

      for (const column of columns) {
        column.widgets.sort((a, b) => (a.y - b.y) || (a.x - b.x));
        let y = minY;

        for (const widget of column.widgets) {
          const [width, height] = this._sizeFor(widget);

          widget.x = clamp(column.x, monX + gap, Math.max(monX + gap, monX + monitor.width - width - gap));
          widget.y = clamp(y, minY, Math.max(minY, monY + monitor.height - height - gap));
          y += height + gap;
        };
      };
    };

    this._saveWidgets();
    this._rebuildWidgets();
  },

  // Spread the "stack" (a dense vertical column or horizontal row)
  // to make room for a widget without dropping it into a free cell:
  // the middle (pinned / anchor) widget stays, the rest are pushed apart.
  _spaceOut(widget, pool, anchorTarget = null) {
    if (!this._layer || pool.length < 2) {
      return [];
    };

    const gap = this._widgetGap ?? WIDGET_GAP;
    const layerX = this._layerX ?? 0;
    const layerY = this._layerY ?? 0;
    const rect = this._rectFor(widget);
    const monitor = monitorAtStage(
      effectiveMonitors(),
      widget.x + layerX + rect.width / 2,
      widget.y + layerY + rect.height / 2);

    if (!monitor) {
      return [];
    };

    const others = pool.filter(other => other !== widget);

    // Vertical stack: widgets in the same column (overlapping X projections).
    const columnMates = others.filter(other => {
      const otherRect = this._rectFor(other);

      return rect.x < otherRect.x + otherRect.width && rect.x + rect.width > otherRect.x;
    });

    if (columnMates.length) {
      const column = this._tightRun(widget, columnMates, 'y');
      const moved = this._spaceAxis(column, 'y', monitor, pool, gap, layerX, layerY, anchorTarget);

      if (moved.length) {
        return moved;
      };
    };

    // Horizontal row: widgets in the same row (overlapping Y projections).
    const rowMates = others.filter(other => {
      const otherRect = this._rectFor(other);

      return rect.y < otherRect.y + otherRect.height && rect.y + rect.height > otherRect.y;
    });

    if (rowMates.length) {
      const row = this._tightRun(widget, rowMates, 'x');
      const moved = this._spaceAxis(row, 'x', monitor, pool, gap, layerX, layerY, anchorTarget);

      if (moved.length) {
        return moved;
      };
    };

    return [];
  },

  // Dense uninterrupted chain of widgets around the anchor along the axis:
  // neighbors touching each other with a spacing no larger than the gap.
  _tightRun(widget, mates, axis) {
    const gap = this._widgetGap ?? WIDGET_GAP;
    const group = [...mates, widget];

    group.sort((a, b) => {
      const da = axis === 'y' ? a.y : a.x;
      const db = axis === 'y' ? b.y : b.x;

      return (da - db) || (axis === 'y' ? (a.x - b.x) : (a.y - b.y));
    });

    const index = group.indexOf(widget);
    const coord = w => axis === 'y' ? w.y : w.x;
    const sizeOf = w => {
      const rect = this._rectFor(w);

      return axis === 'y' ? rect.height : rect.width;
    };

    let start = index;
    let end = index;

    while (end + 1 < group.length &&
      coord(group[end]) + sizeOf(group[end]) + gap >= coord(group[end + 1])) {
      end += 1;
    };
    while (start - 1 >= 0 &&
      coord(group[start - 1]) + sizeOf(group[start - 1]) + gap >= coord(group[start])) {
      start -= 1;
    };

    return group.slice(start, end + 1);
  },

  // Rearrange the stack members along the axis so every spacing becomes exact.
  // The anchor (middle / pinned / anchorTarget) stays; if there is no room
  // on one side it moves to the edge; if nothing fits at all,
  // surplus widgets are ejected into free cells (_findOpenPosition).
  _spaceAxis(members, axis, monitor, pool, gap, layerX, layerY, anchorTarget) {
    const coord = widget => axis === 'y' ? widget.y : widget.x;
    const setCoord = (widget, value) => {
      if (axis === 'y') {
        widget.y = value;
      } else {
        widget.x = value;
      };
    };
    const sizeOf = widget => {
      const rect = this._rectFor(widget);

      return axis === 'y' ? rect.height : rect.width;
    };

    const sizes = members.map(sizeOf);
    const n = members.length;
    const min = axis === 'y'
      ? monitor.y - layerY + topYFor(monitor) + gap
      : monitor.x - layerX + gap;
    const max = axis === 'y'
      ? monitor.y - layerY + monitor.height - gap
      : monitor.x - layerX + monitor.width - gap;
    const pinnedIndexes = members
      .map((widget, index) => widget.pinned ? index : -1)
      .filter(index => index >= 0);

    if (pinnedIndexes.length > 1) {
      return [];
    };

    let anchorIndex = pinnedIndexes[0]
      ?? (anchorTarget ? members.indexOf(anchorTarget) : null)
      ?? Math.floor((n - 1) / 2);

    if (!Number.isInteger(anchorIndex) || anchorIndex < 0 || anchorIndex >= n) {
      return [];
    };

    const positions = new Array(n);

    const place = (start, end) => {
      positions[anchorIndex] = coord(members[anchorIndex]);

      for (let i = anchorIndex - 1; i >= start; i--) {
        positions[i] = positions[i + 1] - gap - sizes[i];
      };
      for (let i = anchorIndex + 1; i <= end; i++) {
        positions[i] = positions[i - 1] + sizes[i - 1] + gap;
      };

      return {
        overflowLow: positions[start] < min,
        overflowHigh: positions[end] + sizes[end] > max,
      };
    };

    let start = 0;
    let end = n - 1;
    let placed = place(start, end);

    if (pinnedIndexes.length === 0) {
      if (placed.overflowLow && placed.overflowHigh) {
        // Nothing fits on either side: anchor to the edge, surplus goes free.
        anchorIndex = start;
        placed = place(start, end);
      } else if (placed.overflowLow) {
        // No room top/left: the edge widget stays, the rest move away from it.
        anchorIndex = start;
        placed = place(start, end);
      } else if (placed.overflowHigh) {
        // No room bottom/right: the edge widget stays, the rest move away from it.
        anchorIndex = end;
        placed = place(start, end);
      };
    };

    while (placed.overflowLow && start < anchorIndex) {
      start += 1;
      placed = place(start, end);
    };
    while (placed.overflowHigh && end > anchorIndex) {
      end -= 1;
      placed = place(start, end);
    };

    if (placed.overflowLow || placed.overflowHigh) {
      return [];
    };

    // Validation: new positions must not overlap widgets outside the stack.
    const outside = pool.filter(member => !members.includes(member));

    for (let i = start; i <= end; i++) {
      const member = members[i];
      const probe = {
        x: axis === 'y' ? member.x : positions[i],
        y: axis === 'y' ? positions[i] : member.y,
        width: this._rectFor(member).width,
        height: this._rectFor(member).height,
      };

      if (outside.some(other => rectsOverlap(probe, this._rectFor(other), gap))) {
        return [];
      };
    };

    const moved = [];

    for (let i = start; i <= end; i++) {
      const member = members[i];

      if (coord(member) !== positions[i]) {
        setCoord(member, positions[i]);
        moved.push(member);
      };
    };

    // Ejected members drop into the nearest free cell.
    for (let i = 0; i < n; i++) {
      if (i >= start && i <= end) {
        continue;
      };

      const evicted = members[i];
      const position = this._findOpenPosition(evicted, pool);

      evicted.x = position.x;
      evicted.y = position.y;
      moved.push(evicted);
    };

    return moved;
  },
};
