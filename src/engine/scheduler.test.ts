import { describe, expect, it } from 'vitest';
import { ExecutionEngine } from './scheduler';
import type { Edge, Graph, NodeInstance } from '../types/graph';
import type { NodeState, RuntimeMemory } from '../types/runtime';

function node(
  id: string,
  type: string,
  params: Record<string, any> = {},
  parent?: string,
  caseId?: string,
): NodeInstance {
  return { id, type, position: { x: 0, y: 0 }, inputs: [], outputs: [], params, parent, caseId };
}

function edge(id: string, sourceNode: string, sourcePort: string, targetNode: string, targetPort: string): Edge {
  return { id, sourceNode, sourcePort, targetNode, targetPort };
}

interface RunResult {
  portValues: Record<string, any>;
  nodeStates: Record<string, NodeState>;
  engine: ExecutionEngine;
}

function makeEngine(graph: Graph): RunResult {
  const portValues: Record<string, any> = {};
  const nodeStates: Record<string, NodeState> = {};
  const initial: RuntimeMemory = { portValues: {}, nodeState: {} };
  const engine = new ExecutionEngine(
    graph,
    initial,
    (nid, s) => { nodeStates[nid] = s; },
    (pid, v) => { portValues[pid] = v; },
  );
  return { portValues, nodeStates, engine };
}

async function run(graph: Graph): Promise<RunResult> {
  const r = makeEngine(graph);
  await r.engine.executeAll();
  return r;
}

function mathChain(): Graph {
  return {
    nodes: [
      node('c1', 'source.number', { value: 5 }),
      node('c2', 'source.number', { value: 3 }),
      node('add', 'math.add'),
    ],
    edges: [
      edge('e1', 'c1', 'value', 'add', 'A'),
      edge('e2', 'c2', 'value', 'add', 'B'),
    ],
    uiControls: [],
  };
}

describe('detectCycles 环检测', () => {
  it('线性链无环', () => {
    const { engine } = makeEngine(mathChain());
    expect(engine.detectCycles()).toBe(false);
  });

  it('简单环被检出', () => {
    const g: Graph = {
      nodes: [node('a', 'math.add'), node('b', 'math.add')],
      edges: [
        edge('e1', 'a', 'result', 'b', 'A'),
        edge('e2', 'b', 'result', 'a', 'A'),
      ],
      uiControls: [],
    };
    expect(makeEngine(g).engine.detectCycles()).toBe(true);
  });

  it('经由 shift register 的反馈不算环（SR 按设计打破环）', () => {
    const g: Graph = {
      nodes: [
        node('a', 'math.add'),
        node('sr', 'io.shiftRegister', { side: 'left', pairId: 'p1' }),
      ],
      edges: [
        edge('e1', 'a', 'result', 'sr', 'input'),
        edge('e2', 'sr', 'output', 'a', 'A'),
      ],
      uiControls: [],
    };
    expect(makeEngine(g).engine.detectCycles()).toBe(false);
  });

  it('executeAll 遇到环直接抛错', async () => {
    const g: Graph = {
      nodes: [node('a', 'math.add'), node('b', 'math.add')],
      edges: [
        edge('e1', 'a', 'result', 'b', 'A'),
        edge('e2', 'b', 'result', 'a', 'A'),
      ],
      uiControls: [],
    };
    await expect(run(g)).rejects.toThrow('Circular Dependency Detected');
  });
});

