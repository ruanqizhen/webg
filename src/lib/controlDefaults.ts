export type ControlType =
  | 'numberInput'
  | 'button' // legacy: kept for .webg compatibility, UI shows as Switch
  | 'switch'
  | 'numberIndicator'
  | 'textLabel'
  | 'gauge'
  | 'indicatorLight'
  | 'slider'
  | 'knob'
  | 'tank'
  | 'array';

export interface ControlDefault {
  defaultValue: any;
  min?: number;
  max?: number;
  step?: number;
  colorOn?: string;
  colorOff?: string;
  width?: number;
  height?: number;
}

/** Shared defaults for all UI control types — single source of truth
 *  Colors use professional muted palette matching --data-boolean token.
 *  `button` type is kept for backward compatibility; new files should use `switch`.
 */
export const controlDefaults: Record<string, ControlDefault> = {
  numberInput: { min: 0, max: 100, step: 1, defaultValue: 0, width: 140, height: 36 },
  button: { colorOn: '#2E7D32', colorOff: '#E5E7EB', defaultValue: false, width: 80, height: 36 }, // legacy
  switch: { colorOn: '#2E7D32', colorOff: '#E5E7EB', defaultValue: false, width: 80, height: 36 },
  numberIndicator: { defaultValue: 0, width: 120, height: 36 },
  textLabel: { defaultValue: '', width: 140, height: 32 },
  gauge: { min: 0, max: 100, colorOn: '#2E7D32', defaultValue: 0, width: 120, height: 90 },
  indicatorLight: { colorOn: '#2E7D32', colorOff: '#E5E7EB', defaultValue: false, width: 48, height: 48 },
  slider: { min: 0, max: 100, step: 1, defaultValue: 0, width: 160, height: 44 },
  knob: { min: 0, max: 100, step: 1, defaultValue: 0, width: 72, height: 72 },
  tank: { min: 0, max: 100, colorOn: '#2563EB', defaultValue: 0, width: 56, height: 140 },
  array: { defaultValue: [], width: 160, height: 64 },
};

export function getControlDefault(type: string): ControlDefault | undefined {
  return (controlDefaults as any)[type];
}

/** Fresh copy of a control type's default value. The array default (`[]`)
 *  must never be shared between controls or with the defaults table. */
export function cloneControlDefaultValue(type: string): any {
  const v = controlDefaults[type]?.defaultValue ?? 0;
  return Array.isArray(v) ? [...v] : v;
}

/** Data type of a control's terminal port. Follows the registry's type
 *  names: 'boolean' | 'string' | 'number' | 'integer' | 'array' (array
 *  element types use the `number[]` style once an element is chosen). */
export function getControlPortType(type: string, numberType?: 'real' | 'integer'): string {
  if (type === 'button' || type === 'switch' || type === 'indicatorLight') return 'boolean';
  if (type === 'textLabel') return 'string';
  if (type === 'array') return 'array';
  return numberType === 'integer' ? 'integer' : 'number';
}

/** Build the io.terminal node bound to a new front-panel control.
 *  params.value starts at the control's default value — the engine reads
 *  it before control.defaultValue, so the two must agree from birth
 *  (previously array/text terminals started as scalar 0). */
export function createTerminalForControl(opts: {
  id: string;
  type: string;
  direction: 'control' | 'indicator';
  position: { x: number; y: number };
  numberType?: 'real' | 'integer';
}): any {
  const portType = getControlPortType(opts.type, opts.numberType);
  const terminal: any = {
    id: opts.id,
    type: 'io.terminal',
    position: opts.position,
    inputs: [],
    outputs: [],
    params: { value: cloneControlDefaultValue(opts.type) },
  };
  if (opts.direction === 'indicator') {
    terminal.inputs = [{ name: 'input', type: portType, direction: 'input', id: 'input' }];
  } else {
    terminal.outputs = [{ name: 'output', type: portType, direction: 'output', id: 'output' }];
  }
  return terminal;
}

/** Parse text typed into a numeric control. Returns null for empty or
 *  non-numeric text (caller reverts instead of writing NaN), otherwise
 *  the value clamped to [min, max] where those bounds are set. */
export function parseClampedNumber(raw: string, min?: number, max?: number): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const v = Number(trimmed);
  if (!Number.isFinite(v)) return null;
  let clamped = v;
  if (min !== undefined) clamped = Math.max(min, clamped);
  if (max !== undefined) clamped = Math.min(max, clamped);
  return clamped;
}
