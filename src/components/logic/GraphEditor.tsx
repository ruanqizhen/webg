import { useCallback, useMemo, useState, useEffect, useRef } from 'react';
import ReactFlow, {
  Background,
  Controls,
  MiniMap,
  useReactFlow,
} from 'reactflow';
import type {
  Connection,
  Edge as FlowEdge,
  Node as FlowNode,
  NodeChange,
  EdgeChange,
} from 'reactflow';
import 'reactflow/dist/style.css';

import { useGraphStore } from '../../store/useGraphStore';
import { useUIStore } from '../../store/useUIStore';
import { useTypeErrorStore } from '../../store/useTypeErrorStore';
import { isHiddenByCase } from '../../lib/nodeVisibility';
import { growStructureToFit, fitAncestors } from '../../lib/structureFit';
import { BaseNode } from './nodes/BaseNode';
import { CustomEdge } from './CustomEdge';
import { NodeRegistry } from '../../engine/registry';
import { StructureNode } from './nodes/StructureNode';
import { BackdropNode } from './nodes/BackdropNode';
import { TunnelNode } from './nodes/TunnelNode';

// De-overlap after a node is placed (drop, palette add). Only the placed
// node ever moves: structures are never pushed around, and a node inside
// a structure is clamped to stay within its parent. Runs on a short timer
// so adoption/fit updates settle first; if the graph changed in the
// meantime (undo, another edit) the pass is stale and skipped, so it can
// never reapply a move the user just undid.
export const resolveNodeOverlaps = (draggedNodeId: string) => {
    const scheduledNodes = useGraphStore.getState().nodes;
    setTimeout(() => {
        const st = useGraphStore.getState();
        if (st.nodes !== scheduledNodes) return;
        const target = st.nodes.find(n => n.id === draggedNodeId);
        if (!target || target.type === 'io.tunnel' || target.type === 'io.shiftRegister') return;
        // Frames stay where the user put them; only plain nodes shuffle.
        if (String(target.type).startsWith('structure.')) return;

        const rectOf = (n: any) => ({
            x: n.position?.x ?? 0,
            y: n.position?.y ?? 0,
            w: n.width || (String(n.type).startsWith('structure.') ? 320 : 120),
            h: n.height || (String(n.type).startsWith('structure.') ? 220 : 60),
        });
        const obstacles = st.nodes.filter(n =>
            n.id !== target.id &&
            n.parent === target.parent &&
            n.caseId === target.caseId &&
            n.type !== 'io.tunnel' && n.type !== 'io.shiftRegister');
        const parent = target.parent ? st.nodes.find(n => n.id === target.parent) : undefined;
        const tRect = rectOf(target);
        const pos = { x: tRect.x, y: tRect.y };

        const clampToParent = () => {
            if (!parent) return;
            const pw = parent.width || 320;
            const ph = parent.height || 220;
            pos.x = Math.max(0, Math.min(Math.max(0, pw - tRect.w), pos.x));
            pos.y = Math.max(0, Math.min(Math.max(0, ph - tRect.h), pos.y));
        };

        for (let iter = 0; iter < 50; iter++) {
            const hit = obstacles.find(o => {
                const r = rectOf(o);
                return pos.x < r.x + r.w && pos.x + tRect.w > r.x &&
                       pos.y < r.y + r.h && pos.y + tRect.h > r.y;
            });
            if (!hit) break;
            const r = rectOf(hit);
            const pushRight = (r.x + r.w) - pos.x + 10;
            const pushDown = (r.y + r.h) - pos.y + 10;
            const before = { ...pos };
            if (pushRight < pushDown) pos.x += pushRight;
            else pos.y += pushDown;
            clampToParent();
            // Clamped back to where we started: cannot resolve inside the
            // parent, leave the overlap rather than eject the node.
            if (pos.x === before.x && pos.y === before.y) break;
        }

        if (pos.x !== tRect.x || pos.y !== tRect.y) {
            // No history entry of its own: the gesture that placed the node
            // (drag start / add) already pushed one, and the identity guard
            // above guarantees nothing happened in between.
            st.updateNode(target.id, { position: pos }, true);
        }
    }, 50);
};

