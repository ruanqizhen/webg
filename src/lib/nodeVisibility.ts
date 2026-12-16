import type { NodeInstance } from '../types/graph';

/**
 * True when `node` sits inside a Case structure branch that is not the
 * active one, at any nesting depth. The check walks the ancestor chain
 * and, at each level, compares the caseId of the child on that level
 * (not the node's own caseId) against the Case parent's activeCase —
 * so children of a structure nested inside an inactive branch are
 * hidden too, not just direct children of the Case.
 *
 * Nodes with no caseId (tunnels, shift registers) belong to every
 * branch and are never hidden by the Case they sit in.
 */
export function isHiddenByCase(all: NodeInstance[], node: NodeInstance): boolean {
  const byId = new Map(all.map(n => [n.id, n]));
  let child: NodeInstance | undefined = node;
  let guard = 0;
  while (child?.parent && guard++ < 100) {
    const parent = byId.get(child.parent);
    if (!parent) break;
    if (
      parent.type === 'structure.case' &&
      parent.params?.activeCase &&
      child.caseId &&
      child.caseId !== parent.params.activeCase
    ) {
      return true;
    }
    child = parent;
  }
  return false;
}
