import { beforeEach, describe, expect, it } from 'vitest';
import { useUIStore } from './useUIStore';

describe('useUIStore selection semantics', () => {
  beforeEach(() => {
    useUIStore.getState().clearSelection();
  });

  it('selecting nodes clears edge and control selection', () => {
    const ui = useUIStore.getState();
    ui.setSelectedEdgeId('e1');
    ui.setSelectedNodeIds(['n1', 'n2']);
    const s = useUIStore.getState();
    expect(s.selectedNodeIds).toEqual(['n1', 'n2']);
    expect(s.selectedEdgeId).toBeNull();
    expect(s.selectedControlId).toBeNull();
  });

  it('deselecting nodes does not clear a fresh edge selection', () => {
    // ReactFlow reports node/edge selection as independent streams:
    // clicking an edge sends edge-select and node-deselect, in either
    // order. The deselect must not wipe the edge selection.
    const ui = useUIStore.getState();
    ui.setSelectedNodeIds(['n1']);
    ui.setSelectedEdgeId('e1');
    ui.setSelectedNodeIds([]);
    const s = useUIStore.getState();
    expect(s.selectedEdgeId).toBe('e1');
    expect(s.selectedNodeIds).toEqual([]);
  });

  it('deselecting an edge does not clear a fresh node selection', () => {
    const ui = useUIStore.getState();
    ui.setSelectedEdgeId('e1');
    ui.setSelectedNodeIds(['n1']);
    ui.setSelectedEdgeId(null);
    const s = useUIStore.getState();
    expect(s.selectedNodeIds).toEqual(['n1']);
    expect(s.selectedNodeId).toBe('n1');
    expect(s.selectedEdgeId).toBeNull();
  });

  it('deselecting a control does not clear node selection', () => {
    const ui = useUIStore.getState();
    ui.setSelectedControlId('c1');
    ui.setSelectedNodeId('n1');
    ui.setSelectedControlId(null);
    expect(useUIStore.getState().selectedNodeId).toBe('n1');
  });

  it('setSelectedNodeId(null) clears only node selection', () => {
    const ui = useUIStore.getState();
    ui.setSelectedEdgeId('e1');
    ui.setSelectedNodeId(null);
    expect(useUIStore.getState().selectedEdgeId).toBe('e1');
  });

  it('addSelectedNodeId toggles and keeps mutual exclusion when non-empty', () => {
    const ui = useUIStore.getState();
    ui.setSelectedEdgeId('e1');
    ui.addSelectedNodeId('n1');
    let s = useUIStore.getState();
    expect(s.selectedNodeIds).toEqual(['n1']);
    expect(s.selectedEdgeId).toBeNull();
    ui.addSelectedNodeId('n2');
    expect(useUIStore.getState().selectedNodeIds).toEqual(['n1', 'n2']);
    expect(useUIStore.getState().selectedNodeId).toBeNull();
    ui.addSelectedNodeId('n1');
    s = useUIStore.getState();
    expect(s.selectedNodeIds).toEqual(['n2']);
    expect(s.selectedNodeId).toBe('n2');
  });

  it('clearSelection clears everything', () => {
    const ui = useUIStore.getState();
    ui.setSelectedNodeIds(['n1']);
    ui.clearSelection();
    const s = useUIStore.getState();
    expect(s.selectedNodeId).toBeNull();
    expect(s.selectedNodeIds).toEqual([]);
    expect(s.selectedEdgeId).toBeNull();
    expect(s.selectedControlId).toBeNull();
  });
});
