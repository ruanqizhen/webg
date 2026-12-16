import { useState, useRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { useUIStore } from '../../store/useUIStore';
import { useGraphStore } from '../../store/useGraphStore';
import { useRuntimeStore } from '../../store/useRuntimeStore';
import { useTypeErrorStore } from '../../store/useTypeErrorStore';
import { NodeRegistry } from '../../engine/registry';
import { getTypeColor } from '../../lib/colors';
import { getControlPortType } from '../../lib/controlDefaults';
import { Panel, PanelHeader } from '../ui/panel';
import { FieldGroup, FieldLabel, FieldInput, FieldSelect, FieldTextarea } from '../ui/field';
import { Button } from '../ui/button';

/** Text input that commits to the store on blur / Enter instead of every keystroke.
 *  Per-keystroke commits each push a full-graph deepClone history entry, so typing
 *  a label would flood the 50-entry undo stack (and stutter on large graphs). */
function CommitInput({ value, onCommit, ...props }: { value: string | number | undefined; onCommit: (raw: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(String(value ?? ''));
  const [prevValue, setPrevValue] = useState(value);
  const skipCommitRef = useRef(false);
  // Re-sync when the external value changes (undo, selection change, committed parse normalization)
  if (!Object.is(prevValue, value)) {
    setPrevValue(value);
    setText(String(value ?? ''));
  }
  const commit = () => {
    if (skipCommitRef.current) { skipCommitRef.current = false; return; }
    if (text !== String(value ?? '')) onCommit(text);
  };
  return (
    <FieldInput
      {...props}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') { skipCommitRef.current = true; setText(String(value ?? '')); (e.target as HTMLInputElement).blur(); }
        props.onKeyDown?.(e);
      }}
    />
  );
}

/** Multiline variant — commits on blur only (Enter inserts newline), Escape reverts. */
function CommitTextarea({ value, onCommit, ...props }: { value: string | undefined; onCommit: (raw: string) => void } & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(value ?? '');
  const [prevValue, setPrevValue] = useState(value);
  const skipCommitRef = useRef(false);
  if (!Object.is(prevValue, value)) {
    setPrevValue(value);
    setText(value ?? '');
  }
  const commit = () => {
    if (skipCommitRef.current) { skipCommitRef.current = false; return; }
    if (text !== (value ?? '')) onCommit(text);
  };
  return (
    <FieldTextarea
      {...props}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { skipCommitRef.current = true; setText(value ?? ''); (e.target as HTMLTextAreaElement).blur(); }
        props.onKeyDown?.(e);
      }}
    />
  );
}

