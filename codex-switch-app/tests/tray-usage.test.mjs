import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const update = source.slice(source.indexOf('function isWeeklyOnlyProfile('), source.indexOf('function usageActivityState(')) +
  source.slice(source.indexOf('function updateNativeTray()'), source.indexOf('function invokeWindowCommand('));

test('tray payload retains account selection and sends finite remaining quota or null', async () => {
  const calls = [];
  const context = vm.createContext({
    confirmDialogOpen: false,
    usageCache: {},
    profiles: [{ name: 'A', active: true, primaryLeft: 85 }, { name: 'B', active: false, primaryLeft: NaN }, { name: 'C', active: false }],
    getTauriInvoke: () => (command, payload) => { calls.push({ command, payload }); return Promise.resolve(); },
    console
  });
  vm.runInContext(update + '\nupdateNativeTray();', context);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ command: 'update_tray_profiles', payload: { profiles: [
    { name: 'A', active: true, source: null, balance: null, primaryLeft: 85 },
    { name: 'B', active: false, source: null, balance: null, primaryLeft: null },
    { name: 'C', active: false, source: null, balance: null, primaryLeft: null }
  ] } }]);
});

test('relay tray payload uses account balance including zero and missing readings', () => {
  const calls = [];
  const context = vm.createContext({
    confirmDialogOpen: false,
    profiles: ['A', 'B', 'C'].map(name => ({ name, active: name === 'A', source: 'relay' })),
    usageCache: { A: { relay: { balance: '30.0000' } }, B: { relay: { balance: '0' } } },
    getTauriInvoke: () => (command, payload) => { calls.push(payload); return Promise.resolve(); },
    console
  });
  vm.runInContext(update + '\nupdateNativeTray();', context);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].profiles.map(profile => profile.balance))), ['30.0000', '0', null]);
});

test('Pro lite tray reads weekly quota instead of a cached five-hour value', () => {
  const calls = [];
  const context = vm.createContext({
    confirmDialogOpen: false, usageCache: {},
    profiles: [{ name: 'Pro100', plan: 'prolite', active: true, primaryLeft: 99, secondaryLeft: 42 }],
    getTauriInvoke: () => (command, payload) => { calls.push(payload); return Promise.resolve(); }, console
  });
  vm.runInContext(update + '\nupdateNativeTray();', context);
  assert.equal(calls[0].profiles[0].primaryLeft, 42);
});