describe('executeAll 基础执行', () => {
  it('数学链按拓扑顺序求值', async () => {
    const { portValues, nodeStates } = await run(mathChain());
    expect(portValues['add_result']).toBe(8);
    expect(nodeStates['add']).toBe('done');
  });

  it('除零抛错并标记节点 error', async () => {
    const g: Graph = {
      nodes: [
        node('c1', 'source.number', { value: 1 }),
        node('c0', 'source.number', { value: 0 }),
        node('div', 'math.divide'),
      ],
      edges: [
        edge('e1', 'c1', 'value', 'div', 'A'),
        edge('e2', 'c0', 'value', 'div', 'B'),
      ],
      uiControls: [],
    };
    const r = makeEngine(g);
    await expect(r.engine.executeAll()).rejects.toThrow('Division by zero');
    expect(r.nodeStates['div']).toBe('error');
  });

  it('未知节点类型抛错', async () => {
    const g: Graph = { nodes: [node('x', 'nope.unknown')], edges: [], uiControls: [] };
    await expect(run(g)).rejects.toThrow('Unknown node');
  });

  it('abort 中断执行', async () => {
    const r = makeEngine(mathChain());
    r.engine.abort();
    await expect(r.engine.executeAll()).rejects.toThrow('Execution Aborted');
  });

  it('整数常量截断小数', async () => {
    const g: Graph = {
      nodes: [node('c', 'source.number', { value: 3.7, numberType: 'integer' })],
      edges: [],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['c_value']).toBe(3);
  });
});

function forSumGraph(n: number): Graph {
  return {
    nodes: [
      node('cN', 'source.number', { value: n }),
      node('c0', 'source.number', { value: 0 }),
      node('loop', 'structure.forLoop'),
      node('srL', 'io.shiftRegister', { side: 'left', pairId: 'p1' }, 'loop'),
      node('srR', 'io.shiftRegister', { side: 'right', pairId: 'p1' }, 'loop'),
      node('add', 'math.add', {}, 'loop'),
      node('disp', 'sink.display'),
    ],
    edges: [
      edge('e1', 'cN', 'value', 'loop', 'N'),
      edge('e2', 'c0', 'value', 'srL', 'input'),
      edge('e3', 'srL', 'output', 'add', 'A'),
      edge('e4', 'loop', 'i', 'add', 'B'),
      edge('e5', 'add', 'result', 'srR', 'input'),
      edge('e6', 'srR', 'output', 'disp', 'value'),
    ],
    uiControls: [],
  };
}

