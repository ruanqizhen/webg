import { create } from 'zustand';
import type { Edge, Graph, NodeInstance, UIControl } from '../types/graph';
import { NodeRegistry } from '../engine/registry';
import { generateId, deepClone } from '../lib/utils';
import { useTypeErrorStore } from './useTypeErrorStore';

interface GraphState extends Graph {
  addNode: (node: NodeInstance) => void;
  updateNode: (id: string, updates: Partial<NodeInstance>, skipHistory?: boolean) => void;
  removeNode: (id: string) => void;
  removeNodes: (ids: string[]) => void;

  addEdge: (edge: Edge) => void;
  removeEdge: (id: string) => void;
  removeEdges: (ids: string[]) => void;

  addUIControl: (control: UIControl, terminalNode: NodeInstance) => void;
  updateUIControl: (id: string, updates: Partial<UIControl>, skipHistory?: boolean) => void;
  removeUIControl: (id: string) => void;

  clearGraph: () => void;

  // File operations
  loadGraph: (graph: Graph, skipHistory?: boolean) => void;
  exportGraph: () => Graph;

  // Multi-VI: undo/redo stacks are keyed by document. The project store
  // sets the key on tab switch so each VI keeps its own history.
  setDocumentKey: (key: string) => void;
  dropDocumentHistory: (key: string) => void;

  // Copy/Paste
  copyNode: (nodeId: string) => void;
  pasteNode: (position: { x: number; y: number }) => { nodeId: string | null; controlId: string | null };
  copyNodes: (nodeIds: string[]) => void;
  pasteNodes: (position: { x: number; y: number }) => { nodeIds: string[]; controlIds: string[] };
  getClipboard: () => { node: NodeInstance | null; control: UIControl | null } | null;

  // History for Undo/Redo
  pushHistory: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
}

// History stack limits
const MAX_HISTORY = 50;

