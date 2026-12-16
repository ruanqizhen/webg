import { Play, Square, RotateCcw, Trash2, Save, FolderOpen, ZoomIn, StepForward, X, HelpCircle, Sun, Moon, Monitor, Terminal, Lightbulb } from 'lucide-react';
import { useThemeStore } from '../../store/useThemeStore';
import { useLogStore } from '../../store/useLogStore';
import { createExampleProject } from '../../lib/exampleProject';
import { createLoopExampleProject } from '../../lib/loopExampleProject';
import { useGraphStore } from '../../store/useGraphStore';
import { useProjectStore, singleVIProject } from '../../store/useProjectStore';
import { useRuntimeStore } from '../../store/useRuntimeStore';
import { useTypeErrorStore } from '../../store/useTypeErrorStore';
import { useUIStore } from '../../store/useUIStore';
import { ExecutionEngine } from '../../engine/scheduler';
import { Button } from '../ui/button';
import { BadgeDot } from '../ui/badge-dot';
import { useEffect, useRef, useState } from 'react';

/** Rejections that just mean "the user stopped the run" — never shown as errors. */
function isBenignStop(err: any): boolean {
  return err?.message === 'Execution Aborted' || err?.message === 'reset' || err?.message === 'superseded';
}

export function Toolbar({ onZoomFit }: { onZoomFit?: () => void }) {
  const { clearGraph, nodes, edges, uiControls } = useGraphStore();
  const { exportProject, loadProject, openVI } = useProjectStore.getState();
  const runtimeStore = useRuntimeStore();
  const typeErrors = useTypeErrorStore(s => s.errors);
  const [showTypeErrors, setShowTypeErrors] = useState(false);
  const { theme, setTheme } = useThemeStore();
  const consoleVisible = useLogStore((s) => s.isVisible);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const engineRef = useRef<ExecutionEngine | null>(null);

  // Pre-run checks shared by Run and Step. Returns false when the run
  // should not start (empty diagram, or user declines despite type errors).
  const confirmRun = (): boolean => {
    if (nodes.length === 0) {
      runtimeStore.setError('Nothing to run: the diagram is empty.');
      return false;
    }
    const errors = useTypeErrorStore.getState().errors;
    if (errors.length > 0) {
      return window.confirm(
        `There ${errors.length === 1 ? 'is 1 type error' : `are ${errors.length} type errors`} (broken arrow). Run anyway?`
      );
    }
    return true;
  };

  const handleRun = async () => {
    if (engineRef.current) return;
    if (!confirmRun()) return;
    // Clear stale port values / node states from previous runs (deleted nodes, rewired edges)
    runtimeStore.resetRuntime();
    runtimeStore.setRunning(true);
    runtimeStore.setError(null);
    runtimeStore.setStepMode(false);
    const engine = new ExecutionEngine(
       { nodes, edges, uiControls },
       useRuntimeStore.getState(),
       runtimeStore.setNodeState,
       runtimeStore.setPortValue,
       undefined,
       true
    );
    engineRef.current = engine;
    try {
      await engine.executeAll();
    } catch (err: any) {
      if (!isBenignStop(err)) {
        runtimeStore.setError(err.message || 'Unknown execution error');
      }
    } finally {
      // Only the current engine may clear run state: a stopped engine
      // unwinding late must not kill a newer run's Stop button.
      if (engineRef.current === engine) {
        engineRef.current = null;
        runtimeStore.setRunning(false);
      }
    }
  };

  const handleStepRun = async () => {
    if (engineRef.current) return;
    if (!confirmRun()) return;
    // Clear stale port values / node states from previous runs (deleted nodes, rewired edges)
    runtimeStore.resetRuntime();
    runtimeStore.setRunning(true);
    runtimeStore.setError(null);
    runtimeStore.setStepMode(true);
    const engine = new ExecutionEngine(
       { nodes, edges, uiControls },
       useRuntimeStore.getState(),
       runtimeStore.setNodeState,
       runtimeStore.setPortValue,
       {
         // Read fresh store state inside callbacks: the render-time
         // snapshot still has isStepMode=false at click time, which made
         // Step run straight through without pausing.
         isPaused: () => useRuntimeStore.getState().checkIsPaused(),
         onContinue: () => {},
         onNodeStart: (nodeId) => useRuntimeStore.getState().setCurrentStepNode(nodeId),
         onNodeFinish: () => useRuntimeStore.getState().setCurrentStepNode(null),
         shouldPause: async (nodeId) => {
           const rt = useRuntimeStore.getState();
           const node = nodes.find(n => n.id === nodeId);
           if (rt.isStepMode || node?.breakpoint) {
             rt.setCurrentStepNode(nodeId);
             await rt.waitForStep();
             return true;
           }
           return false;
         }
       }
    );
    engineRef.current = engine;
    try {
      await engine.executeAll();
    } catch (err: any) {
      if (!isBenignStop(err)) {
        runtimeStore.setError(err.message || 'Unknown execution error');
      }
    } finally {
      if (engineRef.current === engine) {
        engineRef.current = null;
        runtimeStore.setRunning(false);
        runtimeStore.setStepMode(false);
      }
    }
  };

  const handleStop = () => {
    // Abort and unblock any step pause. Run state is cleared by the run's
    // finally once the engine settles (abort interrupts Wait, so this is
    // prompt). Clearing it here would let a new run start while the old
    // engine is still unwinding.
    engineRef.current?.abort();
    runtimeStore.resetDebug();
  };

  // Load/Clear replace the graph under a possibly running engine: abort it
  // and detach immediately so it can't write into the new graph and Run
  // isn't blocked. The identity check in each run's finally keeps the old
  // engine from clearing a newer run's state when it settles.
  const stopAndDetachEngine = () => {
    engineRef.current?.abort();
    engineRef.current = null;
    runtimeStore.resetDebug();
    runtimeStore.setRunning(false);
  };

  // A run belongs to its VI: the runtime store is single-VI, so switching
  // tabs (or closing the last VI) stops any run in progress rather than
  // letting it write into the next VI's view.
  const activeViId = useProjectStore(s => s.activeViId);
  const prevViIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevViIdRef.current !== null && prevViIdRef.current !== activeViId && engineRef.current) {
      handleStop();
    }
    prevViIdRef.current = activeViId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViId]);

  const cycleTheme = () => {
    const next: Record<string, 'light' | 'dark' | 'system'> = { light: 'dark', dark: 'system', system: 'light' };
    setTheme(next[theme]);
  };

  // Examples open as a new tab and never replace the current VI, so no
  // discard confirmation is needed anymore.
  const [showExamples, setShowExamples] = useState(false);
  const EXAMPLES = [
    {
      name: 'Temperature Conversion',
      description: 'Celsius → Fahrenheit, with an over-100 indicator',
      create: createExampleProject,
    },
    {
      name: 'Loop Demo',
      description: 'For/While loops with shift registers',
      create: createLoopExampleProject,
    },
  ];

  const handleClear = () => {
    if (window.confirm('Clear the entire project? This action cannot be undone.')) {
      stopAndDetachEngine();
      clearGraph();
    }
  };

  const handleReset = () => runtimeStore.resetRuntime();
  const handleContinue = () => runtimeStore.continueExecution();

  const handleSave = () => {
    try {
      const project = exportProject();
      const json = JSON.stringify(project, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `webg-project_${new Date().toISOString().slice(0,10)}.webg`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (err: any) {
      alert('Failed to save: ' + (err?.message || 'Unknown error'));
    }
  };

  const handleLoad = () => fileInputRef.current?.click();
  const MAX_FILE_SIZE = 20 * 1024 * 1024;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_FILE_SIZE) {
      alert(`File too large (${(file.size/1024/1024).toFixed(1)}MB). Max 20MB.`);
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const result = event.target?.result;
        if (typeof result !== 'string') throw new Error('Invalid file content');
        const data = JSON.parse(result);
        // Importing replaces the whole project (all tabs): confirm when
        // there is work to lose, and stop any run first so the old engine
        // can't keep writing into the loaded graph. (Loading a file whose
        // activeViId matches the current one doesn't trigger the tab-switch
        // stop effect, so this must be explicit.)
        const project = useProjectStore.getState();
        const hasContent =
          useGraphStore.getState().nodes.length > 0 ||
          project.vis.some(v => v.id !== project.activeViId && v.graph.nodes.length > 0);
        if (hasContent && !window.confirm('Load this file? It will replace the current project (all tabs). Unsaved work will be lost.')) {
          return;
        }
        stopAndDetachEngine();
        // v2 project file, or a v1 single graph (old .webg / bare JSON):
        // the latter becomes one VI named after the file.
        const baseName = file.name.replace(/\.(webg|json)$/i, '') || 'Untitled 1';
        if (data.vis) loadProject(data);
        else if (data.graph) loadProject(singleVIProject(data.graph, baseName));
        else if (data.nodes) loadProject(singleVIProject(data, baseName));
        else throw new Error('Invalid file format');
      } catch (err: any) {
        alert("Failed to load: " + (err.message || 'Unknown error'));
      }
    };
    reader.onerror = () => alert("Failed to read file");
    reader.readAsText(file);
    e.target.value = '';
  };

  const hasError = !!runtimeStore.errorMessage;
  const statusMeta = hasError
    ? { dot: 'error' as const, label: 'Error', pulse: false }
    : runtimeStore.isPaused
      ? { dot: 'paused' as const, label: 'Paused', pulse: true }
      : runtimeStore.isRunning
        ? { dot: 'running' as const, label: 'Running', pulse: true }
        : { dot: 'idle' as const, label: 'Idle', pulse: false };

  return (
    <>
      <div className="h-12 border-b border-border flex items-center px-3 justify-between bg-card shrink-0">
        <input type="file" ref={fileInputRef} onChange={handleFileChange} accept=".webg,.json" className="hidden" />

        {/* Logo */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="w-7 h-7 rounded-md bg-foreground text-background flex items-center justify-center font-bold text-[13px] tracking-tight">W</div>
          <span className="font-semibold text-[15px] tracking-tight">WebG</span>
          <span className="text-[11px] text-muted-foreground font-mono ml-1 hidden sm:inline">v0</span>
        </div>

        {/* Center */}
        <div className="flex items-center gap-1">
          <Button size="sm" variant="secondary" onClick={handleSave} className="gap-1.5 h-7"><Save size={14} /> Save</Button>
          <Button size="sm" variant="secondary" onClick={handleLoad} className="gap-1.5 h-7"><FolderOpen size={14} /> Load</Button>
          <div className="relative">
            <Button size="sm" variant="secondary" onClick={() => setShowExamples(v => !v)} className="gap-1.5 h-7"><Lightbulb size={14} /> Examples</Button>
            {showExamples && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowExamples(false)} />
                <div className="absolute left-0 top-full mt-1.5 z-50 w-72 rounded-md border border-border bg-popover text-popover-foreground shadow-md py-1">
                  {EXAMPLES.map(ex => (
                    <button
                      key={ex.name}
                      onClick={() => {
                        openVI(ex.name, ex.create());
                        setShowExamples(false);
                      }}
                      className="w-full text-left px-3 py-2 hover:bg-muted"
                    >
                      <div className="text-sm font-medium">{ex.name}</div>
                      <div className="text-xs text-muted-foreground">{ex.description}</div>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <Button size="sm" variant="secondary" onClick={onZoomFit} className="gap-1.5 h-7"><ZoomIn size={14} /> Fit</Button>

          <div className="w-px h-4 bg-border mx-1.5" />

          {runtimeStore.isPaused ? (
            <Button size="sm" onClick={handleContinue} className="gap-1.5 h-7"><Play size={14} /> Continue</Button>
          ) : (
            <>
              <Button size="sm" onClick={handleRun} disabled={runtimeStore.isRunning} className="gap-1.5 h-7"><Play size={14} /> Run</Button>
              <Button size="sm" variant="secondary" onClick={handleStepRun} disabled={runtimeStore.isRunning} className="gap-1.5 h-7"><StepForward size={14} /> Step</Button>
            </>
          )}

          <Button size="sm" variant="secondary" onClick={handleStop} disabled={!runtimeStore.isRunning} className="gap-1.5 h-7"><Square size={14} /> Stop</Button>
          <Button size="sm" variant="ghost" onClick={handleReset} disabled={runtimeStore.isRunning && !runtimeStore.isPaused} className="gap-1.5 h-7 text-muted-foreground"><RotateCcw size={14} /> Reset</Button>
        </div>

        {/* Right */}
        <div className="flex items-center gap-1 shrink-0">
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-muted/50 border border-transparent mr-1">
            <BadgeDot status={statusMeta.dot} pulse={statusMeta.pulse} />
            <span className="text-xs font-medium text-muted-foreground">{statusMeta.label}</span>
          </div>

          <div className="w-px h-4 bg-border mx-1 hidden sm:block" />

          <Button size="sm" variant="ghost" onClick={handleClear} className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive" title="Clear"><Trash2 size={14} /></Button>

          <div className="w-px h-4 bg-border mx-1 hidden sm:block" />

          <Button size="sm" variant="ghost" onClick={cycleTheme} className="h-7 w-7 p-0 text-muted-foreground" title={`Theme: ${theme}`}>
            {theme === 'light' && <Sun size={14} />}
            {theme === 'dark' && <Moon size={14} />}
            {theme === 'system' && <Monitor size={14} />}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => useLogStore.getState().toggleVisible()} className={`h-7 w-7 p-0 ${consoleVisible ? 'text-foreground' : 'text-muted-foreground'}`} title="Console"><Terminal size={14} /></Button>
          <Button size="sm" variant="ghost" onClick={() => window.open('https://github.com/ruanqizhen/webg/blob/main/README.md', '_blank')} className="h-7 w-7 p-0 text-muted-foreground" title="Help"><HelpCircle size={14} /></Button>
        </div>
      </div>

      {hasError && (
        <div className="bg-destructive/10 border-b border-destructive/20 px-3 py-2 flex items-center gap-2.5 text-sm">
          <BadgeDot status="error" />
          <span className="text-destructive font-medium flex-1 truncate text-xs">{runtimeStore.errorMessage}</span>
          <Button size="sm" variant="ghost" onClick={() => runtimeStore.setError(null)} className="h-6 w-6 p-0 text-destructive/60 hover:text-destructive"><X size={14} /></Button>
        </div>
      )}

      {typeErrors.length > 0 && (
        <div className="bg-amber-500/10 border-b border-amber-500/20 px-3 py-2 flex flex-col gap-1.5 text-sm">
          <div className="flex items-center gap-2.5">
            <BadgeDot status="warning" />
            <span className="text-amber-700 dark:text-amber-400 font-medium flex-1 text-xs">{typeErrors.length} type error{typeErrors.length>1?'s':''} — Broken Arrow</span>
            <Button size="sm" variant="ghost" onClick={() => setShowTypeErrors(!showTypeErrors)} className="h-6 px-2 text-[11px] text-amber-700 dark:text-amber-400">{showTypeErrors ? 'Hide' : 'View'}</Button>
            <Button size="sm" variant="ghost" onClick={() => useTypeErrorStore.getState().clear()} className="h-6 w-6 p-0 text-amber-700/60 hover:text-amber-700"><X size={14} /></Button>
          </div>
          {showTypeErrors && (
            <div className="flex flex-col gap-1 mt-1 max-h-[120px] overflow-y-auto">
              {typeErrors.map(err => (
                <div key={err.id} className="flex items-center gap-2 text-[11px] font-mono bg-card border border-border rounded px-2 py-1">
                  <span className="text-muted-foreground truncate">{err.sourceNode.slice(0,6)}.{err.sourcePort} ({err.sourceType})</span>
                  <span className="text-muted-foreground">→</span>
                  <span className="text-foreground truncate">{err.targetNode.slice(0,6)}.{err.targetPort} ({err.targetType})</span>
                  <span className="ml-auto text-destructive truncate max-w-[200px]">{err.message}</span>
                  <Button size="sm" variant="ghost" className="h-5 w-5 p-0 ml-1" onClick={() => {
                    useUIStore.getState().setSelectedNodeId(err.targetNode);
                  }} title="Focus"><span className="text-[10px]">◉</span></Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
