import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore } from './useProjectStore';
import { useGraphStore } from './useGraphStore';
import type { Graph, NodeInstance, Project } from '../types/graph';

const EMPTY: Graph = { nodes: [], edges: [], uiControls: [] };

function mkNode(id: string): NodeInstance {
  return {
    id, type: 'math.add', position: { x: 0, y: 0 },
    inputs: [], outputs: [], params: {},
  };
}

class MemoryStorage {
  map = new Map<string, string>();
  failSet = false;
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) {
    if (this.failSet) throw new Error('QuotaExceededError');
    this.map.set(k, v);
  }
  removeItem(k: string) { this.map.delete(k); }
}

let storage: MemoryStorage;
let confirmMock: ReturnType<typeof vi.fn>;
let alertMock: ReturnType<typeof vi.fn>;
let listeners: Map<string, () => void>;

beforeEach(() => {
  storage = new MemoryStorage();
  confirmMock = vi.fn(() => true);
  alertMock = vi.fn();
  listeners = new Map();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', {
    confirm: confirmMock,
    alert: alertMock,
    addEventListener: vi.fn((type: string, fn: () => void) => listeners.set(type, fn)),
    removeEventListener: vi.fn((type: string) => listeners.delete(type)),
  });
  useProjectStore.setState({ vis: [], activeViId: null });
  useGraphStore.setState({ nodes: [], edges: [], uiControls: [] });
  useGraphStore.getState().setDocumentKey(`test-${Math.random()}`);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function seedProject(vis: Project['vis'], activeViId: string | null) {
  useProjectStore.setState({ vis, activeViId });
}

describe('closeVI uses the live graph', () => {
  it('confirms before discarding edits not yet synced to the snapshot', () => {
    // Snapshot is empty (fresh VI), but the live graph has a node.
    seedProject([{ id: 'v1', name: 'Untitled 1', graph: structuredClone(EMPTY) }], 'v1');
    useGraphStore.setState({ nodes: [mkNode('a')], edges: [], uiControls: [] });

    confirmMock.mockReturnValue(false);
    useProjectStore.getState().closeVI('v1');
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(useProjectStore.getState().vis).toHaveLength(1);
    expect(useProjectStore.getState().vis[0].id).toBe('v1');

    confirmMock.mockReturnValue(true);
    useProjectStore.getState().closeVI('v1');
    // Last VI closed → a fresh Untitled VI takes its place.
    const vis = useProjectStore.getState().vis;
    expect(vis).toHaveLength(1);
    expect(vis[0].id).not.toBe('v1');
    expect(vis[0].name).toBe('Untitled 1');
    expect(useProjectStore.getState().activeViId).toBe(vis[0].id);
    expect(useGraphStore.getState().nodes).toHaveLength(0);
  });

  it('does not false-confirm when the live graph was emptied', () => {
    // Snapshot has content, live graph is empty.
    const graph: Graph = { nodes: [mkNode('a')], edges: [], uiControls: [] };
    seedProject([{ id: 'v1', name: 'Untitled 1', graph }], 'v1');
    useGraphStore.setState({ nodes: [], edges: [], uiControls: [] });

    useProjectStore.getState().closeVI('v1');
    expect(confirmMock).not.toHaveBeenCalled();
    expect(useProjectStore.getState().vis).toHaveLength(1); // fresh VI
    expect(useProjectStore.getState().vis[0].id).not.toBe('v1');
  });
});

describe('zero-VI state', () => {
  it('initProject with stored empty vis creates a fresh Untitled VI', () => {
    storage.setItem('webg-project', JSON.stringify({ version: 2, vis: [], activeViId: null }));
    useProjectStore.getState().initProject();
    const { vis, activeViId } = useProjectStore.getState();
    expect(vis).toHaveLength(1);
    expect(vis[0].name).toBe('Untitled 1');
    expect(activeViId).toBe(vis[0].id);
  });
});

describe('corrupt storage backup', () => {
  it('backs up raw bytes before falling back to the example', () => {
    storage.setItem('webg-project', 'garbage{{{');
    useProjectStore.getState().initProject();
    expect(storage.getItem('webg-project-backup')).toBe('garbage{{{');
    expect(useProjectStore.getState().vis).toHaveLength(1);
  });
});

describe('renameVI uniqueness', () => {
  it('numbers colliding names, leaves own name alone', () => {
    seedProject([
      { id: 'v1', name: 'Alpha', graph: structuredClone(EMPTY) },
      { id: 'v2', name: 'Beta', graph: structuredClone(EMPTY) },
    ], 'v1');
    useProjectStore.getState().renameVI('v2', 'Alpha');
    expect(useProjectStore.getState().vis.map(v => v.name)).toEqual(['Alpha', 'Alpha 2']);
    useProjectStore.getState().renameVI('v1', 'Alpha');
    expect(useProjectStore.getState().vis.map(v => v.name)).toEqual(['Alpha', 'Alpha 2']);
  });
});

describe('loadProject', () => {
  it('drops undo stacks so Ctrl+Z cannot undo the import', () => {
    seedProject([{ id: 'v1', name: 'Untitled 1', graph: structuredClone(EMPTY) }], 'v1');
    useGraphStore.getState().setDocumentKey('v1');
    useGraphStore.getState().addNode(mkNode('a'));
    expect(useGraphStore.getState().canUndo()).toBe(true);

    // Re-import an export with the same VI id.
    useProjectStore.getState().loadProject({
      version: 2,
      vis: [{ id: 'v1', name: 'Untitled 1', graph: structuredClone(EMPTY) }],
      activeViId: 'v1',
    });
    expect(useGraphStore.getState().canUndo()).toBe(false);
    expect(useGraphStore.getState().nodes).toHaveLength(0);
  });

  it('regenerates duplicate VI ids', () => {
    useProjectStore.getState().loadProject({
      version: 2,
      vis: [
        { id: 'dup', name: 'One', graph: structuredClone(EMPTY) },
        { id: 'dup', name: 'Two', graph: structuredClone(EMPTY) },
      ],
      activeViId: 'dup',
    });
    const ids = useProjectStore.getState().vis.map(v => v.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toBe('dup');
  });

  it('rejects malformed nodes with a clear error', () => {
    const bad = {
      version: 2,
      vis: [{
        id: 'v1', name: 'Bad',
        graph: { nodes: [{ id: 'a', type: 'math.add' }], edges: [], uiControls: [] },
      }],
      activeViId: 'v1',
    } as unknown as Project;
    expect(() => useProjectStore.getState().loadProject(bad)).toThrow(/Invalid project data/);
  });
});

describe('autosave', () => {
  it('flushes on pagehide and cleans up listeners', () => {
    seedProject([{ id: 'v1', name: 'Untitled 1', graph: structuredClone(EMPTY) }], 'v1');
    const stop = useProjectStore.getState().startAutoSave();
    expect(listeners.has('pagehide')).toBe(true);
    expect(listeners.has('beforeunload')).toBe(true);

    listeners.get('pagehide')!();
    expect(storage.getItem('webg-project')).toContain('Untitled 1');

    stop();
    expect(listeners.size).toBe(0);
  });

  it('alerts once when storage writes keep failing', () => {
    seedProject([{ id: 'v1', name: 'Untitled 1', graph: structuredClone(EMPTY) }], 'v1');
    storage.failSet = true;
    useProjectStore.getState().saveToStorage();
    useProjectStore.getState().saveToStorage();
    expect(alertMock).toHaveBeenCalledTimes(1);
  });
});
