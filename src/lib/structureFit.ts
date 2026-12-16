import { useGraphStore } from '../store/useGraphStore';

// Grow-only structure fitting, shared by the diagram editor (drop-time
// adoption) and StructureNode (resize-end). Lives in lib because
// GraphEditor imports StructureNode, so StructureNode cannot import
// these back from GraphEditor without a cycle.

export const DROP_PAD = 16;

export type LocalRect = { x: number; y: number; w: number; h: number };

// Size used for fit math: structures carry real dims, tunnels are 16px,
// everything else falls back to the same 120×60 the drop code already uses.
export function childSize(n: any): { w: number; h: number } {
  if (String(n.type).startsWith('structure')) return { w: n.width || 300, h: n.height || 200 };
  if (n.type === 'io.tunnel' || n.type === 'io.shiftRegister') return { w: 16, h: 16 };
  return { w: 120, h: 60 };
}

// Grow a structure (never shrink) so it encloses `rects` (frame-local coords)
// with DROP_PAD slack. Growing left/top moves the frame and shifts direct
// children by the same amount so they stay visually put; edge-pinned
// tunnels/shift-registers stay glued to the frame edge instead.
// All updates skip history: callers push one entry for the whole gesture.
export function growStructureToFit(structureId: string, rects: LocalRect[]) {
  if (rects.length === 0) return false;
  const st = useGraphStore.getState();
  const all = st.nodes;
  const s = all.find(n => n.id === structureId);
  if (!s) return false;
  const minX = Math.min(...rects.map(r => r.x));
  const minY = Math.min(...rects.map(r => r.y));
  const maxR = Math.max(...rects.map(r => r.x + r.w));
  const maxB = Math.max(...rects.map(r => r.y + r.h));
  const dx = Math.max(0, DROP_PAD - minX);
  const dy = Math.max(0, DROP_PAD - minY);
  const w = s.width || 300;
  const h = s.height || 200;
  // Bottom/right edges never move inward: height must cover the top shift too.
  const newW = Math.max(w + dx, maxR + dx + DROP_PAD);
  const newH = Math.max(h + dy, maxB + dy + DROP_PAD);
  if (dx === 0 && dy === 0 && newW === w && newH === h) return false;
  const sx = s.position?.x ?? 0;
  const sy = s.position?.y ?? 0;
  st.updateNode(structureId, { position: { x: sx - dx, y: sy - dy }, width: newW, height: newH }, true);
  for (const c of all.filter(n => n.parent === structureId)) {
    const cx = c.position?.x ?? 0;
    const cy = c.position?.y ?? 0;
    if (c.type === 'io.tunnel' || c.type === 'io.shiftRegister') {
      const isRight = c.type === 'io.shiftRegister' ? c.params?.side === 'right' : cx > w / 2;
      // Re-pin to the (possibly moved) frame edge on BOTH sides: after
      // leftward growth the left edge sits at local x=0, so cx + dx would
      // leave a left tunnel floating dx px inside the frame.
      const nx = isRight ? newW - 16 : 0;
      const ny = Math.max(0, Math.min(newH - 16, cy + dy));
      if (nx !== cx || ny !== cy) st.updateNode(c.id, { position: { x: nx, y: ny } }, true);
    } else if (dx !== 0 || dy !== 0) {
      st.updateNode(c.id, { position: { x: cx + dx, y: cy + dy } }, true);
    }
  }
  return true;
}

// After a drop/resize, grow each ancestor so it still encloses its
// (possibly just-grown) child frames. Grow-only: frames never shrink here.
export function fitAncestors(startId: string) {
  let curId: string | undefined = startId;
  while (curId) {
    const all = useGraphStore.getState().nodes;
    const cur = all.find(n => n.id === curId);
    const parentId = cur?.parent;
    if (!parentId) break;
    const kids = all.filter(n => n.parent === parentId);
    if (kids.length > 0) {
      growStructureToFit(parentId, kids.map(k => ({ x: k.position?.x ?? 0, y: k.position?.y ?? 0, ...childSize(k) })));
    }
    curId = parentId;
  }
}
