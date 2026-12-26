import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const dialog = source.slice(source.indexOf('function showConfirmDialog('), source.indexOf('function showPromptDialog('));
function setup() {
  const element = () => ({ hidden: true, checked: false, value: '', classList: { add() {}, remove() {} }, setAttribute() {}, focus() {} });
  const els = Object.fromEntries(['confirmTitle', 'confirmMessage', 'confirmInput', 'confirmChoice', 'confirmLayer', 'confirmOkBtn', 'confirmCancelBtn', 'defaultBrowserOption', 'defaultBrowserLogin', 'defaultBrowserLabel'].map(key => [key, element()]));
  const context = vm.createContext({ els, t: key => key });
  vm.runInContext(dialog, context);
  return { els, context };
}
test('new profile checkbox returns browser choice, resets on reopening, and stays hidden in other confirmations', async () => {
  const { els, context } = setup();
  const first = vm.runInContext('showConfirmDialog("New", "Internal", {defaultBrowser:true})', context);
  assert.equal(els.defaultBrowserOption.hidden, false);
  els.defaultBrowserLogin.checked = true;
  els.defaultBrowserLogin.onchange.call(els.defaultBrowserLogin);
  assert.equal(els.confirmMessage.textContent, 'defaultBrowserLoginHint');
  els.confirmOkBtn.onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(await first)), { confirmed: true, defaultBrowser: true });
  const second = vm.runInContext('showConfirmDialog("New", "Internal", {defaultBrowser:true})', context);
  assert.equal(els.defaultBrowserLogin.checked, false);
  els.confirmCancelBtn.onclick();
  assert.equal((await second).confirmed, false);
  const ordinary = vm.runInContext('showConfirmDialog("Other", "Message")', context);
  assert.equal(els.defaultBrowserOption.hidden, true);
  els.confirmOkBtn.onclick();
  assert.equal(await ordinary, true);
});
test('new profile routes selected browser option to backend and cancellation does not start login', async () => {
  const functionText = source.slice(source.indexOf('function loginNewAccount()'), source.indexOf('function escapeHtml('));
  for (const choice of [{ confirmed: true, defaultBrowser: true }, { confirmed: true, defaultBrowser: false }, { confirmed: false, defaultBrowser: true }]) {
    const calls = [];
    const context = vm.createContext({ profileSwitchRunning: false, loginWatchTimer: null, t: key => key,
      showConfirmDialog: () => Promise.resolve(choice), runBackendAction: (name, args) => { calls.push([name, args]); return Promise.resolve(); }, closeSide() {}, startLoginWatch() {}
    });
    vm.runInContext(functionText + '\nloginNewAccount();', context);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, choice.confirmed ? 1 : 0);
    if (choice.confirmed) assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['login_new_account', { defaultBrowser: choice.defaultBrowser }]);
  }
});
