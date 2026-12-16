import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Handle, Position, type NodeProps } from 'reactflow';
import { useRuntimeStore } from '../../../store/useRuntimeStore';
import { useUIStore } from '../../../store/useUIStore';
import { useGraphStore } from '../../../store/useGraphStore';
import { NodeRegistry } from '../../../engine/registry';
import { getTypeColor } from '../../../lib/colors';
import { generateId } from '../../../lib/utils';

export function TunnelNode({ id, selected }: NodeProps) {
  const nodeState = useRuntimeStore(s => s.nodeState[id] || 'idle');
  const val = useRuntimeStore(s => s.portValues[`${id}_output`]);
  const setSelectedNodeId = useUIStore(s => s.setSelectedNodeId);
  const addSelectedNodeId = useUIStore(s => s.addSelectedNodeId);
  const updateNode = useGraphStore(s => s.updateNode);
  const addNode = useGraphStore(s => s.addNode);
  const removeNode = useGraphStore(s => s.removeNode);

  const [showMenu, setShowMenu] = useState(false);
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 });

  const node = useGraphStore(s => {
    for (const n of s.nodes) {
      if (n.id === id) return n;
    }
    return undefined;
  });
  const parentNode = useGraphStore(s => {
    if (!node) return undefined;
    const parentId = node.parent;
    if (!parentId) return undefined;
    for (const n of s.nodes) {
      if (n.id === parentId) return n;
    }
    return undefined;
  });
  const isInLoop = parentNode?.type === 'structure.forLoop' || parentNode?.type === 'structure.whileLoop';
  const isForLoop = parentNode?.type === 'structure.forLoop';

  const isShiftRegister = node?.type === 'io.shiftRegister';
  // LabVIEW: For Loop tunnels default indexing=true, While Loop default false
  const defaultIndexing = isInLoop ? (isForLoop ? true : false) : false;
  const isIndexing = isShiftRegister ? false : (node?.params?.indexing ?? defaultIndexing);
  const side = isShiftRegister ? (node?.params?.side || 'left') : 'left';
  const isLeft = side === 'left';

  // Derived as primitives inside selectors so unrelated graph changes
  // (drag ticks elsewhere) don't re-render every tunnel.
  const tunnelType = useGraphStore(s => {
    let currId = id;
    for (let i = 0; i < 50; i++) {
       const inEdge = s.edges.find(e => e.targetNode === currId);
       if (!inEdge) break;
       const srcNode = s.nodes.find(n => n.id === inEdge.sourceNode);
       if (!srcNode) break;
       if (srcNode.type !== 'io.tunnel' && srcNode.type !== 'io.shiftRegister') {
          const def = NodeRegistry[srcNode.type];
          const portDef = (srcNode.outputs || def?.outputs || []).find((p: { name: string; type: string }) => p.name === inEdge.sourcePort);
          if (srcNode.type === 'source.number' && srcNode.params?.numberType === 'integer') return 'integer';
          return portDef?.type || 'any';
       }
       currId = srcNode.id;
    }
    return 'any';
  });

  const bgColor = getTypeColor(tunnelType);

  const isFullyWired = useGraphStore(s => {
    const self = s.nodes.find(n => n.id === id);
    if (!self || self.type === 'io.shiftRegister' || !self.parent) return true;
    const pNode = s.nodes.find(n => n.id === self.parent);
    if (pNode?.type !== 'structure.case') return true;
    const tunnelInputEdges = s.edges.filter(e => e.targetNode === id);
    const isOutputTunnel = tunnelInputEdges.some(e => {
        const eNode = s.nodes.find(n => n.id === e.sourceNode);
        return eNode?.parent === pNode.id;
    });
    if (!isOutputTunnel) return true;
    const requiredCases = pNode.params?.cases || ['true', 'false'];
    const wiredCases = new Set<string>();
    tunnelInputEdges.forEach(e => {
       const eNode = s.nodes.find(n => n.id === e.sourceNode);
       if (eNode?.caseId) wiredCases.add(eNode.caseId);
    });
    return requiredCases.every((c: string) => wiredCases.has(c));
  });

  const handleContextMenu = (e: React.MouseEvent) => {
    // Case-structure tunnels get a menu too (Delete); indexing/shift
    // register options below stay loop-only.
    if (!isInLoop && parentNode?.type !== 'structure.case') return;
    e.preventDefault();
    e.stopPropagation();
    setMenuPos({ x: e.clientX, y: e.clientY });
    setShowMenu(true);
  };

  const toggleIndexing = () => {
    updateNode(id, { type: 'io.tunnel', params: { ...node?.params, indexing: !isIndexing } });
    setShowMenu(false);
  };

  const replaceWithShiftRegister = () => {
    setShowMenu(false);
    if (!parentNode) return;

    const pW = parentNode.width || 300;
    const isLeftEdge = (node?.position?.x ?? 0) < pW / 2;
    const pairId = generateId();

    // One history entry for the pair conversion.
    useGraphStore.getState().pushHistory();
    updateNode(id, {
      type: 'io.shiftRegister',
      params: { pairId, side: isLeftEdge ? 'left' : 'right' }
    }, true);

    // Spawn partner with unique id, pinned to the opposite border
    addNode({
      id: generateId(),
      type: 'io.shiftRegister',
      position: { x: isLeftEdge ? pW - 16 : 0, y: node?.position?.y || 0 },
      parent: node?.parent,
      inputs: [],
      outputs: [],
      params: { pairId, side: isLeftEdge ? 'right' : 'left' }
    }, true);
  };

  const revertToTunnel = () => {
    setShowMenu(false);

    // One history entry for the pair removal + conversion.
    useGraphStore.getState().pushHistory();

    // Find pair and delete it
    const pairId = node?.params?.pairId;
    if (pairId) {
      const pairNode = useGraphStore.getState().nodes.find(n =>
        n.parent === node?.parent &&
        n.type === 'io.shiftRegister' &&
        n.params?.pairId === pairId &&
        n.id !== id
      );
      if (pairNode) {
        removeNode(pairNode.id, true);
      }
    }

    // Convert back to a tunnel with the parent loop's indexing default
    // (For = indexing, While = non-indexing), not a hardcoded true.
    updateNode(id, {
      type: 'io.tunnel',
      params: { indexing: isForLoop }
    }, true);
  };

  const displayVal = val !== undefined ? (
    typeof val === 'number' ? (val % 1 !== 0 ? val.toFixed(1) : String(val)) : String(val)
  ) : '';

  return (
    <>
      <div
        className={`relative w-4 h-4 flex items-center justify-center rounded-[2px] cursor-pointer hover:scale-110 transition-transform ${isFullyWired ? 'shadow-[inset_0_1px_1px_rgba(255,255,255,0.4),0_1px_2px_rgba(0,0,0,0.3)]' : ''} ${selected ? 'ring-2 ring-ring ring-offset-1' : ''} ${nodeState === 'running' ? 'animate-pulse' : ''}`}
        style={isFullyWired ? { backgroundColor: bgColor, border: '1px solid hsl(var(--foreground) / 0.2)' } : { backgroundColor: 'hsl(var(--card))', border: `2px solid ${bgColor}` }}
        onClick={(e) => { e.stopPropagation(); if (e.shiftKey) addSelectedNodeId(id); else setSelectedNodeId(id); }}
        onContextMenu={handleContextMenu}
        title={isShiftRegister ? `Shift Register (${side}) ${displayVal}` : (displayVal !== '' ? displayVal : 'Tunnel')}
      >
        <Handle type="target" position={Position.Left} id="input" style={{ opacity: 0, width: 2, height: 2, left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }} />
        <Handle type="source" position={Position.Right} id="output" style={{ opacity: 0, width: 2, height: 2, right: '50%', top: '50%', transform: 'translate(50%, -50%)' }} />

        {isShiftRegister ? (
           <svg width="10" height="10" viewBox="0 0 10 10" className="pointer-events-none">
             <polygon points={isLeft ? "1,2 9,2 5,9" : "5,1 1,8 9,8"} fill={isFullyWired ? '#ffffff' : bgColor} />
           </svg>
        ) : (isIndexing && isInLoop) ? (
           <svg width="10" height="10" viewBox="0 0 12 12" className="pointer-events-none">
             <path d="M 4,2 L 2,2 L 2,10 L 4,10" fill="none" stroke={isFullyWired ? '#ffffff' : bgColor} strokeWidth="1.3" />
             <path d="M 8,2 L 10,2 L 10,10 L 8,10" fill="none" stroke={isFullyWired ? '#ffffff' : bgColor} strokeWidth="1.3" />
           </svg>
        ) : null}
      </div>

      {showMenu && typeof document !== 'undefined' && createPortal(
        <>
          <div className="fixed inset-0 z-[9998]" onClick={() => setShowMenu(false)} onContextMenu={(e) => { e.preventDefault(); setShowMenu(false); }} />
          <div className="fixed z-[9999] bg-popover rounded-lg shadow-xl border border-border py-1 min-w-[180px] text-xs animate-in fade-in zoom-in-95 duration-100" style={{ left: menuPos.x, top: menuPos.y }}>
            {!isShiftRegister && (
              <>
                {isInLoop && (
                  <>
                    <button className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground flex items-center gap-2 transition-colors" onClick={toggleIndexing}>
                      <span className="text-[11px] font-mono w-4">{isIndexing ? '■' : '[ ]'}</span>{isIndexing ? 'Disable Indexing' : 'Enable Indexing'}
                    </button>
                    <div className="h-px bg-border my-1 mx-2" />
                    <button className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground flex items-center gap-2 transition-colors" onClick={replaceWithShiftRegister}>
                      <span className="text-sm font-medium w-4 text-center">↻</span>Replace with Shift Register
                    </button>
                    <div className="h-px bg-border my-1 mx-2" />
                  </>
                )}
                <button className="w-full text-left px-3 py-1.5 hover:bg-destructive/10 text-destructive flex items-center gap-2" onClick={() => { setShowMenu(false); removeNode(id); }}>
                  <span className="w-4 text-center">🗑</span>Delete Tunnel
                </button>
              </>
            )}
            {isShiftRegister && (
              <>
                <button className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground flex items-center gap-2 transition-colors" onClick={revertToTunnel}>
                  <span className="text-sm font-medium text-primary w-4 text-center">■</span>Revert to Tunnel
                </button>
                <div className="h-px bg-border my-1 mx-2" />
                <button className="w-full text-left px-3 py-1.5 hover:bg-destructive/10 text-destructive flex items-center gap-2" onClick={() => { setShowMenu(false); removeNode(id); }}>
                  <span className="w-4 text-center">🗑</span>Delete Shift Register
                </button>
              </>
            )}
          </div>
        </>,
        document.body
      )}
    </>
  );
}
