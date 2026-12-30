import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const between = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const code = [
  between('var i18n = ', '\n};') + '\n};',
  ...['t','escapeHtml','usageActivityTime','relayExpiry','relayCardLines','getProfileByName','applyProfileUsage',
    'runBackendAction','requestProfileUsage','refreshOneProfileUsage','refreshAllProfileUsage'].map(name =>
    between('function ' + name + '(', '\n}') + '\n}')
].join('\n');

function setup() {
  const account = { name: 'official', active: false, primaryLeft: 70 };
  const relay = { name: '中转1', source: 'relay', active: true };
  const calls = [];
  const payload = { balance: '12.3400', todayCost: '0', todayTokens: '1234567', expiresAt: null, secret: 'do-not-cache' };
  const ctx = vm.createContext({
    usageCache: {}, profiles: [account, relay], usageRequests: new Map(), currentLanguage: 'zh-cn',
    autoFiveHourScheduler: null, initialUsageRefreshed: false, usageRefreshRunId: 0,
    isMockMode: false, usageRefreshRunning: false,
    isProfileMonitored: () => false, setStatus() {}, showToast() {}, applySnapshot() {},
    saveUsageCache() {}, renderProfiles() {}, saveProfileSnapshot() {},
    updateNativeTray() { ctx.trayUpdates = (ctx.trayUpdates || 0) + 1; },
    console: { warn() {} }, window: { setTimeout(fn) { fn(); } },
    async invokeBackend(command, args) {
      calls.push([command, args?.profileName]);
      if (command === 'refresh_profile_usage') return { profileName: args.profileName, relay: payload };
      return { active: relay.name, profiles: [relay, account] };
    }
  });
  vm.runInContext(code, ctx);
  return { ctx, calls, account, relay, payload };
}

test('a newly imported or switched relay requests usage immediately and only keeps four response fields', async () => {
  for (const action of ['import_relay_profile', 'switch_profile']) {
    const { ctx, relay, calls, account } = setup();
    assert.doesNotMatch(ctx.relayCardLines(relay), /永久/);
    await ctx.runBackendAction(action);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [[action, undefined], ['refresh_profile_usage', '中转1']]);
    const html = ctx.relayCardLines(relay);
    assert.match(html, /账户余额.*>\$12\.34<.*今日消费.*>\$0\.00<.*今日 Token 消耗.*1\.23M.*令牌到期时间.*永久/);
    assert.doesNotMatch(html, /usage-bar|套餐|邮箱|重置|额度剩余|five-hour/);
    assert.deepEqual(Object.keys(ctx.usageCache[relay.name].relay).sort(), ['balance', 'expiresAt', 'todayCost', 'todayTokens']);
    assert.doesNotMatch(JSON.stringify(ctx.usageCache), /do-not-cache|primaryLeft/);
    ctx.applyProfileUsage({ profileName: account.name, relay: { balance: 123 } });
    ctx.applyProfileUsage({ profileName: relay.name, primaryLeft: 0 });
    assert.equal(account.primaryLeft, 70);
    assert.equal(ctx.usageCache[relay.name].relay.balance, '12.3400');
    assert.ok(ctx.trayUpdates > 0);
  }
});

test('expired, dated, cached and failed readings are distinct from a permanent key', async () => {
  const { ctx, relay, payload } = setup();
  payload.expiresAt = '2027-08-10T14:30:00Z';
  await ctx.refreshOneProfileUsage(relay.name, {silent:true});
  const html = ctx.relayCardLines(relay);
  assert.match(html, /2027-08-10T14:30:00Z/);
  assert.doesNotMatch(html, /永久/);
  assert.equal(ctx.relayExpiry('2027-02-20'), '2027-02-20');
  assert.equal(ctx.relayExpiry('1800000000'), ctx.relayExpiry('1800000000000'));
  ctx.invokeBackend = async () => { throw new Error('Relay usage HTTP 401.'); };
  await ctx.refreshOneProfileUsage(relay.name, {silent:true});
  assert.match(ctx.relayCardLines(relay), /12\.34.*HTTP 401 · 上次查询 \d\d:\d\d/);
  ctx.applyProfileUsage({ profileName: relay.name, relay: { ...payload, expiresAt: '<bad>' } });
  assert.doesNotMatch(ctx.relayCardLines(relay), /HTTP 401|<bad>/);
  ctx.currentLanguage = 'en';
  assert.match(ctx.relayCardLines(relay), /Balance.*Cost today.*Tokens today.*Key expires/);
});

test('relay balance and spending display exactly two decimals', () => {
  const { ctx, relay } = setup();
  ctx.usageCache[relay.name] = { relay: { balance: '30', todayCost: '1.236' } };
  assert.match(ctx.relayCardLines(relay), /账户余额.*>\$30\.00<.*今日消费.*>\$1\.24</);
  ctx.usageCache[relay.name].relay = { balance: '0', todayCost: null };
  assert.match(ctx.relayCardLines(relay), /账户余额.*>\$0\.00<.*今日消费.*>—</);
});

test('relay tokens use K M G units', () => {
  const { ctx, relay } = setup();
  for (const [todayTokens, expected] of [['999', '999'], ['1234', '1.23K'], ['1000000', '1M'], ['1234567890', '1.23G'], ['999999', '1M'], ['0', '0']]) {
    ctx.usageCache[relay.name] = { relay: { todayTokens } };
    assert.ok(ctx.relayCardLines(relay).includes('>' + expected + '</b>'));
  }
});

test('silent polling skips an inactive unmonitored relay and selecting it restores automatic refresh', async () => {
  const { ctx, relay, calls } = setup();
  ctx.profiles = [relay];
  relay.active = false;
  await ctx.refreshAllProfileUsage(true, { silent:true });
  assert.equal(calls.length, 0);
  relay.active = true;
  await ctx.refreshAllProfileUsage(true, { silent:true });
  assert.deepEqual(calls, [['refresh_profile_usage', '中转1']]);
});
