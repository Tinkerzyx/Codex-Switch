import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const hitTest = source.slice(source.indexOf('function getProfileDropIndex('), source.indexOf('function updateProfileCardDragPosition('));

test('drag destinations follow row-major slots in one, two and three columns', () => {
  const context = vm.createContext({});
  vm.runInContext(hitTest, context);
  for (const columns of [1, 2, 3]) {
    const slots = Array.from({ length: 10 }, (_, index) => ({
      left: 18 + (index % columns) * 326,
      top: 100 + Math.floor(index / columns) * 178,
      width: 314, height: 166
    }));
    slots.forEach((slot, index) => {
      assert.equal(context.getProfileDropIndex(slots, slot.left + 157, slot.top + 83), index);
      assert.equal(context.getProfileDropIndex(slots, slot.left + 10, slot.top + 10), index);
    });
    assert.equal(context.getProfileDropIndex(slots, -100, -100), 0);
    assert.equal(context.getProfileDropIndex(slots, slots[9].left + 157, 3000), 9);
  }
});

test('dragging is available in every layout and blocked during conflicting actions', () => {
  const context = vm.createContext({
    profiles: [{}, {}], profileCategory: 'oauth', sideOpen: false, profileSwitchRunning: false, loginWatchTimer: null,
    profileNameEdit: null, deletingProfileName: '', confirmDialogOpen: false
  });
  vm.runInContext(source.slice(source.indexOf('function getProfileCategory('), source.indexOf('function applyProfileLayoutState()')) +
    source.slice(source.indexOf('function canDragReorderProfiles('), source.indexOf('function beginProfileCardPointer(')), context);
  for (const layoutMode of ['single', 'double']) {
    context.layoutMode = layoutMode;
    assert.equal(context.canDragReorderProfiles(), true);
  }
  for (const key of ['sideOpen', 'profileSwitchRunning', 'loginWatchTimer', 'profileNameEdit', 'deletingProfileName', 'confirmDialogOpen']) {
    const previous = context[key];
    context[key] = true;
    assert.equal(context.canDragReorderProfiles(), false);
    context[key] = previous;
  }
});
