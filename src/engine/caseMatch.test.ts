import { describe, expect, it } from 'vitest';
import { resolveCaseToExecute } from './caseMatch';

describe('resolveCaseToExecute boolean 模式', () => {
  const cases = ['true', 'false'];
  it('布尔值', () => {
    expect(resolveCaseToExecute(true, 'boolean', cases, undefined)).toBe('true');
    expect(resolveCaseToExecute(false, 'boolean', cases, undefined)).toBe('false');
  });
  it("字符串 'false' 不执行 true 分支", () => {
    expect(resolveCaseToExecute('false', 'boolean', cases, undefined)).toBe('false');
    expect(resolveCaseToExecute('true', 'boolean', cases, undefined)).toBe('true');
    expect(resolveCaseToExecute(' FALSE ', 'boolean', cases, undefined)).toBe('false');
  });
  it('数字非零为 true，零为 false', () => {
    expect(resolveCaseToExecute(1, 'boolean', cases, undefined)).toBe('true');
    expect(resolveCaseToExecute(0, 'boolean', cases, undefined)).toBe('false');
  });
  it('未接线选择器取布尔默认值 false', () => {
    expect(resolveCaseToExecute(undefined, 'boolean', cases, undefined)).toBe('false');
    expect(resolveCaseToExecute(null, 'boolean', cases, undefined)).toBe('false');
  });
});
