import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findDropTarget, resolveNodeOverlaps, validateConnection } from './GraphEditor';
import { useGraphStore } from '../../store/useGraphStore';
import type { NodeInstance } from '../../types/graph';

function node(
  id: string,
  type: string,
  x = 0,
  y = 0,
  extra: Partial<NodeInstance> = {},
): NodeInstance {
  return {
    id, type, position: { x, y }, inputs: [], outputs: [], params: {}, ...extra,
  };
}

describe('findDropTarget', () => {
  it('picks the innermost structure by depth, not smallest area', () => {
    // Inner frame manually enlarged beyond its parent: area would pick the
    // parent, depth must pick the inner frame.
    const outer = node('outer', 'structure.forLoop', 0, 0, { width: 300, height: 200 });
    const inner = node('inner', 'structure.whileLoop', -50, -50, {
      parent: 'outer', width: 500, height: 400,
    });
    const dragged = node('drag', 'math.add', 100, 100);
    const all = [outer, inner, dragged];
    expect(findDropTarget(all, 150, 100, 'drag')?.id).toBe('inner');
  });

  it('breaks ties between overlapping siblings by render order (later on top)', () => {
    const first = node('first', 'structure.forLoop', 0, 0, { width: 300, height: 200 });
    const second = node('second', 'structure.whileLoop', 50, 0, { width: 300, height: 200 });
    const dragged = node('drag', 'math.add', 100, 100);
    expect(findDropTarget([first, second, dragged], 150, 100, 'drag')?.id).toBe('second');
    expect(findDropTarget([second, first, dragged], 150, 100, 'drag')?.id).toBe('first');
  });

  it('excludes structures inside an inactive Case branch', () => {
    const caseNode = node('case1', 'structure.case', 0, 0, {
      width: 500, height: 300, params: { activeCase: 'true', cases: ['true', 'false'] },
    });
    const hiddenWhile = node('while1', 'structure.whileLoop', 100, 50, {
      parent: 'case1', caseId: 'false', width: 200, height: 200,
    });
    const dragged = node('drag', 'math.add', 150, 100);
    const all = [caseNode, hiddenWhile, dragged];
    // Center is over the hidden While; the visible Case must adopt instead.
    expect(findDropTarget(all, 200, 150, 'drag')?.id).toBe('case1');
  });

  it('excludes the dragged structure and its descendants', () => {
    const outer = node('outer', 'structure.forLoop', 0, 0, { width: 500, height: 300 });
    const inner = node('inner', 'structure.whileLoop', 50, 50, {
      parent: 'outer', width: 200, height: 200,
    });
    expect(findDropTarget([outer, inner], 150, 150, 'outer')).toBeNull();
    expect(findDropTarget([outer, inner], 150, 150, 'inner')?.id).toBe('outer');
  });

  it('returns null outside every structure', () => {
    const frame = node('f', 'structure.forLoop', 0, 0, { width: 300, height: 200 });
    expect(findDropTarget([frame], 400, 100, 'drag')).toBeNull();
  });
});

describe('validateConnection', () => {
  const add = node('add1', 'math.add');
  const boolConst = node('bool1', 'source.boolean');
  const numConst = node('num1', 'source.number');

  it('flags registry type mismatches', () => {
    const m = validateConnection(boolConst, add, 'value', 'A', [boolConst, add], []);
    expect(m?.sourceType).toBe('boolean');
    expect(m?.targetType).toBe('number');
  });

  it('accepts matching registry types', () => {
    expect(validateConnection(numConst, add, 'value', 'A', [numConst, add], [])).toBeNull();
  });

  it('uses terminal instance port types (registry says any)', () => {
    const boolTerminal = node('term1', 'io.terminal', 0, 0, {
      outputs: [{ id: 'output', name: 'output', type: 'boolean', direction: 'output' }],
    });
    const m = validateConnection(boolTerminal, add, 'output', 'A', [boolTerminal, add], []);
    expect(m?.sourceType).toBe('boolean');
    expect(m?.targetType).toBe('number');

    const numTerminal = node('term2', 'io.terminal', 0, 0, {
      outputs: [{ id: 'output', name: 'output', type: 'number', direction: 'output' }],
    });
    expect(validateConnection(numTerminal, add, 'output', 'A', [numTerminal, add], [])).toBeNull();
  });

  it('traces through a non-indexing tunnel to the real source type', () => {
    const loop = node('loop1', 'structure.whileLoop', 0, 0, { width: 400, height: 300 });
    const tunnel = node('tun1', 'io.tunnel', 384, 100, {
      parent: 'loop1', params: { indexing: false },
    });
    const edges = [{
      id: 'e1', sourceNode: 'bool1', sourcePort: 'value',
      targetNode: 'tun1', targetPort: 'input',
    }];
    const all = [loop, tunnel, boolConst, add];
    const m = validateConnection(tunnel, add, 'output', 'A', all, edges);
    expect(m?.sourceType).toBe('boolean');
  });

  it('leaves indexing tunnels unchecked (array-ness changes at the border)', () => {
    const loop = node('loop1', 'structure.forLoop', 0, 0, { width: 400, height: 300 });
    const tunnel = node('tun1', 'io.tunnel', 384, 100, {
      parent: 'loop1', params: { indexing: true },
    });
    const edges = [{
      id: 'e1', sourceNode: 'bool1', sourcePort: 'value',
      targetNode: 'tun1', targetPort: 'input',
    }];
    const all = [loop, tunnel, boolConst, add];
    expect(validateConnection(tunnel, add, 'output', 'A', all, edges)).toBeNull();
  });

  it('traces a target tunnel through to what it feeds', () => {
    const loop = node('loop1', 'structure.whileLoop', 0, 0, { width: 400, height: 300 });
    const tunnel = node('tun1', 'io.tunnel', 0, 100, {
      parent: 'loop1', params: { indexing: false },
    });
    const edges = [{
      id: 'e1', sourceNode: 'tun1', sourcePort: 'output',
      targetNode: 'add1', targetPort: 'A',
    }];
    const all = [loop, tunnel, boolConst, add];
    const m = validateConnection(boolConst, tunnel, 'value', 'input', all, edges);
    expect(m?.sourceType).toBe('boolean');
    expect(m?.targetType).toBe('number');
  });
});

