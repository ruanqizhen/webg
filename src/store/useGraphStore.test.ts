import { beforeEach, describe, expect, it } from 'vitest';
import { useGraphStore } from './useGraphStore';
import { useTypeErrorStore } from './useTypeErrorStore';
import type { NodeInstance } from '../types/graph';

let seq = 0;
function mkNode(partial: Partial<NodeInstance> & { type: string }): NodeInstance {
  seq += 1;
  return {
    id: `n${seq}`,
    position: { x: 0, y: 0 },
    inputs: [],
    outputs: [],
    params: {},
    ...partial,
  };
}

function addNode(type = 'math.add', partial: Partial<NodeInstance> = {}): NodeInstance {
  return mkNode({
    type,
    inputs: [
      { id: 'A', name: 'A', type: 'number', direction: 'input' },
      { id: 'B', name: 'B', type: 'number', direction: 'input' },
    ],
    outputs: [{ id: 'result', name: 'result', type: 'number', direction: 'output' }],
    ...partial,
  });
}

function structure(type: string, partial: Partial<NodeInstance> = {}): NodeInstance {
  return mkNode({ type, width: 400, height: 300, ...partial });
}

function setGraph(nodes: NodeInstance[], edges: { id: string; sourceNode: string; sourcePort: string; targetNode: string; targetPort: string }[] = []) {
  useGraphStore.setState({ nodes, edges, uiControls: [] });
}

beforeEach(() => {
  seq = 0;
  useGraphStore.setState({ nodes: [], edges: [], uiControls: [] });
  useGraphStore.getState().setDocumentKey(`test-${Math.random()}`);
  useTypeErrorStore.getState().clear();
});

describe('copy/paste remapping', () => {
  it('pasting a structure brings descendants, remapped to the new frame', () => {
    const outer = structure('structure.whileLoop', { position: { x: 100, y: 100 } });
    const child = addNode('math.add', { parent: outer.id, position: { x: 30, y: 40 } });
    const inner = structure('structure.forLoop', { parent: outer.id, position: { x: 150, y: 60 } });
    const grandchild = addNode('math.add', { parent: inner.id, position: { x: 20, y: 25 } });
    setGraph([outer, child, inner, grandchild], [
      { id: 'e1', sourceNode: child.id, sourcePort: 'result', targetNode: grandchild.id, targetPort: 'A' },
    ]);

    // Copy only the structure: descendants must come along.
    useGraphStore.getState().copyNodes([outer.id]);
    const { nodeIds } = useGraphStore.getState().pasteNodes({ x: 500, y: 500 });

    expect(nodeIds).toHaveLength(4);
    const nodes = useGraphStore.getState().nodes;
    const pasted = nodes.filter(n => nodeIds.includes(n.id));
    const newOuter = pasted.find(n => n.type === 'structure.whileLoop')!;
    const newInner = pasted.find(n => n.type === 'structure.forLoop')!;
    const adds = pasted.filter(n => n.type === 'math.add');
    const newChild = adds.find(n => n.parent === newOuter.id)!;
    const newGrandchild = adds.find(n => n.parent === newInner.id)!;

    // Fresh ids everywhere; ownership remapped to the pasted frames,
    // not left pointing at the originals.
    for (const n of pasted) {
      expect([outer.id, child.id, inner.id, grandchild.id]).not.toContain(n.id);
    }
    expect(newInner.parent).toBe(newOuter.id);
    // Top-level pasted node lands at the paste point; children keep
    // their relative positions inside the frame.
    expect(newOuter.position).toEqual({ x: 500, y: 500 });
    expect(newChild.position).toEqual({ x: 30, y: 40 });
    expect(newInner.position).toEqual({ x: 150, y: 60 });
    expect(newGrandchild.position).toEqual({ x: 20, y: 25 });
    // Internal edge remapped to the pasted endpoints.
    const pastedEdges = useGraphStore.getState().edges.filter(e => e.id !== 'e1');
    expect(pastedEdges).toHaveLength(1);
    expect(pastedEdges[0].sourceNode).toBe(newChild.id);
    expect(pastedEdges[0].targetNode).toBe(newGrandchild.id);
  });

  it('copyNode on a structure also includes descendants', () => {
    const frame = structure('structure.whileLoop', { position: { x: 0, y: 0 } });
    const child = addNode('math.add', { parent: frame.id, position: { x: 10, y: 10 } });
    setGraph([frame, child]);

    useGraphStore.getState().copyNode(frame.id);
    const { nodeIds } = useGraphStore.getState().pasteNodes({ x: 300, y: 300 });

    expect(nodeIds).toHaveLength(2);
    const pasted = useGraphStore.getState().nodes.filter(n => nodeIds.includes(n.id));
    const newFrame = pasted.find(n => n.type === 'structure.whileLoop')!;
    const newChild = pasted.find(n => n.type === 'math.add')!;
    expect(newChild.parent).toBe(newFrame.id);
  });

  it('pasting a node copied from inside a structure drops the dangling parent', () => {
    const frame = structure('structure.case', { position: { x: 0, y: 0 } });
    const child = addNode('math.add', { parent: frame.id, caseId: 'true', position: { x: 40, y: 50 } });
    setGraph([frame, child]);

    // Copy just the child, then paste into an empty graph (another VI):
    // the parent id does not exist there and must not dangle.
    useGraphStore.getState().copyNodes([child.id]);
    setGraph([]);
    const { nodeIds } = useGraphStore.getState().pasteNodes({ x: 200, y: 200 });

    expect(nodeIds).toHaveLength(1);
    const pasted = useGraphStore.getState().nodes[0];
    expect(pasted.parent).toBeUndefined();
    expect(pasted.caseId).toBeUndefined();
    expect(pasted.position).toEqual({ x: 200, y: 200 });
  });

  it('copied shift-register pair shares a fresh pairId; a lone SR gets its own', () => {
    const loop = structure('structure.whileLoop', { position: { x: 0, y: 0 } });
    const left = mkNode({ type: 'io.shiftRegister', parent: loop.id, position: { x: 0, y: 50 }, params: { pairId: 'pair-1', side: 'left' } });
    const right = mkNode({ type: 'io.shiftRegister', parent: loop.id, position: { x: 384, y: 50 }, params: { pairId: 'pair-1', side: 'right' } });
    setGraph([loop, left, right]);

    useGraphStore.getState().copyNodes([loop.id]);
    const { nodeIds } = useGraphStore.getState().pasteNodes({ x: 600, y: 0 });
    const pastedSRs = useGraphStore.getState().nodes.filter(n => nodeIds.includes(n.id) && n.type === 'io.shiftRegister');
    expect(pastedSRs).toHaveLength(2);
    expect(pastedSRs[0].params.pairId).toBe(pastedSRs[1].params.pairId);
    expect(pastedSRs[0].params.pairId).not.toBe('pair-1');

    // Lone SR: fresh pairId so deleting it can't take the original pair.
    useGraphStore.getState().copyNodes([left.id]);
    const lone = useGraphStore.getState().pasteNodes({ x: 0, y: 600 });
    const loneNode = useGraphStore.getState().nodes.find(n => n.id === lone.nodeIds[0])!;
    expect(loneNode.params.pairId).not.toBe('pair-1');
    expect(loneNode.parent).toBeUndefined();
  });
});