/* ═══════════════════════════════════════════════════════════════
   LabVIEW-style drop-into-structure feedback.
   While a node is dragged over a structure, the frame highlights and
   swells to swallow the node (grow-only, like LabVIEW's auto-grow).
   ═══════════════════════════════════════════════════════════════ */

// Canvas-absolute position of a store node, walking up ancestor offsets.
function absPosOf(all: any[], n: any) {
  let x = n.position?.x ?? 0;
  let y = n.position?.y ?? 0;
  let p = n.parent;
  while (p) {
    const pn = all.find(a => a.id === p);
    if (!pn) break;
    x += pn.position?.x ?? 0;
    y += pn.position?.y ?? 0;
    p = pn.parent;
  }
  return { x, y };
}

// Innermost structure whose bounds contain (cx, cy). "Innermost" means
// deepest nesting (not smallest area — a manually enlarged inner frame
// can be bigger than its parent); ties between overlapping siblings go
// to the later node in the array, which renders on top. Excludes the
// dragged node itself and its descendants — a frame can't swallow its
// own child — and structures inside an inactive Case branch, which are
// invisible and must not swallow nodes. Shared by the drag highlight and
// the drop adoption so the two agree.
export function findDropTarget(all: any[], cx: number, cy: number, draggedId: string) {
  let best: any | null = null;
  let bestDepth = -1;
  let bestIndex = -1;
  all.forEach((s, index) => {
    if (!String(s.type).startsWith('structure.') || s.id === draggedId) return;
    if (isHiddenByCase(all, s)) return;
    let depth = 0;
    let p = s.parent;
    let isDescendant = false;
    while (p) {
      if (p === draggedId) { isDescendant = true; break; }
      depth++;
      const pn = all.find(a => a.id === p);
      p = pn?.parent;
    }
    if (isDescendant) return;
    const { x, y } = absPosOf(all, s);
    const w = s.width || 300;
    const h = s.height || 200;
    if (cx > x && cx < x + w && cy > y && cy < y + h) {
      if (depth > bestDepth || (depth === bestDepth && index > bestIndex)) {
        best = s;
        bestDepth = depth;
        bestIndex = index;
      }
    }
  });
  return best;
}

const initialNodeTypes: any = {
  custom: BaseNode,
  backdrop: BackdropNode,
  'structure.forLoop': StructureNode,
  'structure.whileLoop': StructureNode,
  'structure.case': StructureNode,
  'io.tunnel': TunnelNode,
  'io.shiftRegister': TunnelNode
};

Object.keys(NodeRegistry).forEach(key => {
  if (!initialNodeTypes[key]) {
    initialNodeTypes[key] = BaseNode;
  }
});

const initialEdgeTypes: any = { custom: CustomEdge };

// Effective type of a port for connection validation. Instance ports win
// (terminals carry their real type there; the registry only says 'any'),
// then the registry definition. Tunnels/shift registers carry no instance
// type, so trace through the wire on the other side — except through an
// indexing tunnel, which changes array-ness across the border; those stay
// unchecked ('any') rather than risk flagging valid LabVIEW wiring.
export function resolvePortType(
  node: any,
  handle: string,
  direction: 'input' | 'output',
  allNodes: any[],
  allEdges: any[]
): string {
  const instancePorts = direction === 'input' ? node.inputs : node.outputs;
  const inst = instancePorts?.find((p: any) => p.name === handle || p.id === handle);
  if (inst?.type && inst.type !== 'any') return inst.type;
  const def = NodeRegistry[node.type];
  const defPorts = direction === 'input' ? def?.inputs : def?.outputs;
  const defPort = defPorts?.find((p: any) => p.name === handle);
  if (defPort?.type && defPort.type !== 'any') return defPort.type;

  if (node.type !== 'io.tunnel' && node.type !== 'io.shiftRegister') return 'any';
  let curr = node;
  for (let hop = 0; hop < 50; hop++) {
    if (curr.type === 'io.tunnel') {
      const parent = curr.parent ? allNodes.find(n => n.id === curr.parent) : undefined;
      const indexing = curr.params?.indexing ?? (parent?.type === 'structure.forLoop');
      if (indexing) return 'any';
    }
    const edge = direction === 'output'
      ? allEdges.find(e => e.targetNode === curr.id)
      : allEdges.find(e => e.sourceNode === curr.id);
    if (!edge) return 'any';
    const nextId = direction === 'output' ? edge.sourceNode : edge.targetNode;
    const nextHandle = direction === 'output' ? edge.sourcePort : edge.targetPort;
    const next = allNodes.find(n => n.id === nextId);
    if (!next) return 'any';
    if (next.type !== 'io.tunnel' && next.type !== 'io.shiftRegister') {
      return resolvePortType(next, nextHandle, direction, allNodes, allEdges);
    }
    curr = next;
  }
  return 'any';
}