export const useGraphStore = create<GraphState>((set, get) => {
  // Clipboard for copy/paste
  let clipboard: { node: NodeInstance | null; control: UIControl | null } | null = null;
  // Multi-node clipboard for subgraph copy
  let multiClipboard: { nodes: NodeInstance[]; edges: Edge[]; uiControls: UIControl[] } | null = null;

  // History stacks for undo/redo, keyed by document (one VI = one key).
  let historyStacks: Record<string, Graph[]> = {};
  let redoStacks: Record<string, Graph[]> = {};
  let currentDocKey = '';

  const saveToHistory = () => {
    const state = get();
    const snapshot: Graph = deepClone({
      nodes: state.nodes,
      edges: state.edges,
      uiControls: state.uiControls
    });
    const stack = (historyStacks[currentDocKey] ??= []);
    stack.push(snapshot);
    if (stack.length > MAX_HISTORY) {
      stack.shift();
    }
    redoStacks[currentDocKey] = []; // Clear redo stack on new action
  };

  // All node ids a deletion takes with it: the roots, every descendant,
  // and the partner of any shift register caught in the set (an SR pair
  // is one logical unit — deleting a structure that holds one side must
  // not orphan the other). Iterates to a fixpoint because a partner's
  // subtree can itself contain further SRs.
  const collectRemovalSet = (nodes: NodeInstance[], rootIds: string[]): Set<string> => {
    const idsToRemove = new Set<string>();
    const collectDescendants = (parentId: string) => {
      if (idsToRemove.has(parentId)) return;
      idsToRemove.add(parentId);
      for (const n of nodes) {
        if (n.parent === parentId) collectDescendants(n.id);
      }
    };
    for (const id of rootIds) collectDescendants(id);
    let grew = true;
    while (grew) {
      grew = false;
      for (const id of [...idsToRemove]) {
        const node = nodes.find(n => n.id === id);
        if (node?.type === 'io.shiftRegister' && node.params?.pairId) {
          const pairNode = nodes.find(n =>
            n.id !== id &&
            n.type === 'io.shiftRegister' &&
            n.params?.pairId === node.params.pairId
          );
          if (pairNode && !idsToRemove.has(pairNode.id)) {
            collectDescendants(pairNode.id);
            grew = true;
          }
        }
      }
    }
    return idsToRemove;
  };

  return {
    nodes: [],
    edges: [],
    uiControls: [],

    addNode: (node) => {
      saveToHistory();
      set((state) => ({ nodes: [...state.nodes, { ...node, id: node.id || generateId() }] }));
    },

    updateNode: (id, updates, skipHistory) => {
      if (!skipHistory) saveToHistory();
      set((state) => ({
        nodes: state.nodes.map(n => n.id === id ? { ...n, ...updates } : n)
      }));
    },

    removeNode: (id) => {
      saveToHistory();
      // Clear type errors involving this node
      try { useTypeErrorStore.getState().removeByNode(id); } catch {}
      set((state) => {
        const idsToRemove = collectRemovalSet(state.nodes, [id]);
        const nodes = state.nodes.filter(n => !idsToRemove.has(n.id));
        const edges = state.edges.filter(e => !idsToRemove.has(e.sourceNode) && !idsToRemove.has(e.targetNode));
        const uiControls = state.uiControls.filter(c => !idsToRemove.has(c.bindingNodeId));
        return { nodes, edges, uiControls };
      });
      // Also clear errors for descendant nodes (best effort)
      try {
        const st = useGraphStore.getState();
        // After removal, clear any remaining errors that reference now-missing nodes
        const errStore = useTypeErrorStore.getState();
        // We already cleared for root id, now also clear for any that may still reference it (already done via removeByNode for root, but descendants may still have errors)
        // To be safe, we clear all errors where source or target no longer exists
        const existingNodeIds = new Set(st.nodes.map(n => n.id));
        errStore.errors.slice().forEach(e => {
          if (!existingNodeIds.has(e.sourceNode) || !existingNodeIds.has(e.targetNode)) {
            errStore.removeByNode(e.sourceNode);
            errStore.removeByNode(e.targetNode);
          }
        });
      } catch {}
    },

    // Batch remove — single history entry (fixes B19/B23 multi-history)
    removeNodes: (ids: string[]) => {
      if (ids.length === 0) return;
      saveToHistory();
      ids.forEach(id => { try { useTypeErrorStore.getState().removeByNode(id); } catch {} });
      set((state) => {
        const idsToRemove = collectRemovalSet(state.nodes, ids);
        const nodes = state.nodes.filter(n => !idsToRemove.has(n.id));
        const edges = state.edges.filter(e => !idsToRemove.has(e.sourceNode) && !idsToRemove.has(e.targetNode));
        const uiControls = state.uiControls.filter(c => !idsToRemove.has(c.bindingNodeId));
        return { nodes, edges, uiControls };
      });
    },

    addEdge: (newEdge) => {
      saveToHistory();
      set((state) => {
        const sourceNode = state.nodes.find(n => n.id === newEdge.sourceNode);
        const targetNode = state.nodes.find(n => n.id === newEdge.targetNode);

        const filteredEdges = state.edges.filter(e => {
          if (e.targetNode === newEdge.targetNode && e.targetPort === newEdge.targetPort) {
             const tNode = state.nodes.find(n => n.id === newEdge.targetNode);
             if (tNode?.type === 'io.tunnel') {
                const pNode = state.nodes.find(n => n.id === tNode.parent);
                if (pNode?.type === 'structure.case') {
                   // Preserve connections from OTHER branches. Replace if from the SAME branch.
                   const eNode = state.nodes.find(n => n.id === e.sourceNode);
                   if (eNode?.caseId === sourceNode?.caseId) {
                       return false; 
                   }
                   return true;
                }
             }
             return false;
          }
          return true;
        });

        const isInternalPort = (nodeType: string, portName: string, direction: 'input' | 'output'): boolean => {
          const def = NodeRegistry[nodeType];
          if (!def) return false;
          const port = direction === 'input' 
             ? def.inputs.find((p: any) => p.name === portName)
             : def.outputs.find((p: any) => p.name === portName);
          return !!port?.isInternal;
        };

        // Ancestor structure ids, innermost first. A wire needs a tunnel
        // at every structure boundary it crosses: exiting each source
        // ancestor the target doesn't share, then entering each target
        // ancestor the source doesn't share. (The old code only looked
        // at the immediate parents, so a wire out of a doubly-nested
        // structure crossed the outer frame with no tunnel there.)
        const ancestorChain = (node: NodeInstance): string[] => {
          const chain: string[] = [];
          const seen = new Set<string>([node.id]);
          let cur = node.parent;
          while (cur && !seen.has(cur)) {
            seen.add(cur);
            chain.push(cur);
            cur = state.nodes.find(n => n.id === cur)?.parent;
          }
          return chain;
        };

        // Internal structure ports (loop i, while stop, …) wire straight
        // to children of that structure — no tunnel.
        const isInternalWire = !!sourceNode && !!targetNode && (
          (sourceNode.id === targetNode.parent && isInternalPort(sourceNode.type, newEdge.sourcePort, 'output')) ||
          (targetNode.id === sourceNode.parent && isInternalPort(targetNode.type, newEdge.targetPort, 'input'))
        );

        const sourceChain = sourceNode ? ancestorChain(sourceNode) : [];
        const targetChain = targetNode ? ancestorChain(targetNode) : [];
        // Exit tunnels in wire order: innermost frame first.
        const exitBoundaries = sourceChain.filter(id => !targetChain.includes(id));
        // Entry tunnels in wire order: outermost frame first.
        const entryBoundaries = targetChain.filter(id => !sourceChain.includes(id)).reverse();
        const crossesBoundary = !isInternalWire && (exitBoundaries.length > 0 || entryBoundaries.length > 0);

        if (sourceNode && targetNode && crossesBoundary) {
          const getGlobalPos = (n: any) => {
             let x = n.position?.x || 0;
             let y = n.position?.y || 0;
             let currentP = n.parent;
             while (currentP) {
                const parentNode = state.nodes.find(p => p.id === currentP);
                if (parentNode) {
                   x += parentNode.position?.x || 0;
                   y += parentNode.position?.y || 0;
                   currentP = parentNode.parent;
                } else break;
             }
             return { x, y };
          };

          const sGlobal = getGlobalPos(sourceNode);
          const tGlobal = getGlobalPos(targetNode);
          sGlobal.x += sourceNode.width || 60;
          sGlobal.y += 20;
          tGlobal.y += 20;

          const spawnTunnel = (parentId: string, isInput: boolean) => {
            const pStruct = state.nodes.find(n => n.id === parentId);
            let spawnX = 0;
            let spawnY = 50;
            if (pStruct) {
              const structGlobal = getGlobalPos(pStruct);
              const borderX = isInput ? structGlobal.x : structGlobal.x + (pStruct.width || 300);
              const dx = tGlobal.x - sGlobal.x;
              const dy = tGlobal.y - sGlobal.y;
              let intersectYGlobal = sGlobal.y;
              if (Math.abs(dx) > 1) {
                intersectYGlobal = sGlobal.y + dy * ((borderX - sGlobal.x) / dx);
              }
              const localSpawnY = intersectYGlobal - structGlobal.y - 8;
              spawnX = isInput ? 0 : (pStruct.width || 300) - 16;
              spawnY = Math.max(0, Math.min((pStruct.height || 200) - 16, localSpawnY));
            }
            // Auto-enable indexing: For Loop defaults to true (LabVIEW), While Loop defaults to false
            const isForLoop = pStruct?.type === 'structure.forLoop';
            const isWhileLoop = pStruct?.type === 'structure.whileLoop';
            const indexingDefault = isForLoop ? true : isWhileLoop ? false : undefined;
            const tunnelId = generateId();
            const tunnelNode: NodeInstance = {
              id: tunnelId,
              type: 'io.tunnel',
              position: { x: spawnX, y: spawnY },
              parent: parentId,
              inputs: [],
              outputs: [],
              params: indexingDefault !== undefined ? { indexing: indexingDefault } : {}
            };
            return { tunnelId, tunnelNode };
          };

          // One tunnel per crossed boundary, chained in wire order:
          // source → exit tunnels (inner→outer) → entry tunnels
          // (outer→inner) → target. One-level cases produce exactly the
          // single tunnel (or exit+entry pair) the old code produced.
          const tunnels = [
            ...exitBoundaries.map(parentId => spawnTunnel(parentId, false)),
            ...entryBoundaries.map(parentId => spawnTunnel(parentId, true)),
          ];
          const chainEdges: Edge[] = [];
          let prevNode = newEdge.sourceNode;
          let prevPort = newEdge.sourcePort;
          for (const t of tunnels) {
            chainEdges.push({
              id: `e_${prevNode}_${prevPort}-${t.tunnelId}_input`,
              sourceNode: prevNode,
              sourcePort: prevPort,
              targetNode: t.tunnelId,
              targetPort: 'input'
            });
            prevNode = t.tunnelId;
            prevPort = 'output';
          }
          chainEdges.push({
            id: `e_${prevNode}_${prevPort}-${newEdge.targetNode}_${newEdge.targetPort}`,
            sourceNode: prevNode,
            sourcePort: prevPort,
            targetNode: newEdge.targetNode,
            targetPort: newEdge.targetPort
          });
          return {
            nodes: [...state.nodes, ...tunnels.map(t => t.tunnelNode)],
            edges: [...filteredEdges, ...chainEdges]
          };
        }

        return { edges: [...filteredEdges, newEdge] };
      });
    },

    removeEdge: (id) => {
      saveToHistory();
      set((state) => {
        const edge = state.edges.find(e => e.id === id);
        if (edge) {
          try { useTypeErrorStore.getState().removeError(edge.targetNode, edge.targetPort, edge.sourceNode, edge.sourcePort); } catch {}
        }
        return { edges: state.edges.filter(e => e.id !== id) };
      });
    },

    removeEdges: (ids: string[]) => {
      if (ids.length === 0) return;
      saveToHistory();
      set((state) => {
        const toRemove = state.edges.filter(e => ids.includes(e.id));
        toRemove.forEach(e => { try { useTypeErrorStore.getState().removeError(e.targetNode, e.targetPort, e.sourceNode, e.sourcePort); } catch {} });
        return { edges: state.edges.filter(e => !ids.includes(e.id)) };
      });
    },

    addUIControl: (control, terminalNode) => {
      saveToHistory();
      set((state) => ({
        uiControls: [...state.uiControls, control],
        nodes: [...state.nodes, terminalNode]
      }));
    },

    updateUIControl: (id, updates, skipHistory) => {
      if (!skipHistory) saveToHistory();
      set((state) => ({
        uiControls: state.uiControls.map(c => c.id === id ? { ...c, ...updates } : c)
      }));
    },

    removeUIControl: (id) => {
      saveToHistory();
      set((state) => {
        const control = state.uiControls.find(c => c.id === id);
        const uiControls = state.uiControls.filter(c => c.id !== id);
        let nodes = state.nodes;
        let edges = state.edges;
        if (control) {
          nodes = nodes.filter(n => n.id !== control.bindingNodeId);
          edges = edges.filter(e => e.sourceNode !== control.bindingNodeId && e.targetNode !== control.bindingNodeId);
        }
        return { uiControls, nodes, edges };
      });
    },

    clearGraph: () => {
      saveToHistory();
      try { useTypeErrorStore.getState().clear(); } catch {}
      set({ nodes: [], edges: [], uiControls: [] });
    },

    exportGraph: () => {
      const state = get();
      return {
        nodes: state.nodes,
        edges: state.edges,
        uiControls: state.uiControls
      };
    },

    loadGraph: (graph: Graph, skipHistory = false) => {
      if (!graph || typeof graph !== 'object') {
        throw new Error('Invalid graph data: expected an object');
      }
      if (!Array.isArray(graph.nodes)) {
        throw new Error('Invalid graph data: nodes must be an array');
      }
      if (!Array.isArray(graph.edges)) {
        throw new Error('Invalid graph data: edges must be an array');
      }
      if (!Array.isArray(graph.uiControls)) {
        throw new Error('Invalid graph data: uiControls must be an array');
      }
      // Tab switches and file/project loads pass skipHistory: the graph
      // being replaced must not land in the new document's undo stack.
      if (!skipHistory) saveToHistory();
      try { useTypeErrorStore.getState().clear(); } catch {}
      set({
        nodes: graph.nodes,
        edges: graph.edges,
        uiControls: graph.uiControls
      });
    },

    copyNode: (nodeId) => {
      const state = get();
      const node = state.nodes.find(n => n.id === nodeId);
      if (!node) return;
      // A structure copied alone must bring its contents — route through
      // the multi-node clipboard, which expands to all descendants.
      if (state.nodes.some(n => n.parent === nodeId)) {
        get().copyNodes([nodeId]);
        return;
      }
      const control = state.uiControls.find(c => c.bindingNodeId === nodeId);
      clipboard = {
        node: { ...node, id: '', position: { x: 0, y: 0 } },
        control: control ? { ...control, id: '', bindingNodeId: '' } : null
      };
      // Paste prefers the multi clipboard; a stale one would shadow this copy.
      multiClipboard = null;
    },

    pasteNode: (position) => {
      if (!clipboard || !clipboard.node) {
        return { nodeId: null, controlId: null };
      }

      const newNodeId = generateId();
      const newControlId = clipboard.control ? generateId() : null;

      const newNode: NodeInstance = {
        ...clipboard.node,
        id: newNodeId,
        position: { ...position },
        inputs: [...clipboard.node.inputs],
        outputs: [...clipboard.node.outputs],
        // A lone pasted node lands at top level: its old parent/caseId
        // belong to the source structure (possibly in another VI, where
        // the parent id dangles), and a copied shift register must not
        // share its pairId with the original.
        parent: undefined,
        caseId: undefined,
        params: {
          ...clipboard.node.params,
          ...(clipboard.node.params?.pairId ? { pairId: generateId() } : {}),
        }
      };

      // Save history once and perform both operations together
      saveToHistory();
      
      if (clipboard.control && newControlId) {
        const newControl: UIControl = {
          ...clipboard.control,
          id: newControlId,
          bindingNodeId: newNodeId,
          x: position.x - 100,
          y: position.y
        };
        set((state) => ({
          nodes: [...state.nodes, newNode],
          uiControls: [...state.uiControls, newControl]
        }));
      } else {
        set((state) => ({ nodes: [...state.nodes, newNode] }));
      }

      return { nodeId: newNodeId, controlId: newControlId };
    },

    getClipboard: () => clipboard,

    copyNodes: (nodeIds: string[]) => {
      const state = get();
      // Expand the selection to all descendants: copying a structure
      // alone must bring its contents, not paste an empty frame.
      const selectedIds = new Set<string>();
      const collect = (id: string) => {
        if (selectedIds.has(id)) return;
        selectedIds.add(id);
        for (const n of state.nodes) {
          if (n.parent === id) collect(n.id);
        }
      };
      for (const id of nodeIds) {
        if (state.nodes.some(n => n.id === id)) collect(id);
      }
      const subNodes = state.nodes.filter(n => selectedIds.has(n.id));
      const subEdges = state.edges.filter(e => selectedIds.has(e.sourceNode) && selectedIds.has(e.targetNode));
      const subControls = state.uiControls.filter(c => selectedIds.has(c.bindingNodeId));

      if (subNodes.length > 0) {
        // Preserve original IDs — pasteNodes will remap them to new IDs
        multiClipboard = {
          nodes: subNodes.map(n => deepClone(n)),
          edges: subEdges.map(e => deepClone(e)),
          uiControls: subControls.map(c => deepClone(c)),
        };
        // Paste prefers this clipboard; drop any stale single copy.
        clipboard = null;
      }
    },

    pasteNodes: (position) => {
      if (multiClipboard && multiClipboard.nodes.length > 0) {
        const idMap = new Map<string, string>();
        const pairMap = new Map<string, string>();
        const newNodes: NodeInstance[] = [];
        const newControls: UIControl[] = [];
        const clipboardIds = new Set(multiClipboard.nodes.map(n => n.id));
        // Nodes whose parent is also being pasted keep their relative
        // position inside the pasted frame; only nodes landing at top
        // level (no parent, or parent left behind in the source) get
        // the paste offset. The old offset math mixed relative and
        // absolute coordinates and shifted children inside their frame.
        const topLevel = multiClipboard.nodes.filter(n => !n.parent || !clipboardIds.has(n.parent));
        const offsetBase = topLevel.length > 0 ? topLevel : multiClipboard.nodes;
        const minX = Math.min(...offsetBase.map(n => n.position?.x ?? 0));
        const minY = Math.min(...offsetBase.map(n => n.position?.y ?? 0));
        const offsetX = position.x - minX;
        const offsetY = position.y - minY;

        saveToHistory();

        for (const n of multiClipboard.nodes) {
          const newId = generateId();
          idMap.set(n.id, newId);
        }
        for (const n of multiClipboard.nodes) {
          const mappedParent = n.parent ? idMap.get(n.parent) : undefined;
          // Shift-register pairs get a fresh shared pairId; a lone SR
          // gets its own so it can never collide with the original.
          let params = { ...n.params };
          if (n.params?.pairId) {
            if (!pairMap.has(n.params.pairId)) pairMap.set(n.params.pairId, generateId());
            params = { ...params, pairId: pairMap.get(n.params.pairId) };
          }
          newNodes.push({
            ...n,
            id: idMap.get(n.id)!,
            inputs: [...n.inputs],
            outputs: [...n.outputs],
            params,
            // Remap ownership through the id map. A parent that wasn't
            // copied (e.g. pasting into another VI) would dangle, so
            // the node becomes top-level and loses its case branch.
            parent: mappedParent,
            caseId: mappedParent ? n.caseId : undefined,
            position: mappedParent
              ? { ...(n.position ?? { x: 0, y: 0 }) }
              : {
                  x: (n.position?.x ?? 0) + offsetX,
                  y: (n.position?.y ?? 0) + offsetY,
                },
          });
        }

        for (const c of multiClipboard.uiControls) {
          const mappedBindingId = idMap.get(c.bindingNodeId);
          // Only create control if its terminal node was also in the clipboard
          if (!mappedBindingId) continue;
          newControls.push({ ...c, id: generateId(), bindingNodeId: mappedBindingId });
        }

        // Only rebuild edges whose both endpoints were in the clipboard
        const newEdges: Edge[] = [];
        for (const e of multiClipboard.edges) {
          const srcId = idMap.get(e.sourceNode);
          const tgtId = idMap.get(e.targetNode);
          if (!srcId || !tgtId) continue;
          newEdges.push({
            ...e,
            id: generateId(),
            sourceNode: srcId,
            targetNode: tgtId,
          });
        }

        set(state => ({
          nodes: [...state.nodes, ...newNodes],
          edges: [...state.edges, ...newEdges],
          uiControls: [...state.uiControls, ...newControls],
        }));

        return { nodeIds: newNodes.map(n => n.id), controlIds: newControls.map(c => c.id) };
      }

      if (clipboard?.node) {
        const result = get().pasteNode(position);
        return {
          nodeIds: result.nodeId ? [result.nodeId] : [],
          controlIds: result.controlId ? [result.controlId] : [],
        };
      }

      return { nodeIds: [], controlIds: [] };
    },

    pushHistory: () => saveToHistory(),

    undo: () => {
      const historyStack = historyStacks[currentDocKey] ?? [];
      if (historyStack.length === 0) return;

      const state = get();
      const currentState: Graph = deepClone({
        nodes: state.nodes,
        edges: state.edges,
        uiControls: state.uiControls
      });
      (redoStacks[currentDocKey] ??= []).push(currentState);

      const previousState = historyStack.pop();
      if (previousState) {
        set({
          nodes: previousState.nodes,
          edges: previousState.edges,
          uiControls: previousState.uiControls
        });
      }
    },

    redo: () => {
      const redoStack = redoStacks[currentDocKey] ?? [];
      if (redoStack.length === 0) return;

      const state = get();
      const currentState: Graph = deepClone({
        nodes: state.nodes,
        edges: state.edges,
        uiControls: state.uiControls
      });
      (historyStacks[currentDocKey] ??= []).push(currentState);

      const nextState = redoStack.pop();
      if (nextState) {
        set({
          nodes: nextState.nodes,
          edges: nextState.edges,
          uiControls: nextState.uiControls
        });
      }
    },

    canUndo: () => (historyStacks[currentDocKey] ?? []).length > 0,

    canRedo: () => (redoStacks[currentDocKey] ?? []).length > 0,

    setDocumentKey: (key: string) => {
      currentDocKey = key;
    },

    dropDocumentHistory: (key: string) => {
      delete historyStacks[key];
      delete redoStacks[key];
    },
    
  };
});
