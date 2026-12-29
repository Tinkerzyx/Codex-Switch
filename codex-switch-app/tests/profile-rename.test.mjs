import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const source=readFileSync(new URL('../src/app.js',import.meta.url),'utf8');
const commit=source.slice(source.indexOf('function commitProfileName('),source.indexOf('function renderProfileConfig('));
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
