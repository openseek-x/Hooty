// Standalone profile engine, run by Hooty's Node. It owns Chromium, its CDP pipe, startup negotiation and event
// filtering. Hooty's server bundle has no stable filesystem location. Embed a *fixed* program; never concatenate
// configuration, expressions, paths or other request data into its source. No listening socket, no Node preloads.
export const ENGINE = String.raw`
'use strict';
const {spawn}=require('node:child_process');
const {isAbsolute,relative}=require('node:path');
process.title='Hooty Browser Host';
const commands=new Set([
 'Browser.cancelDownload','Target.createTarget','Target.attachToTarget','Target.closeTarget',
 'Page.bringToFront','Page.captureScreenshot','Page.createIsolatedWorld','Page.enable','Page.getFrameTree',
 'Page.getNavigationHistory','Page.handleJavaScriptDialog','Page.navigate','Page.navigateToHistoryEntry',
 'Page.reload','Page.screencastFrameAck','Page.setInterceptFileChooserDialog','Page.setLifecycleEventsEnabled',
 'Page.startScreencast','Page.stopScreencast','DOM.setFileInputFiles','Network.enable','Network.setBlockedURLs','Network.clearBrowserCache','Network.clearBrowserCookies',
 'Emulation.setDeviceMetricsOverride','Input.dispatchKeyEvent','Input.dispatchMouseEvent','Input.insertText',
 'Runtime.enable','Runtime.evaluate','Hooty.drawVideo','Page.printToPDF','IO.read','IO.close'
]);
// Never relay network events, console messages, response headers, cookies or unrelated protocol chatter.
const events=new Set([
 'Page.fileChooserOpened','Page.frameNavigated','Page.frameStartedLoading','Page.frameStoppedLoading',
 'Page.javascriptDialogClosed','Page.javascriptDialogOpening','Page.loadEventFired','Page.navigatedWithinDocument',
 'Page.screencastFrame','Target.targetCreated','Target.targetDestroyed','Browser.downloadProgress','Browser.downloadWillBegin'
]);
let child,tx,ready=false,stopping=false,version,uploads;
// Cold profile creation and OS verification can take several seconds on a loaded device.
const timer=setTimeout(stop,20000);
const worlds=new Map(),pending=new Map(),pdfs=new Map();
function reply(message){
 if(!process.connected||stopping)return;
 process.send(message,err=>{if(err)stop()});
}
function command(id,method,params,sessionId){
 if(!tx?.writable)return stop();
 tx.write(JSON.stringify({id,method,params,sessionId})+'\0');
}
function stop(){
 if(stopping)return;
 stopping=true;clearTimeout(timer);
 if(!child || child.exitCode!==null || child.signalCode!==null)process.exit(0);
 // Give Chromium time to flush persistent cookies and preferences. Never wait indefinitely on a hung process.
 if(tx?.writable)command(0,'Browser.close');
 setTimeout(()=>child.kill('SIGTERM'),1800).unref();
 setTimeout(()=>child.kill('SIGKILL'),3300).unref();
}
process.on('disconnect',stop);
process.on('SIGTERM',stop);
process.on('SIGINT',stop);
function receive(packet){
 if(stopping)return;
 const {id,method,params,sessionId,result,error}=packet;
 if(id<0){
  if(error)return stop();
  if(id===-1){
   if(!result.product||!result.protocolVersion?.startsWith('1.'))return stop();
   version=result.product;
   command(-2,'Target.setDiscoverTargets',{discover:true});
  }else if(id===-2)command(-3,'Browser.grantPermissions',{permissions:[]});
  else if(id===-3)command(-4,'Browser.setDownloadBehavior',{behavior:'allowAndName',downloadPath:downloads,eventsEnabled:true});
  else if(id===-4){
   clearTimeout(timer);ready=true;
   reply({hello:1,version,capabilities:['jpeg','input','text','files','videoSink']});
  }
  return;
 }
 if(!ready)return;
 if(typeof id==='number'){
  const call=pending.get(id);if(!call)return;
  pending.delete(id);
  if(!error&&call.method==='Page.createIsolatedWorld'&&result?.executionContextId)worlds.set(call.sessionId,result.executionContextId);
  if(!error&&call.method==='Page.printToPDF'&&result?.stream)pdfs.set(result.stream,call.sessionId);
  reply({id,result,error:error?.message});
 }else if(events.has(method)){
  if(method==='Page.frameNavigated'&&!params.frame?.parentId)worlds.delete(sessionId);
  reply({method,params,sessionId});
 }else if(method==='Target.detachedFromTarget')worlds.delete(params.sessionId);
}
let downloads;
function launch(config){
 if(config.protocol!==1||!config.args.includes('--remote-debugging-pipe'))return stop();
 downloads=config.downloads;uploads=config.uploads;
 child=spawn(config.executable,config.args,{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:true});
 child.once('error',()=>process.exit(2));
 child.once('exit',()=>process.exit(stopping?0:3));
 tx=child.stdio[3];const rx=child.stdio[4];
 tx.on('error',stop);rx.on('error',stop);rx.on('end',stop);
 let partial='';rx.setEncoding('utf8');
 rx.on('data',chunk=>{
  const parts=chunk.split('\0');
  parts[0]=partial+parts[0];partial=parts.pop();
  if(partial.length>64*1024*1024)return stop();
  for(const packet of parts){try{receive(JSON.parse(packet));}catch{return stop();}}
 });
 child.once('spawn',()=>command(-1,'Browser.getVersion'));
}
process.on('message',request=>{
 if(stopping)return;
 if(!child)return launch(request);
 const {id,method,params,sessionId}=request;
 if(!ready||!Number.isSafeInteger(id)||id<=0||pending.has(id))return stop();
 const deny=()=>reply({id,error:'browser: unsupported profile operation'});
 if(!commands.has(method)||pending.size>=512)return deny();
 // Isolated worlds and fixed expressions are created only by the trusted server's DOM controller. No client RPC
 // accepts expressions, arbitrary file paths, or protocol methods. Scope even this private channel to this profile.
 if(method==='Runtime.evaluate'&&(!params.contextId||worlds.get(sessionId)!==params.contextId||!params.returnByValue))return deny();
 if(method==='Page.createIsolatedWorld'&&params.worldName!=='hooty-browser')return deny();
 if(method==='Page.printToPDF'&&(!sessionId||params.transferMode!=='ReturnAsStream'))return deny();
 if(method==='IO.read'||method==='IO.close'){
  if(!sessionId||pdfs.get(params.handle)!==sessionId)return deny();
  if(method==='IO.read'&&params.size!==262144)return deny();
  if(method==='IO.close')pdfs.delete(params.handle);
 }
 if(method==='Target.createTarget'&&params.url!=='about:blank')return deny();
 if(method==='DOM.setFileInputFiles'&&!params.files.every(path=>{
  const rel=relative(uploads,path);return rel&&!rel.startsWith('..')&&!isAbsolute(rel);
 }))return deny();
 // Pass the JPEG by value to one fixed sink. Never compile per-frame image data as JS, and never admit
 // Runtime.callFunctionOn as a caller-selectable CDP command.
 if(method==='Hooty.drawVideo'){
  if(!params?.contextId||worlds.get(sessionId)!==params.contextId||typeof params.key!=='string'||params.key.length!==36||
    typeof params.jpeg!=='string'||params.jpeg.length>16777216||!params.jpeg.startsWith('/9j/'))return deny();
  pending.set(id,{method,sessionId});
  return command(id,'Runtime.callFunctionOn',{
   executionContextId:params.contextId,
   functionDeclaration:'function(key,jpeg){return globalThis.__hootyLocalMedia?.get(key)?.draw(jpeg)}',
   arguments:[{value:params.key},{value:params.jpeg}],returnByValue:true,awaitPromise:true,
  },sessionId);
 }
 pending.set(id,{method,sessionId});
 command(id,method,params,sessionId);
});
`;
