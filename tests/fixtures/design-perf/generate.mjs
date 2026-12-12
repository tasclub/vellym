/**
 * The performance canvas (decision: 40 boards of about 300 nodes): each board is a free frame
 * with 30 cards (frames), each holding a rectangle that uses the shared style `tile`, an ellipse,
 * a line, a star, a path, a text and two more rectangles: 1 + 30 × 10 = 301 nodes per board.
 * Returns the YAML documents to write; `boards` and `columns` lay the boards out in a grid.
 */
export function perfCanvas({ boards = 40, columns = 8 } = {}) {
  const width = 360, height = 640;
  const card = (b, i) => {
    const x = 12 + (i % 3) * 116, y = 12 + Math.floor(i / 3) * 62;
    const id = (part) => `c${i}-${part}`;
    return { id: `c${i}`, type: "frame", x, y, width: 108, height: 54, fills: [{ color: "#f3f4f6" }], children: [
      { id: id("bg"), type: "rectangle", x: 4, y: 4, width: 40, height: 46, styles: ["tile"], radius: 4 },
      { id: id("dot"), type: "ellipse", x: 50, y: 6, width: 12, height: 12, fills: [{ color: "#cc3333" }] },
      { id: id("line"), type: "line", x: 50, y: 24, width: 50, height: 0, strokes: [{ color: "#9ca3af" }] },
      { id: id("star"), type: "star", pointCount: 5, innerRadius: 0.5, x: 68, y: 6, width: 12, height: 12, fills: [{ color: "#eab308" }] },
      { id: id("path"), type: "path", d: "M0 0L10 5L0 10Z", x: 86, y: 6, width: 10, height: 10, fills: [{ color: "#10b981" }] },
      { id: id("text"), type: "text", x: 50, y: 30, text: `Card ${b}-${i}`, fontSize: 11, fontFamily: "sans-serif" },
      { id: id("a"), type: "rectangle", x: 50, y: 44, width: 20, height: 6, fills: [{ color: "#6366f1" }] },
      { id: id("b"), type: "rectangle", x: 74, y: 44, width: 20, height: 6, fills: [{ color: "#a855f7" }] },
      { id: id("c"), type: "rectangle", x: 98, y: 44, width: 6, height: 6, fills: [{ color: "#f97316" }] }
    ] };
  };
  const files = {
    "design/perf.yaml": { apiVersion: "vellym.tasclub.com/v1", kind: "DesignCanvas", metadata: { name: "perf-canvas", title: "perf-canvas" },
      spec: { formatVersion: 1, styles: "perf-styles" } },
    "design/perf-styles.yaml": { apiVersion: "vellym.tasclub.com/v1", kind: "DesignStyles", metadata: { name: "perf-styles", title: "perf-styles" },
      spec: { styles: { tile: { fills: [{ color: "#3366cc" }] } } } }
  };
  for (let b = 0; b < boards; b++) {
    files[`design/+boards/b${b}.yaml`] = { apiVersion: "vellym.tasclub.com/v1", kind: "DesignBoard", metadata: { name: `b${b}`, title: `b${b}` },
      spec: { canvas: "perf-canvas", x: (b % columns) * (width + 80), y: Math.floor(b / columns) * (height + 80),
        root: { id: "root", type: "frame", width, height, fills: [{ color: "#ffffff" }], children: Array.from({ length: 30 }, (_, i) => card(b, i)) } } };
  }
  return files;
}
