import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('function formatPlan('), source.indexOf('function usageActivityState('));

test('Pro lite shows Pro100 and uses weekly quota even with a stale five-hour reading', () => {
  const context = vm.createContext({});
  vm.runInContext(helpers, context);
  for (const plan of ['prolite', 'pro_lite', 'pro-lite']) {
    assert.equal(context.formatPlan(plan), 'Pro100');
    assert.equal(context.displayedFiveHourLeft({ plan, primaryLeft: 99, secondaryLeft: 42 }), 42);
    assert.equal(context.displayedFiveHourLeft({ plan, primaryLeft: 99 }), undefined);
  }
  assert.equal(context.displayedFiveHourLeft({ plan: 'plus', primaryLeft: 99, secondaryLeft: 42 }), 99);
  assert.equal(context.displayedFiveHourLeft({ plan: 'pro', primaryLeft: 99, secondaryLeft: 42 }), 99);
});
