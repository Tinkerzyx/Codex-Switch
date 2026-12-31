import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const columns = source.slice(source.indexOf('function getProfileCategory('), source.indexOf('function applyProfileLayoutState()'));
const width = source.slice(source.indexOf('function getLayoutWindowWidth()'), source.indexOf('function syncAdminWorkspaceState('));

test('multi-column layout changes at six cards and sizes the window for three columns', () => {
  const context = vm.createContext({
    profiles: [], profileCategory: 'oauth', adminUnlocked: false, forceSingleColumn: false,
    sideOpen: false, sideMode: '', singleWindowWidth: 330, doubleWindowWidth: 680,
    tripleWindowWidth: 1006, adminWindowWidth: 1180
  });
  vm.runInContext(columns + width, context);
  for (const [count, expectedColumns, expectedWidth] of [[0, 1, 330], [3, 1, 330], [4, 2, 680], [6, 2, 680], [7, 3, 1006], [9, 3, 1006], [10, 3, 1006]]) {
    context.profiles = Array.from({ length: count }, () => ({}));
    assert.equal(context.getProfileColumnCount(), expectedColumns);
    context.layoutMode = expectedColumns > 1 ? 'double' : 'single';
    assert.equal(context.getLayoutWindowWidth(), expectedWidth);
  }
  context.forceSingleColumn = true;
  context.layoutMode = 'single';
  assert.equal(context.getProfileColumnCount(), 1);
  assert.equal(context.getLayoutWindowWidth(), 330);
  context.forceSingleColumn = false;
  context.layoutMode = 'double';
  assert.equal(context.getProfileColumnCount(), 3);
  context.adminUnlocked = true;
  context.sideOpen = true;
  context.sideMode = 'more';
  assert.equal(context.getProfileColumnCount(), 2);
  assert.equal(context.getLayoutWindowWidth(), 1180);
});
