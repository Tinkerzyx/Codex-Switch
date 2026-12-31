import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const switchFunction = source.slice(source.indexOf('function switchProfile('), source.indexOf('function startLoginWatch('));

test('rapid switch requests cannot overlap, and errors release the switch guard', async () => {
  for (const failure of [false, true]) {
    let finish;
    const calls = [];
    const ctx = {
      profileSwitchRunning: false,
      loginWatchTimer: null,
      fiveHourConfirmedProfiles: new Set(),
      getProfileByName: name => ({ name }),
      scheduleSelectionClear() {}, renderProfiles() {}, showToast() {}, setStatus() {},
      runBackendAction(command, args) {
        calls.push({ command, args });
        return new Promise((resolve, reject) => { finish = failure ? reject : resolve; });
      }
    };
    vm.createContext(ctx);
    vm.runInContext(switchFunction, ctx);
    ctx.switchProfile('A', true);
    ctx.switchProfile('B', true);
    assert.equal(ctx.profileSwitchRunning, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args.profileName, 'A');
    finish(failure ? new Error('failed') : {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.profileSwitchRunning, false);
    ctx.switchProfile('B', true);
    assert.equal(calls.length, 2);
    finish(failure ? new Error('failed') : {});
    await new Promise(resolve => setImmediate(resolve));
  }
});

test('quota-only cards block both card and tray switching before confirmation or backend work', () => {
  const calls = [];
  const ctx = vm.createContext({ profileSwitchRunning: false, loginWatchTimer: null, currentLanguage: 'zh-cn',
    getProfileByName: () => ({ name: 'Team', source: 'oauth_import' }),
    setStatus: message => calls.push(message),
    showConfirmDialog() { throw new Error('Must not show activation confirmation'); },
    runBackendAction() { throw new Error('Must not activate'); }
  });
  vm.runInContext(switchFunction, ctx);
  ctx.switchProfile('Team', false);
  ctx.switchProfile('Team', true);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(message => message.includes('不能切换')));
});

test('an active new-account login blocks switching an existing profile', () => {
  let invoked = false;
  const ctx = vm.createContext({ profileSwitchRunning: false, loginWatchTimer: 1,
    runBackendAction() { invoked = true; }
  });
  vm.runInContext(switchFunction, ctx);
  ctx.switchProfile('A', true);
  assert.equal(invoked, false);
});
