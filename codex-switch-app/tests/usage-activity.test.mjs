import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const state = source.slice(source.indexOf('function usageActivityState('), source.indexOf('function updateUsageActivityDots('));
const apply = source.slice(source.indexOf('function applyProfileUsage('), source.indexOf('function markImportedTokenExpired('));

test('quota activity records real decreases, survives unchanged/missing samples, and ages at exact boundaries', () => {
  let now = 1000000;
  const notifications = [];
  const ctx = vm.createContext({
    Date: { now: () => now }, usageCache: {}, profiles: [{ name: 'A', active: true }],
    profileMonitors: { A: true }, monitorBaselines: new Map(), window: { localStorage: {} },
    invokeBackend(command, payload) { notifications.push({ command, payload }); return Promise.resolve(); },
    autoFiveHourScheduler: null, saveUsageCache() {}, updateNativeTray() {}
  });
  vm.runInContext(state + apply, ctx);
  const sample = primaryLeft => ctx.applyProfileUsage({ profileName: 'A', primaryLeft }, { render: false });
  sample(85);
  assert.equal(notifications.length, 0);
  assert.equal(ctx.usageActivityState(ctx.usageCache.A.lastDecreaseAt, now), 'gray');
  sample(84);
  assert.equal(notifications.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(notifications[0])), {
    command: 'notify_usage_decrease', payload: { profileName: 'A', previous: 85, current: 84 }
  });
  assert.equal(ctx.usageCache.A.lastDecreaseAt, now);
  assert.equal(ctx.usageActivityState(ctx.usageCache.A.lastDecreaseAt, now + 59999), 'green');
  assert.equal(ctx.usageActivityState(ctx.usageCache.A.lastDecreaseAt, now + 60000), 'yellow');
  assert.equal(ctx.usageActivityState(ctx.usageCache.A.lastDecreaseAt, now + 299999), 'yellow');
  assert.equal(ctx.usageActivityState(ctx.usageCache.A.lastDecreaseAt, now + 300000), 'blue');
  assert.equal(ctx.usageActivityState(ctx.usageCache.A.lastDecreaseAt, now + 599999), 'blue');
  assert.equal(ctx.usageActivityState(ctx.usageCache.A.lastDecreaseAt, now + 600000), 'gray');
  assert.equal(ctx.usageActivityState(ctx.usageCache.A.lastDecreaseAt, now + 3600000), 'gray');
  now += 10000;
  sample(84);
  sample(null);
  assert.equal(ctx.usageCache.A.primaryLeft, 84);
  assert.equal(ctx.usageCache.A.lastDecreaseAt, 1000000);
  sample(100);
  assert.equal(notifications.length, 1);
  assert.equal(ctx.usageCache.A.lastDecreaseAt, 1000000);
  sample(99);
  assert.equal(ctx.usageCache.A.lastDecreaseAt, now);
  assert.equal(notifications.length, 2);
  ctx.profileMonitors.A = false;
  sample(98);
  assert.equal(notifications.length, 2);
});

test('monitor toggles persist separately per profile and reset the observation baseline', async () => {
  const storage = new Map();
  const requests = [];
  const ctx = vm.createContext({
    profiles: [{ name: 'A' }, { name: 'B' }, { name: 'Relay', source: 'relay' }],
    profileMonitors: {}, monitorBaselines: new Map([['A', 85]]),
    usageCache: { A: { primaryLeft: 85, lastDecreaseAt: 1000000 } },
    currentLanguage: 'zh-cn', profileSwitchRunning: false, loginWatchTimer: null,
    window: { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } },
    saveUsageCache() {}, renderProfiles() {}, showToast() {}, console,
    invokeBackend() { return Promise.resolve(); },
    refreshOneProfileUsage(name) { requests.push(name); }
  });
  vm.runInContext(state, ctx);
  ctx.profileMonitors.Relay = true;
  assert.equal(ctx.isProfileMonitored('Relay'), false);
  ctx.toggleProfileMonitor('Relay');
  assert.deepEqual(requests, []);
  assert.equal(ctx.isProfileMonitored('A'), false);
  ctx.toggleProfileMonitor('A');
  assert.equal(ctx.isProfileMonitored('A'), true);
  assert.equal(ctx.isProfileMonitored('B'), false);
  assert.equal(ctx.monitorBaselines.has('A'), false);
  assert.equal(ctx.usageCache.A.lastDecreaseAt, undefined);
  assert.equal(ctx.loadProfileMonitors().A, true);
  assert.deepEqual(requests, ['A']);
  ctx.toggleProfileMonitor('B');
  ctx.toggleProfileMonitor('A');
  assert.equal(ctx.isProfileMonitored('A'), false);
  assert.equal(ctx.isProfileMonitored('B'), true);
  assert.equal(ctx.loadProfileMonitors().A, undefined);
  assert.equal(ctx.loadProfileMonitors().B, true);
});
