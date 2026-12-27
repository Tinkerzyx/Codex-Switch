import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('function formatTiboPostTime('), source.indexOf('function updateStatusHeight('));
function setup(invoke) {
  const rendered=[],saved=[],events={},intervals=[];
  let clock=1796200000000;
  class FakeDate extends Date { static now(){return clock;} }
  const context={Date:FakeDate, currentLanguage:'zh-cn', showTiboPost:true, latestTiboPost:null,
    tiboRefreshError:'',tiboPostState:'loading',tiboRefreshPromise:null,tiboLastAttemptAt:0,tiboResumeListenersStarted:false,
    tiboRefreshTimer:null,tiboRefreshIntervalMs:300000,fiveHourStatusText:null,statusLastOperationAt:0,
    statusIdleDelayMs:5000,statusIdleTimer:null,resetPostAt:0,resetPostStorageKey:'reset',latestTiboPostStorageKey:'post',
    tiboTickerCharactersPerSecond:5,getTauriInvoke:()=>invoke,console:{warn(){}},
    renderCodexResetStatus(){},saveBooleanSetting(){},t:x=>x,
    window:{localStorage:{getItem:()=>null,setItem(key,value){saved.push([key,value]);}},
      setInterval(fn){intervals.push(fn);return intervals.length;},clearInterval(){},
      addEventListener(name,fn){events[name]=fn;}},
    document:{visibilityState:'visible',addEventListener(name,fn){events[name]=fn;}}
  };
  vm.createContext(context);vm.runInContext(functions,context);
  context.renderCodexResetStatus=()=>{};
  context.renderStatusTicker=(label,text)=>rendered.push({label,text});
  return {context,rendered,saved,events,advance(ms){clock+=ms;}};
}
const post=(id,text)=>({url:'https://x.com/thsottiaux/status/'+id,text,createdAt:'2026-12-01T06:13:50Z'});

test('overlapping timer, toggle and resume requests share one fetch',async()=>{
  let resolve,calls=0;
  const p=setup(()=>{calls++;return new Promise(r=>{resolve=r;});});
  const first=p.context.refreshLatestTiboPost();
  const second=p.context.refreshLatestTiboPost();
  assert.equal(first,second);
  await Promise.resolve(); assert.equal(calls,1);
  resolve({latestPost:post('2127647342405054646','New message'),stale:false});
  await first;
  assert.equal(p.context.tiboPostState,'current');
  assert.equal(p.rendered.at(-1).label,'Tibo：');
  assert.equal(p.context.tiboRefreshPromise,null);
});

test('failed refresh clearly labels cached content and can retry successfully',async()=>{
  let fail=true;
  const p=setup(()=>fail?Promise.reject(Error('offline')):Promise.resolve({latestPost:post('200','Recovered')}));
  p.context.latestTiboPost=post('100','Cached message');
  await p.context.refreshLatestTiboPost();
  assert.match(p.rendered.at(-1).label,/缓存/);
  assert.equal(p.context.latestTiboPost.text,'Cached message');
  fail=false;await p.context.refreshLatestTiboPost();
  assert.equal(p.context.latestTiboPost.text,'Recovered');
  assert.equal(p.context.tiboPostState,'current');
});

test('no fabricated default post is shown when first request fails',async()=>{
  const p=setup(()=>Promise.reject(Error('unavailable')));
  await p.context.refreshLatestTiboPost();
  assert.equal(p.context.latestTiboPost,null);
  assert.match(p.rendered.at(-1).text,/暂时无法获取/);
  assert.doesNotMatch(source.slice(0,source.indexOf('var tiboRefreshTimer')),/Bullish/);
});

test('a successful stale source cannot replace a newer cached post',async()=>{
  const p=setup(()=>Promise.resolve({latestPost:post('1991291685343760850','Old snapshot'),stale:true}));
  p.context.latestTiboPost=post('2127647342405054646','New cached message');
  await p.context.refreshLatestTiboPost();
  assert.equal(p.context.latestTiboPost.text,'New cached message');
  assert.match(p.rendered.at(-1).label,/缓存/);
  assert.equal(p.saved.filter(([key])=>key==='post').length,0);
});

test('old-only results are labelled and the ticker refreshes on reconnect and resume',async()=>{
  let calls=0;
  const p=setup(()=>{calls++;return Promise.resolve({latestPost:post('100','Older post'),stale:true});});
  p.context.startTiboPostTicker();await p.context.tiboRefreshPromise;
  assert.match(p.rendered.at(-1).label,/较早消息/);
  p.advance(60000);p.events.visibilitychange();await p.context.tiboRefreshPromise;
  p.events.online();await p.context.tiboRefreshPromise;
  assert.equal(calls,3);
});

 test('specific source failures appear with and without cache and clear after recovery',async()=>{
 let failed=true;
 const p=setup(()=>failed?Promise.reject('nitter.example: HTTP 429 (限流)'):Promise.resolve({latestPost:post('300','Recovered')}));
 await p.context.refreshLatestTiboPost();
 assert.match(p.rendered.at(-1).text,/HTTP 429/);
 p.context.latestTiboPost=post('200','Cached');
 await p.context.refreshLatestTiboPost();
 assert.match(p.rendered.at(-1).text,/HTTP 429/);
 failed=false;await p.context.refreshLatestTiboPost();
 assert.doesNotMatch(p.rendered.at(-1).text,/HTTP 429/);
});
