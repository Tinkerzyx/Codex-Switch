import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const action = source.slice(source.indexOf('function runBackendAction('), source.indexOf('function loadProfiles('));
const refresh = source.slice(source.indexOf('function requestProfileUsage('), source.indexOf('function pulseProfileMonitor('));
const cache = source.slice(source.indexOf('function loadUsageCache('), source.indexOf('function applySavedProfileOrder('));
const snapshot = source.slice(source.indexOf('function applySnapshot('), source.indexOf('function runBackendAction('));
const applyUsage = source.slice(source.indexOf('function applyProfileUsage('), source.indexOf('function showFiveHourProgress('));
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

function usageContext(profiles, storage = new Map()) {
  const ctx = vm.createContext({
    profiles, usageRequests: new Map(), monitorBaselines: new Map(), autoFiveHourScheduler: null,
    selectedName: '', sideMode: '', isMockMode: false, usageCacheStorageKey: 'usage', profileSnapshotStorageKey: 'snapshot',
    window: { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } },
    isProfileMonitored: () => true, applySavedProfileOrder() {}, setStatus() {}, syncFloatingBar() {},
    renderProfiles() {}, updateNativeTray() {}, console: { warn() {} },
    invokeBackend: async () => { throw new Error('Access token expired; import a new token.'); }
  });
  vm.runInContext(cache + snapshot + applyUsage + refresh, ctx);
  ctx.loadUsageCache();
  return ctx;
}

test('silent quota refresh exposes an expired JWT on the affected card only', async () => {
  const profiles = [{ name: 'Imported', source: 'oauth_import' }, { name: 'Normal' }];
  let renders = 0;
  const ctx = usageContext(profiles);
  ctx.renderProfiles = () => { renders++; };
  for (const profile of profiles) await ctx.refreshOneProfileUsage(profile.name, { silent: true });
  assert.equal(profiles[0].oauthTokenExpired, true);
  assert.equal(profiles[1].oauthTokenExpired, undefined);
  assert.equal(renders, 1);
});

test('adding another card and reloading snapshots cannot restore an expired import’s cached quota', async () => {
  const storage = new Map();
  const imported = () => ({ name: 'Imported', source: 'oauth_import', authText: 'never-cache-this' });
  const ctx = usageContext([imported()], storage);
  ctx.applyProfileUsage({ profileName: 'Imported', primaryLeft: 63, secondaryLeft: 94,
    reset: '10:00 | 12:00', plan: 'plus', expiresAt: '2027-01-01' });
  await ctx.refreshOneProfileUsage('Imported', { silent: true });
  ctx.applySnapshot({ addedProfile: 'Added', profiles: [imported(), { name: 'Added', source: 'oauth_import' }] });
  function assertExpired(card) {
    assert.equal(card.oauthTokenExpired, true);
    assert.equal(card.primaryLeft, null);
    assert.equal(card.secondaryLeft, null);
    assert.equal(card.reset, '-');
    assert.equal(card.expiresAt, '2027-01-01');
  }
  assertExpired(ctx.profiles[0]);
  assert.equal(ctx.profiles[1].oauthTokenExpired, undefined);
  assert.equal(ctx.monitorBaselines.has('Imported'), false);
  assert.deepEqual(JSON.parse(storage.get('usage')).Imported, {
    oauthTokenExpired: true, plan: 'plus', expiresAt: '2027-01-01'
  });
  assert.doesNotMatch(storage.get('snapshot'), /never-cache-this/);

  const restarted = usageContext([], storage);
  assert.equal(restarted.loadProfileSnapshot(), true);
  assertExpired(restarted.profiles[0]);
  restarted.applySnapshot({ profiles: [imported()] });
  assertExpired(restarted.profiles[0]);
});

test('a cached import warning does not apply to other profile types with the same name', async () => {
  const ctx = usageContext([{ name: 'Same', source: 'oauth_import', plan: 'plus' }]);
  await ctx.refreshOneProfileUsage('Same', { silent: true });
  for (const source of [null, 'relay']) {
    ctx.applySnapshot({ profiles: [{ name: 'Same', source, plan: 'other' }] });
    assert.equal(ctx.profiles[0].oauthTokenExpired, undefined);
    assert.equal(ctx.profiles[0].plan, 'other');
  }
});

test('a transient failure keeps the expiry warning until a successful reading replaces it', async () => {
  const imported = () => ({ name: 'Imported', source: 'oauth_import' });
  const ctx = usageContext([imported()]);
  await ctx.refreshOneProfileUsage('Imported', { silent: true });
  ctx.invokeBackend = async () => { throw new Error('timeout'); };
  await ctx.refreshOneProfileUsage('Imported', { silent: true });
  ctx.applySnapshot({ profiles: [imported()] });
  assert.equal(ctx.profiles[0].oauthTokenExpired, true);
  ctx.invokeBackend = async () => ({ profileName: 'Imported', primaryLeft: 0, secondaryLeft: 81 });
  await ctx.refreshOneProfileUsage('Imported', { silent: true });
  assert.equal(ctx.profiles[0].oauthTokenExpired, undefined);
  ctx.applySnapshot({ profiles: [imported()] });
  assert.equal(ctx.profiles[0].oauthTokenExpired, undefined);
  assert.equal(ctx.profiles[0].primaryLeft, 0);
  assert.equal(ctx.profiles[0].secondaryLeft, 81);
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
