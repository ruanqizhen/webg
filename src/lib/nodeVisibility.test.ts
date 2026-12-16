import { describe, expect, it } from 'vitest';
import { isHiddenByCase } from './nodeVisibility';
import type { NodeInstance } from '../types/graph';

function node(
  id: string,
  type: string,
  parent?: string,
  caseId?: string,
  params: Record<string, any> = {},
): NodeInstance {
  return { id, type, position: { x: 0, y: 0 }, inputs: [], outputs: [], params, parent, caseId };
}

describe('isHiddenByCase', () => {
  const caseNode = node('case1', 'structure.case', undefined, undefined, {
    activeCase: 'true',
    cases: ['true', 'false'],
  });

  it('hides direct children of the inactive branch', () => {
    const child = node('a', 'math.add', 'case1', 'false');
    expect(isHiddenByCase([caseNode, child], child)).toBe(true);
  });

  it('shows direct children of the active branch', () => {
    const child = node('a', 'math.add', 'case1', 'true');
    expect(isHiddenByCase([caseNode, child], child)).toBe(false);
  });

  it('hides children of a structure nested in the inactive branch', () => {
    // While inside the false branch, Add inside the While: the Add has no
    // caseId of its own, but its ancestor chain crosses the inactive case.
    const whileNode = node('while1', 'structure.whileLoop', 'case1', 'false');
    const add = node('add1', 'math.add', 'while1', undefined);
    const all = [caseNode, whileNode, add];
    expect(isHiddenByCase(all, whileNode)).toBe(true);
    expect(isHiddenByCase(all, add)).toBe(true);
  });

  it('shows children of a structure nested in the active branch', () => {
    const whileNode = node('while1', 'structure.whileLoop', 'case1', 'true');
    const add = node('add1', 'math.add', 'while1', undefined);
    expect(isHiddenByCase([caseNode, whileNode, add], add)).toBe(false);
  });

  it('never hides tunnels (no caseId = belongs to every branch)', () => {
    const tunnel = node('t1', 'io.tunnel', 'case1', undefined);
    expect(isHiddenByCase([caseNode, tunnel], tunnel)).toBe(false);
  });

  it('does not hide top-level nodes or the case structure itself', () => {
    const free = node('x', 'math.add');
    expect(isHiddenByCase([caseNode, free], free)).toBe(false);
    expect(isHiddenByCase([caseNode], caseNode)).toBe(false);
  });

  it('handles a case structure nested inside a loop inside a case', () => {
    const outer = node('outer', 'structure.case', undefined, undefined, { activeCase: 'true' });
    const loop = node('loop', 'structure.forLoop', 'outer', 'true');
    const inner = node('inner', 'structure.case', 'loop', undefined, { activeCase: '0' });
    const inZero = node('z', 'math.add', 'inner', '0');
    const inOne = node('o', 'math.add', 'inner', '1');
    const all = [outer, loop, inner, inZero, inOne];
    expect(isHiddenByCase(all, inZero)).toBe(false);
    expect(isHiddenByCase(all, inOne)).toBe(true);
  });
});
