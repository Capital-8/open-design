import {readFileSync as read,writeFileSync as write,mkdirSync, mkdtempSync,rmSync, copyFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,execSync} from 'node:child_process';
import {createRequire} from 'node:module';
const tests=resolve('apps/desktop/tests'), origin=resolve('../original/apps/desktop/tests');
const electron=createRequire(join(tests,'probe.mjs'))('electron');
const linux=process.platform==='linux';
mkdirSync('evidence',{recursive:true});
const rev=execSync('git rev-parse HEAD').toString().trim();
const original=read(join(origin,'support-smoke.mjs'),'utf8');
const fixture=join(tests,'probe.mjs');
write(fixture,original);
const capture=join(origin,'regression/smoke/capture.mjs');
copyFileSync(capture,join(tests,'capture.mjs'));
function run(mode:string,crash=false) {
 const base=mkdtempSync(join(tmpdir(),'od-smoke-')), root=join(base,'profile'), home=join(base,'home');
 mkdirSync(join(home,'Downloads'),{recursive:true});mkdirSync(root);
 const env=Object.fromEntries(['PATH','SystemRoot','WINDIR','COMSPEC','PATHEXT','DISPLAY','XAUTHORITY','LD_LIBRARY_PATH','XDG_DATA_DIRS','LANG','LC_ALL'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 Object.assign(env,{TMPDIR:base,TMP:base,TEMP:base,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,CODEX_HOME:join(home,'.codex'),CLAUDE_CONFIG_DIR:join(home,'.claude'),OD_SMOKE_ROOT:root,ELECTRON_BIN:electron,OD_FRAME:join(base,'frame.png'),OD_CAPTURE_AFTER:'43500',OD_FIXTURE:fixture,MODE:mode,SHOT:resolve('evidence',mode+'.png')});
 const start=Date.now();
 const r=spawnSync(electron,[...(linux?['--no-sandbox','--disable-gpu']:[]),'--user-data-dir='+root,'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',join(tests,'capture.mjs'),'--quit-before-paint',...(crash?['--renderer-crash']:[]),'--recovery-paint'],{env,encoding:'utf8',timeout:21000});
 const log=[rev,mode,r.stdout,r.stderr?.split('\n').filter(x=>/timed out|Error|Assertion/.test(x)).join('\n'),JSON.stringify({code:r.status,signal:r.signal,ms:Date.now()-start})].join('\n');
 console.log(log);write('evidence/'+mode+'.log',log);
 if(existsSync(env.OD_FRAME))copyFileSync(env.OD_FRAME,'evidence/'+mode+'-timeout.png');
 rmSync(base,{force:true,recursive:true,maxRetries:5});
}
run('original');
function instrument(file:string, changes:string[][]) {
 const path=resolve('apps/desktop/dist',file+'.js');
 let code=read(path,'utf8');
 for(const [needle,insert] of changes) {
  if(!code.includes(needle))throw Error(needle);
  code=code.replace(needle,needle+' globalThis.trace('+insert+');');
 }
 write(path,code);
}
instrument('close',[
 ['function request(event, local = false) {','"request", local, pending, runtime.getState().quit.phase'],
 ['function finish(decision) {','"probe",decision'],
 ['const frame = view.mainFrame;','"snapshot"'],
 ['async valid(includeDraft = true, closing = false) {','"valid", this.revision, this.current(), documents.get(view)===document, view.mainFrame===frame'],
 ['const quit = runtime.getState().quit;','"decision", decision, quit.phase'],
 ['const current = runtime.getState().quit;','"veto",vetoed'],
 ['function lockEditor(win) {','"lock"'],
 ['onConsent(flushDeadline(effects, started), valid);','"onConsent.return"']
]);
instrument('quit',[
 ['function resume() {','"resume",getState().quit.phase'],
 ['function begin(system, discard = false) {','"begin",system, getState().quit.phase'],
 ['async function shutdown(discard) {','"shutdown"'],
 ['if (!fast && !prevalidated && validLeave && !validLeave()) {','"post-flush-invalid"'],
 ['const interactive = !fast && !view.isDestroyed();','"flush",interactive'],
 ['function failed(attempt) {','"failed"']
]);
const trace=`
 const v=win.webContents;
 const trace=globalThis.trace=(name,...args)=>{
  const live=!win.isDestroyed()&&!v.isDestroyed();
  console.log(JSON.stringify([Math.round(performance.now()),name,...args,live?[v.getURL().split(':')[0],v.isLoadingMainFrame(),win.isEnabled()]:null]));
 };
 for(const e of ['did-start-navigation','did-navigate','dom-ready','did-stop-loading','did-finish-load','render-process-gone','will-prevent-unload']) v.on(e,ev=>trace(e,ev?.url?.split(':')[0]));
 for(const e of ['show','ready-to-show','close','closed','query-session-end','session-end']) win.on(e,()=>trace(e));
 for(const e of ['before-quit','will-quit','quit']) app.on(e,(_,code)=>trace(e,code));
 const enable=win.setEnabled.bind(win);
 win.setEnabled=x=>{trace('setEnabled',x);return enable(x)};
 const snap=()=>{if(!win.isDestroyed())v.capturePage().then(i=>{if(!i.isEmpty())writeFileSync(process.env.SHOT,i.toPNG())}).catch(()=>{})};
 setTimeout(snap,1100);
 setInterval(()=>trace('heartbeat'),2000);
 const mode=process.env.MODE;
 dialog.showMessageBoxSync=(_,o)=>{trace('sync-dialog',o.message,o.buttons,1);return 1};
 const asyncBox=dialog.showMessageBox;
 dialog.showMessageBox=(_,o)=>{trace('async-dialog',o.message);return asyncBox(_,o)};
`;
write(fixture,original.replace('dialog.showMessageBoxSync = () => 1;',trace).replace('return app.quit();',`
  if(mode==='double')app.quit();
  if(mode==='retry')setTimeout(()=>{trace('retry');app.quit()},1400);
  if(mode==='complete' && v.isLoadingMainFrame())await once(v,'did-stop-loading');
  trace('issue');return app.quit();`));
run('trace');run('retry');run('injected',true);run('complete');
if(rev.startsWith('c1f08'))run('double');
