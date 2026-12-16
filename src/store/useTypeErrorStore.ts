import { create } from 'zustand';

export interface TypeError {
  id: string;
  sourceNode: string;
  sourcePort: string;
  sourceType: string;
  targetNode: string;
  targetPort: string;
  targetType: string;
  message: string;
  timestamp: number;
}

interface TypeErrorState {
  errors: TypeError[];
  addError: (err: Omit<TypeError, 'id' | 'timestamp'>) => void;
  /** Remove errors for a target port. When sourceNode/sourcePort are
   * given, only that exact wire's error is removed — several Case
   * branches can wire into one tunnel port, and removing one branch's
   * edge must not clear another branch's error. Without a source, all
   * errors on the target port are removed (legacy callers). */
  removeError: (targetNode: string, targetPort: string, sourceNode?: string, sourcePort?: string) => void;
  removeByNode: (nodeId: string) => void;
  removeByEdgeTarget: (targetNode: string, targetPort?: string) => void;
  clear: () => void;
}

export const useTypeErrorStore = create<TypeErrorState>((set, get) => ({
  errors: [],

  addError: (err) => {
    const id = `${err.sourceNode}_${err.sourcePort}->${err.targetNode}_${err.targetPort}`;
    set((state) => {
      // Dedupe by the full wire (source + target), overwrite. Keying on
      // the target alone made Case branches sharing one tunnel port
      // overwrite each other's errors.
      const filtered = state.errors.filter(e => !(
        e.sourceNode === err.sourceNode && e.sourcePort === err.sourcePort &&
        e.targetNode === err.targetNode && e.targetPort === err.targetPort
      ));
      return {
        errors: [...filtered, { ...err, id, timestamp: Date.now() }]
      };
    });
  },

  removeError: (targetNode, targetPort, sourceNode, sourcePort) => {
    set((state) => ({
      errors: state.errors.filter(e => {
        if (e.targetNode !== targetNode || e.targetPort !== targetPort) return true;
        if (sourceNode === undefined) return false;
        return !(e.sourceNode === sourceNode && (sourcePort === undefined || e.sourcePort === sourcePort));
      })
    }));
  },

  removeByNode: (nodeId) => {
    set((state) => ({
      errors: state.errors.filter(e => e.sourceNode !== nodeId && e.targetNode !== nodeId)
    }));
  },

  removeByEdgeTarget: (targetNode, targetPort) => {
    if (targetPort) {
      get().removeError(targetNode, targetPort);
    } else {
      set((state) => ({
        errors: state.errors.filter(e => e.targetNode !== targetNode)
      }));
    }
  },

  clear: () => set({ errors: [] }),
}));
