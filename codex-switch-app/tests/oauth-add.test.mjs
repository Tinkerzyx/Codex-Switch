import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const action = source.slice(source.indexOf('function runBackendAction('), source.indexOf('function loadProfiles('));
const refresh = source.slice(source.indexOf('function requestProfileUsage('), source.indexOf('function pulseProfileMonitor('));
const add = source.slice(source.indexOf('function loginNewAccount('), source.indexOf('function escapeHtml('));
const watch = source.slice(source.indexOf('function startLoginWatch('), source.indexOf('function loginNewAccount('));
const flush = () => new Promise(resolve => setImmediate(resolve));

test('pasting OAuth credentials adds an inactive card and probes its own quota without activating it', async () => {
  for (const usageFailure of [false, true]) {
    const calls = [];
    const current = { name: 'Current', active: true };
    const added = { name: 'Added', active: false, source: 'oauth_import' };
    const context = vm.createContext({
      profiles: [current], profileSwitchRunning: false, loginWatchTimer: null, currentLanguage: 'zh-cn',
      usageRequests: new Map(),
      showNewProfileDialog: async () => ({ confirmed: true, source: 'auth', authText: 'synthetic-auth' }),
      invokeBackend: async (command, args) => {
        calls.push([command, args]);
        if (command === 'import_oauth_profile') return { active: 'Current', addedProfile: 'Added', profiles: [current, added] };
        if (command === 'refresh_profile_usage') {
          if (usageFailure) throw new Error('usage unavailable');
          return { profileName: 'Added', primaryLeft: 75 };
        }
        throw new Error('Unexpected command: ' + command);
      },
      applySnapshot(snapshot) { context.profiles = snapshot.profiles; },
      getProfileByName(name) { return context.profiles.find(profile => profile.name === name); },
      applyProfileUsage(usage) { added.primaryLeft = usage.primaryLeft; },
      closeSide() {}, selectProfileCategory(category) { context.category = category; },
      setStatus() {}, showToast() {}, saveProfileSnapshot() {},
      console: { warn() {} }
    });
    vm.runInContext(action + refresh + add, context);
    context.loginNewAccount();
    await flush();
    assert.deepEqual(calls.map(call => call[0]), ['import_oauth_profile', 'refresh_profile_usage']);
    assert.equal(calls[1][1].profileName, 'Added');
    assert.equal(context.profiles.length, 2);
    assert.equal(current.active, true);
    assert.equal(added.active, false);
    assert.equal(added.primaryLeft, usageFailure ? undefined : 75);
    assert.equal(context.profileSwitchRunning, false);
    assert.equal(context.category, 'oauth');
  }
});

test('quota imports accept a raw JWT, PAT, session JSON and full auth.json', () => {
  const ctx = vm.createContext({});
  vm.runInContext(source.slice(source.indexOf('function oauthImportAccessToken('), source.indexOf('function showNewProfileDialog(')), ctx);
  for (const token of ['e30.e30.fixture', 'at-synthetic']) {
    for (const raw of [token, JSON.stringify({ access_token: token }), JSON.stringify({ accessToken: token }), JSON.stringify({ tokens: { access_token: token } })]) {
      assert.equal(ctx.oauthImportAccessToken(raw), token);
    }
  }
  for (const invalid of ['', '{}', '{bad', 'not-a-token', '{"OPENAI_API_KEY":"key"}']) {
    assert.equal(ctx.oauthImportAccessToken(invalid), '');
  }
});

