import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const source=readFileSync(new URL('../src/app.js',import.meta.url),'utf8');
const fn=source.slice(source.indexOf('function deleteProfile('),source.indexOf('document.getElementById("storeBtn")',source.indexOf('function deleteProfile(')));
test('delete confirmation is bound to its own profile, cancellation and failure retain data',async()=>{
 for(const result of ['cancel','fail','success']){
  let confirm;const calls=[];const cache={A:{},B:{}};const monitors={A:true,B:true};
  const ctx=vm.createContext({deletingProfileName:'',profileSwitchRunning:false,loginWatchTimer:null,currentLanguage:'zh-cn',
   getProfileByName:name=>({name}),t:key=>key,
   showConfirmDialog:()=>new Promise(resolve=>confirm=resolve),
   runBackendAction:async(cmd,args)=>{calls.push(args.profileName);if(result==='fail')throw Error('failure');},
   usageRequests:new Map([['A',{}]]),usageCache:cache,profileMonitors:monitors,monitorBaselines:new Map(),
   saveUsageCache(){},window:{localStorage:{setItem(){}}},sideOpen:true,sideMode:'config',renderConfig(){},
   closeSide(){ctx.sideOpen=false;},showToast(){}});
  vm.runInContext(fn,ctx);
  const pending=ctx.deleteProfile('A');
  ctx.selectedName='B';
  assert.equal(ctx.deleteProfile('B'),undefined);
  confirm(result!=='cancel');await pending;
  assert.deepEqual(calls,result==='cancel'?[]:['A']);
  assert.equal(Object.hasOwn(cache,'A'),result!=='success');
  assert.equal(Object.hasOwn(cache,'B'),true);
  assert.equal(Object.hasOwn(monitors,'A'),result!=='success');
  assert.equal(ctx.deletingProfileName,'');
 }
});
