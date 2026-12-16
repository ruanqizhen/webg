import { describe, expect, it } from 'vitest';
import {
  cloneControlDefaultValue,
  createTerminalForControl,
  getControlPortType,
  parseClampedNumber,
} from './controlDefaults';

describe('getControlPortType', () => {
  it('maps control types to registry data types', () => {
    expect(getControlPortType('button')).toBe('boolean');
    expect(getControlPortType('switch')).toBe('boolean');
    expect(getControlPortType('indicatorLight')).toBe('boolean');
    expect(getControlPortType('textLabel')).toBe('string');
    expect(getControlPortType('array')).toBe('array');
    expect(getControlPortType('slider')).toBe('number');
    expect(getControlPortType('numberInput', 'integer')).toBe('integer');
    expect(getControlPortType('numberInput', 'real')).toBe('number');
  });
});

describe('createTerminalForControl', () => {
  it('array control terminal starts with an array value, not scalar 0', () => {
    const term = createTerminalForControl({ id: 't1', type: 'array', direction: 'control', position: { x: 0, y: 0 } });
    expect(term.params.value).toEqual([]);
    expect(term.outputs).toEqual([{ name: 'output', type: 'array', direction: 'output', id: 'output' }]);
    expect(term.inputs).toEqual([]);
  });

  it('text indicator terminal starts with a string value and input port', () => {
    const term = createTerminalForControl({ id: 't2', type: 'textLabel', direction: 'indicator', position: { x: 0, y: 0 } });
    expect(term.params.value).toBe('');
    expect(term.inputs[0].type).toBe('string');
    expect(term.outputs).toEqual([]);
  });

  it('switch terminal starts false with boolean port', () => {
    const term = createTerminalForControl({ id: 't3', type: 'switch', direction: 'control', position: { x: 0, y: 0 } });
    expect(term.params.value).toBe(false);
    expect(term.outputs[0].type).toBe('boolean');
  });

  it('array defaults are not shared between terminals', () => {
    const a = cloneControlDefaultValue('array');
    const b = cloneControlDefaultValue('array');
    a.push(1);
    expect(b).toEqual([]);
  });
});

describe('parseClampedNumber', () => {
  it('parses decimals and negatives', () => {
    expect(parseClampedNumber('1.5')).toBe(1.5);
    expect(parseClampedNumber('-2.5')).toBe(-2.5);
    expect(parseClampedNumber(' 3 ')).toBe(3);
  });

  it('rejects empty and non-numeric text instead of producing NaN', () => {
    expect(parseClampedNumber('')).toBeNull();
    expect(parseClampedNumber('-')).toBeNull();
    expect(parseClampedNumber('abc')).toBeNull();
    expect(parseClampedNumber('1e999')).toBeNull();
  });

  it('clamps to min/max when set', () => {
    expect(parseClampedNumber('999', 0, 100)).toBe(100);
    expect(parseClampedNumber('-5', 0, 100)).toBe(0);
    expect(parseClampedNumber('50', 0, 100)).toBe(50);
    expect(parseClampedNumber('999')).toBe(999);
  });
});
