import { create } from 'zustand';
import type { Graph, Project, VI } from '../types/graph';
import { useGraphStore } from './useGraphStore';
import { useUIStore } from './useUIStore';
import { useRuntimeStore } from './useRuntimeStore';
import { useTypeErrorStore } from './useTypeErrorStore';
import { generateId, deepClone } from '../lib/utils';
import { createExampleProject } from '../lib/exampleProject';

// Multi-VI project state. The graph store always holds exactly one VI —
// the active one. Switching tabs saves the active graph back into its VI
// and loads the next VI's graph, so every existing component (editor,
// front panel, execution, shortcuts) keeps working unchanged against a
// single graph.
//
// Persistence: localStorage keeps the whole project under the same key
// the single-graph version used. Version 1 data (a bare graph) is wrapped
// into a one-VI project on load.

const STORAGE_KEY = 'webg-project';
const AUTO_SAVE_INTERVAL = 30000; // 30 seconds
const PROJECT_VERSION = 2;

export const EMPTY_GRAPH: Graph = { nodes: [], edges: [], uiControls: [] };

interface ProjectState {
  vis: VI[];
  activeViId: string | null;

  /** First-run setup: restore the saved project, migrate v1 data, or start
   * with the example as a single VI. Idempotent (mount runs it twice in
   * dev strict mode). */
  initProject: () => void;
  createVI: () => void;
  /** Open a new tab with the given graph (e.g. an example). Existing VIs
   * are untouched; the new tab becomes active. Repeats get a numbered
   * name so tabs stay distinguishable. */
  openVI: (name: string, graph: Graph) => void;
  renameVI: (id: string, name: string) => void;
  closeVI: (id: string) => void;
  switchVI: (id: string) => void;

  /** Whole project for .webg export (active graph synced first). */
  exportProject: () => Project;
  /** Replace the whole project from an imported .webg file. */
  loadProject: (project: Project) => void;

  saveToStorage: () => void;
  startAutoSave: () => () => void;
}

const BACKUP_KEY = 'webg-project-backup';

// One storage-failure alert per session is enough.
let saveFailureAlerted = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Shape-check one graph; returns a human-readable problem or null.
 * The old check only verified the three arrays exist, so a hand-edited
 * or corrupted .webg with malformed nodes loaded "successfully" and
 * crashed later in rendering/execution. */
function graphProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'graph is not an object';
  const g = value as unknown as Graph;
  if (!Array.isArray(g.nodes)) return 'nodes must be an array';
  if (!Array.isArray(g.edges)) return 'edges must be an array';
  if (!Array.isArray(g.uiControls)) return 'uiControls must be an array';

  const nodeIds = new Set<string>();
  for (const n of g.nodes) {
    if (!isRecord(n)) return 'a node is not an object';
    if (typeof n.id !== 'string' || !n.id) return 'a node is missing its id';
    if (nodeIds.has(n.id)) return `duplicate node id "${n.id}"`;
    nodeIds.add(n.id);
    if (typeof n.type !== 'string' || !n.type) return `node "${n.id}" is missing its type`;
    if (!isRecord(n.position) || !isFiniteNumber(n.position.x) || !isFiniteNumber(n.position.y)) {
      return `node "${n.id}" has no valid position`;
    }
    if (!Array.isArray(n.inputs) || !Array.isArray(n.outputs)) {
      return `node "${n.id}" is missing its inputs/outputs arrays`;
    }
    for (const p of [...n.inputs, ...n.outputs]) {
      if (!isRecord(p) || typeof p.name !== 'string') return `node "${n.id}" has a malformed port`;
    }
    if (!isRecord(n.params)) return `node "${n.id}" is missing its params object`;
    if (n.parent !== undefined && typeof n.parent !== 'string') return `node "${n.id}" has a malformed parent`;
    if (n.caseId !== undefined && typeof n.caseId !== 'string') return `node "${n.id}" has a malformed caseId`;
  }
  for (const e of g.edges) {
    if (!isRecord(e) ||
        typeof e.id !== 'string' ||
        typeof e.sourceNode !== 'string' || typeof e.sourcePort !== 'string' ||
        typeof e.targetNode !== 'string' || typeof e.targetPort !== 'string') {
      return 'an edge is malformed';
    }
  }
  for (const c of g.uiControls) {
    if (!isRecord(c) ||
        typeof c.id !== 'string' || !c.id ||
        typeof c.type !== 'string' || !c.type ||
        typeof c.bindingNodeId !== 'string') {
      return 'a UI control is malformed';
    }
    if (c.direction !== undefined && c.direction !== 'control' && c.direction !== 'indicator') {
      return `UI control "${c.id}" has a malformed direction`;
    }
  }
  return null;
}

function isGraph(value: unknown): value is Graph {
  return graphProblem(value) === null;
}

/** Shape-check a whole project; returns a problem description or null. */
function projectProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'project is not an object';
  const p = value as unknown as Project;
  if (!Array.isArray(p.vis)) return 'vis must be an array';
  for (const v of p.vis) {
    if (!isRecord(v) || typeof v.id !== 'string' || !v.id || typeof v.name !== 'string') {
      return 'a VI is missing its id or name';
    }
    const problem = graphProblem(v.graph);
    if (problem) return `VI "${v.name}": ${problem}`;
  }
  return null;
}