describe('removeNode shift-register pairing', () => {
  it('deleting a structure holding one SR also removes the partner outside', () => {
    const frame = structure('structure.whileLoop', { position: { x: 0, y: 0 } });
    const inside = mkNode({ type: 'io.shiftRegister', parent: frame.id, position: { x: 0, y: 50 }, params: { pairId: 'pair-9', side: 'left' } });
    const outside = mkNode({ type: 'io.shiftRegister', position: { x: 500, y: 50 }, params: { pairId: 'pair-9', side: 'right' } });
    const bystander = addNode('math.add', { position: { x: 700, y: 50 } });
    setGraph([frame, inside, outside, bystander]);

    useGraphStore.getState().removeNode(frame.id);

    const remaining = useGraphStore.getState().nodes.map(n => n.id);
    expect(remaining).toEqual([bystander.id]);
  });
});

describe('addEdge nested tunnels', () => {
  function tunnels() {
    return useGraphStore.getState().nodes.filter(n => n.type === 'io.tunnel');
  }
  function wire(from: string, to: string) {
    useGraphStore.getState().addEdge({
      id: `e-${from}-${to}`,
      sourceNode: from, sourcePort: 'result',
      targetNode: to, targetPort: 'A',
    });
  }
  /** Node ids along the wire chain starting at `from`, following output edges. */
  function chainFrom(from: string): string[] {
    const edges = useGraphStore.getState().edges;
    const chain = [from];
    let cur = from;
    for (let guard = 0; guard < 20; guard++) {
      const next = edges.find(e => e.sourceNode === cur);
      if (!next) break;
      chain.push(next.targetNode);
      cur = next.targetNode;
    }
    return chain;
  }

  it('inner → outside spawns a tunnel at every crossed boundary', () => {
    const outer = structure('structure.whileLoop', { position: { x: 0, y: 0 } });
    const inner = structure('structure.forLoop', { parent: outer.id, position: { x: 50, y: 50 } });
    const a = addNode('math.add', { parent: inner.id, position: { x: 60, y: 60 } });
    const b = addNode('math.add', { position: { x: 900, y: 60 } });
    setGraph([outer, inner, a, b]);

    wire(a.id, b.id);

    const ts = tunnels();
    expect(ts).toHaveLength(2);
    const chain = chainFrom(a.id);
    expect(chain).toHaveLength(4); // a → tunnel(inner) → tunnel(outer) → b
    expect(chain[3]).toBe(b.id);
    const byId = new Map(useGraphStore.getState().nodes.map(n => [n.id, n]));
    expect(byId.get(chain[1])!.parent).toBe(inner.id);
    expect(byId.get(chain[2])!.parent).toBe(outer.id);
    // Indexing defaults: For loop true, While loop false.
    expect(byId.get(chain[1])!.params.indexing).toBe(true);
    expect(byId.get(chain[2])!.params.indexing).toBe(false);
  });

  it('outside → inner spawns entry tunnels outermost first', () => {
    const outer = structure('structure.whileLoop', { position: { x: 0, y: 0 } });
    const inner = structure('structure.forLoop', { parent: outer.id, position: { x: 50, y: 50 } });
    const a = addNode('math.add', { position: { x: 900, y: 60 } });
    const b = addNode('math.add', { parent: inner.id, position: { x: 60, y: 60 } });
    setGraph([outer, inner, a, b]);

    wire(a.id, b.id);

    expect(tunnels()).toHaveLength(2);
    const chain = chainFrom(a.id);
    expect(chain).toHaveLength(4);
    expect(chain[3]).toBe(b.id);
    const byId = new Map(useGraphStore.getState().nodes.map(n => [n.id, n]));
    expect(byId.get(chain[1])!.parent).toBe(outer.id);
    expect(byId.get(chain[2])!.parent).toBe(inner.id);
  });

  it('sibling structures at depth chain exit and entry tunnels', () => {
    const outer1 = structure('structure.whileLoop', { position: { x: 0, y: 0 } });
    const inner1 = structure('structure.forLoop', { parent: outer1.id, position: { x: 50, y: 50 } });
    const a = addNode('math.add', { parent: inner1.id, position: { x: 60, y: 60 } });
    const outer2 = structure('structure.whileLoop', { position: { x: 1000, y: 0 } });
    const inner2 = structure('structure.forLoop', { parent: outer2.id, position: { x: 50, y: 50 } });
    const b = addNode('math.add', { parent: inner2.id, position: { x: 60, y: 60 } });
    setGraph([outer1, inner1, a, outer2, inner2, b]);

    wire(a.id, b.id);

    expect(tunnels()).toHaveLength(4);
    const chain = chainFrom(a.id);
    expect(chain).toHaveLength(6);
    expect(chain[5]).toBe(b.id);
    const byId = new Map(useGraphStore.getState().nodes.map(n => [n.id, n]));
    expect(chain.slice(1, 5).map(id => byId.get(id)!.parent)).toEqual(
      [inner1.id, outer1.id, outer2.id, inner2.id],
    );
  });

  it('one-level crossing still spawns exactly one tunnel (regression)', () => {
    const frame = structure('structure.whileLoop', { position: { x: 0, y: 0 } });
    const a = addNode('math.add', { parent: frame.id, position: { x: 60, y: 60 } });
    const b = addNode('math.add', { position: { x: 900, y: 60 } });
    setGraph([frame, a, b]);

    wire(a.id, b.id);

    expect(tunnels()).toHaveLength(1);
    expect(tunnels()[0].parent).toBe(frame.id);
    expect(chainFrom(a.id)).toHaveLength(3);
  });

  it('same-parent wire spawns no tunnel', () => {
    const frame = structure('structure.whileLoop', { position: { x: 0, y: 0 } });
    const a = addNode('math.add', { parent: frame.id, position: { x: 60, y: 60 } });
    const b = addNode('math.add', { parent: frame.id, position: { x: 200, y: 60 } });
    setGraph([frame, a, b]);

    wire(a.id, b.id);

    expect(tunnels()).toHaveLength(0);
    expect(useGraphStore.getState().edges).toHaveLength(1);
  });
});