export function PropertiesPanel() {
  const { selectedNodeId, selectedControlId, selectedEdgeId } = useUIStore();
  const { nodes, uiControls, updateNode, updateUIControl, edges, removeEdge, removeEdges, pushHistory } = useGraphStore();
  // Remount key for the Cases input so cancelling a branch deletion
  // restores the committed text instead of leaving the typed text shown.
  const [casesResetKey, setCasesResetKey] = useState(0);
  // Color picker fires onChange continuously; one history entry per session.
  const colorEditRef = useRef(false);
  const portValues = useRuntimeStore(s => s.portValues);
  const typeErrors = useTypeErrorStore(s => s.errors);

  const activeNode = selectedNodeId ? nodes.find(n => n.id === selectedNodeId) : null;
  const activeControl = selectedControlId ? uiControls.find(c => c.id === selectedControlId) : null;
  const activeEdge = selectedEdgeId ? edges.find(e => e.id === selectedEdgeId) : null;

  if (!activeNode && !activeControl && !activeEdge) {
    return (
      <Panel className="w-64 border-l border-panel-border bg-panel">
        <PanelHeader>Properties</PanelHeader>
        <div className="p-6 text-center text-xs text-muted-foreground">Select a node, control, or connection to view properties.</div>
      </Panel>
    );
  }

  const isCaseStructure = activeNode?.type === 'structure.case';

  return (
    <Panel className="w-64 border-l border-panel-border bg-panel">
      <PanelHeader>Properties</PanelHeader>

      <div className="p-3 flex flex-col gap-5 text-sm overflow-y-auto">
        {activeNode && (
           <>
              <FieldGroup>
                 <FieldLabel>Node Type</FieldLabel>
                 <div className="font-mono bg-muted border border-border rounded-md px-2.5 py-1.5 text-xs">{NodeRegistry[activeNode.type]?.label || activeNode.type}</div>
              </FieldGroup>
              <FieldGroup>
                 <FieldLabel>Node ID</FieldLabel>
                 <div className="font-mono text-[10px] text-muted-foreground break-all">{activeNode.id}</div>
              </FieldGroup>

              {/* For Loop specific */}
              {activeNode.type === 'structure.forLoop' && (
                <>
                  <FieldGroup>
                    <FieldLabel className="flex items-center gap-2">For Loop Options</FieldLabel>
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input type="checkbox" checked={!!activeNode.params.hasConditional} onChange={(e) => updateNode(activeNode.id, { params: { ...activeNode.params, hasConditional: e.target.checked } })} className="w-4 h-4 rounded border-input" />
                      Enable Conditional Terminal
                    </label>
                  </FieldGroup>
                  {activeNode.params.hasConditional && (
                    <FieldGroup>
                      <FieldLabel>Conditional Mode</FieldLabel>
                      <FieldSelect value={activeNode.params.conditionalMode || 'stopIfTrue'} onChange={(e) => updateNode(activeNode.id, { params: { ...activeNode.params, conditionalMode: e.target.value } })}>
                        <option value="stopIfTrue">Stop if True (break when true)</option>
                        <option value="continueIfTrue">Continue if True (break when false)</option>
                      </FieldSelect>
                    </FieldGroup>
                  )}
                  <FieldGroup>
                    <FieldLabel>Max Iterations (0 = unlimited)</FieldLabel>
                    <CommitInput type="number" value={activeNode.params.maxIterations ?? ''} placeholder="0 = no limit" onCommit={(raw) => updateNode(activeNode.id, { params: { ...activeNode.params, maxIterations: raw ? Number(raw) : 0 } })} />
                  </FieldGroup>
                </>
              )}

              {/* While Loop specific */}
              {activeNode.type === 'structure.whileLoop' && (
                <>
                  <FieldGroup>
                    <FieldLabel>Condition Mode</FieldLabel>
                    <FieldSelect value={activeNode.params.conditionMode || 'stopIfTrue'} onChange={(e) => updateNode(activeNode.id, { params: { ...activeNode.params, conditionMode: e.target.value } })}>
                      <option value="stopIfTrue">Stop if True (default)</option>
                      <option value="continueIfTrue">Continue if True</option>
                    </FieldSelect>
                    <span className="text-[11px] text-muted-foreground">Stop if True = loop stops when condition is true. Continue if True = loop stops when false.</span>
                  </FieldGroup>
                  <FieldGroup>
                    <FieldLabel>Max Iterations (safety)</FieldLabel>
                    <CommitInput type="number" value={activeNode.params.maxIterations ?? 100000} onCommit={(raw) => updateNode(activeNode.id, { params: { ...activeNode.params, maxIterations: raw ? Number(raw) : 100000 } })} />
                  </FieldGroup>
                </>
              )}

              {isCaseStructure && (
                <>
                  <FieldGroup>
                    <FieldLabel>Mode</FieldLabel>
                    <FieldSelect value={activeNode.params.mode || 'boolean'} onChange={(e) => {
                        const newMode = e.target.value;
                        const oldCases: string[] = activeNode.params.cases || ['true', 'false'];
                        // Migrate branch nodes instead of orphaning them:
                        // boolean→number maps true→'1', false→'0';
                        // number→boolean maps the first case→'true', the
                        // rest (including 'default')→'false'.
                        const mapCaseId = (caseId: string | undefined): string | undefined => {
                          if (!caseId) return caseId;
                          if (newMode === 'number') return caseId === 'true' ? '1' : '0';
                          return caseId === oldCases[0] ? 'true' : 'false';
                        };
                        const newCases = newMode === 'boolean' ? ['true', 'false'] : ['0', '1'];
                        pushHistory();
                        updateNode(activeNode.id, { params: { ...activeNode.params, mode: newMode, cases: newCases, defaultCase: newMode === 'number' ? 'default' : undefined, activeCase: mapCaseId(activeNode.params.activeCase) || newCases[0] } }, true);
                        for (const child of nodes.filter(n => n.parent === activeNode.id && n.caseId)) {
                          const mapped = mapCaseId(child.caseId);
                          if (mapped !== child.caseId) updateNode(child.id, { caseId: mapped }, true);
                        }
                      }}>
                      <option value="boolean">Boolean (True/False)</option>
                      <option value="number">Number (Multi-case)</option>
                    </FieldSelect>
                  </FieldGroup>

                  <FieldGroup>
                    <FieldLabel>Cases (comma-separated)</FieldLabel>
                    <CommitInput key={casesResetKey} value={activeNode.params.cases?.join(', ') || ''} placeholder={activeNode.params.mode === 'number' ? '0, 1, 2..5' : 'true, false'} onCommit={(raw) => {
                        const newCases = raw.split(',').map((s: string) => s.trim()).filter((s: string) => s.length > 0);
                        const finalCases = newCases.length > 0 ? newCases : ['true', 'false'];
                        const removedCases = new Set((activeNode.params.cases || []).filter((c: string) => !finalCases.includes(c)));
                        const orphans = removedCases.size > 0
                          ? nodes.filter(n => n.parent === activeNode.id && n.caseId && removedCases.has(n.caseId))
                          : [];
                        if (orphans.length > 0 && !window.confirm(
                          `Removing case(s) ${[...removedCases].join(', ')} will delete ${orphans.length} node(s) in those branches. Continue?`
                        )) {
                          setCasesResetKey(k => k + 1);
                          return;
                        }
                        const nextParams = {
                          ...activeNode.params,
                          cases: finalCases,
                          activeCase: finalCases.includes(activeNode.params.activeCase) ? activeNode.params.activeCase : (finalCases[0] || 'true'),
                          defaultCase: activeNode.params.defaultCase === 'default' || finalCases.includes(activeNode.params.defaultCase)
                            ? activeNode.params.defaultCase
                            : (activeNode.params.mode === 'number' ? 'default' : activeNode.params.defaultCase),
                        };
                        if (orphans.length > 0) {
                          // removeNodes pushes the single history entry
                          // (pre-edit snapshot); the params update skips.
                          useGraphStore.getState().removeNodes(orphans.map(n => n.id));
                          updateNode(activeNode.id, { params: nextParams }, true);
                        } else {
                          updateNode(activeNode.id, { params: nextParams });
                        }
                      }} />
                    {activeNode.params.mode === 'number' && (
                      <span className="text-[11px] text-muted-foreground">Ranges work too: 2..5 matches 2–5 (inclusive). Values matching no case run the Default case.</span>
                    )}
                  </FieldGroup>

                  {activeNode.params.mode === 'number' && (
                    <FieldGroup>
                      <FieldLabel>Default Case</FieldLabel>
                      <FieldSelect value={activeNode.params.defaultCase || 'false'} onChange={(e) => updateNode(activeNode.id, { params: { ...activeNode.params, defaultCase: e.target.value } })}>
                        {activeNode.params.cases?.map((caseName: string) => (<option key={caseName} value={caseName}>{caseName}</option>))}
                        <option value="default">Default (fallback)</option>
                      </FieldSelect>
                    </FieldGroup>
                  )}

                  <FieldGroup>
                    <FieldLabel>Active Case (for editing)</FieldLabel>
                    <FieldSelect value={activeNode.params.activeCase || 'true'} onChange={(e) => updateNode(activeNode.id, { params: { ...activeNode.params, activeCase: e.target.value } })}>
                      {activeNode.params.cases?.map((caseName: string) => (<option key={caseName} value={caseName}>{caseName}</option>))}
                      {activeNode.params.mode === 'number' && (<option value="default">Default</option>)}
                    </FieldSelect>
                  </FieldGroup>
                </>
              )}

              {activeNode.type === 'source.number' && (
                <FieldGroup>
                  <FieldLabel>Number Type</FieldLabel>
                  <FieldSelect value={activeNode.params.numberType || 'real'} onChange={(e) => updateNode(activeNode.id, { params: { ...activeNode.params, numberType: e.target.value } })}>
                    <option value="real">DBL (Real)</option>
                    <option value="integer">I32 (Integer)</option>
                  </FieldSelect>
                </FieldGroup>
              )}

              {/* For/While/Case have dedicated sections above covering all
                  their registry params; the generic mapping would render
                  them a second time as raw text inputs. */}
              {!isCaseStructure && activeNode.type !== 'structure.forLoop' && activeNode.type !== 'structure.whileLoop' && NodeRegistry[activeNode.type]?.params?.map(param => (
                 <FieldGroup key={param.name}>
                   <FieldLabel className="capitalize">{param.name}</FieldLabel>
                   {param.type === 'boolean' ? (
                      <input type="checkbox" checked={activeNode.params[param.name] ?? false} onChange={(e) => updateNode(activeNode.id, { params: { ...activeNode.params, [param.name]: e.target.checked } })} className="w-4 h-4 rounded border-input" />
                   ) : param.type === 'array' ? (
                      <CommitTextarea value={JSON.stringify(activeNode.params[param.name] ?? [])} placeholder="[1, 2, 3]" onCommit={(raw) => {
                           try { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) updateNode(activeNode.id, { params: { ...activeNode.params, [param.name]: parsed } }); } catch {}
                        }} />
                   ) : (
                      <CommitInput type={param.type === 'number' ? 'number' : 'text'} value={activeNode.params[param.name] ?? ''} onCommit={(raw) => {
                           const v = param.type === 'number' ? Number(raw) : raw;
                           updateNode(activeNode.id, { params: { ...activeNode.params, [param.name]: v } });
                        }} />
                   )}
                 </FieldGroup>
              ))}

              {/* Ports table with type + value + error highlighting */}
              <FieldGroup>
                <FieldLabel>Ports</FieldLabel>
                <div className="flex flex-col gap-1 rounded-md border border-border bg-card overflow-hidden">
                  <div className="grid grid-cols-[70px_60px_1fr] gap-1 px-2 py-1 bg-muted text-[10px] font-medium text-muted-foreground uppercase tracking-wide">
                    <span>Port</span><span>Type</span><span>Value / Connected</span>
                  </div>
                  <div className="max-h-[180px] overflow-y-auto flex flex-col">
                    {(() => {
                      // Palette/IdeLayout create nodes with empty instance
                      // port arrays, so merge in the registry definition
                      // (instance ports win where present). Terminals have
                      // dynamic ports — the registry's mock input+output
                      // pair would be wrong, so instance-only for them.
                      const def = NodeRegistry[activeNode.type];
                      const instancePorts = [...(activeNode.inputs || []), ...(activeNode.outputs || [])];
                      let ports: any[];
                      if (activeNode.type === 'io.terminal' && instancePorts.length > 0) {
                        ports = instancePorts;
                      } else {
                        const merged = new Map<string, any>();
                        for (const p of [...(def?.inputs || []), ...(def?.outputs || [])]) merged.set(p.name, p);
                        for (const p of instancePorts) merged.set(p.name, p);
                        ports = [...merged.values()];
                      }
                      return ports;
                    })().map((p: any) => {
                      const key = `${activeNode.id}_${p.name}`;
                      const v = portValues[key];
                      const displayV = v !== undefined ? (typeof v === 'object' ? JSON.stringify(v).slice(0, 20) : String(v)) : '—';
                      const connEdge = edges.find((e: any) => (e.targetNode === activeNode.id && e.targetPort === p.name) || (e.sourceNode === activeNode.id && e.sourcePort === p.name));
                      const connText = connEdge ? (connEdge.targetNode === activeNode.id ? `← ${connEdge.sourceNode.slice(0,4)}.${connEdge.sourcePort}` : `→ ${connEdge.targetNode.slice(0,4)}.${connEdge.targetPort}`) : 'Not connected';
                      const hasErr = typeErrors.some((er: any) => er.targetNode === activeNode.id && er.targetPort === p.name);
                      return (
                        <div key={p.name} className={`grid grid-cols-[70px_60px_1fr] gap-1 px-2 py-1 text-xs items-center ${hasErr ? 'bg-destructive/10 border-l-2 border-l-destructive' : 'hover:bg-accent/50'}`}>
                          <span className="flex items-center gap-1 truncate"><span className="w-2 h-2 rounded-full shrink-0" style={{ background: getTypeColor(p.type) }} />{p.name}</span>
                          <span className="font-mono text-[10px] text-muted-foreground truncate">{p.type}</span>
                          <span className="flex items-center gap-1 truncate"><span className="tabular-nums truncate">{displayV}</span><span className="text-[10px] text-muted-foreground/60 truncate">{connText}</span>{hasErr && <span className="w-2 h-2 rounded-full bg-destructive animate-pulse ml-1" />}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </FieldGroup>
           </>
        )}

        {activeControl && (
           <>
              <FieldGroup>
                 <FieldLabel>Control Type</FieldLabel>
                 <div className="font-mono bg-muted border border-border rounded-md px-2.5 py-1.5 text-xs">{activeControl.type === 'button' ? 'Switch (button)' : activeControl.type === 'switch' ? 'Switch' : activeControl.type}</div>
              </FieldGroup>

              <FieldGroup>
                 <FieldLabel>Direction</FieldLabel>
                 <FieldSelect value={activeControl.direction || 'control'} onChange={(e) => {
                      const newDirection = e.target.value as 'control' | 'indicator';
                      if (newDirection === (activeControl.direction || 'control')) return;
                      const termNode = nodes.find(n => n.id === activeControl.bindingNodeId);
                      // Edges on the old port would dangle on a port that no
                      // longer exists — remove them. removeEdges pushes the
                      // single history entry when there are edges to remove.
                      const staleEdgeIds = termNode
                        ? edges.filter(ed => newDirection === 'indicator'
                            ? ed.sourceNode === termNode.id && ed.sourcePort === 'output'
                            : ed.targetNode === termNode.id && ed.targetPort === 'input').map(ed => ed.id)
                        : [];
                      if (staleEdgeIds.length > 0) removeEdges(staleEdgeIds);
                      updateUIControl(activeControl.id, { direction: newDirection }, staleEdgeIds.length > 0);
                      if (termNode) {
                        const portType = activeControl.type === 'array' && activeControl.elementDef
                          ? `${getControlPortType(activeControl.elementDef.type, activeControl.elementDef.numberType)}[]`
                          : getControlPortType(activeControl.type, activeControl.numberType);
                        if (newDirection === 'indicator') updateNode(termNode.id, { inputs: [{ name: 'input', type: portType, direction: 'input', id: 'input' }], outputs: [] }, true);
                        else updateNode(termNode.id, { inputs: [], outputs: [{ name: 'output', type: portType, direction: 'output', id: 'output' }] }, true);
                      }
                    }}>
                    <option value="control">▶ Control (Input)</option>
                    <option value="indicator">◀ Indicator (Output)</option>
                 </FieldSelect>
              </FieldGroup>

              <FieldGroup>
                 <FieldLabel>Label</FieldLabel>
                 <CommitInput value={activeControl.label} onCommit={(raw) => updateUIControl(activeControl.id, { label: raw })} />
              </FieldGroup>

              <FieldGroup>
                 <FieldLabel>Width (px)</FieldLabel>
                 <CommitInput type="number" value={activeControl.width ?? ''} placeholder="Auto" onCommit={(raw) => updateUIControl(activeControl.id, { width: raw ? Number(raw) : undefined })} />
              </FieldGroup>

              <FieldGroup>
                 <FieldLabel>Height (px)</FieldLabel>
                 <CommitInput type="number" value={activeControl.height ?? ''} placeholder="Auto" onCommit={(raw) => updateUIControl(activeControl.id, { height: raw ? Number(raw) : undefined })} />
              </FieldGroup>

              {['numberInput', 'gauge', 'slider', 'knob', 'tank'].includes(activeControl.type) && (
                <FieldGroup>
                  <FieldLabel>Number Type</FieldLabel>
                  <FieldSelect value={activeControl.numberType || 'real'} onChange={(e) => {
                      const newNumberType = e.target.value as 'real' | 'integer';
                      updateUIControl(activeControl.id, { numberType: newNumberType });
                      const termNode = nodes.find(n => n.id === activeControl.bindingNodeId);
                      if (termNode) {
                        const portType = newNumberType === 'integer' ? 'integer' : 'number';
                        if (activeControl.direction === 'indicator') updateNode(termNode.id, { inputs: [{ name: 'input', type: portType, direction: 'input', id: 'input' }] }, true);
                        else updateNode(termNode.id, { outputs: [{ name: 'output', type: portType, direction: 'output', id: 'output' }] }, true);
                      }
                    }}>
                    <option value="real">DBL (Real)</option>
                    <option value="integer">I32 (Integer)</option>
                  </FieldSelect>
                </FieldGroup>
              )}

              {['numberInput', 'gauge', 'slider', 'knob', 'tank'].includes(activeControl.type) && (
                <>
                  <FieldGroup>
                    <FieldLabel>Min</FieldLabel>
                    <CommitInput type="number" value={activeControl.min ?? ''} placeholder="No limit" onCommit={(raw) => updateUIControl(activeControl.id, { min: raw ? Number(raw) : undefined })} />
                  </FieldGroup>
                  <FieldGroup>
                    <FieldLabel>Max</FieldLabel>
                    <CommitInput type="number" value={activeControl.max ?? ''} placeholder="No limit" onCommit={(raw) => updateUIControl(activeControl.id, { max: raw ? Number(raw) : undefined })} />
                  </FieldGroup>
                  {['numberInput', 'slider', 'knob'].includes(activeControl.type) && (
                    <FieldGroup>
                      <FieldLabel>Step</FieldLabel>
                      <CommitInput type="number" value={activeControl.step ?? 1} onCommit={(raw) => updateUIControl(activeControl.id, { step: Number(raw) || 1 })} />
                    </FieldGroup>
                  )}
                </>
              )}

              {['button', 'switch', 'indicatorLight', 'gauge', 'tank'].includes(activeControl.type) && (
                <>
                  <FieldGroup>
                    <FieldLabel>Color (On/Active)</FieldLabel>
                    <input type="color" value={activeControl.colorOn || '#2E7D32'}
                      onBlur={() => { colorEditRef.current = false; }}
                      onChange={(e) => { if (!colorEditRef.current) { colorEditRef.current = true; pushHistory(); } updateUIControl(activeControl.id, { colorOn: e.target.value }, true); }} className="w-full h-8 rounded-md border border-input cursor-pointer" />
                  </FieldGroup>
                  <FieldGroup>
                    <FieldLabel>Color (Off/Inactive)</FieldLabel>
                    <input type="color" value={activeControl.colorOff || '#E5E7EB'}
                      onBlur={() => { colorEditRef.current = false; }}
                      onChange={(e) => { if (!colorEditRef.current) { colorEditRef.current = true; pushHistory(); } updateUIControl(activeControl.id, { colorOff: e.target.value }, true); }} className="w-full h-8 rounded-md border border-input cursor-pointer" />
                  </FieldGroup>
                </>
              )}

              {['numberInput', 'button', 'switch'].includes(activeControl.type) && (
                 <FieldGroup>
                   <FieldLabel>Default Value</FieldLabel>
                   {activeControl.type === 'button' || activeControl.type === 'switch' ? (
                       <input type="checkbox" checked={!!activeControl.defaultValue} onChange={(e) => {
                         // Write both copies: the engine reads terminal
                         // params.value before control.defaultValue.
                         updateUIControl(activeControl.id, { defaultValue: e.target.checked });
                         const termNode = nodes.find(n => n.id === activeControl.bindingNodeId);
                         if (termNode) updateNode(termNode.id, { params: { ...termNode.params, value: e.target.checked } }, true);
                       }} className="w-4 h-4 rounded border-input" />
                   ) : (
                       <CommitInput type="number" value={activeControl.defaultValue ?? ''} onCommit={(raw) => {
                         const value = Number(raw);
                         if (!Number.isFinite(value)) return;
                         updateUIControl(activeControl.id, { defaultValue: value });
                         const termNode = nodes.find(n => n.id === activeControl.bindingNodeId);
                         if (termNode) updateNode(termNode.id, { params: { ...termNode.params, value } }, true);
                       }} />
                   )}
                 </FieldGroup>
              )}
           </>
        )}

        {activeEdge && (
          <>
            <FieldGroup>
              <FieldLabel>Connection</FieldLabel>
              <div className="font-mono bg-muted border border-border rounded-md px-2.5 py-1.5 text-xs">{activeEdge.sourceNode.slice(0,8)} → {activeEdge.targetNode.slice(0,8)}</div>
            </FieldGroup>
            <FieldGroup>
              <FieldLabel>Source Port</FieldLabel>
              <div className="font-mono bg-muted border border-border rounded-md px-2.5 py-1.5 text-xs">{activeEdge.sourcePort}</div>
            </FieldGroup>
            <FieldGroup>
              <FieldLabel>Target Port</FieldLabel>
              <div className="font-mono bg-muted border border-border rounded-md px-2.5 py-1.5 text-xs">{activeEdge.targetPort}</div>
            </FieldGroup>
            <FieldGroup>
              <FieldLabel>Edge ID</FieldLabel>
              <div className="font-mono text-[10px] text-muted-foreground break-all">{activeEdge.id}</div>
            </FieldGroup>
            <div className="pt-2 border-t border-border">
              <Button variant="destructive" size="sm" className="w-full gap-1.5" onClick={() => removeEdge(activeEdge.id)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
                Delete Connection
              </Button>
            </div>
          </>
        )}
      </div>
    </Panel>
  );
}
