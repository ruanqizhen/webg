import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { BaseEdge, getBezierPath } from 'reactflow';
import type { EdgeProps } from 'reactflow';
import { getTypeColor, isTypeArray } from '../../lib/colors';
import { computeWireSegments } from '../../lib/edgeOcclusion';
import { NodeRegistry } from '../../engine/registry';
import { useGraphStore } from '../../store/useGraphStore';
import { useUIStore } from '../../store/useUIStore';
import type { NodeInstance, Edge, UIControl } from '../../types/graph';

function resolveEdgeVisuals(
  source: string,
  sourceHandleId: string | null | undefined,
  allNodes: NodeInstance[],
  allEdges: Edge[],
  allUiControls: UIControl[]
) {
  let strokeColor = '#b1b1b7';
  let isArrayBase = false;
  let arrayModifiers = 0;
  let currId = source;
  let currPort: string | null | undefined = sourceHandleId ?? null;

  for (let i = 0; i < 50; i++) {
    const currNode = allNodes.find(n => n.id === currId);
    if (!currNode) break;

    if (currNode.type === 'io.tunnel' || currNode.type === 'io.shiftRegister') {
      const parentNode = currNode.parent ? allNodes.find(n => n.id === currNode.parent) : null;
      const isInLoop = parentNode?.type === 'structure.forLoop' || parentNode?.type === 'structure.whileLoop';
      const isIndexing =
        currNode.type === 'io.tunnel' ? (currNode.params?.indexing ?? (isInLoop ? true : false)) : false;

      if (isIndexing && parentNode) {
        const pW = parentNode.width || 300;
        const isInputTunnel = (currNode.position?.x ?? 0) < pW / 2;
        if (isInputTunnel) arrayModifiers--;
        else arrayModifiers++;
      }

      const inEdge = allEdges.find(e => e.targetNode === currId);
      if (!inEdge) break;
      currId = inEdge.sourceNode;
      currPort = inEdge.sourcePort;
    } else {
      const def = NodeRegistry[currNode.type];
      if (def) {
        const nodeOutputs =
          currNode.outputs && currNode.outputs.length > 0 ? currNode.outputs : (def.outputs || []);
        const portDef = nodeOutputs.find((p: { name: string; type: string }) => p.name === currPort);
        if (portDef) {
          strokeColor = getTypeColor(portDef.type);
          isArrayBase = isTypeArray(portDef.type);
        }
        if (currNode.type === 'source.number' && currNode.params?.numberType === 'integer') {
          strokeColor = '#1565C0';
        }
        if (currNode.type === 'io.terminal') {
          const ctrl = allUiControls.find(c => c.bindingNodeId === currNode.id);
          if (ctrl?.numberType === 'integer') {
            strokeColor = '#1565C0';
          }
        }
      }
      break;
    }
  }
  return { strokeColor, isArrayBase, arrayModifiers };
}

// ── Frosted segments for wires passing behind a structure ─────────────
// The structure backdrop sits below the edges layer (zIndex -1), so it
// cannot occlude wires by itself. Instead the wire's bezier is split at
// the boundaries of every structure it passes behind (see
// lib/edgeOcclusion), and only the segments inside such a structure get
// the frosted treatment; the rest of the same wire renders unchanged.
const FROST_OPACITY = 0.35;

