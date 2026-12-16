import { beforeEach, describe, expect, it } from 'vitest';
import { growStructureToFit } from './structureFit';
import { useGraphStore } from '../store/useGraphStore';
import type { NodeInstance } from '../types/graph';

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

describe('growStructureToFit', () => {
  beforeEach(() => {
    useGraphStore.setState({ nodes: [], edges: [], uiControls: [] });
    useGraphStore.getState().setDocumentKey(`test-${Math.random()}`);
  });

  function posOf(id: string) {
    return useGraphStore.getState().nodes.find(n => n.id === id)?.position;
  }
  function sizeOf(id: string) {
    const n = useGraphStore.getState().nodes.find(nd => nd.id === id);
    return { width: n?.width, height: n?.height };
  }

  it('re-pins left tunnels to x=0 after leftward growth', () => {
    useGraphStore.setState({
      nodes: [
        node('frame', 'structure.whileLoop', 100, 100, { width: 320, height: 220 }),
        node('tunL', 'io.tunnel', 0, 80, { parent: 'frame', params: { indexing: false } }),
        node('tunR', 'io.tunnel', 304, 80, { parent: 'frame', params: { indexing: false } }),
        node('child', 'math.add', 40, 40, { parent: 'frame' }),
      ],
      edges: [],
      uiControls: [],
    });
    // Adopted node pokes out the left edge: frame must grow left by
    // DROP_PAD - (-40) = 56.
    growStructureToFit('frame', [{ x: -40, y: 40, w: 120, h: 60 }]);

    expect(posOf('frame')).toEqual({ x: 44, y: 100 });
    expect(sizeOf('frame').width).toBe(376);
    // Left tunnel glued to the new left border, not floating 56px inside.
    expect(posOf('tunL')).toEqual({ x: 0, y: 80 });
    // Right tunnel glued to the new right border.
    expect(posOf('tunR')).toEqual({ x: 360, y: 80 });
    // Plain children shift with the frame so they stay visually put.
    expect(posOf('child')).toEqual({ x: 96, y: 40 });
  });

  it('re-pins shift registers by side after growth', () => {
    useGraphStore.setState({
      nodes: [
        node('frame', 'structure.forLoop', 0, 0, { width: 320, height: 220 }),
        node('srL', 'io.shiftRegister', 0, 180, { parent: 'frame', params: { side: 'left', pairId: 'p' } }),
        node('srR', 'io.shiftRegister', 304, 180, { parent: 'frame', params: { side: 'right', pairId: 'p' } }),
      ],
      edges: [],
      uiControls: [],
    });
    // Grow right/bottom only.
    growStructureToFit('frame', [{ x: 280, y: 190, w: 120, h: 60 }]);

    expect(sizeOf('frame')).toEqual({ width: 416, height: 266 });
    expect(posOf('srL')).toEqual({ x: 0, y: 180 });
    expect(posOf('srR')).toEqual({ x: 400, y: 180 });
  });

  it('is a no-op when everything already fits', () => {
    useGraphStore.setState({
      nodes: [
        node('frame', 'structure.whileLoop', 0, 0, { width: 320, height: 220 }),
        node('child', 'math.add', 40, 40, { parent: 'frame' }),
      ],
      edges: [],
      uiControls: [],
    });
    const before = useGraphStore.getState().nodes;
    expect(growStructureToFit('frame', [{ x: 40, y: 40, w: 120, h: 60 }])).toBe(false);
    expect(useGraphStore.getState().nodes).toBe(before);
  });
});
