import { useEffect, useRef } from 'react';
import { useGraphStore } from '../store/useGraphStore';
import { useUIStore } from '../store/useUIStore';
import { isHiddenByCase } from '../lib/nodeVisibility';

interface UseKeyboardShortcutsOptions {
  onZoomFit?: () => void;
  // Flow-coordinate base position for paste (e.g. viewport center).
  // Falls back to a fixed spot when not provided.
  getPastePosition?: () => { x: number; y: number } | null;
}

export function useKeyboardShortcuts(options: UseKeyboardShortcutsOptions = {}) {
  const selectedNodeIds = useUIStore((state) => state.selectedNodeIds);
  const onZoomFit = options.onZoomFit;
  const getPastePosition = options.getPastePosition;
  // Successive pastes step diagonally instead of stacking on one spot.
  const pasteStepRef = useRef(0);

  const copyNode = useGraphStore(s => s.copyNode);
  const copyNodes = useGraphStore(s => s.copyNodes);
  const pasteNodes = useGraphStore(s => s.pasteNodes);
  const undo = useGraphStore(s => s.undo);
  const redo = useGraphStore(s => s.redo);
  const canUndo = useGraphStore(s => s.canUndo);
  const canRedo = useGraphStore(s => s.canRedo);
  const removeEdge = useGraphStore(s => s.removeEdge);
  const removeUIControl = useGraphStore(s => s.removeUIControl);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable;

      if (isInput) {
        if (e.key !== 'Escape') return;
      }

      // Redo (Ctrl+Shift+Z or Ctrl+Y)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
        if (canRedo()) {
          e.preventDefault();
          redo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'y') {
        if (canRedo()) {
          e.preventDefault();
          redo();
        }
      // Undo (Ctrl+Z)
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) {
        if (canUndo()) {
          e.preventDefault();
          undo();
        }
      // Select All (Ctrl+A) - visible nodes only; selecting hidden Case
      // branch nodes would let Delete wipe a branch the user can't see
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
        if (!isInput) {
          e.preventDefault();
          const allNodes = useGraphStore.getState().nodes;
          const visibleIds = allNodes
            .filter((n) => !isHiddenByCase(allNodes, n))
            .map((n) => n.id);
          useUIStore.getState().setSelectedNodeIds(visibleIds);
        }
      // Copy (Ctrl+C) - supports multi-select
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
        if (!isInput && selectedNodeIds.length > 0) {
          e.preventDefault();
          if (selectedNodeIds.length === 1) {
            copyNode(selectedNodeIds[0]);
          } else {
            copyNodes(selectedNodeIds);
          }
        }
      // Paste (Ctrl+V) - at viewport center when available, stepping
      // diagonally on repeats, and select what was pasted
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'v') {
        e.preventDefault();
        const base = getPastePosition?.() ?? { x: 200, y: 200 };
        const step = pasteStepRef.current;
        pasteStepRef.current = (step + 1) % 8;
        const { nodeIds } = pasteNodes({ x: base.x + step * 24, y: base.y + step * 24 });
        if (nodeIds.length > 0) {
          useUIStore.getState().setSelectedNodeIds(nodeIds);
        }
      // Zoom Fit (Ctrl+0 or Ctrl+=)
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '0' || e.key === '=')) {
        e.preventDefault();
        onZoomFit?.();
      // Delete (Delete or Backspace). Owned here, not by ReactFlow
      // (deleteKeyCode is disabled in GraphEditor): RF fired edge removal
      // before node removal, so cancelling the structure confirm still
      // lost the wires. Here the confirm runs before anything is removed,
      // and removal is a single history entry.
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!isInput) {
          const ui = useUIStore.getState();
          if (ui.selectedControlId) {
            // Front-panel control (and its terminal)
            e.preventDefault();
            removeUIControl(ui.selectedControlId);
            ui.setSelectedControlId(null);
          } else if (ui.selectedNodeIds.length > 0) {
            e.preventDefault();
            const store = useGraphStore.getState();
            // Only visible nodes: a selection made before switching Case
            // branches must not silently delete the hidden branch.
            const ids = ui.selectedNodeIds.filter((id) => {
              const n = store.nodes.find((nd) => nd.id === id);
              return n && !isHiddenByCase(store.nodes, n);
            });
            if (ids.length === 0) {
              ui.clearSelection();
              return;
            }
            const structWithChildren = ids.filter((id) => {
              const n = store.nodes.find((nd) => nd.id === id);
              return (
                n &&
                String(n.type).startsWith('structure.') &&
                store.nodes.some((child) => child.parent === id)
              );
            });
            if (
              structWithChildren.length > 0 &&
              !window.confirm(
                `Delete ${structWithChildren.length} structure node(s)? All internal nodes and connections will be permanently removed.`
              )
            ) {
              return; // cancelled: nothing has been removed
            }
            store.removeNodes(ids);
            ui.clearSelection();
          } else if (ui.selectedEdgeId) {
            e.preventDefault();
            removeEdge(ui.selectedEdgeId);
            ui.setSelectedEdgeId(null);
          }
        }
      // Escape (deselect all)
      } else if (e.key === 'Escape') {
        useUIStore.getState().clearSelection();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    selectedNodeIds,
    copyNode,
    copyNodes,
    pasteNodes,
    undo,
    redo,
    canUndo,
    canRedo,
    removeEdge,
    removeUIControl,
    onZoomFit,
    getPastePosition,
  ]);
}