describe('type errors keyed by full wire', () => {
  const err = (sourceNode: string) => ({
    sourceNode, sourcePort: 'result', sourceType: 'boolean',
    targetNode: 'tunnel1', targetPort: 'input', targetType: 'number',
    message: 'mismatch',
  });

  it('two Case branches into one tunnel keep separate errors', () => {
    const store = useTypeErrorStore.getState();
    store.addError(err('branchTrue'));
    store.addError(err('branchFalse'));
    expect(useTypeErrorStore.getState().errors).toHaveLength(2);

    // Removing one branch's error leaves the other.
    store.removeError('tunnel1', 'input', 'branchTrue', 'result');
    const errors = useTypeErrorStore.getState().errors;
    expect(errors).toHaveLength(1);
    expect(errors[0].sourceNode).toBe('branchFalse');
  });

  it('removeEdge clears only its own wire error', () => {
    const a = addNode('math.add', { position: { x: 0, y: 0 } });
    const b = addNode('math.add', { position: { x: 300, y: 0 } });
    setGraph([a, b], [
      { id: 'e1', sourceNode: a.id, sourcePort: 'result', targetNode: b.id, targetPort: 'A' },
    ]);
    const store = useTypeErrorStore.getState();
    store.addError({ ...err(a.id), targetNode: b.id, targetPort: 'A' });
    store.addError({ ...err('otherBranch'), targetNode: b.id, targetPort: 'A' });
    expect(useTypeErrorStore.getState().errors).toHaveLength(2);

    useGraphStore.getState().removeEdge('e1');

    const errors = useTypeErrorStore.getState().errors;
    expect(errors).toHaveLength(1);
    expect(errors[0].sourceNode).toBe('otherBranch');
  });
});
