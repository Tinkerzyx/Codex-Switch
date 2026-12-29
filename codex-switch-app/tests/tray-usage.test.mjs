import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const update = source.slice(source.indexOf('function updateNativeTray()'), source.indexOf('function invokeWindowCommand('));

test('tray payload retains account selection and sends finite remaining quota or null', async () => {
  const calls = [];
  const context = vm.createContext({
    confirmDialogOpen: false,
    profiles: [{ name: 'A', active: true, primaryLeft: 85 }, { name: 'B', active: false, primaryLeft: NaN }, { name: 'C', active: false }],
    getTauriInvoke: () => (command, payload) => { calls.push({ command, payload }); return Promise.resolve(); },
    console
  });
  vm.runInContext(update + '\nupdateNativeTray();', context);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ command: 'update_tray_profiles', payload: { profiles: [
    { name: 'A', active: true, primaryLeft: 85 },
    { name: 'B', active: false, primaryLeft: null },
    { name: 'C', active: false, primaryLeft: null }
  ] } }]);
});
