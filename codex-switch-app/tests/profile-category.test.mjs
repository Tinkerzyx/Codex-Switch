import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const layout = source.slice(source.indexOf('function getProfileCategory('), source.indexOf('function relayExpiry('));
const reorder = source.slice(source.indexOf('function reorderVisibleProfiles('), source.indexOf('function finishProfileCardDrag('));

function setup(oauthCount, relayCount) {
  const element = () => ({
    hidden: false, attrs: {}, classes: new Set(),
    setAttribute(key, value) { this.attrs[key] = value; },
    classList: { toggle() {} }
  });
  const buttons = ['oauth', 'relay'].map(category => {
    const label = { textContent: '', hidden: true };
    return { ...element(), label, getAttribute: () => category, querySelector: () => label };
  });
  const control = { ...element(), querySelectorAll: () => buttons };
  const context = vm.createContext({
    profiles: [
      ...Array.from({ length: oauthCount }, (_, index) => ({ name: 'O' + index, source: index % 2 ? 'purchase' : null })),
      ...Array.from({ length: relayCount }, (_, index) => ({ name: 'T' + index, source: 'relay' }))
    ],
    profileCategory: 'oauth', layoutMode: 'single', forceSingleColumn: false, compactProfiles: false,
    adminUnlocked: false, sideOpen: false, dragState: null, confirmDialogOpen: false, profileNameEdit: null,
    currentLanguage: 'zh-cn',
    els: { appShell: element(), profileList: { ...element(), scrollTop: 0 }, columnToggleBtn: element(), profileCategoryControl: control },
    document: { getElementById: element }, compactProfilesIcon() {}, setElementTitle() {},
    syncAdminWorkspaceState() {}, syncTauriWindowSize() {}, getLayoutWindowWidth() {}, updateProfileHintVisibility() {},
    t: key => key, closeSide() { context.sideOpen = false; }, setStatus() {}
  });
  vm.runInContext(layout + reorder, context);
  context.renderProfiles = () => context.applyProfileLayoutState();
  vm.runInContext(source.slice(source.indexOf('els.columnToggleBtn.onclick ='), source.indexOf('els.profileCategoryControl.onclick =')), context);
  return { context, buttons, control };
}

function visibleLabels(buttons) {
  return buttons.map(button => button.label.hidden ? '' : button.label.textContent);
}

test('category downgrade remains single until the layout button explicitly restores multiple columns', () => {
  const { context, buttons, control } = setup(7, 2);
  context.applyProfileLayoutState();
  assert.equal(context.getProfileColumnCount(), 3);
  assert.equal(control.hidden, false);
  assert.deepEqual(visibleLabels(buttons), ['OAuth', '中转站']);
  context.selectProfileCategory('relay');
  assert.equal(context.layoutMode, 'single');
  assert.equal(context.els.columnToggleBtn.hidden, true);
  assert.deepEqual(visibleLabels(buttons), ['', '']);
  assert.equal(buttons[1].attrs['aria-selected'], 'true');
  assert.deepEqual(Array.from(context.getVisibleProfiles(), profile => profile.name), ['T0', 'T1']);
  context.selectProfileCategory('oauth');
  assert.equal(context.getProfileColumnCount(), 1);
  assert.equal(context.els.columnToggleBtn.hidden, false);
  assert.deepEqual(visibleLabels(buttons), ['', '']);
  assert.equal(context.els.columnToggleBtn.attrs['aria-label'], 'restoreTwoColumns');
  context.els.columnToggleBtn.onclick();
  assert.equal(context.getProfileColumnCount(), 3);
  context.currentLanguage = 'en';
  context.applyProfileLayoutState();
  assert.deepEqual(visibleLabels(buttons), ['OAuth', 'Trans']);
  context.els.columnToggleBtn.onclick();
  assert.equal(context.layoutMode, 'single');
  assert.deepEqual(visibleLabels(buttons), ['', '']);
  assert.equal(context.els.columnToggleBtn.attrs['aria-label'], 'restoreTwoColumns');
});