describe('resolveNodeOverlaps', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useGraphStore.setState({ nodes: [], edges: [], uiControls: [] });
    useGraphStore.getState().setDocumentKey(`test-${Math.random()}`);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setNodes(nodes: NodeInstance[]) {
    useGraphStore.setState({ nodes, edges: [], uiControls: [] });
  }
  function posOf(id: string) {
    return useGraphStore.getState().nodes.find(n => n.id === id)?.position;
  }

  it('moves the placed node out of overlap, not the other node', () => {
    setNodes([
      node('a', 'math.add', 0, 0),
      node('b', 'math.add', 10, 10),
    ]);
    resolveNodeOverlaps('b');
    vi.advanceTimersByTime(60);
    expect(posOf('a')).toEqual({ x: 0, y: 0 });
    // b pushed clear of a (120x60 rects): right by 130 or down by 70 —
    // smaller push is down.
    expect(posOf('b')).toEqual({ x: 10, y: 70 });
  });

  it('never moves a structure, even when the placed node overlaps it', () => {
    setNodes([
      node('frame', 'structure.forLoop', 0, 0, { width: 320, height: 220 }),
      node('b', 'math.add', 300, 200),
    ]);
    resolveNodeOverlaps('b');
    vi.advanceTimersByTime(60);
    expect(posOf('frame')).toEqual({ x: 0, y: 0 });
    expect(posOf('b')).not.toEqual({ x: 300, y: 200 });
  });

  it('does nothing when the placed node is a structure', () => {
    setNodes([
      node('a', 'math.add', 0, 0),
      node('frame', 'structure.forLoop', 10, 10, { width: 320, height: 220 }),
    ]);
    resolveNodeOverlaps('frame');
    vi.advanceTimersByTime(60);
    expect(posOf('a')).toEqual({ x: 0, y: 0 });
    expect(posOf('frame')).toEqual({ x: 10, y: 10 });
  });

  it('clamps the placed node inside its parent instead of ejecting it', () => {
    setNodes([
      node('frame', 'structure.forLoop', 0, 0, { width: 320, height: 220 }),
      node('a', 'math.add', 180, 140, { parent: 'frame' }),
      node('b', 'math.add', 190, 150, { parent: 'frame' }),
    ]);
    resolveNodeOverlaps('b');
    vi.advanceTimersByTime(60);
    const pos = posOf('b')!;
    // Still inside the 320x220 frame (120x60 node).
    expect(pos.x).toBeGreaterThanOrEqual(0);
    expect(pos.x).toBeLessThanOrEqual(200);
    expect(pos.y).toBeGreaterThanOrEqual(0);
    expect(pos.y).toBeLessThanOrEqual(160);
    expect(posOf('a')).toEqual({ x: 180, y: 140 });
  });

  it('skips the pass if the graph changed before the timer fired (undo)', () => {
    setNodes([
      node('a', 'math.add', 0, 0),
      node('b', 'math.add', 10, 10),
    ]);
    resolveNodeOverlaps('b');
    // Simulate an undo/edit replacing the nodes array within 50ms.
    setNodes([
      node('a', 'math.add', 0, 0),
      node('b', 'math.add', 10, 10),
    ]);
    vi.advanceTimersByTime(60);
    expect(posOf('b')).toEqual({ x: 10, y: 10 });
  });

  it('writes no history entry of its own', () => {
    setNodes([
      node('a', 'math.add', 0, 0),
      node('b', 'math.add', 10, 10),
    ]);
    expect(useGraphStore.getState().canUndo()).toBe(false);
    resolveNodeOverlaps('b');
    vi.advanceTimersByTime(60);
    expect(posOf('b')).not.toEqual({ x: 10, y: 10 });
    expect(useGraphStore.getState().canUndo()).toBe(false);
  });
});
