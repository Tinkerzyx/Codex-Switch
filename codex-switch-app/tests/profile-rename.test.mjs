import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const source=readFileSync(new URL('../src/app.js',import.meta.url),'utf8');
const commit=source.slice(source.indexOf('function commitProfileName('),source.indexOf('function renderProfileConfig('));
test('single and double config panels expose profile rename and label relay config.toml',()=>{
 const render=source.slice(source.indexOf('function renderConfig()'),source.indexOf('function beginProfileNameEdit('));
 for(const layoutMode of ['single','double']){
  for(const profileSource of ['relay','official']){
   const profile={name:'Long profile name',source:profileSource,configText:'model = "test"',authText:'{}'};
   const label={setAttribute(){}};
   const ctx=vm.createContext({layoutMode,currentLanguage:'zh-cn',profileNameEdit:null,confirmDialogOpen:false,
    configViewMode:'auth',deletingProfileName:null,profileSwitchRunning:false,loginWatchTimer:null,
    els:{sideControls:{},profileNameControl:{},profileNameLabel:label,profileNameInput:{}},
    getSelectedProfile:()=>profile,escapeHtml:value=>value,t:key=>({auth:'auth.json',config:'config.toml'}[key]||key),authCopyButton:()=>'',
    showDetachedSidePanel(title,html){ctx.panelHtml=html;},setStatus(){}});
   vm.runInContext(render,ctx);ctx.renderConfig();
   assert.equal(ctx.els.profileNameControl.hidden,false);
   assert.equal(label.textContent,profile.name);
   assert.match(ctx.panelHtml+ctx.els.sideControls.innerHTML,/auth\.json/);
   assert.match(ctx.panelHtml+ctx.els.sideControls.innerHTML,/config\.toml/);
  }
 }
});
test('rename migrates per-profile state after persistence, rejects duplicate submits and retains drafts on failure',async()=>{
 for(const fail of [false,true]){
  let resolve,reject;const calls=[];
  const ctx=vm.createContext({profileRenamePending:null,profileNameEdit:{name:'Old'},selectedName:'Old',
   profiles:[{name:'Old'}],usageCache:{Old:{primaryLeft:70}},profileMonitors:{Old:true},monitorBaselines:new Map([['Old',70]]),
   usageRequests:new Map([['Old',{}]]),fiveHourConfirmedProfiles:new Set(['Old']),
   els:{profileNameInput:{value:' New ',disabled:false,focus(){}}},showToast(){},
   invokeBackend(cmd,args){calls.push([cmd,args]);return new Promise((a,b)=>{resolve=a;reject=b;});},
   saveProfileOrder(){},saveUsageCache(){},applySnapshot(){},renderConfig(){},window:{localStorage:{setItem(){}}},console});
  vm.runInContext(commit,ctx);
  const pending=ctx.commitProfileName();assert.equal(ctx.commitProfileName(),pending);
  assert.equal(calls.length,1);assert.equal(ctx.profiles[0].name,'Old');
  if(fail)reject(Error('failure'));else resolve({profiles:[{name:'New'}]});
  assert.equal(await pending,!fail);
  assert.equal(ctx.selectedName,fail?'Old':'New');
  assert.equal(ctx.profiles[0].name,fail?'Old':'New');
  assert.equal(ctx.profileMonitors[fail?'Old':'New'],true);
  assert.equal(ctx.usageCache[fail?'Old':'New'].primaryLeft,70);
  assert.equal(ctx.monitorBaselines.has(fail?'Old':'New'),true);
  assert.equal(ctx.usageRequests.has('Old'),fail);
  assert.equal(ctx.profileNameEdit!==null,fail);
  assert.equal(ctx.profileRenamePending,null);
 }
});