describe('For 循环', () => {
  it('shift register 累加 0+1+...+(N-1)', async () => {
    const { portValues } = await run(forSumGraph(5));
    expect(portValues['disp_value']).toBe(10);
  });

  it('N=0 时非索引输出取类型默认值（LabVIEW 语义）', async () => {
    const g: Graph = {
      nodes: [
        node('cN', 'source.number', { value: 0 }),
        node('loop', 'structure.forLoop'),
        node('add', 'math.add', {}, 'loop'),
        node('outT', 'io.tunnel', { indexing: false }, 'loop'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'cN', 'value', 'loop', 'N'),
        edge('e2', 'add', 'result', 'outT', 'input'),
        edge('e3', 'outT', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toBe(0);
  });

  it('无显式 N 时按最短索引数组自动确定次数', async () => {
    const g: Graph = {
      nodes: [
        node('arr', 'source.array', { value: [5, 6] }),
        node('loop', 'structure.forLoop'),
        node('inT', 'io.tunnel', { indexing: true }, 'loop'),
        node('outT', 'io.tunnel', { indexing: true }, 'loop'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'arr', 'value', 'inT', 'input'),
        edge('e2', 'inT', 'output', 'outT', 'input'),
        edge('e3', 'outT', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toEqual([5, 6]);
  });
});

describe('While 循环', () => {
  it('计数到阈值后按 Stop if True 停下', async () => {
    const g: Graph = {
      nodes: [
        node('c0', 'source.number', { value: 0 }),
        node('c1', 'source.number', { value: 1 }),
        node('c2', 'source.number', { value: 2 }),
        node('w', 'structure.whileLoop', { conditionMode: 'stopIfTrue', maxIterations: 100 }),
        node('srL', 'io.shiftRegister', { side: 'left', pairId: 'p1' }, 'w'),
        node('srR', 'io.shiftRegister', { side: 'right', pairId: 'p1' }, 'w'),
        node('add', 'math.add', {}, 'w'),
        node('gt', 'logic.greater', {}, 'w'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'c0', 'value', 'srL', 'input'),
        edge('e2', 'c1', 'value', 'add', 'B'),
        edge('e3', 'srL', 'output', 'add', 'A'),
        edge('e4', 'add', 'result', 'srR', 'input'),
        edge('e5', 'add', 'result', 'gt', 'A'),
        edge('e6', 'c2', 'value', 'gt', 'B'),
        edge('e7', 'gt', 'result', 'w', 'stop'),
        edge('e8', 'srR', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toBe(3);
  });
});

function caseGraph(selectorValue: boolean): Graph {
  return {
    nodes: [
      node('sel', 'source.boolean', { value: selectorValue }),
      node('cs', 'structure.case', { mode: 'boolean' }),
      node('nT', 'source.number', { value: 1 }, 'cs', 'true'),
      node('nF', 'source.number', { value: 2 }, 'cs', 'false'),
      node('tunT', 'io.tunnel', {}, 'cs'),
      node('tunF', 'io.tunnel', {}, 'cs'),
      node('dT', 'sink.display'),
      node('dF', 'sink.display'),
    ],
    edges: [
      edge('e1', 'sel', 'value', 'cs', 'selector'),
      edge('e2', 'nT', 'value', 'tunT', 'input'),
      edge('e3', 'nF', 'value', 'tunF', 'input'),
      edge('e4', 'tunT', 'output', 'dT', 'value'),
      edge('e5', 'tunF', 'output', 'dF', 'value'),
    ],
    uiControls: [],
  };
}

describe('Case 结构', () => {
  it('boolean 选择器为 true 只执行 true 分支，未执行分支的输出隧道取类型默认值', async () => {
    const { portValues, nodeStates } = await run(caseGraph(true));
    expect(portValues['dT_value']).toBe(1);
    // LabVIEW 语义：未执行分支没给输出隧道接线时，隧道输出类型默认值（number → 0）
    expect(portValues['dF_value']).toBe(0);
    expect(nodeStates['nT']).toBe('done');
    expect(nodeStates['nF']).toBe('idle');
  });

  it('boolean 选择器为 false 只执行 false 分支，未执行分支的输出隧道取类型默认值', async () => {
    const { portValues, nodeStates } = await run(caseGraph(false));
    expect(portValues['dF_value']).toBe(2);
    expect(portValues['dT_value']).toBe(0);
    expect(nodeStates['nF']).toBe('done');
    expect(nodeStates['nT']).toBe('idle');
  });
});

function numberCaseGraph(selectorValue: number): Graph {
  return {
    nodes: [
      node('sel', 'source.number', { value: selectorValue }),
      node('cs', 'structure.case', { mode: 'number', cases: ['0', '1..5', 'default'], defaultCase: 'default' }),
      node('n0', 'source.number', { value: 0 }, 'cs', '0'),
      node('nR', 'source.number', { value: 1 }, 'cs', '1..5'),
      node('nD', 'source.number', { value: 9 }, 'cs', 'default'),
      node('outT', 'io.tunnel', {}, 'cs'),
      node('disp', 'sink.display'),
    ],
    edges: [
      edge('e1', 'sel', 'value', 'cs', 'selector'),
      edge('e2', 'n0', 'value', 'outT', 'input'),
      edge('e3', 'nR', 'value', 'outT', 'input'),
      edge('e4', 'nD', 'value', 'outT', 'input'),
      edge('e5', 'outT', 'output', 'disp', 'value'),
    ],
    uiControls: [],
  };
}

describe('Case 结构 number 模式（LabVIEW 语义）', () => {
  it('范围分支 1..5 命中 3', async () => {
    const { portValues } = await run(numberCaseGraph(3));
    expect(portValues['disp_value']).toBe(1);
  });

  it('范围边界 5 命中，6 落入 Default', async () => {
    const { portValues: p5 } = await run(numberCaseGraph(5));
    expect(p5['disp_value']).toBe(1);
    const { portValues: p6 } = await run(numberCaseGraph(6));
    expect(p6['disp_value']).toBe(9);
  });

  it('精确值 0 优先于范围', async () => {
    const { portValues } = await run(numberCaseGraph(0));
    expect(portValues['disp_value']).toBe(0);
  });
});

function forCondGraph(mode: 'stopIfTrue' | 'continueIfTrue', cmp: 'greater' | 'less', threshold: number): Graph {
  return {
    nodes: [
      node('cN', 'source.number', { value: 10 }),
      node('c0', 'source.number', { value: 0 }),
      node('cT', 'source.number', { value: threshold }),
      node('loop', 'structure.forLoop', { hasConditional: true, conditionalMode: mode }),
      node('srL', 'io.shiftRegister', { side: 'left', pairId: 'p1' }, 'loop'),
      node('srR', 'io.shiftRegister', { side: 'right', pairId: 'p1' }, 'loop'),
      node('add', 'math.add', {}, 'loop'),
      node('cmp', `logic.${cmp}`, {}, 'loop'),
      node('disp', 'sink.display'),
    ],
    edges: [
      edge('e1', 'cN', 'value', 'loop', 'N'),
      edge('e2', 'c0', 'value', 'srL', 'input'),
      edge('e3', 'srL', 'output', 'add', 'A'),
      edge('e4', 'loop', 'i', 'add', 'B'),
      edge('e5', 'add', 'result', 'srR', 'input'),
      edge('e6', 'loop', 'i', 'cmp', 'A'),
      edge('e7', 'cT', 'value', 'cmp', 'B'),
      edge('e8', 'cmp', 'result', 'loop', 'conditional'),
      edge('e9', 'srR', 'output', 'disp', 'value'),
    ],
    uiControls: [],
  };
}

describe('For 循环条件端（LabVIEW 语义）', () => {
  it('Stop if True：i > 1 时在 i=2 提前退出，累加 0+1+2=3（不停则为 45）', async () => {
    const { portValues } = await run(forCondGraph('stopIfTrue', 'greater', 1));
    expect(portValues['disp_value']).toBe(3);
  });

  it('Continue if True：i < 2 在 i=2 变假时退出，累加 0+1+2=3', async () => {
    const { portValues } = await run(forCondGraph('continueIfTrue', 'less', 2));
    expect(portValues['disp_value']).toBe(3);
  });
});

describe('While 循环至少执行一次（LabVIEW 语义）', () => {
  it('停止条件一开始就为真，循环体仍执行一次', async () => {
    const g: Graph = {
      nodes: [
        node('c0', 'source.number', { value: 0 }),
        node('c1', 'source.number', { value: 1 }),
        node('t', 'source.boolean', { value: true }),
        node('w', 'structure.whileLoop', { conditionMode: 'stopIfTrue', maxIterations: 100 }),
        node('srL', 'io.shiftRegister', { side: 'left', pairId: 'p1' }, 'w'),
        node('srR', 'io.shiftRegister', { side: 'right', pairId: 'p1' }, 'w'),
        node('add', 'math.add', {}, 'w'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'c0', 'value', 'srL', 'input'),
        edge('e2', 'c1', 'value', 'add', 'B'),
        edge('e3', 'srL', 'output', 'add', 'A'),
        edge('e4', 'add', 'result', 'srR', 'input'),
        edge('e5', 't', 'value', 'w', 'stop'),
        edge('e6', 'srR', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toBe(1);
  });
});

describe('undefined 传播（不保留上一轮旧值）', () => {
  it('For N=3 索引 [10] 越界元素收集为类型默认值 0，而不是重复 10', async () => {
    const g: Graph = {
      nodes: [
        node('cN', 'source.number', { value: 3 }),
        node('arr', 'source.array', { value: [10] }),
        node('loop', 'structure.forLoop'),
        node('idx', 'array.index', {}, 'loop'),
        node('outT', 'io.tunnel', { indexing: true }, 'loop'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'cN', 'value', 'loop', 'N'),
        edge('e2', 'arr', 'value', 'idx', 'array'),
        edge('e3', 'loop', 'i', 'idx', 'index'),
        edge('e4', 'idx', 'element', 'outT', 'input'),
        edge('e5', 'outT', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toEqual([10, 0, 0]);
  });

  it('undefined 清除下游端口：Add 的 B 越界后按默认值 0 算，而不是沿用上一轮', async () => {
    const g: Graph = {
      nodes: [
        node('cN', 'source.number', { value: 2 }),
        node('c100', 'source.number', { value: 100 }),
        node('arr', 'source.array', { value: [10] }),
        node('loop', 'structure.forLoop'),
        node('idx', 'array.index', {}, 'loop'),
        node('add', 'math.add', {}, 'loop'),
        node('outT', 'io.tunnel', { indexing: true }, 'loop'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'cN', 'value', 'loop', 'N'),
        edge('e2', 'arr', 'value', 'idx', 'array'),
        edge('e3', 'loop', 'i', 'idx', 'index'),
        edge('e4', 'c100', 'value', 'add', 'A'),
        edge('e5', 'idx', 'element', 'add', 'B'),
        edge('e6', 'add', 'result', 'outT', 'input'),
        edge('e7', 'outT', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toEqual([110, 100]);
  });
});

describe('shift register N=0 透传与隧道残值清除', () => {
  it('For N=0 时 SR 初值 42 原样透传到右端', async () => {
    const g: Graph = {
      nodes: [
        node('cN', 'source.number', { value: 0 }),
        node('c42', 'source.number', { value: 42 }),
        node('loop', 'structure.forLoop'),
        node('srL', 'io.shiftRegister', { side: 'left', pairId: 'p1' }, 'loop'),
        node('srR', 'io.shiftRegister', { side: 'right', pairId: 'p1' }, 'loop'),
        node('add', 'math.add', {}, 'loop'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'cN', 'value', 'loop', 'N'),
        edge('e2', 'c42', 'value', 'srL', 'input'),
        edge('e3', 'srL', 'output', 'add', 'A'),
        edge('e4', 'loop', 'i', 'add', 'B'),
        edge('e5', 'add', 'result', 'srR', 'input'),
        edge('e6', 'srR', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toBe(42);
  });

  it('内层循环第二轮 0 次迭代时，非索引输出隧道取默认值而不是外层上一轮残值', async () => {
    const g: Graph = {
      nodes: [
        node('arr', 'source.array', { value: [1, 0] }),
        node('outer', 'structure.forLoop'),
        node('inT', 'io.tunnel', { indexing: true }, 'outer'),
        node('inner', 'structure.forLoop', {}, 'outer'),
        node('c10', 'source.number', { value: 10 }, 'inner'),
        node('innerOutT', 'io.tunnel', { indexing: false }, 'inner'),
        node('outerOutT', 'io.tunnel', { indexing: true }, 'outer'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'arr', 'value', 'inT', 'input'),
        edge('e2', 'inT', 'output', 'inner', 'N'),
        edge('e3', 'c10', 'value', 'innerOutT', 'input'),
        edge('e4', 'innerOutT', 'output', 'outerOutT', 'input'),
        edge('e5', 'outerOutT', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toEqual([10, 0]);
  });

  it('未初始化字符串 SR 第一轮是空字符串而不是数字 0', async () => {
    const g: Graph = {
      nodes: [
        node('cN', 'source.number', { value: 1 }),
        node('loop', 'structure.forLoop'),
        node('srL', 'io.shiftRegister', { side: 'left', pairId: 'p1' }, 'loop'),
        node('srR', 'io.shiftRegister', { side: 'right', pairId: 'p1' }, 'loop'),
        node('bang', 'source.string', { value: '!' }, 'loop'),
        node('cat', 'string.concat', {}, 'loop'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'cN', 'value', 'loop', 'N'),
        edge('e2', 'srL', 'output', 'cat', 'A'),
        edge('e3', 'bang', 'value', 'cat', 'B'),
        edge('e4', 'cat', 'result', 'srR', 'input'),
        edge('e5', 'srR', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toBe('!');
  });
});

describe('Case 输出隧道来自嵌套结构', () => {
  function nestedCaseGraph(selectorValue: boolean): Graph {
    return {
      nodes: [
        node('sel', 'source.boolean', { value: selectorValue }),
        node('cN', 'source.number', { value: 1 }),
        node('cs', 'structure.case', { mode: 'boolean' }),
        node('forLoop', 'structure.forLoop', {}, 'cs', 'true'),
        node('c5', 'source.number', { value: 5 }, 'forLoop'),
        node('forOutT', 'io.tunnel', { indexing: false }, 'forLoop'),
        node('nF', 'source.number', { value: 2 }, 'cs', 'false'),
        node('caseTun', 'io.tunnel', {}, 'cs'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'sel', 'value', 'cs', 'selector'),
        edge('e2', 'cN', 'value', 'forLoop', 'N'),
        edge('e3', 'c5', 'value', 'forOutT', 'input'),
        edge('e4', 'forOutT', 'output', 'caseTun', 'input'),
        edge('e5', 'nF', 'value', 'caseTun', 'input'),
        edge('e6', 'caseTun', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
  }

  it('true 分支内嵌套 For 输出 5 经 Case 隧道传出，不被默认值覆盖', async () => {
    const { portValues } = await run(nestedCaseGraph(true));
    expect(portValues['disp_value']).toBe(5);
  });

  it('false 分支照常输出 2', async () => {
    const { portValues } = await run(nestedCaseGraph(false));
    expect(portValues['disp_value']).toBe(2);
  });
});

describe('While 索引输入隧道', () => {
  it('indexing=true 时逐轮喂数组元素（不自动定次数）', async () => {
    const g: Graph = {
      nodes: [
        node('arr', 'source.array', { value: [7, 8, 9] }),
        node('c1', 'source.number', { value: 1 }),
        node('w', 'structure.whileLoop', { conditionMode: 'stopIfTrue', maxIterations: 100 }),
        node('inT', 'io.tunnel', { indexing: true }, 'w'),
        node('outT', 'io.tunnel', { indexing: true }, 'w'),
        node('gt', 'logic.greater', {}, 'w'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'arr', 'value', 'inT', 'input'),
        edge('e2', 'inT', 'output', 'outT', 'input'),
        edge('e3', 'w', 'i', 'gt', 'A'),
        edge('e4', 'c1', 'value', 'gt', 'B'),
        edge('e5', 'gt', 'result', 'w', 'stop'),
        edge('e6', 'outT', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toEqual([7, 8, 9]);
  });
});

describe('For N 非有限值报错', () => {
  it('N=NaN 抛错而不是静默按数组长度跑', async () => {
    const g: Graph = {
      nodes: [
        node('cN', 'source.number', { value: 'abc' }),
        node('arr', 'source.array', { value: [5, 6, 7] }),
        node('loop', 'structure.forLoop'),
        node('inT', 'io.tunnel', { indexing: true }, 'loop'),
        node('outT', 'io.tunnel', { indexing: true }, 'loop'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'cN', 'value', 'loop', 'N'),
        edge('e2', 'arr', 'value', 'inT', 'input'),
        edge('e3', 'inT', 'output', 'outT', 'input'),
        edge('e4', 'outT', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    await expect(run(g)).rejects.toThrow(/finite/);
  });

  it('N=Infinity 抛错', async () => {
    const g: Graph = {
      nodes: [
        node('cN', 'source.number', { value: Infinity }),
        node('loop', 'structure.forLoop'),
      ],
      edges: [edge('e1', 'cN', 'value', 'loop', 'N')],
      uiControls: [],
    };
    await expect(run(g)).rejects.toThrow(/finite/);
  });
});

describe('畸形图安全', () => {
  it('自环边被检出为环', () => {
    const g: Graph = {
      nodes: [node('a', 'math.add')],
      edges: [edge('e1', 'a', 'result', 'a', 'A')],
      uiControls: [],
    };
    expect(makeEngine(g).engine.detectCycles()).toBe(true);
  });

  it('超长链环检测不爆栈', () => {
    const nodes: NodeInstance[] = [];
    const edges: Edge[] = [];
    const LEN = 20000;
    for (let i = 0; i < LEN; i++) nodes.push(node(`n${i}`, 'math.add'));
    for (let i = 0; i < LEN - 1; i++) edges.push(edge(`e${i}`, `n${i}`, 'result', `n${i + 1}`, 'A'));
    const g: Graph = { nodes, edges, uiControls: [] };
    expect(makeEngine(g).engine.detectCycles()).toBe(false);
  });

  it('parent 成环不挂死执行', async () => {
    const g: Graph = {
      nodes: [
        node('a', 'math.add', {}, 'b'),
        node('b', 'math.add', {}, 'a'),
        node('disp', 'sink.display'),
      ],
      edges: [edge('e1', 'a', 'result', 'disp', 'value')],
      uiControls: [],
    };
    // a/b 的 parent 互相指向，根层只有 disp；关键是 executeAll 能返回而不是死循环
    const { nodeStates } = await run(g);
    expect(nodeStates['disp']).toBe('done');
  });
});

describe('While 未接条件与 maxIterations 语义', () => {
  it('continueIfTrue 未接停止条件不会只跑一轮，而是跑到 maxIterations 抛错', async () => {
    const g: Graph = {
      nodes: [
        node('w', 'structure.whileLoop', { conditionMode: 'continueIfTrue', maxIterations: 5 }),
        node('add', 'math.add', {}, 'w'),
      ],
      edges: [],
      uiControls: [],
    };
    await expect(run(g)).rejects.toThrow(/maxIterations/);
  });

  it('stopIfTrue 未接停止条件同样跑到 maxIterations 抛错', async () => {
    const g: Graph = {
      nodes: [
        node('w', 'structure.whileLoop', { conditionMode: 'stopIfTrue', maxIterations: 5 }),
        node('add', 'math.add', {}, 'w'),
      ],
      edges: [],
      uiControls: [],
    };
    await expect(run(g)).rejects.toThrow(/maxIterations/);
  });

  it('maxIterations=0 表示不限：靠条件正常停下', async () => {
    const g: Graph = {
      nodes: [
        node('c2', 'source.number', { value: 2 }),
        node('w', 'structure.whileLoop', { conditionMode: 'continueIfTrue', maxIterations: 0 }),
        node('lt', 'logic.less', {}, 'w'),
        node('outT', 'io.tunnel', { indexing: false }, 'w'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'w', 'i', 'lt', 'A'),
        edge('e2', 'c2', 'value', 'lt', 'B'),
        edge('e3', 'lt', 'result', 'w', 'stop'),
        edge('e4', 'w', 'i', 'outT', 'input'),
        edge('e5', 'outT', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toBe(2);
  });
});

describe('隧道分类确定性', () => {
  it('隧道同时有内外入线时按输出隧道处理（内线赢），与边顺序无关', async () => {
    const g: Graph = {
      nodes: [
        node('cN', 'source.number', { value: 1 }),
        node('cOut', 'source.number', { value: 99 }),
        node('loop', 'structure.forLoop'),
        node('cIn', 'source.number', { value: 5 }, 'loop'),
        node('tun', 'io.tunnel', { indexing: false }, 'loop'),
        node('disp', 'sink.display'),
      ],
      edges: [
        edge('e1', 'cN', 'value', 'loop', 'N'),
        // 外线故意排在前面：旧实现按第一条入线分类会误判为输入隧道
        edge('e2', 'cOut', 'value', 'tun', 'input'),
        edge('e3', 'cIn', 'value', 'tun', 'input'),
        edge('e4', 'tun', 'output', 'disp', 'value'),
      ],
      uiControls: [],
    };
    const { portValues } = await run(g);
    expect(portValues['disp_value']).toBe(5);
  });
});