test('quota-only cards retain usage, monitoring and config controls while hiding activation and five-hour actions', () => {
  const cards = [];
  const profiles = [{ name: 'Team', source: 'oauth_import', primaryLeft: 70, secondaryLeft: 80, reset: '01-01 10:00 | 01-07 10:00' },
    { name: 'Browser OAuth', primaryLeft: 60 }];
  const ctx = vm.createContext({
    dragState: null, confirmDialogOpen: false, profileSwitchRunning: false, loginWatchTimer: null,
    fiveHourRequestRunning: false, isMockMode: false, currentLanguage: 'zh-cn', usageCache: {}, fiveHourConfirmedProfiles: new Set(),
    els: { profileList: { innerHTML: '', appendChild(card) { cards.push(card); } } },
    document: { createElement() { return { classList: { toggle() {} }, setAttribute() {},
      querySelector(selector) { return selector === '.profile-config-button' ? {} : null; } }; } },
    applyProfileLayoutState() {}, getVisibleProfiles: () => profiles, isWeeklyOnlyProfile: () => false,
    displayedFiveHourLeft: p => p.primaryLeft, formatUsagePercent: v => String(v), isProfileMonitored: () => false,
    profileMonitorIcon: () => '<svg></svg>',
    t: key => key, escapeHtml: String, formatProfilePlan: () => 'Team', formatEmail: () => 'member@example.invalid',
    beginProfileCardPointer() {}
  });
  vm.runInContext(source.slice(source.indexOf('function renderProfiles('), source.indexOf('function canDragReorderProfiles(')), ctx);
  ctx.renderProfiles();
  assert.doesNotMatch(cards[0].innerHTML, /profile-switch-button|role="button"/);
  assert.doesNotMatch(cards[0].innerHTML, /profile-badge|仅查询额度/);
  assert.match(cards[0].innerHTML, /profile-monitor-button/);
  assert.match(cards[0].innerHTML, /profile-config-button/);
  assert.match(cards[0].innerHTML, /usage-fill.*width:70%/);
  assert.match(cards[0].innerHTML, /width:80%/);
  assert.match(cards[1].innerHTML, /profile-switch-button/);
  assert.match(cards[1].innerHTML, /role="button"/);
  profiles[0].oauthTokenExpired = true;
  ctx.renderProfiles();
  assert.match(cards[2].innerHTML, /已过期，请重新导入/);
  assert.doesNotMatch(cards[2].innerHTML, /width:(70|80)%/);
});

test('silent quota refresh exposes an expired JWT on the affected card only', async () => {
  const profiles = [{ name: 'Imported', source: 'oauth_import' }, { name: 'Normal' }];
  let renders = 0;
  const ctx = vm.createContext({
    profiles, usageRequests: new Map(), renderProfiles() { renders++; },
    invokeBackend: async () => { throw new Error('Access token expired; import a new token.'); },
    console: { warn() {} }
  });
  vm.runInContext(refresh, ctx);
  for (const profile of profiles) await ctx.refreshOneProfileUsage(profile.name, { silent: true });
  assert.equal(profiles[0].oauthTokenExpired, true);
  assert.equal(profiles[1].oauthTokenExpired, undefined);
  assert.equal(renders, 1);
});

test('browser OAuth completion selects the added card rather than the still-active account', async () => {
  let poll;
  const calls = [];
  const context = vm.createContext({
    loginWatchTimer: null, loginWatchRunId: 0, loginStableSignature: '', loginStableCount: 0,
    currentLanguage: 'zh-cn', selectedName: 'Current',
    window: { setInterval(callback) { poll = callback; return 1; }, clearInterval() {} },
    t: key => key, setLoginWatchAbortVisible() {}, setStatus() {}, showToast() {},
    invokeBackend: async command => {
      calls.push(command);
      return { ready: true, signature: 'isolated-auth', terminal: false };
    },
    runBackendAction: async command => {
      calls.push(command);
      return { active: 'Current', addedProfile: 'Added', profiles: [{ name: 'Current', active: true }, { name: 'Added', active: false }] };
    },
    selectProfileCategory(category) { context.category = category; }
  });
  vm.runInContext(watch, context);
  context.startLoginWatch();
  poll(); await flush();
  poll(); await flush();
  assert.deepEqual(calls, ['get_login_state', 'get_login_state', 'finish_login_new_account']);
  assert.equal(context.selectedName, 'Added');
  assert.equal(context.category, 'oauth');
  assert.equal(context.loginWatchTimer, null);
});