function isProject(value: unknown): value is Project {
  return projectProblem(value) === null;
}

/** Regenerate duplicate VI ids (keeping the first occurrence). Two VIs
 * sharing an id corrupt sync/switch: the active graph gets written into
 * both, and switching always activates the first. */
function dedupeVIIds(vis: VI[]): VI[] {
  const seen = new Set<string>();
  return vis.map(v => {
    if (!seen.has(v.id)) {
      seen.add(v.id);
      return v;
    }
    const id = generateId();
    seen.add(id);
    return { ...v, id };
  });
}

/** Wrap a bare graph (v1 file or v1 storage) into a one-VI project. */
export function singleVIProject(graph: Graph, name: string): Project {
  const id = generateId();
  return {
    version: PROJECT_VERSION,
    vis: [{ id, name, graph: deepClone(graph) }],
    activeViId: id,
  };
}

function nextUntitledName(vis: VI[]): string {
  const taken = new Set(vis.map(v => v.name));
  let n = 1;
  while (taken.has(`Untitled ${n}`)) n++;
  return `Untitled ${n}`;
}

/** First free name for a new tab: the base itself, else "base 2", "base 3", … */
function uniqueVIName(vis: VI[], base: string): string {
  const taken = new Set(vis.map(v => v.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** Transient per-VI state that must not leak across tabs. */
function clearTransientState() {
  useUIStore.getState().clearSelection();
  useUIStore.getState().setDropTargetStructureId(null);
  useRuntimeStore.getState().resetRuntime();
  try { useTypeErrorStore.getState().clear(); } catch { /* ignore */ }
}

export const useProjectStore = create<ProjectState>((set, get) => {
  // Current in-memory graph written back into the active VI. The graph
  // store replaces its arrays on edit, but clone anyway: cheap insurance
  // against any in-place mutation sharing state between tabs.
  const syncActiveGraph = (): VI[] => {
    const { vis, activeViId } = get();
    if (!activeViId) return vis;
    const graph = deepClone(useGraphStore.getState().exportGraph());
    return vis.map(v => (v.id === activeViId ? { ...v, graph } : v));
  };

  // Shared tail of every activation: point the graph store at the VI,
  // load its graph without polluting its undo stack, and clear state
  // that belongs to the previous VI.
  const activate = (vis: VI[], activeViId: string | null) => {
    const graphStore = useGraphStore.getState();
    const target = vis.find(v => v.id === activeViId);
    set({ vis, activeViId: target ? target.id : null });
    if (target) {
      graphStore.setDocumentKey(target.id);
      graphStore.loadGraph(deepClone(target.graph), true);
    } else {
      graphStore.setDocumentKey('');
      graphStore.loadGraph(deepClone(EMPTY_GRAPH), true);
    }
    clearTransientState();
  };

  return {
    vis: [],
    activeViId: null,

    initProject: () => {
      if (get().vis.length > 0) return; // already initialized
      let vis: VI[];
      let activeViId: string | null;
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (isProject(parsed)) {
            vis = dedupeVIIds(parsed.vis);
            activeViId = vis.some(v => v.id === parsed.activeViId) ? parsed.activeViId : vis[0]?.id ?? null;
          } else if (parsed?.graph && isGraph(parsed.graph)) {
            // v1 storage: a single graph under { version, graph }.
            const wrapped = singleVIProject(parsed.graph, 'Untitled 1');
            vis = wrapped.vis;
            activeViId = wrapped.activeViId;
          } else {
            throw new Error('Unrecognized stored project');
          }
        } else {
          throw new Error('Nothing stored');
        }
      } catch {
        // Corrupt/unrecognized storage: preserve the raw bytes under a
        // backup key before falling back — the initial autosave would
        // otherwise overwrite the only copy within 2 seconds, making
        // manual recovery impossible.
        if (raw) {
          try { localStorage.setItem(BACKUP_KEY, raw); } catch { /* ignore */ }
        }
        // First visit (or corrupt storage): the wired temperature example
        // as a single VI, so Run does something meaningful.
        const wrapped = singleVIProject(createExampleProject(), 'Untitled 1');
        vis = wrapped.vis;
        activeViId = wrapped.activeViId;
      }
      if (vis.length === 0) {
        // Stored project with no VIs (e.g. the last tab was closed by an
        // older version): never boot into the zero-VI state, where the
        // canvas stays editable but edits never save.
        const id = generateId();
        vis = [{ id, name: nextUntitledName(vis), graph: deepClone(EMPTY_GRAPH) }];
        activeViId = id;
      }
      activate(vis, activeViId);
    },

    createVI: () => {
      const vis = syncActiveGraph();
      const id = generateId();
      const next: VI[] = [...vis, { id, name: nextUntitledName(vis), graph: deepClone(EMPTY_GRAPH) }];
      activate(next, id);
    },

    openVI: (name, graph) => {
      const vis = syncActiveGraph();
      const id = generateId();
      const next: VI[] = [...vis, { id, name: uniqueVIName(vis, name), graph: deepClone(graph) }];
      activate(next, id);
    },

    renameVI: (id, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      set(state => {
        // Keep tab names unique, same as openVI: two tabs with one name
        // are indistinguishable. Renaming to its own name is a no-op.
        const others = state.vis.filter(v => v.id !== id);
        const unique = uniqueVIName(others, trimmed);
        return { vis: state.vis.map(v => (v.id === id ? { ...v, name: unique } : v)) };
      });
    },

    closeVI: (id) => {
      const { activeViId } = get();
      // Sync first: the active VI's live graph is in the graph store,
      // its snapshot here may be up to 30s stale. Judging "has content"
      // from the snapshot let a freshly-edited VI close with no
      // confirmation (and false-confirmed an emptied one).
      const vis = syncActiveGraph();
      const idx = vis.findIndex(v => v.id === id);
      if (idx === -1) return;
      const target = vis[idx];
      const hasContent =
        target.graph.nodes.length > 0 || target.graph.edges.length > 0 || target.graph.uiControls.length > 0;
      if (hasContent && !window.confirm(`Close "${target.name}"? It will be removed from the project.`)) {
        set({ vis }); // keep the synced snapshot; nothing was closed
        return;
      }
      const nextVis = vis.filter(v => v.id !== id);
      useGraphStore.getState().dropDocumentHistory(id);
      if (nextVis.length === 0) {
        // Never leave the zero-VI state: the canvas would stay editable
        // but edits would never save and would vanish on the next
        // createVI. Closing the last tab opens a fresh Untitled VI.
        const freshId = generateId();
        const fresh: VI = { id: freshId, name: nextUntitledName(nextVis), graph: deepClone(EMPTY_GRAPH) };
        activate([fresh], freshId);
        return;
      }
      if (id !== activeViId) {
        // Closing a background tab leaves the active VI untouched.
        set({ vis: nextVis });
        return;
      }
      // Closing the active tab: prefer the tab to its right, else the last.
      const nextActive = nextVis[Math.min(idx, nextVis.length - 1)] ?? null;
      activate(nextVis, nextActive ? nextActive.id : null);
    },

    switchVI: (id) => {
      const { vis, activeViId } = get();
      if (id === activeViId) return;
      if (!vis.some(v => v.id === id)) return;
      // Save first: the active graph in the store is newer than the VI's
      // snapshot. (The graph being closed over is not synced — closing
      // discards it — but switching must preserve it.)
      activate(syncActiveGraph(), id);
    },

    exportProject: () => {
      const vis = syncActiveGraph();
      set({ vis });
      return { version: PROJECT_VERSION, vis: deepClone(vis), activeViId: get().activeViId };
    },

    loadProject: (project) => {
      const problem = projectProblem(project);
      if (problem) {
        throw new Error(`Invalid project data: ${problem}`);
      }
      if (project.vis.length === 0) {
        throw new Error('Invalid project data: expected at least one VI');
      }
      const vis = dedupeVIIds(deepClone(project.vis));
      const activeViId = vis.some(v => v.id === project.activeViId) ? project.activeViId : vis[0].id;
      // Drop undo/redo stacks of every replaced VI — and of incoming
      // ids, since re-importing your own export reuses the same ids and
      // Ctrl+Z would otherwise silently undo the import.
      const graphStore = useGraphStore.getState();
      for (const v of get().vis) graphStore.dropDocumentHistory(v.id);
      for (const v of vis) graphStore.dropDocumentHistory(v.id);
      activate(vis, activeViId);
    },

    saveToStorage: () => {
      try {
        const vis = syncActiveGraph();
        set({ vis });
        const data = {
          version: PROJECT_VERSION,
          timestamp: Date.now(),
          vis: get().vis,
          activeViId: get().activeViId,
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      } catch (err) {
        console.error('Failed to save to storage:', err);
        // Surface once per session: a full storage quota must not
        // silently eat work while the user believes autosave has it.
        if (!saveFailureAlerted) {
          saveFailureAlerted = true;
          try {
            window.alert('Warning: the project could not be saved to browser storage (it may be full). Use Save to export a .webg file so your work is not lost.');
          } catch { /* ignore */ }
        }
      }
    },

    startAutoSave: () => {
      const intervalId = setInterval(() => {
        get().saveToStorage();
      }, AUTO_SAVE_INTERVAL);

      // Initial save after 2 seconds
      const timeoutId = setTimeout(() => get().saveToStorage(), 2000);

      // Flush on tab close/hide: without this, edits made within the
      // 30s autosave window are lost when the tab closes.
      const flush = () => get().saveToStorage();
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('pagehide', flush);
        window.addEventListener('beforeunload', flush);
      }

      return () => {
        clearInterval(intervalId);
        clearTimeout(timeoutId);
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('pagehide', flush);
          window.removeEventListener('beforeunload', flush);
        }
      };
    },
  };
});
