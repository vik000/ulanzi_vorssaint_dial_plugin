'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const FOLDER = path.join(__dirname, '..', 'com.ulanzi.ulanzistudio.vorssaintdial.ulanziPlugin');
const ENCODER = 'com.ulanzi.ulanzistudio.vorssaintdial.encoder';
const MSG = {uuid:ENCODER,key:'0_2',actionid:'slot-1'};
const tick = () => new Promise(resolve=>setImmediate(resolve));
function fixture() {
  const clock = {now: 1000};
  let sequence = 0;
  const timers = new Map();
  const actions = [], logs = [], titles = [], acks = [], hotkeys = [], callbacks={};
  function setTimeoutMock(fn, delay) {
    const id=++sequence;
    timers.set(id,{at:clock.now+delay,fn});
    return id;
  }
  function clearTimeoutMock(id){timers.delete(id)}
  function advance(ms) {
    clock.now+=ms;
    while(true){
      const next=[...timers.entries()].filter(([,t])=>t.at<=clock.now).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next)break;
      timers.delete(next[0]);
      next[1].fn();
    }
  }
  const $UD={
    onConnected(fn){callbacks.connected=fn;}, onAdd(fn){callbacks.add=fn;},
    onDialDown(fn){callbacks.down=fn;}, onDialUp(fn){callbacks.up=fn;},
    onDialRotate(fn){callbacks.rotate=fn;}, onRun(fn){callbacks.run=fn;},
    onClear(fn){callbacks.clear=fn;}, onSetActive(fn){callbacks.active=fn;},
    onParamFromPlugin(fn){callbacks.paramPlugin=fn;}, onParamFromApp(fn){callbacks.paramApp=fn;},
    onDidReceiveSettings(fn){callbacks.didSettings=fn;},
    onSendToPlugin(fn){callbacks.sendToPlugin=fn;},
    sendToPropertyInspector(payload,context){acks.push({payload,context});},
    connect(uuid){assert.equal(uuid,'com.ulanzi.ulanzistudio.vorssaintdial');},
    encodeContext(m){return `${m.uuid}___${m.key}___${m.actionid}`;},
    getSettings(){}, setStateIcon(_ctx,_state,title){titles.push(title);},
    logMessage(m){logs.push(m);}, toast(){}, hotkey(key){hotkeys.push(key);},
  };
  const fetch=async(url,options={})=>{
    if(url.endsWith('/health'))return {ok:true,status:200,json:async()=>({ok:true})};
    const b=JSON.parse(options.body);actions.push(b);
    return {ok:true,status:200,json:async()=>({ok:true,volume:b.action==='idle_clockwise'?58:null})};
  };
  const context={window:{VORSSAINT_BRIDGE:{port:49327,token:'secret'}}, $UD,
    fetch, AbortController, setTimeout:setTimeoutMock, clearTimeout:clearTimeoutMock,
    Date:{now:()=>clock.now}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'model.js'),'utf8'),context,{filename:'model.js'});
  vm.runInNewContext(fs.readFileSync(path.join(FOLDER,'plugin/app.js'),'utf8'),context,{filename:'app.js'});
  const down=()=>callbacks.down({...MSG});
  const up=()=>callbacks.up({...MSG});
  const rotate=(direction)=>callbacks.rotate({...MSG,rotateEvent:direction});
  return {clock,advance,actions,callbacks,logs,titles,acks,hotkeys,down,up,rotate};
}
test('normal click-release opens; rotate navigates; second click selects', async()=>{
  const h=fixture();h.callbacks.add(MSG);h.down();h.advance(75);h.up();h.rotate('right');h.down();h.up();
  await tick();await tick();
  assert.deepEqual(h.actions.map(x=>x.action),['open','clockwise','select']);
});
test('idle rotation selects saved custom direction', async()=>{
  const h=fixture();h.callbacks.add(MSG);h.callbacks.didSettings({...MSG,settings:{rotation:{idle_clockwise:{type:'volume',step:4}}}});h.rotate('right');
  await tick();await tick();
  assert.equal(h.actions[0].action,'idle_clockwise');
  assert.equal(h.actions[0].definition.step,4);
});
test('duplicate dialdown cannot re-arm timer or turn long hold into a click', async()=>{
  const h=fixture();h.callbacks.add(MSG);
  h.down();h.advance(500);h.down();h.advance(300);h.down();h.advance(180);
  assert.ok(h.logs.some(s=>s.includes('long press timer fired')));
  h.advance(100);h.up();h.rotate('right');await tick();await tick();
  assert.deepEqual(h.actions.map(x=>x.action),['idle_clockwise']);
  assert.ok(h.logs.some(s=>s.includes('duplicate dialdown ignored')));
});
test('release-duration fallback resets when timer did not fire', async()=>{
  const h=fixture();h.callbacks.add(MSG);h.down();
  // Simulate a suspended WebView whose worker timer has not fired.
  h.clock.now=2400;h.up();h.rotate('left');await tick();await tick();
  assert.deepEqual(h.actions.map(x=>x.action),['idle_anticlockwise']);
  assert.ok(h.logs.some(s=>s.includes('long press by elapsed duration')));
});
test('short click still opens menu after a completed long-press reset', async()=>{
  const h=fixture();h.callbacks.add(MSG);h.down();h.advance(1000);h.up();
  h.down();h.advance(30);h.up();await tick();await tick();
  assert.deepEqual(h.actions.map(x=>x.action),['open']);
});
test('held rotation cancels reset timer and does not open menu', async()=>{
  const h=fixture();h.callbacks.add(MSG);h.down();h.advance(70);h.rotate('hold-right');h.advance(1500);h.up();await tick();await tick();
  assert.deepEqual(h.actions.map(x=>x.action),['hold_clockwise']);
});
test('explicit inspector reset clears state and acknowledges without emitting a shortcut', async()=>{
  const h=fixture();h.callbacks.add(MSG);h.down();h.up();
  h.callbacks.sendToPlugin({...MSG,payload:{command:'reset_menu'}});
  h.rotate('right');await tick();await tick();
  assert.deepEqual(h.actions.map(x=>x.action),['open','idle_clockwise']);
  assert.equal(h.acks[0].payload.command,'reset_menu_ack');
});
test('inactivity recovery keeps existing functionality',async()=>{
  const h=fixture();h.callbacks.add(MSG);h.down();h.up();h.advance(31000);h.rotate('right');await tick();await tick();
  assert.deepEqual(h.actions.map(x=>x.action),['open','idle_clockwise']);
});
test('reset does not send Escape and preserves rotation mapping',async()=>{
  const h=fixture();h.callbacks.add(MSG);h.callbacks.didSettings({...MSG,settings:{rotation:{idle_clockwise:{type:'volume',step:4}}}});
  h.down();h.up();h.callbacks.sendToPlugin({...MSG,payload:{command:'reset_menu'}});h.rotate('right');await tick();await tick();
  assert.deepEqual(h.actions.map(x=>x.action),['open','idle_clockwise']);
  assert.equal(h.actions[1].definition.step,4);
});
test('manifest preserves existing UUID and HTML runtime',()=>{
  const manifest=JSON.parse(fs.readFileSync(path.join(FOLDER,'manifest.json'),'utf8'));
  assert.equal(manifest.Version,'0.9.8');
  assert.equal(manifest.CodePath,'plugin/app.html');
  assert.equal(manifest.Actions[0].UUID,ENCODER);
  const html=fs.readFileSync(path.join(FOLDER,'property-inspector/inspector.html'),'utf8');
  assert.ok(html.includes('id="reset-menu-mode"'));
  assert.ok(fs.readFileSync(path.join(FOLDER,'property-inspector/inspector.js'),'utf8').includes("$UD.sendToPlugin({command:'reset_menu'})"));
});

// v0.9.5 must NOT use $UD.hotkey(VolumeUp/VolumeDown) for knob volume.
test('volume rotation is delivered to helper, not unsupported Ulanzi hotkey', async()=>{
  const h=fixture();h.callbacks.add(MSG);h.callbacks.didSettings({...MSG,settings:{rotation:{idle_clockwise:{type:'volume',step:4}}}});
  h.rotate('right');await tick();await tick();
  assert.equal(h.actions[0].action, 'idle_clockwise');
  assert.equal(h.actions[0].definition.type, 'volume');
  assert.deepEqual(h.hotkeys, []);
});

test('successful volume response shows percentage on the Ulanzi action', async()=>{
  const h=fixture();h.callbacks.add(MSG);h.rotate('right');
  await tick();await tick();await tick();
  assert.ok(h.titles.includes('VOL 58%'),JSON.stringify(h.titles));
});
