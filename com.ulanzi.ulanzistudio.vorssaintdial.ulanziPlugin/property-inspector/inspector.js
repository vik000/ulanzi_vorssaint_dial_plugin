/* v0.9.2: per-knob settings are saved both in Ulanzi Studio and directly in the
 * already-running localhost helper. Direct sync avoids host event relaying bugs.
 */
(() => {
  'use strict';
  const UUID = 'com.ulanzi.ulanzistudio.vorssaintdial.encoder';
  const M = window.VorssaintRotationModel;
  const BRIDGE = window.VORSSAINT_BRIDGE;
  const form = document.getElementById('rotation-settings');
  const status = document.getElementById('status');
  let initialised = false;
  let revision = 0;
  let directAvailable = false;
  let helperReadFinished = false;
  let previousStudioRotation = null;
  let migrationInFlight = false;
  let explicitContext = '';
  let queue = Promise.resolve();

  function scope() {
    if (explicitContext.startsWith(UUID + '___')) return explicitContext;
    if ($UD.uuid === UUID && $UD.key && $UD.actionid) {
      return $UD.encodeContext({uuid: $UD.uuid, key: $UD.key, actionid: $UD.actionid});
    }
    return null;
  }
  async function callHelper(path, data) {
    if (!BRIDGE || !BRIDGE.port || !BRIDGE.token) throw Error('Helper configuration missing');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const result = await fetch(`http://127.0.0.1:${BRIDGE.port}${path}`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({token: BRIDGE.token, ...data}),
        cache: 'no-store',
        signal: controller.signal
      });
      const reply = await result.json();
      if (!result.ok || !reply.ok) throw Error(reply.error || `Helper HTTP ${result.status}`);
      return reply;
    } finally { clearTimeout(timeout); }
  }
  function showStatus(message, error=false) {
    status.classList.toggle('error', error);
    status.textContent = message;
  }
  function el(tag, attrs={}, text=null) {
    const node=document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'className') node.className=value;
      else node.setAttribute(key,value);
    }
    if (text!==null) node.textContent=text;
    return node;
  }
  function field(id, klass) {return form.querySelector(`[data-id="${id}"][data-field="${klass}"]`);}
  function fill(settings) {
    const latest=M.normalise(settings);
    for (const slot of M.slots) {
      const def=latest[slot.id];
      field(slot.id,'mode').value=def ? def.type : 'inherit';
      field(slot.id,'step').value=def && def.type==='volume' ? def.step : (slot.id.endsWith('anticlockwise') ? -4 : 4);
      field(slot.id,'key').value=def && def.type==='key' ? def.key : 'tab';
      for (const mod of M.modifiers) {
        field(slot.id,mod).checked=!!(def && def.type==='key' && def.modifiers.includes(mod));
      }
      showControls(slot.id);
    }
    initialised=true;
  }
  function showControls(id) {
    const typ=field(id,'mode').value;
    form.querySelector(`[data-panel="volume"][data-id="${id}"]`).classList.toggle('hidden',typ!=='volume');
    form.querySelector(`[data-panel="key"][data-id="${id}"]`).classList.toggle('hidden',typ!=='key');
  }
  function read() {
    const result={};
    for (const slot of M.slots) {
      const typ=field(slot.id,'mode').value;
      let def;
      if (typ==='none') def={type:'none'};
      else if (typ==='volume') def={type:'volume',step:Number(field(slot.id,'step').value)};
      else if (typ==='key') def={type:'key',key:field(slot.id,'key').value,modifiers:M.modifiers.filter(m=>field(slot.id,m).checked)};
      else continue;
      const clean=M.cleanDefinition(def);
      if (!clean) throw Error(`Invalid setting for ${slot.label}. Volume step must be between -20 and 20, excluding zero.`);
      result[slot.id]=clean;
    }
    return result;
  }
  function migratePreviousSettings() {
    if (!helperReadFinished || directAvailable || revision !== 0 ||
        previousStudioRotation === null || migrationInFlight) return;
    const target=scope();
    if (!target) return;
    migrationInFlight=true;
    const rotation=previousStudioRotation;
    queue=queue.catch(()=>undefined).then(()=>revision===0 ? callHelper('/settings',{scope:target,rotation}) : undefined);
    queue.then(()=>{
      if(revision===0) {
        directAvailable=true;
        showStatus('Previous Ulanzi settings imported into helper');
      }
    }).catch(err=>{
      if(revision===0) showStatus('Could not import previous settings: '+(err.message || String(err)),true);
    }).finally(()=>{migrationInFlight=false;});
  }
  function receivePreviousSettings(received) {
    if(revision!==0 || directAvailable || !received || !received.rotation) return;
    fill(received);
    previousStudioRotation=M.normalise(received);
    if(Object.keys(previousStudioRotation).length===0) previousStudioRotation=null;
    migratePreviousSettings();
  }
  function save() {
    if (!initialised) return;
    let config;
    try { config={rotation:read()}; }
    catch(err) {showStatus(err.message || String(err),true);return;}
    const current=++revision;
    const target=scope();
    $UD.sendParamFromPlugin(config);
    $UD.setSettings(config);
    showStatus('Applying settings to helper…');
    // Serialise writes so rapid user edits cannot finish out of order.
    queue=queue.catch(()=>undefined).then(async()=>{
      if (!target) throw Error('Cannot identify knob assignment. Reopen the knob settings.');
      await callHelper('/settings',{scope:target,rotation:config.rotation});
    });
    queue.then(()=>{
      if(current===revision) {
        directAvailable=true;
        showStatus('Active in helper; sent to Ulanzi Studio for saving');
      }
    }).catch(err=>{
      if(current===revision) showStatus('Not applied: '+(err.message || String(err)),true);
    });
  }
  function build() {
    for (const slot of M.slots) {
      const card=el('section',{className:'card'});
      card.appendChild(el('h2',{},slot.label));
      const modeLabel=el('label',{},'Action');
      const mode=el('select',{'data-id':slot.id,'data-field':'mode'});
      for (const [value,label] of [['inherit','Existing default'],['none','Do nothing'],['volume','Change system volume'],['key','Keyboard shortcut']]) {
        mode.appendChild(el('option',{value},label));
      }
      modeLabel.appendChild(mode);card.appendChild(modeLabel);
      const volume=el('div',{'data-id':slot.id,'data-panel':'volume',className:'hidden'});
      const stepLabel=el('label',{},'Volume direction (+ increases / - decreases). Ulanzi: one media-key request per notch.');
      stepLabel.appendChild(el('input',{type:'number',min:'-20',max:'20',step:'1','data-id':slot.id,'data-field':'step'}));
      volume.appendChild(stepLabel);card.appendChild(volume);
      const keyPanel=el('div',{'data-id':slot.id,'data-panel':'key',className:'hidden'});
      const keyLabel=el('label',{},'Key');
      const key=el('select',{'data-id':slot.id,'data-field':'key'});
      for(const [value,label] of M.keys) key.appendChild(el('option',{value},label));
      keyLabel.appendChild(key);keyPanel.appendChild(keyLabel);
      const fieldset=el('fieldset');
      for(const mod of M.modifiers) {
        const checkLabel=el('label');
        checkLabel.appendChild(el('input',{type:'checkbox','data-id':slot.id,'data-field':mod}));
        checkLabel.appendChild(document.createTextNode(mod[0].toUpperCase()+mod.slice(1)));
        fieldset.appendChild(checkLabel);
      }
      keyPanel.appendChild(fieldset);card.appendChild(keyPanel);form.appendChild(card);
    }
    form.addEventListener('change',event=>{
      if(event.target && event.target.getAttribute('data-field')==='mode') showControls(event.target.getAttribute('data-id'));
      save();
    });
  }
  build();
  fill({rotation:{}});
  document.getElementById('reset-menu-mode').addEventListener('click', () => {
    if (!scope()) { showStatus('Could not identify knob assignment. Reopen the settings panel.', true); return; }
    $UD.sendToPlugin({command:'reset_menu'});
    showStatus('Reset requested…');
  });
  $UD.onSendToPropertyInspector(msg => {
    if (msg && msg.payload && msg.payload.command === 'reset_menu_ack') {
      showStatus('Navigation mode reset; ordinary rotation is active.');
    }
  });
  $UD.onConnected(async()=>{
    $UD.getSettings();
    try {
      const target=scope();
      if (!target) throw Error('Cannot identify knob assignment. Reopen the settings panel.');
      const result=await callHelper('/settings/read',{scope:target});
      helperReadFinished=true;
      if (revision===0 && result.rotation !== null) {
        fill({rotation:result.rotation});
        directAvailable=true;
        showStatus('Loaded from background helper');
      } else {
        migratePreviousSettings();
      }
    } catch(err) {showStatus('Helper settings unavailable: '+(err.message || String(err)),true);}
  });
  $UD.onAdd(msg=>{
    if(msg.context) explicitContext=msg.context;
    receivePreviousSettings(msg.param);
    $UD.getSettings();
  });
  $UD.onDidReceiveSettings(msg=>{
    const received=msg && (msg.settings || msg.param);
    receivePreviousSettings(received);
  });
  $UD.onParamFromApp(msg=>{
    if(msg) receivePreviousSettings(msg.param);
  });
  $UD.connect(UUID);
})();
