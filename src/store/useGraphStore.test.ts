import { beforeEach, describe, expect, it } from 'vitest';
import { useGraphStore } from './useGraphStore';
import type { NodeInstance } from '../types/graph';

function node(id: string, type = 'math.add'): NodeInstance {
  return { id, type, position: { x: 0, y: 0 }, inputs: [], outputs: [], params: {} };
}

describe('useGraphStore skipHistory (additive params)', () => {
  beforeEach(() => {
    useGraphStore.setState({ nodes: [], edges: [], uiControls: [] });
    // Fresh document key = fresh undo stack per test.
    useGraphStore.getState().setDocumentKey(`test-${Math.random()}`);
  });

  it('addNode/removeNode write history by default, not with skipHistory', () => {
    const st = useGraphStore.getState();
    st.addNode(node('a'), true);
    expect(st.canUndo()).toBe(false);
    st.addNode(node('b'));
    expect(st.canUndo()).toBe(true);
    st.undo();
    expect(useGraphStore.getState().nodes.map(n => n.id)).toEqual(['a']);
    expect(st.canUndo()).toBe(false);
    st.removeNode('a', true);
    expect(useGraphStore.getState().nodes).toEqual([]);
    expect(st.canUndo()).toBe(false);
  });

  it('addEdge/removeEdge honor skipHistory', () => {
    const st = useGraphStore.getState();
    st.addNode(node('a'), true);
    st.addNode(node('b'), true);
    const edge = {
      id: 'e1', sourceNode: 'a', sourcePort: 'result',
      targetNode: 'b', targetPort: 'A',
    };
    st.addEdge(edge, true);
    expect(useGraphStore.getState().edges).toHaveLength(1);
    expect(st.canUndo()).toBe(false);
    st.removeEdge('e1', true);
    expect(useGraphStore.getState().edges).toEqual([]);
    expect(st.canUndo()).toBe(false);
    st.addEdge(edge);
    expect(st.canUndo()).toBe(true);
  });

  it('compound gesture = one undo step (push once, then skip)', () => {
    const st = useGraphStore.getState();
    st.addNode(node('a'), true);
    // e.g. tunnel -> shift register conversion
    st.pushHistory();
    st.updateNode('a', { type: 'io.shiftRegister' }, true);
    st.addNode(node('b', 'io.shiftRegister'), true);
    expect(useGraphStore.getState().nodes).toHaveLength(2);
    st.undo();
    const nodes = useGraphStore.getState().nodes;
    expect(nodes).toHaveLength(1);
    expect(nodes[0].type).toBe('math.add');
    expect(st.canUndo()).toBe(false);
  });
});
