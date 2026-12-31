import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
function setup() {
  const element = () => ({hidden:true,value:'',attrs:{},classList:{add(){},remove(){},toggle(){}},setAttribute(k,v){this.attrs[k]=v;},focus(){this.focused=true;}});
  const els=Object.fromEntries(['confirmTitle','confirmMessage','confirmInput','confirmChoice','confirmLayer','confirmOkBtn','confirmCancelBtn','loginSourceControl','relayConfigInput','newProfileError','oauthAuthInput','loginBrowserOptions','loginDefaultBrowser','loginInternalBrowser','loginDefaultBrowserLabel','loginInternalBrowserLabel'].map(k=>[k,element()]));
  const buttons=['oauth','auth','relay'].map(source=>({...element(),getAttribute(){return source;}}));
  function choose(source){els.loginSourceControl.onclick({target:{closest:()=>buttons.find(b=>b.getAttribute()===source)}});}
  buttons.forEach(b=>{b.click=()=>choose(b.getAttribute());});
  els.loginSourceControl.querySelectorAll=()=>buttons;
  const calls=[];
  const context=vm.createContext({els,t:k=>k,getTauriInvoke:()=>((command,args)=>{calls.push([command,args]);return Promise.resolve();}),syncTauriWindowSize(){},flushDeferredProfileUi(){},currentLanguage:'zh-cn'});
  vm.runInContext(source.slice(source.indexOf('function oauthImportAccessToken('),source.indexOf('function showPromptDialog(')),context);
  return {els,buttons,context,choose,calls,open:()=>context.showNewProfileDialog()};
}
test('OAuth authorization has mutually exclusive browser choices and defaults to internal',async()=>{
 const p=setup();let result=p.open();
 assert.equal(p.buttons[0].attrs['aria-selected'],'true');
 assert.equal(p.els.confirmMessage.textContent,'newOAuthProfileMessage');
 assert.equal(p.els.loginBrowserOptions.hidden,false);
 assert.equal(p.els.loginInternalBrowser.checked,true);
 p.els.confirmOkBtn.onclick();assert.equal((await result).source,'internal');
 result=p.open();p.els.loginDefaultBrowser.checked=true;p.els.loginInternalBrowser.checked=false;p.els.confirmOkBtn.onclick();
 assert.equal((await result).source,'browser');
 result=p.open();assert.equal(p.buttons[0].attrs['aria-selected'],'true');
 p.els.confirmCancelBtn.onclick();assert.equal((await result).confirmed,false);
});
test('relay opens immediately, requires config content and clears drafts on close',async()=>{
 const p=setup();let resolved=false;
 const result=p.open().then(r=>{resolved=true;return r;});p.choose('relay');
 assert.equal(p.els.relayConfigInput.hidden,false);
 assert.equal(p.els.relayConfigInput.focused,true);
 await Promise.resolve();assert.equal(resolved,false);
 p.els.confirmOkBtn.onclick();
 assert.equal(p.els.newProfileError.hidden,false);assert.equal(resolved,false);
 const raw='# config.toml\nmodel_provider = "relay"\n';
 p.els.relayConfigInput.value=raw;p.els.relayConfigInput.oninput();
 assert.equal(p.els.newProfileError.hidden,true);p.els.confirmOkBtn.onclick();
 assert.equal((await result).configText,raw);
 assert.equal(p.els.relayConfigInput.value,'');assert.equal(p.els.loginSourceControl.hidden,true);
 const again=p.open();assert.equal(p.els.relayConfigInput.hidden,true);
 p.choose('relay');p.els.relayConfigInput.value=raw;
 p.choose('oauth');assert.equal(p.els.relayConfigInput.hidden,true);
 p.els.confirmCancelBtn.onclick();await again;assert.equal(p.els.relayConfigInput.value,'');
});
test('OAuth config validates JSON, keeps drafts between tabs and opens a native paste menu',async()=>{
 const p=setup();const result=p.open();p.choose('auth');
 assert.equal(p.els.oauthAuthInput.hidden,false);
 assert.equal(p.els.loginBrowserOptions.hidden,true);
 for(const invalid of ['', '{}', '{"tokens":', '{"OPENAI_API_KEY":"synthetic"}']) {
  p.els.oauthAuthInput.value=invalid;p.els.confirmOkBtn.onclick();
  assert.equal(p.els.newProfileError.hidden,false);
  assert.equal(p.els.confirmLayer.attrs['aria-hidden'],'false');
 }
 const raw='{"tokens":{"access_token":"e30.e30.fixture","account_id":"test"}}';
 p.els.oauthAuthInput.value=raw;
 p.els.oauthAuthInput.oninput();
 assert.equal(p.els.newProfileError.hidden,true);
 p.choose('relay');assert.equal(p.els.oauthAuthInput.hidden,true);
 p.choose('auth');assert.equal(p.els.oauthAuthInput.value,raw);
 let prevented=false,stopped=false;
 p.els.oauthAuthInput.oncontextmenu({preventDefault(){prevented=true;},stopPropagation(){stopped=true;}});
 assert.ok(prevented&&stopped);
 assert.equal(p.calls[0][0],'show_auth_paste_menu');
 p.els.confirmOkBtn.onclick();
 assert.deepEqual(JSON.parse(JSON.stringify(await result)),{confirmed:true,source:'auth',authText:raw});
 assert.equal(p.els.oauthAuthInput.value,'');assert.equal(p.els.oauthAuthInput.oncontextmenu,null);
 assert.equal(p.els.oauthAuthInput.oninput,null);assert.equal(p.els.relayConfigInput.oninput,null);
});
test('new profile routes browser and internal login correctly, relay uses import and releases operation guard on errors',async()=>{
 const fn=source.slice(source.indexOf('function loginNewAccount()'),source.indexOf('function escapeHtml('));
 for(const choice of [{confirmed:true,source:'browser'},{confirmed:true,source:'internal'},{confirmed:false},{confirmed:true,source:'relay',configText:'synthetic'},{confirmed:true,source:'auth',authText:'synthetic'}]) {
  for(const fail of [false,true]) {
   const calls=[];let watched=false;
   const ctx=vm.createContext({profileSwitchRunning:false,loginWatchTimer:null,currentLanguage:'zh-cn',t:k=>k,showNewProfileDialog:()=>Promise.resolve(choice),
    runBackendAction:(name,args)=>{calls.push([name,args]);return fail?Promise.reject(Error('test')):Promise.resolve();},
    closeSide(){},selectProfileCategory(){},startLoginWatch(){watched=true;},invokeBackend:()=>Promise.resolve({profiles:[]}),applySnapshot(){}});
   vm.runInContext(fn+'\nloginNewAccount();',ctx);await new Promise(r=>setImmediate(r));
   assert.equal(calls.length,choice.confirmed?1:0);
   if(choice.confirmed) {
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0])),choice.source==='relay'?['import_relay_profile',{configText:'synthetic'}]:choice.source==='auth'?['import_oauth_profile',{authText:'synthetic'}]:['login_new_account',{defaultBrowser:choice.source==='browser'}]);
    assert.equal(watched,!['relay','auth'].includes(choice.source)&&!fail);
   }
   assert.equal(ctx.profileSwitchRunning,false);
  }
 }
});

 test('background resize requests are deferred while a dialog is being edited', async()=>{
  const calls=[];let finished=0;
  const context=vm.createContext({confirmDialogOpen:true,getTauriInvoke:()=>((cmd,args)=>{calls.push([cmd,args]);return Promise.resolve();}),getLayoutWindowWidth:()=>680,baseWindowHeight:740,statusExtraHeight:0,console});
  vm.runInContext(source.slice(source.indexOf('function syncTauriWindowSize('),source.indexOf('function getFloatingBarInfo(')),context);
  for(let i=0;i<20;i++)context.syncTauriWindowSize(680,()=>finished++);
  assert.equal(calls.length,0);assert.equal(finished,20);
  context.confirmDialogOpen=false;context.syncTauriWindowSize(680);
  await new Promise(r=>setImmediate(r));assert.equal(calls.length,1);
 });

