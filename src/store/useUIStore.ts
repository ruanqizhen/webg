import { create } from 'zustand';

type ViewMode = 'ui' | 'logic';

interface UIState {
  viewMode: ViewMode;
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  selectedControlId: string | null;
  selectedEdgeId: string | null;
  // Structure currently hovered while dragging a node over it (LabVIEW-style
  // drop-target highlight). Transient UI state, never persisted.
  dropTargetStructureId: string | null;

  setDropTargetStructureId: (id: string | null) => void;
  setViewMode: (mode: ViewMode) => void;
  setSelectedNodeId: (id: string | null) => void;
  addSelectedNodeId: (id: string) => void;
  setSelectedNodeIds: (ids: string[]) => void;
  clearSelection: () => void;
  setSelectedControlId: (id: string | null) => void;
  setSelectedEdgeId: (id: string | null) => void;
}

// Selection mutual exclusion: selecting something (non-empty) clears the
// other kinds, but DEselecting (null / empty) only clears its own kind.
// ReactFlow reports node and edge selection as independent change streams,
// so a deselect arriving after the other kind was just selected must not
// wipe that fresh selection.
export const useUIStore = create<UIState>((set) => ({
  viewMode: 'logic',
  selectedNodeId: null,
  selectedNodeIds: [],
  selectedControlId: null,
  selectedEdgeId: null,
  dropTargetStructureId: null,

  setDropTargetStructureId: (id) => set({ dropTargetStructureId: id }),

  setViewMode: (mode) => set({ viewMode: mode }),

  setSelectedNodeId: (id) =>
    set((state) => {
      if (!id) {
        if (state.selectedNodeId === null && state.selectedNodeIds.length === 0) return state;
        return { ...state, selectedNodeId: null, selectedNodeIds: [] };
      }
      if (state.selectedNodeId === id && state.selectedNodeIds.length === 1) {
        return state;
      }
      return {
        ...state,
        selectedNodeId: id,
        selectedNodeIds: [id],
        selectedControlId: null,
        selectedEdgeId: null,
      };
    }),

  addSelectedNodeId: (id) =>
    set((state) => {
      const ids = state.selectedNodeIds.includes(id)
        ? state.selectedNodeIds.filter((i) => i !== id)
        : [...state.selectedNodeIds, id];
      return {
        selectedNodeIds: ids,
        selectedNodeId: ids.length === 1 ? ids[0] : null,
        // Only a non-empty result claims the selection from other kinds.
        ...(ids.length > 0 ? { selectedControlId: null, selectedEdgeId: null } : {}),
      };
    }),

  setSelectedNodeIds: (ids) =>
    set((state) => {
      // Skip update if the selection hasn't actually changed - prevents infinite loop
      if (
        ids.length === state.selectedNodeIds.length &&
        ids.every((id, i) => id === state.selectedNodeIds[i])
      ) {
        return state;
      }
      return {
        ...state,
        selectedNodeIds: ids,
        selectedNodeId: ids.length === 1 ? ids[0] : null,
        ...(ids.length > 0 ? { selectedControlId: null, selectedEdgeId: null } : {}),
      };
    }),

  clearSelection: () =>
    set({
      selectedNodeId: null,
      selectedNodeIds: [],
      selectedControlId: null,
      selectedEdgeId: null,
    }),

  setSelectedControlId: (id) =>
    set((state) =>
      id
        ? {
            selectedControlId: id,
            selectedNodeId: null,
            selectedNodeIds: [],
            selectedEdgeId: null,
          }
        : { ...state, selectedControlId: null },
    ),

  setSelectedEdgeId: (id) =>
    set((state) =>
      id
        ? {
            selectedEdgeId: id,
            selectedNodeId: null,
            selectedNodeIds: [],
            selectedControlId: null,
          }
        : { ...state, selectedEdgeId: null },
    ),
}));
