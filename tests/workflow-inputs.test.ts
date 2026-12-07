import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDispatchInputs, validateDispatchValues, validateRef } from '../src/backend/workflow-inputs';
import { AppError } from '../src/backend/http';

const WORKFLOW = `
name: Deploy
on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      tag:
        description: Release tag
        required: true
      environment:
        type: environment
        default: production
      dry_run:
        type: boolean
        default: true
      level:
        type: choice
        options: [low, high]
        default: low
      count:
        type: number
`;

test('parseDispatchInputs：解析各种 input 类型', () => {
  const r = parseDispatchInputs(WORKFLOW);
  assert.equal(r.dispatchable, true);
  assert.deepEqual(r.inputs, [
    { name: 'tag', type: 'string', required: true, description: 'Release tag' },
    { name: 'environment', type: 'environment', required: false, default: 'production' },
    { name: 'dry_run', type: 'boolean', required: false, default: 'true' },
    { name: 'level', type: 'choice', required: false, default: 'low', options: ['low', 'high'] },
    { name: 'count', type: 'number', required: false },
  ]);
});

test('parseDispatchInputs：on 的三种写法', () => {
  assert.equal(parseDispatchInputs('on: workflow_dispatch').dispatchable, true);
  assert.equal(parseDispatchInputs('on: [push, workflow_dispatch]').dispatchable, true);
  assert.equal(parseDispatchInputs('on:\n  workflow_dispatch:\n').dispatchable, true);
  assert.equal(parseDispatchInputs('on: push').dispatchable, false);
  assert.equal(parseDispatchInputs('on:\n  push: {}\n').dispatchable, false);
  assert.equal(parseDispatchInputs('on: [unclosed').dispatchable, false);
});

test('validateDispatchValues：转成字符串，空的可选值省略', () => {
  const { inputs } = parseDispatchInputs(WORKFLOW);
  assert.deepEqual(
    validateDispatchValues(inputs, { tag: 'v1.0.0', dry_run: false, level: 'high', count: 3, environment: '' }),
    { tag: 'v1.0.0', dry_run: 'false', level: 'high', count: '3' },
  );
});

test('validateDispatchValues：拒绝未声明的参数、缺少必填、非法值', () => {
  const { inputs } = parseDispatchInputs(WORKFLOW);
  const rejects = (values: unknown, pattern: RegExp) =>
    assert.throws(() => validateDispatchValues(inputs, values), (e: unknown) => e instanceof AppError && pattern.test(e.message));
  rejects({ tag: 'v1', evil: 'x' }, /没有声明这些参数：evil/);
  rejects({}, /tag 为必填/);
  rejects({ tag: 'v1', dry_run: 'yes' }, /dry_run 必须是 true 或 false/);
  rejects({ tag: 'v1', level: 'mid' }, /level 必须是以下之一/);
  rejects({ tag: 'v1', count: 'abc' }, /count 必须是数字/);
  rejects({ tag: { nested: 1 } }, /值类型不正确/);
  rejects([], /inputs 必须是对象/);
});

test('validateRef', () => {
  assert.equal(validateRef('main'), 'main');
  assert.equal(validateRef('feature/x-1.2'), 'feature/x-1.2');
  for (const bad of ['', '../main', '/main', '-main', 'a b', 'a;b', undefined, 3]) {
    assert.throws(() => validateRef(bad), AppError, String(bad));
  }
});