test('background profile UI changes are deferred and flushed once after editing',()=>{
 const context=vm.createContext({confirmDialogOpen:true,deferredProfileUi:false,profileNameEdit:null,dragState:null});
 for(const [start,end,call] of [
  ['function renderProfiles(', 'function updateSelectedProfileHint(', 'renderProfiles'],
  ['function updateNativeTray(', 'function invokeWindowCommand(', 'updateNativeTray'],
  ['function syncFloatingBar(', 'function setFloatingBarEnabled(', 'syncFloatingBar'],
  ['function renderConfig(', 'function renderProfileConfig(', 'renderConfig']
 ]) {
  const pos=source.indexOf(start); const body=source.slice(pos, source.indexOf('\nfunction ',pos+start.length));
  vm.runInContext(body,context);
  context[call]();assert.equal(context.deferredProfileUi,true);
 }
 const calls=[];
 for(const name of ['renderProfiles','updateNativeTray','syncFloatingBar','renderConfig','syncTauriWindowSize']) context[name]=()=>calls.push(name);
 context.confirmDialogOpen=false;context.sideMode='config';context.sideOpen=true;
 vm.runInContext(source.slice(source.indexOf('function flushDeferredProfileUi('),source.indexOf('function syncTauriWindowSize(')),context);
 context.flushDeferredProfileUi();
 assert.deepEqual(calls,['renderProfiles','updateNativeTray','syncFloatingBar','renderConfig','syncTauriWindowSize']);
 calls.length=0;context.flushDeferredProfileUi();assert.deepEqual(calls,['syncTauriWindowSize']);
});
