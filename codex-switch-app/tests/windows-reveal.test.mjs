import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const rust = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
const js = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

test('Windows reveal restores scroll after repeated More and Config closures', () => {
  const reveal = rust.split('fn show_main_window(')[1].split('#[cfg(not(target_os = "macos"))]')[1].split('\nfn ')[0];
  assert.match(reveal, /window\.show\(\)[\s\S]*window\.emit\("main-window-revealed"/);
  const roots = Array.from({length: 5}, () => ({}));
  const noop = () => {};
  let listener, frame, focused;
  const ctx = vm.createContext({
    document: { scrollingElement: roots[0], documentElement: roots[1], body: roots[2],
      querySelector: () => roots[4], activeElement: {blur: noop},
      getElementById: () => ({focus(opts) { focused = opts.preventScroll; }}) },
    window: { addEventListener: noop, requestAnimationFrame(fn) { frame = fn; },
      __TAURI__: {event: {listen(name, fn) {listener = fn; return Promise.resolve();}}} },
    els: {appShell: Object.assign(roots[3], {classList: {remove: noop}}),
      sidePanel: {contains: () => true, setAttribute(k,v) {this[k] = v;}},
      sideBody: {style: {}}, sideControls: {}},
    storePanelResizeObserver: null, getTauriInvoke: noop, syncAdminWorkspaceState: noop,
    updateProfileHintVisibility: noop, syncTauriWindowSize: noop, getLayoutWindowWidth: noop
  });
  const start = js.indexOf('function resetRootScroll()');
  vm.runInContext(js.slice(start, js.indexOf('\n}', js.indexOf('function closeSide()', start))+2), ctx);
  vm.runInContext(js.match(/window\.__TAURI__\.event\.listen\("main-window-revealed"[\s\S]*?\}\);/)[0], ctx);
  for (const mode of ['more','config','more','config']) {
    ctx.sideMode = mode;
    ctx.sideOpen = true;
    ctx.els.sidePanel.inert = focused = false;
    ctx.closeSide();
    assert.ok(focused && ctx.els.sidePanel.inert && !ctx.sideOpen);
    assert.equal(ctx.els.sidePanel['aria-hidden'], 'true');
    for (const run of [listener, () => frame()]) {
      roots.forEach(el => el.scrollLeft = 120);
      run();
      assert.ok(roots.every(el => el.scrollLeft === 0));
    }
  }
});