test('category switches preserve single mode and only keep multi mode when the destination qualifies', () => {
  for (const sourceCount of [2, 4, 7]) {
    for (const destinationCount of [2, 4, 7]) {
      for (const initialMode of ['single', 'multi']) {
        if (sourceCount < 4 && initialMode === 'multi') continue;
        const { context, buttons } = setup(sourceCount, destinationCount);
        context.forceSingleColumn = initialMode === 'single';
        context.applyProfileLayoutState();
        context.selectProfileCategory('relay');
        const expectedColumns = initialMode === 'multi' && destinationCount >= 4 ? (destinationCount > 6 ? 3 : 2) : 1;
        assert.equal(context.getProfileColumnCount(), expectedColumns);
        assert.equal(context.els.columnToggleBtn.hidden, destinationCount < 4);
        assert.equal(context.els.columnToggleBtn.attrs['aria-pressed'], String(expectedColumns === 1));
        assert.deepEqual(visibleLabels(buttons), expectedColumns === 1 ? ['', ''] : ['OAuth', '中转站']);
        context.selectProfileCategory('oauth');
        assert.equal(context.getProfileColumnCount(), expectedColumns === 1 ? 1 : sourceCount > 6 ? 3 : 2);
      }
    }
  }
});

test('growing a small group enables the layout button without automatically expanding', () => {
  const { context } = setup(3, 2);
  context.applyProfileLayoutState();
  assert.equal(context.layoutMode, 'single');
  context.els.columnToggleBtn.onclick();
  assert.equal(context.layoutMode, 'single');
  context.profiles.push({ name: 'O3' });
  context.applyProfileLayoutState();
  assert.equal(context.layoutMode, 'single');
  assert.equal(context.els.columnToggleBtn.hidden, false);
  context.els.columnToggleBtn.onclick();
  assert.equal(context.getProfileColumnCount(), 2);
  context.els.columnToggleBtn.onclick();
  assert.equal(context.getProfileColumnCount(), 1);
});

test('one category hides the switch and an emptied category falls back to available profiles', () => {
  for (const [oauthCount, relayCount] of [[0, 0], [3, 0], [0, 5]]) {
    const { context, control } = setup(oauthCount, relayCount);
    context.applyProfileLayoutState();
    assert.equal(control.hidden, true);
    assert.equal(context.getVisibleProfiles().length, oauthCount + relayCount);
  }
  const { context, control } = setup(2, 4);
  context.selectProfileCategory('relay');
  context.profiles = context.profiles.filter(profile => profile.source !== 'relay');
  context.applyProfileLayoutState();
  assert.equal(context.profileCategory, 'oauth');
  assert.equal(control.hidden, true);
  assert.equal(context.getVisibleProfiles().length, 2);
});

test('dragging filtered profiles preserves hidden group positions and rejects stale orders', () => {
  const { context } = setup(3, 2);
  context.profiles = [context.profiles[0], context.profiles[3], context.profiles[1], context.profiles[4], context.profiles[2]];
  context.reorderVisibleProfiles(['O2', 'O0', 'O1']);
  assert.deepEqual(Array.from(context.profiles, profile => profile.name), ['O2', 'T0', 'O0', 'T1', 'O1']);
  context.profileCategory = 'relay';
  context.reorderVisibleProfiles(['T1', 'T0']);
  const expected = ['O2', 'T1', 'O0', 'T0', 'O1'];
  assert.deepEqual(Array.from(context.profiles, profile => profile.name), expected);
  for (const invalid of [['T0'], ['T0', 'T0'], ['T0', 'missing']]) {
    context.reorderVisibleProfiles(invalid);
    assert.deepEqual(Array.from(context.profiles, profile => profile.name), expected);
  }
});

test('background snapshots retain the chosen category while activating another account selects its category', () => {
  const { context } = setup(4, 2);
  Object.assign(context, {
    usageCache: {}, selectedName: '', sideMode: '', isMockMode: true,
    applySavedProfileOrder() {}, saveProfileSnapshot() {}, syncFloatingBar() {}
  });
  vm.runInContext(source.slice(source.indexOf('function applySnapshot('), source.indexOf('function runBackendAction(')), context);
  const snapshot = context.profiles.map(profile => ({ ...profile, active: profile.name === 'T0' }));
  context.applySnapshot({ profiles: snapshot });
  assert.equal(context.profileCategory, 'relay');
  context.selectProfileCategory('oauth');
  context.applySnapshot({ profiles: snapshot });
  assert.equal(context.profileCategory, 'oauth');
  context.applySnapshot({ profiles: snapshot.map(profile => ({ ...profile, active: profile.name === 'T1' })) });
  assert.equal(context.profileCategory, 'relay');
});
