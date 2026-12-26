import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('function requestProfileUsage('), source.indexOf('function updateNativeTray('));

test('only enabled monitors refresh every ten seconds; active status does not affect the minute schedule', async () => {
  const monitored = new Set(['B']);
  const intervals = new Map();
  const requests = [];
  const pending = [];
  const context = vm.createContext({
    profiles: [{ name: 'A', active: true }, { name: 'B', active: false }],
    isProfileMonitored: name => monitored.has(name),
    usageRequests: new Map(), usageRefreshTimer: null, monitoredUsageRefreshTimer: null,
    usageRefreshRunning: false, initialUsageRefreshed: false, usageRefreshRunId: 0,
    isMockMode: false, profileSwitchRunning: false, loginWatchTimer: null, autoFiveHourScheduler: null,
    window: { setInterval(fn, delay) { intervals.set(delay, fn); return delay; }, setTimeout(fn) { fn(); } },
    invokeBackend(command, args) { requests.push(args.profileName); return new Promise(resolve => pending.push(resolve)); },
    applyProfileUsage() {}, saveProfileSnapshot() {}, setStatus() {}, console
  });
  vm.runInContext(code + '\nstartUsageRefreshTimer();', context);
  assert.deepEqual([...intervals.keys()].sort((a, b) => a - b), [10000, 60000]);
  intervals.get(10000)();
  intervals.get(10000)();
  assert.deepEqual(requests, ['B']);
  intervals.get(60000)();
  assert.deepEqual(requests, ['B', 'A']);
  pending.splice(0).forEach(resolve => resolve({}));
  await new Promise(resolve => setImmediate(resolve));
  monitored.delete('B');
  monitored.add('A');
  context.profiles[0].active = false;
  context.profiles[1].active = true;
  intervals.get(10000)();
  assert.deepEqual(requests, ['B', 'A', 'A']);
  pending.splice(0).forEach(resolve => resolve({}));
  await new Promise(resolve => setImmediate(resolve));
  intervals.get(60000)();
  assert.deepEqual(requests, ['B', 'A', 'A', 'B']);
  pending.splice(0).forEach(resolve => resolve({}));
});