export function validateConnection(
  sourceNode: any,
  targetNode: any,
  sourceHandle: string,
  targetHandle: string,
  allNodes: any[],
  allEdges: any[]
): { message: string; sourceType: string; targetType: string } | null {
  const sourceType = resolvePortType(sourceNode, sourceHandle, 'output', allNodes, allEdges);
  const targetType = resolvePortType(targetNode, targetHandle, 'input', allNodes, allEdges);
  if (sourceType !== 'any' && targetType !== 'any' && sourceType !== targetType) {
    // Allow number <-> integer compatibility (LabVIEW style coercion)
    const compatible = (a: string, b: string) => {
      const la = a.toLowerCase(); const lb = b.toLowerCase();
      if ((la === 'number' && lb === 'integer') || (la === 'integer' && lb === 'number')) return true;
      return false;
    };
    if (compatible(sourceType, targetType)) return null;
    return { message: `Type mismatch: Cannot connect ${sourceType} to ${targetType}`, sourceType, targetType };
  }
  return null;
}

// Inner component that uses useReactFlow - rendered INSIDE ReactFlow
function FlowContent({ onZoomFitRef }: { onZoomFitRef?: React.MutableRefObject<(() => void) | null> }) {
  const reactFlow = useReactFlow();
  const [typeMismatch, setTypeMismatch] = useState<string | null>(null);
  const typeMismatchTimerRef = useRef<number | null>(null);

  const showTypeMismatch = useCallback((msg: string) => {
    setTypeMismatch(msg);
    if (typeMismatchTimerRef.current) window.clearTimeout(typeMismatchTimerRef.current);
    typeMismatchTimerRef.current = window.setTimeout(() => setTypeMismatch(null), 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (typeMismatchTimerRef.current) window.clearTimeout(typeMismatchTimerRef.current);
    };
  }, []);

  // Register zoom fit function with parent ref
  useEffect(() => {
    if (onZoomFitRef) {
      onZoomFitRef.current = () => {
        reactFlow.fitView({ padding: 0.2 });
      };
    }
  }, [reactFlow, onZoomFitRef]);

  const nodes = useGraphStore(s => s.nodes);
  const edges = useGraphStore(s => s.edges);
  const updateNode = useGraphStore(s => s.updateNode);
  const pushHistory = useGraphStore(s => s.pushHistory);
  // Selection lives in the UI store (single source of truth) and is written
  // back into flowNodes/flowEdges as `selected`. ReactFlow reports clicks
  // and box selection as 'select' changes, applied in onNodesChange /
  // onEdgesChange below. (Previously nothing fed selection back, so RF's
  // internal selection stayed empty and every re-render cleared the store.)
  const selectedNodeIds = useUIStore(s => s.selectedNodeIds);
  const selectedEdgeId = useUIStore(s => s.selectedEdgeId);
  const setSelectedEdgeId = useUIStore(s => s.setSelectedEdgeId);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const removeIds: string[] = [];
      const selectChanges = changes.filter(c => c.type === 'select');
      if (selectChanges.length > 0) {
        const ui = useUIStore.getState();
        const knownIds = new Set(useGraphStore.getState().nodes.map(n => n.id));
        const next = new Set(ui.selectedNodeIds);
        for (const c of selectChanges) {
          if (c.type !== 'select') continue;
          // Backdrop mirrors (`<id>__bg`) are not store nodes and must
          // never enter the selection.
          if (!knownIds.has(c.id)) continue;
          if (c.selected) next.add(c.id);
          else next.delete(c.id);
        }
        ui.setSelectedNodeIds([...next]);
      }
      changes.forEach(c => {
        if (c.type === 'position' && c.position) {
          const currentNodes = useGraphStore.getState().nodes;
          const node = currentNodes.find(n => n.id === c.id);
          if ((node?.type === 'io.tunnel' || node?.type === 'io.shiftRegister') && node.parent) {
             const p = currentNodes.find(p => p.id === node.parent);
             const pW = p?.width || 300;
             const pH = p?.height || 200;
             let isRight = false;
             if (node.type === 'io.shiftRegister') {
                 isRight = node.params?.side === 'right';
             } else {
                 isRight = (c.position.x ?? 0) > pW / 2;
             }
             const fixedX = isRight ? pW - 16 : 0;
             const clampedY = Math.max(0, Math.min(pH - 16, c.position.y));
             updateNode(c.id, { position: { x: fixedX, y: clampedY } }, true);
          } else {
             updateNode(c.id, { position: c.position }, true);
          }
        } else if (c.type === 'dimensions' && c.dimensions) {
          const dims = c.dimensions;
          // skipHistory: resize start pushes one entry (see NodeResizer onResizeStart),
          // otherwise every tick of a resize drag would flood the 50-entry history stack
          updateNode(c.id, { width: dims.width, height: dims.height }, true);

          const currentNodes = useGraphStore.getState().nodes;
          const parentNode = currentNodes.find(n => n.id === c.id);
          if (parentNode && String(parentNode.type).startsWith('structure')) {
             const oldPW = parentNode.width || 300;
             const children = currentNodes.filter(n => n.parent === c.id && (n.type === 'io.tunnel' || n.type === 'io.shiftRegister'));
             children.forEach(child => {
                let isRight = false;
                if (child.type === 'io.shiftRegister') {
                    isRight = child.params?.side === 'right';
                } else {
                    isRight = (child.position?.x ?? 0) > oldPW / 2;
                }

                let newX = child.position?.x ?? 0;
                let newY = child.position?.y ?? 0;

                if (isRight) newX = dims.width - 16;
                else newX = 0;
                newY = Math.max(0, Math.min(dims.height - 16, newY));

                if (newX !== (child.position?.x ?? 0) || newY !== (child.position?.y ?? 0)) {
                    updateNode(child.id, { position: { x: newX, y: newY } }, true);
                }
             });
          }
        } else if (c.type === 'remove') {
          removeIds.push(c.id);
        }
      });
      if (removeIds.length > 0) {
        // Keyboard deletion is owned by useKeyboardShortcuts (confirm
        // before any removal, one history entry); ReactFlow's own delete
        // key is disabled. This path is only a safety net.
        const store = useGraphStore.getState();
        const structWithChildren = removeIds.filter(id => {
          const n = store.nodes.find(nd => nd.id === id);
          return n && String(n.type).startsWith('structure.') && store.nodes.some(child => child.parent === id);
        });
        if (structWithChildren.length > 0) {
          if (!window.confirm(`Delete ${structWithChildren.length} structure node(s)? All internal nodes and connections will be permanently removed.`)) return;
        }
        store.removeNodes(removeIds);
        useUIStore.getState().clearSelection();
      }
    },
    [updateNode]
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const removeIds: string[] = [];
      changes.forEach(c => {
        if (c.type === 'select') {
          const ui = useUIStore.getState();
          if (c.selected) ui.setSelectedEdgeId(c.id);
          else if (ui.selectedEdgeId === c.id) ui.setSelectedEdgeId(null);
        } else if (c.type === 'remove') {
          removeIds.push(c.id);
        }
      });
      if (removeIds.length > 0) {
        useGraphStore.getState().removeEdges(removeIds);
        useUIStore.getState().setSelectedEdgeId(null);
      }
    },
    []
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      // No self-loops: a node cannot wire its output back into itself.
      if (!connection.source || connection.source === connection.target) return;
      const st = useGraphStore.getState();
      const sourceNode = st.nodes.find(n => n.id === connection.source);
      const targetNode = st.nodes.find(n => n.id === connection.target);

      if (!sourceNode || !targetNode || !connection.sourceHandle || !connection.targetHandle) return;

      const mismatch = validateConnection(
        sourceNode,
        targetNode,
        connection.sourceHandle,
        connection.targetHandle,
        st.nodes,
        st.edges
      );
      if (mismatch) {
        showTypeMismatch(mismatch.message);
        useTypeErrorStore.getState().addError({
          sourceNode: connection.source!,
          sourcePort: connection.sourceHandle!,
          sourceType: mismatch.sourceType,
          targetNode: connection.target!,
          targetPort: connection.targetHandle!,
          targetType: mismatch.targetType,
          message: mismatch.message
        });
        return;
      }

      useTypeErrorStore.getState().removeError(connection.target!, connection.targetHandle!);

      st.addEdge({
        id: `e_${connection.source}_${connection.sourceHandle}-${connection.target}_${connection.targetHandle}_${Date.now().toString(36)}`,
        sourceNode: connection.source!,
        sourcePort: connection.sourceHandle!,
        targetNode: connection.target!,
        targetPort: connection.targetHandle!
      });
    },
    [showTypeMismatch]
  );

  const onReconnect = useCallback(
    (oldEdge: FlowEdge, newConnection: Connection) => {
      if (!newConnection.source || newConnection.source === newConnection.target) return;
      const st = useGraphStore.getState();
      const srcNode = st.nodes.find(n => n.id === newConnection.source);
      const tgtNode = st.nodes.find(n => n.id === newConnection.target);
      if (srcNode && tgtNode && newConnection.sourceHandle && newConnection.targetHandle) {
        const mismatch = validateConnection(
          srcNode,
          tgtNode,
          newConnection.sourceHandle,
          newConnection.targetHandle,
          st.nodes,
          st.edges
        );
        if (mismatch) {
          showTypeMismatch(mismatch.message);
          useTypeErrorStore.getState().addError({
            sourceNode: newConnection.source!,
            sourcePort: newConnection.sourceHandle!,
            sourceType: mismatch.sourceType,
            targetNode: newConnection.target!,
            targetPort: newConnection.targetHandle!,
            targetType: mismatch.targetType,
            message: mismatch.message
          });
          return;
        }
      }
      const sourceHandle = newConnection.sourceHandle;
      const targetHandle = newConnection.targetHandle;
      if (!newConnection.source || !newConnection.target || !sourceHandle || !targetHandle) return;
      // One history entry for the whole reconnect: undo must not land on
      // the intermediate "edge deleted" state.
      st.pushHistory();
      st.removeEdge(oldEdge.id, true);
      const oldTarget = (oldEdge as any).targetNode || (oldEdge as any).target;
      const oldTargetPort = (oldEdge as any).targetPort || (oldEdge as any).targetHandle;
      if (oldTarget) useTypeErrorStore.getState().removeError(oldTarget, oldTargetPort);
      st.addEdge({
        id: `e_${newConnection.source}_${sourceHandle}-${newConnection.target}_${targetHandle}_${Date.now().toString(36)}`,
        sourceNode: newConnection.source,
        sourcePort: sourceHandle,
        targetNode: newConnection.target,
        targetPort: targetHandle,
      }, true);
      useTypeErrorStore.getState().removeError(newConnection.target, targetHandle);
    },
    [showTypeMismatch]
  );

  const flowNodes: FlowNode[] = useMemo(() => {
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const selectedSet = new Set(selectedNodeIds);
    // Absolute (canvas) position of a node, accumulating ancestor offsets.
    // Backdrop mirrors must be top-level, so they need global coords.
    const toGlobal = (n: (typeof nodes)[number]) => {
      let x = n.position?.x ?? 0;
      let y = n.position?.y ?? 0;
      let p = n.parent;
      while (p) {
        const pn = nodeMap.get(p);
        if (!pn) break;
        x += pn.position?.x ?? 0;
        y += pn.position?.y ?? 0;
        p = pn.parent;
      }
      return { x, y };
    };
    const result: FlowNode[] = [];
    for (const n of nodes) {
      const hidden = isHiddenByCase(nodes, n);
      const isStructure = n.type.startsWith('structure.');
      if (isStructure) {
        // Pure-background mirror rendered at zIndex -1 (below the edges
        // layer), so wires inside the structure stay above the frosted fill.
        // Top-level + absolute coords: ReactFlow has no nested zIndex below edges.
        const g = toGlobal(n);
        result.push({
          id: `${n.id}__bg`,
          type: 'backdrop',
          position: g,
          data: { structureId: n.id, isForLoop: n.type === 'structure.forLoop' },
          hidden,
          draggable: false,
          selectable: false,
          connectable: false,
          focusable: false,
          selected: false,
          zIndex: -1,
          className: 'pointer-events-none',
          // Explicit size: ReactFlow's node wrapper carries no width/height
          // of its own and shrink-fits its content, so without this the
          // w-full h-full fill measured ~0 and the backdrop was invisible.
          // Same fallback as the StructureNode chrome (320×220).
          style: { width: n.width || 320, height: n.height || 220 },
          ...(n.width ? { width: n.width } : {}),
          ...(n.height ? { height: n.height } : {}),
        });
      }
      result.push({
        id: n.id,
        type: n.type.startsWith('structure.') ? n.type : (n.type === 'io.tunnel' || n.type === 'io.shiftRegister' ? n.type : 'custom'),
        position: n.position,
        data: { def: NodeRegistry[n.type], nodeType: n.type, caseId: n.caseId },
        parentNode: n.parent,
        hidden,
        selected: selectedSet.has(n.id),
        ...(n.width ? { width: n.width } : {}),
        ...(n.height ? { height: n.height } : {}),
        className: n.type.startsWith('structure.') ? 'pointer-events-none' : '',
        zIndex: n.type.startsWith('structure.') ? 0 : 1,
      });
    }
    return result;
  }, [nodes, selectedNodeIds]);

  const flowEdges: FlowEdge[] = useMemo(() => {
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    return edges.map(e => {
       const sourceNode = nodeMap.get(e.sourceNode);
       const targetNode = nodeMap.get(e.targetNode);
       const hidden =
         (sourceNode ? isHiddenByCase(nodes, sourceNode) : false) ||
         (targetNode ? isHiddenByCase(nodes, targetNode) : false);

       return {
         id: e.id,
         source: e.sourceNode,
         target: e.targetNode,
         sourceHandle: e.sourcePort,
         targetHandle: e.targetPort,
         type: 'custom',
         hidden,
         selected: e.id === selectedEdgeId,
       };
    });
  }, [edges, nodes, selectedEdgeId]);

  const onNodeDragStart = useCallback(() => {
    pushHistory();
  }, [pushHistory]);

  // Live LabVIEW-style feedback while dragging: highlight the frame the node
  // hovers over, and swell that frame to swallow the node. For nodes already
  // inside a frame, only grow the frame's right/bottom edge — never move a
  // frame under a live drag.
  const onNodeDrag = useCallback((_: any, node: FlowNode) => {
    const st = useGraphStore.getState();
    const ui = useUIStore.getState();
    const all = st.nodes;
    const nw = node.width || 120;
    const nh = node.height || 60;
    const nx = node.position?.x ?? 0;
    const ny = node.position?.y ?? 0;

    // Tunnels and shift registers are pinned to their frame's border and
    // never change owner, so there is no drop target to highlight.
    if (node.type === 'io.tunnel' || node.type === 'io.shiftRegister') {
      if (ui.dropTargetStructureId) ui.setDropTargetStructureId(null);
      return;
    }

    if (node.parentNode) {
      // A node already inside a structure can still move to another one:
      // into a nested structure, out to an ancestor, or out entirely. The
      // highlight follows the same innermost-frame rule as a top-level
      // drag, but stays dark while the node remains in its current parent
      // (dropping there changes nothing). Frame growth is still
      // deliberately absent mid-drag; containment is restored at drop time
      // in onNodeDragStop.
      const p = all.find(n => n.id === node.parentNode);
      let absCx = nx + nw / 2;
      let absCy = ny + nh / 2;
      if (p) {
        const pp = absPosOf(all, p);
        absCx += pp.x;
        absCy += pp.y;
      }
      const target = findDropTarget(all, absCx, absCy, node.id);
      const targetId = target && target.id !== node.parentNode ? target.id : null;
      if (ui.dropTargetStructureId !== targetId) ui.setDropTargetStructureId(targetId);
      return;
    }

    const cx = nx + nw / 2;
    const cy = ny + nh / 2;
    const target = findDropTarget(all, cx, cy, node.id);
    const targetId = target?.id ?? null;
    if (ui.dropTargetStructureId !== targetId) ui.setDropTargetStructureId(targetId);
    // Deliberately NO frame growth while dragging over a structure. Growing
    // here made the frame chase the node: the frame swelled to keep the node
    // inside with a PAD margin, so the node's center could never cross the
    // border again and the node could not be pulled back out without
    // releasing. During the drag the frame only highlights (the "release
    // here to adopt" promise); growth happens on drop, in onNodeDragStop.
  }, []);

  // Drop handling for one dragged node. All updates skip history: drag
  // start already pushed the single entry for the whole gesture.
  const handleNodeDrop = useCallback((node: FlowNode) => {
    const isBorderNode = node.type === 'io.tunnel' || node.type === 'io.shiftRegister';
    // Border nodes are pinned to the frame edge; grid snap would unpin them.
    const GRID = 16;
    const pos = isBorderNode
      ? { x: node.position.x, y: node.position.y }
      : {
          x: Math.round(node.position.x / GRID) * GRID,
          y: Math.round(node.position.y / GRID) * GRID,
        };
    if (pos.x !== node.position.x || pos.y !== node.position.y) {
      updateNode(node.id, { position: pos }, true);
    }
    if (isBorderNode) return;

    const nodes = useGraphStore.getState().nodes;
    const nodeW = node.width || 120;
    const nodeH = node.height || 60;

    if (!node.parentNode) {
       const nodeCenterX = pos.x + nodeW / 2;
       const nodeCenterY = pos.y + nodeH / 2;
       // Same innermost-frame rule as the drag highlight, so the frame that
       // lit up is the frame that adopts the node.
       const target = findDropTarget(nodes, nodeCenterX, nodeCenterY, node.id);
       if (target) {
          const { x: absX, y: absY } = absPosOf(nodes, target);
          const isCaseStructure = target.type === 'structure.case';
          const activeCase = target.params?.activeCase;

          updateNode(node.id, {
              parent: target.id,
              position: { x: pos.x - absX, y: pos.y - absY },
              caseId: isCaseStructure ? activeCase : undefined
          }, true);
          // Drop-time fit: the frame swells to enclose the newly adopted
          // node (this used to happen during the drag, which trapped the
          // node inside — see onNodeDrag). Ancestors follow afterwards.
          growStructureToFit(target.id, [{ x: pos.x - absX, y: pos.y - absY, w: nodeW, h: nodeH }]);
          fitAncestors(target.id);
          resolveNodeOverlaps(node.id);
          return;
       }
    } else {
       // The node's position is relative to its parent, so walk up to
       // global coordinates first, then apply the same innermost-frame
       // rule as a top-level drag. This is what makes nested moves work:
       // into a sibling structure (for → case), out to an ancestor
       // (case → for), or out entirely (→ top level).
       const parentNode = nodes.find(n => n.id === node.parentNode);
       const parentAbs = parentNode ? absPosOf(nodes, parentNode) : { x: 0, y: 0 };
       const gx = parentAbs.x + pos.x;
       const gy = parentAbs.y + pos.y;
       const nodeCenterX2 = gx + nodeW / 2;
       const nodeCenterY2 = gy + nodeH / 2;
       const target = findDropTarget(nodes, nodeCenterX2, nodeCenterY2, node.id);

       if (target && target.id !== node.parentNode) {
          // Re-parent into the innermost structure containing the center.
          const { x: tAbsX, y: tAbsY } = absPosOf(nodes, target);
          const relX = gx - tAbsX;
          const relY = gy - tAbsY;
          const isCaseStructure = target.type === 'structure.case';
          const activeCase = target.params?.activeCase;
          updateNode(node.id, {
              parent: target.id,
              position: { x: relX, y: relY },
              caseId: isCaseStructure ? activeCase : undefined
          }, true);
          growStructureToFit(target.id, [{ x: relX, y: relY, w: nodeW, h: nodeH }]);
          fitAncestors(target.id);
          resolveNodeOverlaps(node.id);
          return;
       }

       if (!target) {
          // Outside every structure: unparent to top level.
          updateNode(node.id, {
              parent: undefined,
              position: { x: gx, y: gy },
              caseId: undefined
          }, true);
          resolveNodeOverlaps(node.id);
          return;
       }
       // else: target === current parent → stays; falls through to the
       // caseId sync + drop-time fit below.
    }

    if (node.parentNode) {
      const parentNode = useGraphStore.getState().nodes.find(n => n.id === node.parentNode);
      if (parentNode?.type === 'structure.case') {
        const activeCase = parentNode.params?.activeCase;
        const nodeCaseId = node.data?.caseId;
        if (activeCase && nodeCaseId !== activeCase) {
          updateNode(node.id, { caseId: activeCase }, true);
        }
      }
      // Drop-time fit: a node dropped half-out (center still inside, edge
      // poking past the border) swells the frame to enclose it, and the
      // ancestors follow. This runs only on drop, never during the drag,
      // so it cannot chase a node that is being dragged out — which is
      // what keeps drag-out identical in all four directions.
      growStructureToFit(node.parentNode, [{ x: pos.x, y: pos.y, w: nodeW, h: nodeH }]);
      fitAncestors(node.parentNode);
    }

    resolveNodeOverlaps(node.id);
  }, [updateNode]);

  const onNodeDragStop = useCallback((_: any, node: FlowNode, draggedNodes?: FlowNode[]) => {
    useUIStore.getState().setDropTargetStructureId(null);
    const dragged = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node];
    const draggedIds = new Set(dragged.map(n => n.id));
    const storeNodes = useGraphStore.getState().nodes;
    // Nodes carried by a dragged ancestor keep their relative placement;
    // only the roots of the dragged set get adoption/fit processing, so a
    // Shift-selected group dragged into a structure is adopted whole
    // instead of just the node under the cursor.
    const hasDraggedAncestor = (n: FlowNode) => {
      let p = storeNodes.find(sn => sn.id === n.id)?.parent;
      while (p) {
        if (draggedIds.has(p)) return true;
        p = storeNodes.find(sn => sn.id === p)?.parent;
      }
      return false;
    };
    for (const n of dragged) {
      if (!hasDraggedAncestor(n)) handleNodeDrop(n);
    }
  }, [handleNodeDrop]);

  return (
    <>
      {typeMismatch && (
        <div className="absolute top-4 left-1/2 -translate-x-1/2 z-50 bg-destructive text-destructive-foreground px-3.5 py-2 rounded-lg shadow-float flex items-center gap-2 text-sm animate-in slide-in-from-top-2">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <circle cx="12" cy="16" r="1" fill="currentColor" />
          </svg>
          {typeMismatch}
        </div>
      )}

      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        nodeTypes={initialNodeTypes}
        edgeTypes={initialEdgeTypes}
        fitView
        nodesFocusable={true}
        nodesDraggable={true}
        elementsSelectable={true}
        proOptions={{ hideAttribution: true }}
        // Deletion is owned by useKeyboardShortcuts: it confirms before
        // removing anything and writes a single history entry. RF's own
        // delete key fired onEdgesChange before onNodesChange, so
        // cancelling the structure confirm still lost the wires.
        deleteKeyCode={null}
        onReconnect={onReconnect}
        onEdgeClick={(_, edge) => setSelectedEdgeId(edge.id)}
        onPaneClick={() => {
          useUIStore.getState().clearSelection();
        }}
        multiSelectionKeyCode="Shift"
        selectionKeyCode="Shift"
      >
        <Background color="hsl(var(--border))" gap={24} size={1} />
        <Controls className="bg-card border border-border rounded-lg shadow-sm [&>button]:!bg-card [&>button]:!border-border hover:[&>button]:!bg-accent" />
        <MiniMap className="bg-card border border-border rounded-lg shadow-sm" zoomable pannable />
      </ReactFlow>
    </>
  );
}

function GraphEditorWithProvider({ onZoomFitRef }: { onZoomFitRef?: React.MutableRefObject<(() => void) | null> }) {
  return (
    <FlowContent onZoomFitRef={onZoomFitRef} />
  );
}

interface GraphEditorProps {
  onZoomFitRef?: React.MutableRefObject<(() => void) | null>;
}

export function GraphEditor({ onZoomFitRef }: GraphEditorProps) {
  return (
    <div className="w-full h-full flex-grow relative" onClick={() => { }}>
      <GraphEditorWithProvider onZoomFitRef={onZoomFitRef} />
    </div>
  );
}
