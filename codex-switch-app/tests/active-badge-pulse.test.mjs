import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('function requestProfileUsage('), source.indexOf('function updateNativeTray('));

test('the ten-second monitor refresh pulses a monitored non-active card button', async () => {
  const calls = [];
  const badge = {
    classList: {
      remove(name) { calls.push(['remove', name]); },
      add(name) { calls.push(['add', name]); }
    },
    offsetWidth: 12
  };
  const card = {
    getAttribute(name) { return name === 'data-profile' ? 'A' : ''; },
    querySelector(selector) { return selector === '.profile-monitor-button' ? badge : null; }
  };
  const context = vm.createContext({
    profiles: [{ name: 'A', active: false }],
    isProfileMonitored: () => true,
    usageRequests: new Map(),
    els: { profileList: { querySelectorAll() { return [card]; } } },
    window: { setTimeout(fn) { fn(); } },
    invokeBackend(command, args) {
      assert.equal(command, 'refresh_profile_usage');
      assert.equal(args.profileName, 'A');
      return Promise.resolve({ profileName: 'A', primaryLeft: 84 });
    },
    applyProfileUsage(usage) { calls.push(['apply', usage.profileName]); },
    console
  });
  vm.runInContext(code + '\nrefreshOneProfileUsage("A", { silent: true, pulseMonitor: true });', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [
    ['apply', 'A'],
    ['remove', 'active-refresh-pulse'],
    ['add', 'active-refresh-pulse'],
    ['remove', 'active-refresh-pulse']
  ]);
});

test('an unmonitored active profile never pulses', async () => {
  const calls = [];
  const context = vm.createContext({
    profiles: [{ name: 'A', active: true }],
    isProfileMonitored: () => false,
    usageRequests: new Map(),
    els: { profileList: { querySelectorAll() { calls.push('queried'); return []; } } },
    window: { setTimeout() { calls.push('timer'); } },
    invokeBackend() { return Promise.resolve({ profileName: 'A' }); },
    applyProfileUsage() {},
    console
  });
  vm.runInContext(code + '\nrefreshOneProfileUsage("A", { silent: true, pulseMonitor: true });', context);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
});