// Filter region for one frosted segment: its path bbox padded enough for
// the blur radius, in userSpace units so near-horizontal segments (bbox
// height ≈ stroke width) don't clip the blur into a hard edge.
function segmentFilterRegion(d: string) {
  const nums = d.match(/-?[\d.]+(?:e[-+]?\d+)?/gi)?.map(Number) ?? [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i + 1 < nums.length; i += 2) {
    minX = Math.min(minX, nums[i]);
    maxX = Math.max(maxX, nums[i]);
    minY = Math.min(minY, nums[i + 1]);
    maxY = Math.max(maxY, nums[i + 1]);
  }
  if (!isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  const pad = 12;
  return {
    x: minX - pad,
    y: minY - pad,
    width: (maxX - minX) + pad * 2,
    height: (maxY - minY) + pad * 2,
  };
}

export function CustomEdge({
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style = {},
  markerEnd,
  sourceHandleId,
  id,
}: EdgeProps) {
  const [edgePath] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const setSelectedEdgeId = useUIStore(s => s.setSelectedEdgeId);
  const selectedEdgeId = useUIStore(s => s.selectedEdgeId);
  const removeEdge = useGraphStore(s => s.removeEdge);

  const [showMenu, setShowMenu] = useState(false);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedEdgeId(id);
    setMenuPos({ x: e.clientX, y: e.clientY });
    setShowMenu(true);
  };

  // Visuals and occlusion are keyed on derived primitives so drag ticks
  // of unrelated nodes don't re-render every edge or recompute wire
  // geometry: the selectors run on store changes, but zustand only
  // re-renders when the returned string actually changes.
  const visualsKey = useGraphStore(s => {
    const v = resolveEdgeVisuals(source, sourceHandleId, s.nodes, s.edges, s.uiControls);
    return `${v.strokeColor}|${v.isArrayBase}|${v.arrayModifiers}`;
  });
  const [strokeColor, isArrayBaseKey, arrayModifiersKey] = visualsKey.split('|');
  const isArrayBase = isArrayBaseKey === 'true';
  const arrayModifiers = Number(arrayModifiersKey);

  // Occlusion depends only on structure geometry/visibility and on the
  // endpoints' ancestor chains (belongsTo), not on other nodes' positions.
  const occlusionKey = useGraphStore(s => {
    let key = '';
    for (const n of s.nodes) {
      if (n.type?.startsWith('structure.')) {
        key += `${n.id}:${n.parent ?? ''}:${n.caseId ?? ''}:${n.position?.x},${n.position?.y},${n.width},${n.height},${n.params?.activeCase ?? ''};`;
      }
    }
    for (const endpointId of [source, target]) {
      key += '|';
      let cur = s.nodes.find(n => n.id === endpointId);
      let guard = 0;
      while (cur && guard++ < 100) {
        key += `${cur.id}<`;
        cur = cur.parent ? s.nodes.find(n => n.id === cur!.parent) : undefined;
      }
    }
    return key;
  });

  const isSelected = selectedEdgeId === id;
  const isArray = (isArrayBase ? 1 : 0) + arrayModifiers > 0;

  // Split the wire at structure boundaries; only the segments behind a
  // foreign structure get the frosted treatment, the rest of the same wire
  // renders unchanged. A selected wire always renders as one crisp path
  // so it stays legible.
  const segments = useMemo(
    () => computeWireSegments(edgePath, sourceX, sourceY, targetX, targetY, source, target, useGraphStore.getState().nodes),
    // occlusionKey captures everything computeWireSegments reads from the
    // store; allNodes identity alone would recompute on every drag tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [edgePath, sourceX, sourceY, targetX, targetY, source, target, occlusionKey]
  );
  const useSegments = segments !== null && !isSelected;

  return (
    <>
      <g onClick={() => setSelectedEdgeId(id)} onContextMenu={handleContextMenu} style={{ cursor: 'pointer' }}>
        {useSegments ? (
          <>
          {segments.map((seg, i) => {
            const isLast = i === segments.length - 1;
            // The final segment keeps its arrowhead crisp: a filter would
            // blur the marker too, so it only gets the opacity treatment.
            const blurred = seg.occluded && !isLast;
            // Unique filter id per edge+segment (a shared id duplicates in
            // the DOM and url(#) resolves to the first match), with a
            // userSpace region padded around the segment bbox — a
            // percentage region clips the blur on near-horizontal segments
            // whose bbox height is barely the stroke width.
            const filterId = `webg-wire-frost-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}-${i}`;
            const segStyle = (stroke: string, width: number) => ({
              ...style,
              stroke,
              strokeWidth: width,
              animation: 'none',
              strokeDasharray: 'none',
              opacity: seg.occluded ? FROST_OPACITY : 1,
              filter: blurred ? `url(#${filterId})` : undefined,
            });
            return (
              <g key={i}>
                {blurred && (
                  <defs>
                    <filter id={filterId} filterUnits="userSpaceOnUse" {...segmentFilterRegion(seg.d)}>
                      <feGaussianBlur stdDeviation="2.2" />
                    </filter>
                  </defs>
                )}
                {isArray ? (
                  <>
                    <path d={seg.d} fill="none" markerEnd={isLast ? markerEnd : undefined} style={segStyle(strokeColor, 5)} />
                    <path d={seg.d} fill="none" markerEnd={isLast ? markerEnd : undefined} style={segStyle('#f8fafc', 2)} />
                  </>
                ) : (
                  <path d={seg.d} fill="none" markerEnd={isLast ? markerEnd : undefined} style={segStyle(strokeColor, 3)} />
                )}
              </g>
            );
          })}
          {/* Wide invisible interaction path, like BaseEdge's: frosted
              segments are only 3-5px wide and nearly unclickable without it. */}
          <path d={edgePath} fill="none" stroke="transparent" strokeWidth={20} style={{ pointerEvents: 'stroke' }} />
          </>
        ) : (
          <>
            {isArray && !isSelected && (
               <>
                  <BaseEdge
                    path={edgePath}
                    markerEnd={markerEnd}
                    style={{
                      ...style,
                      stroke: strokeColor,
                      strokeWidth: 5,
                      animation: 'none',
                      strokeDasharray: 'none',
                    }}
                  />
                  <BaseEdge
                    path={edgePath}
                    markerEnd={markerEnd}
                    style={{
                      ...style,
                      stroke: '#f8fafc',
                      strokeWidth: 2,
                      animation: 'none',
                      strokeDasharray: 'none',
                    }}
                  />
               </>
            )}
            {(!isArray || isSelected) && (
               <BaseEdge
                 path={edgePath}
                 markerEnd={markerEnd}
                 style={{
                   ...style,
                   stroke: isSelected ? '#f59e0b' : strokeColor,
                   strokeWidth: isSelected ? 4 : 3,
                   animation: 'none',
                   strokeDasharray: 'none',
                 }}
               />
            )}
          </>
        )}
      </g>
      {/* Delete button on selection */}
      {isSelected && (
        <g>
          <foreignObject
            width={40}
            height={40}
            x={(sourceX + targetX) / 2 - 20}
            y={(sourceY + targetY) / 2 - 20}
            style={{ overflow: 'visible' }}
          >
            <div
              className="w-8 h-8 bg-destructive hover:bg-destructive/90 text-destructive-foreground rounded-full shadow-lg flex items-center justify-center cursor-pointer border-2 border-card transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                removeEdge(id);
                setSelectedEdgeId(null);
              }}
              title="Delete connection"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </div>
          </foreignObject>
        </g>
      )}
      {showMenu && typeof document !== 'undefined' && createPortal(
        <>
          <div className="fixed inset-0 z-[9998]" onClick={() => setShowMenu(false)} onContextMenu={(e) => { e.preventDefault(); setShowMenu(false); }} />
          <div className="fixed z-[9999] bg-popover rounded-lg shadow-xl border border-border py-1 min-w-[160px] text-xs animate-in fade-in zoom-in-95" style={{ left: menuPos.x, top: menuPos.y }}>
            <button className="w-full text-left px-3 py-1.5 hover:bg-destructive/10 text-destructive flex items-center gap-2" onClick={() => { setShowMenu(false); removeEdge(id); setSelectedEdgeId(null); }}>
              <span className="w-4 text-center">🗑</span>Delete Connection
            </button>
          </div>
        </>,
        document.body
      )}
    </>
  );
}
