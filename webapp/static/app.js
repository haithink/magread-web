'use strict';
const $ = (selector, parent = document) => parent.querySelector(selector);
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (value !== false && value != null) node.setAttribute(key, value === true ? '' : String(value));
  }
  node.append(...children.flat().filter(c => c != null));
  return node;
};
const button = (text, callback, cls = '') => el('button', {type:'button', class:cls, onclick:callback}, text);
// Old offline vocabulary/lookup caches may still contain ECDICT's caret for g.
const phoneticText = value => typeof value==='string'?value.replaceAll('^','\u0261'):'';
const state = {csrf:'', route:0, reader:null, selection:null, activeJobs:new Map(), jobObservers:new Map(), vocabWaits:new Map(), sheet:0, sheetWait:null};
const view = $('#app');
const readingId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
// Diagnostics contain only phase names, random IDs, viewport/DOM state and
// static-source coordinates. Never pass selected text, URLs or error messages.
const readerDiagnostics=(()=>{
  const page=readingId().slice(0,16),build=new URL(document.currentScript.src).searchParams.get('v')||'';
  const platform=/iPhone|iPad|iPod/.test(navigator.userAgent)?'ios':/Android/.test(navigator.userAgent)?'android':'desktop';
  const engine=/AppleWebKit/.test(navigator.userAgent)&&!/Chrome\//.test(navigator.userAgent)?'webkit':/Chrome\//.test(navigator.userAgent)?'chromium':'other';
  let active=null,sequence=0,queue=[],timer=null,sending=false,lastBeat=performance.now();
  async function flush(){
    clearTimeout(timer);timer=null;
    if(sending||!queue.length||!state.csrf||!navigator.onLine)return;
    sending=true;const batch=queue.splice(0,12),controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),8000);
    try{await fetch('/api/diagnostics',{method:'POST',credentials:'same-origin',keepalive:true,
      headers:{'Content-Type':'application/json','X-CSRF-Token':state.csrf},
      body:JSON.stringify({events:batch}),signal:controller.signal});}catch{}
    finally{clearTimeout(timeout);sending=false;if(queue.length)timer=setTimeout(flush,300);}
  }
  function event(name,extra={},context=active){
    try{
      if(!context&&!name.startsWith('page.'))return;
      const sheet=$('#sheet'),wait=$('#sheet-wait');
      queue.push({event:name,page,build,platform,engine,sequence:sequence++,
        trace:context?.trace,phase:context?.phase,job:context?.job,polls:context?.polls,
        elapsedMs:context?Math.round(performance.now()-context.started):0,
        sheet:state.sheet,activeJobs:state.activeJobs.size,hidden:document.hidden,online:navigator.onLine,
        standalone:matchMedia('(display-mode:standalone)').matches||navigator.standalone===true,
        dialogOpen:!!sheet?.open,dialogModal:!!sheet?.matches(':modal'),waitPresent:!!wait,waitHidden:!!wait?.hidden,
        highlightRanges:window.CSS?.highlights?.get('kandu-vocabulary')?.size||0,
        highlightParagraphs:state.reader?.vocabHighlightWindow?state.reader.vocabHighlightWindow.end-state.reader.vocabHighlightWindow.start:0,
        modalHighlightsSuspended:!!state.reader?.highlightsSuspended,
        width:innerWidth,height:innerHeight,visualHeight:Math.round(window.visualViewport?.height||innerHeight),scrollY:Math.round(scrollY),...extra});
      queue=queue.slice(-72);
      if(!timer)timer=setTimeout(flush,150);
    }catch{} // Diagnostic failures must never affect UI interaction.
  }
  function error(name,value,context=active){
    const frame=String(value?.stack||'').match(/\/(app|reading-cache|pwa)\.js(?:\?[^\s:)]*)?:(\d+):(\d+)/);
    event(name,{errorName:value?.name||'Error',...(frame?{source:frame[1]+'.js',line:Number(frame[2]),column:Number(frame[3])}:{})},context);
  }
  window.addEventListener('error',e=>error('page.error',e.error));
  window.addEventListener('unhandledrejection',e=>error('page.rejection',e.reason));
  document.addEventListener('visibilitychange',()=>{if(active){event('page.visibility');flush();}});
  for(const name of ['pageshow','online','focus'])window.addEventListener(name,()=>{if(active)event('page.resume');flush();});
  window.addEventListener('pagehide',flush);
  for(const [type,name] of [['pointerdown','sheet.pointer'],['click','sheet.click']])document.addEventListener(type,e=>{
    if(!active)return;
    const target=e.target.closest?.('.sheet-wait-close,.sheet-wait-footer button,#sheet-close,#sheet-background');
    if(target)event(name,{control:target.matches('.sheet-wait-close')?'wait-close':target.matches('.sheet-wait-footer button')?'wait-view':target.id==='sheet-close'?'sheet-close':'sheet-background'});
  },{capture:true,passive:true});
  let lastReadingSample=0;
  setInterval(()=>{const now=performance.now(),gapMs=Math.round(now-lastBeat);lastBeat=now;
    if(active&&state.sheetWait)event('wait.heartbeat',{gapMs});
    if(state.reader?.ready&&!document.hidden&&now-lastReadingSample>=30000){lastReadingSample=now;event('page.reading',{gapMs});}
  },15000);
  return {event,error,start(){
    const context=active={trace:readingId().slice(0,12),phase:'start',started:performance.now(),polls:0};event('analysis.start');
    return {step(phase,extra={}){context.phase=phase;Object.assign(context,extra);event('analysis.'+phase,extra,context);},
      poll(job){context.polls++;if(context.polls===1||context.state!==job.state){context.state=job.state;event('analysis.poll',{jobState:job.state},context);}},
      error(value){error('page.error',value,context);}};
  }};
})();
function syncVisualViewport() {
  const viewport=window.visualViewport;
  document.documentElement.style.setProperty('--visual-height',(viewport?.height||innerHeight)+'px');
  document.documentElement.style.setProperty('--visual-top',(viewport?.offsetTop||0)+'px');
  const compact=matchMedia('(max-width:600px), (pointer:coarse) and (max-width:1000px) and (max-height:500px)').matches;
  $('#sheet').classList.toggle('keyboard-open',compact&&viewport?.height<innerHeight*.78);
}
window.visualViewport?.addEventListener('resize',syncVisualViewport,{passive:true});
window.visualViewport?.addEventListener('scroll',syncVisualViewport,{passive:true});
window.addEventListener('resize',syncVisualViewport,{passive:true});syncVisualViewport();
function readingViewport() {
  const viewport=window.visualViewport,style=getComputedStyle(document.documentElement);
  const inset=name=>parseFloat(style.getPropertyValue('--safe-'+name))||0;
  return {left:(viewport?.offsetLeft||0)+inset('left'),top:(viewport?.offsetTop||0)+inset('top'),
    width:(viewport?.width||innerWidth)-inset('left')-inset('right'),
    height:(viewport?.height||innerHeight)-inset('top')-inset('bottom')};
}
// Older installed reading extensions also listen on document. Keep our reader and
// dialog mouse events local so one gesture cannot start another model request.
// selectionchange still reaches document for our own selection toolbar.
for (const host of [view, $('#sheet')]) {
  for (const type of ['dblclick', 'mouseup']) host.addEventListener(type, event => event.stopPropagation());
}
let toastTimer, progressTimer, readerScroll, progressFrame;
function toast(text) {
  $('#toast').textContent = text; $('#toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').hidden = true, 4500);
}
async function networkApi(path, options={}) {
  const retries=options.retries??((options.method||'GET')==='GET'?2:0);
  for(let attempt=0;;attempt++){
    try{return await networkRequest(path,options);}
    catch(error){
      if(!error.transient||attempt>=retries)throw error;
      await new Promise(resolve=>setTimeout(resolve,500*2**attempt));
    }
  }
}
async function networkRequest(path, {method = 'GET', data, form, keepalive = false, uploadSize, etag='', metadata=false, timeoutMs=20_000} = {}) {
  const headers = {};
  if(etag)headers['If-None-Match']=etag;
  if(uploadSize!==undefined)headers['X-Upload-Size']=String(uploadSize);
  if (method !== 'GET') headers['X-CSRF-Token'] = state.csrf;
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  const controller=new AbortController();let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
  let response,result;
  try{
    response = await fetch('/api' + path, {method, headers, credentials:'same-origin',signal:controller.signal,
      body:form || (data !== undefined ? JSON.stringify(data) : undefined), keepalive});
    if(response.status===304)return {unchanged:true};
    // Cloudflare/network error pages may be HTML rather than API JSON.
    try{result=await response.json();}
    catch(error){if(response.ok||error.name==='AbortError'||timedOut)throw error;result={};}
  }catch(cause){
    if(timedOut||cause.name==='AbortError'||cause.name==='TypeError'){
      const error=new Error(timedOut?'连接服务器超时，请检查网络后重试。':'与服务器的连接暂时中断，请检查网络后重试。');
      error.name=timedOut?'TimeoutError':'Error';error.code=timedOut?'request_timeout':'network_unavailable';error.transient=true;
      readerDiagnostics.error('page.error',error);
      throw error;
    }
    throw cause;
  }finally{clearTimeout(timer);}
  if (!response.ok) {
    if (response.status === 401 && path !== '/login') {state.csrf='';cacheEpoch++;cacheRequests.clear();localReading.clear();ReadingSync.reset();ReadingCache.clear();showLogin();}
    const error=new Error(result.error || `服务器暂时无法响应（${response.status}），请稍后重试。`);error.code=result.code;error.status=response.status;
    error.transient=[408,502,503,504,520,521,522,523,524,525,526,530].includes(response.status);
    if(error.code==='config_locked'&&location.hash==='#/settings')queueMicrotask(route);
    throw error;
  }
  return metadata?{value:result,etag:response.headers.get('ETag')||''}:result;
}
const cacheRequests=new Map();let cacheEpoch=0;
const cacheable=path=>/^\/(library|reading-stats)(\?|$)/.test(path)||/^\/books\/[^/]+(?:\/articles\/\d+(?:\/vocab)?)?$/.test(path);
const articleGroup=path=>path.match(/^\/books\/[^/]+\/articles\/\d+/)?.[0]||'';
function cacheComparable(path,value){
  if(articleGroup(path)===path){const {history,progressServerAt,readingTiming,state,rating,...content}=value;return JSON.stringify(content);}
  return JSON.stringify(value);
}
function cacheNotice(message,refresh=true){
  if(!state.csrf)return;let notice=$('#reading-cache-notice');
  if(!notice){notice=el('div',{id:'reading-cache-notice',class:'reading-cache-notice',role:'status'});view.prepend(notice);}
  notice.replaceChildren(el('span',{},message),...(refresh?[button('刷新',()=>route({refresh:true}))]:[]));
}
async function cachedRead(path,{fresh=false,onUpdate}={}){
  fresh=fresh||state.forceReadingRefresh;
  const record=await ReadingCache.get(path),token=state.route,epoch=cacheEpoch;
  const refresh=()=>{
    if(!cacheRequests.has(path)){
      const pending=networkApi(path,{etag:record?.etag,metadata:true}).then(async response=>{
        const value=response.unchanged?record?.value:response.value;if(!value)return null;
        if(epoch!==cacheEpoch||!state.csrf)return value;
        await ReadingCache.put(path,value,{etag:response.etag||record?.etag,group:articleGroup(path)});
        if(epoch===cacheEpoch&&state.reader&&baseFor(state.reader)===path&&state.reader.state!==value.state){
          setReaderState(state.reader,value.state);
        }
        if(epoch===cacheEpoch&&state.reader&&baseFor(state.reader)===path)setReaderRating(state.reader,value.rating);
        if(record&&token===state.route&&cacheComparable(path,record.value)!==cacheComparable(path,value)){
          if(onUpdate)onUpdate(value);else cacheNotice('服务器有更新，刷新后查看；当前阅读位置保持不变。');
        }
        return value;
      }).finally(()=>{if(cacheRequests.get(path)===pending)cacheRequests.delete(path);});
      cacheRequests.set(path,pending);
    }
    return cacheRequests.get(path);
  };
  if(record&&!fresh){
    if(navigator.onLine!==false&&(!path.endsWith('/vocab')||Date.now()-record.checked>30_000))refresh().catch(()=>{if(token===state.route)cacheNotice('正在使用本机缓存，网络恢复后会更新。',false);});
    else if(navigator.onLine===false)cacheNotice('正在使用本机缓存，网络恢复后会更新。',false);
    return record.value;
  }
  return refresh();
}
async function staleReadingCache(){
  cacheEpoch++;cacheRequests.clear();
  await ReadingCache.stale(key=>!key.startsWith('cover:'));
}
// Covers share the reading cache budget and logout cleanup. An image is fetched
// only near the viewport; a saved data URL also works during offline navigation.
const coverRequests=new Map();
function cachedCover(book){
  const img=el('img',{alt:book.title||book.fileName,loading:'lazy',decoding:'async'});
  const path=`/api/books/${encodeURIComponent(book.id)}/cover`,key='cover:'+book.id,epoch=cacheEpoch,flight=epoch+':'+key;
  async function load(){
    const record=await ReadingCache.get(key);
    if(epoch!==cacheEpoch||!state.csrf)return;
    if(record)img.src=record.value;
    if(navigator.onLine===false||record&&Date.now()-record.checked<3600_000)return;
    try{
      if(!coverRequests.has(flight)){
        const pending=(async()=>{
          const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20_000);
          try{
            const response=await fetch(path,{credentials:'same-origin',signal:controller.signal,
              headers:record?.etag?{'If-None-Match':record.etag}:{}});
            let value=record?.value;
            if(response.status!==304){
              if(!response.ok)return null;
              const blob=await response.blob();
              if(!blob.type.startsWith('image/')||blob.size>5*1024*1024)return null;
              value=await new Promise((resolve,reject)=>{const file=new FileReader();file.onload=()=>resolve(file.result);file.onerror=()=>reject(file.error);file.readAsDataURL(blob);});
            }
            if(value&&epoch===cacheEpoch&&state.csrf)await ReadingCache.put(key,value,{etag:response.headers.get('ETag')||record?.etag});
            return value;
          }finally{clearTimeout(timer);}
        })().finally(()=>{if(coverRequests.get(flight)===pending)coverRequests.delete(flight);});
        coverRequests.set(flight,pending);
      }
      const value=await coverRequests.get(flight);
      if(value&&epoch===cacheEpoch&&state.csrf)img.src=value;
    }catch{} // Keep a saved cover when a weak connection fails.
  }
  // One observer per render avoids retaining detached book cards after filtering.
  queueMicrotask(()=>{
    if(!img.isConnected)return;
    if(!('IntersectionObserver' in window)){load();return;}
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){observer.disconnect();load();}},{rootMargin:'300px'});
    observer.observe(img);img.coverObserver=observer;
  });
  return img;
}
async function api(path,options={}){
  if((options.method||'GET')==='GET'&&cacheable(path))return cachedRead(path,options);
  const value=await networkApi(path,options);
  if(options.method&&options.method!=='GET'&&(path==='/settings'||path==='/preferences')){
    state.modelRevision=String(Date.now());await ReadingCache.remove(key=>key.startsWith('analysis:')||key.startsWith('meaning:'));
  }
  if(options.method&&options.method!=='GET'&&!['/login','/logout'].includes(path)&&!path.startsWith('/settings/')){
    if(path==='/wordbook'||path.startsWith('/wordbook/'))await ReadingCache.remove(key=>key.startsWith('meaning:'));
    await staleReadingCache();
    if(/^\/books\/[^/]+\/(state|articles\/\d+\/rating)$/.test(path)){
      const bookPath=path.split(/\/state$|\/articles\//)[0],reader=state.reader;
      const parentPath=reader&&bookPath===`/books/${encodeURIComponent(reader.bookId)}`&&reader.parentBookId?`/books/${encodeURIComponent(reader.parentBookId)}`:null;
      await ReadingCache.remove(key=>key==='/library'||key===bookPath||key===parentPath);
    }
  }
  return value;
}

// Only reading positions and cumulative clock samples are queued. No tokens or
// general POST bodies are persisted. Journal writes are synchronous on pagehide.
const ReadingSync=(()=>{
  let items=[],journal='',prefix='',running=null,offset=0,enabled=false,epoch=0;
  const now=()=>Math.round(Date.now()+offset);
  function persist(){try{
    const own=items.filter(item=>item.journal===journal);
    if(own.length)localStorage.setItem(journal,JSON.stringify(own));else localStorage.removeItem(journal);
    return true;
  }catch{return false;}}
  function acknowledge(item){try{
    const remaining=JSON.parse(localStorage.getItem(item.journal)||'[]').filter(old=>old.id!==item.id);
    if(remaining.length)localStorage.setItem(item.journal,JSON.stringify(remaining));else localStorage.removeItem(item.journal);
  }catch{}}
  function init(identity){
    epoch++;enabled=true;offset=(identity.serverTime||Date.now())-Date.now();
    prefix='kandu-reading-outbox:'+identity.cacheScope+':';journal=prefix+readingId();items=[];
    try{for(const key of Object.keys(localStorage))if(key.startsWith(prefix)){
      const pending=JSON.parse(localStorage.getItem(key)||'[]').filter(item=>
        /^\/books\/[^/]+\/articles\/\d+\/(progress|reading-time)$/.test(item.path));
      items.push(...pending.map(item=>({...item,journal:key})));
    }}catch{}
    items.sort((a,b)=>a.at-b.at);
  }
  function reset(){epoch++;enabled=false;items=[];if(prefix)try{
    for(const key of Object.keys(localStorage))if(key.startsWith(prefix))localStorage.removeItem(key);
  }catch{}journal='';}
  function add(path,data){
    if(!enabled)return null;
    const item={id:readingId(),path,data,at:now(),journal};
    if(path.endsWith('/progress'))items=items.filter(old=>old.path!==path||old.journal!==journal);
    items.push(item);
    if(!persist())cacheNotice('浏览器存储已满，阅读记录暂存在本页，请保持页面打开以完成同步。',false);
    return item;
  }
  async function drain(){
    if(!enabled||!state.csrf||!items.length||navigator.onLine===false)return;
    if(running)return running;
    const owner=epoch;
    running=(async()=>{
      while(enabled&&owner===epoch&&items.length&&state.csrf){
        const item=items[0];let result;
        try{result=await networkApi(item.path,{method:'POST',data:item.data,keepalive:true});}
        catch(error){
          if(error.status===400||error.status===404){items=items.filter(i=>i.id!==item.id);acknowledge(item);persist();cacheNotice('有阅读记录因内容变化或超过七天未能同步，请检查最近阅读位置。',false);continue;}
          throw error;
        }
        if(owner!==epoch)return;
        items=items.filter(i=>i.id!==item.id);acknowledge(item);persist();
        if(item.path.endsWith('/progress')&&result.accepted!==false){
          // Offline samples from this journal form one causal chain. Advance only
          // our own queued baseline; another tab/device must resolve its conflict.
          for(const next of items)if(next.path===item.path&&next.journal===item.journal&&
            next.data.basedOnReadAt===item.data.basedOnReadAt)next.data.basedOnReadAt=result.record.lastReadAt;
          persist();
        }
        window.dispatchEvent(new CustomEvent('reading-synced',{detail:{...item,result}}));
      }
    })().finally(()=>{running=null;});
    return running;
  }
  return {init,reset,add,drain,now,pending:()=>items.length,entries:()=>structuredClone(items)};
})();
async function initReadingStorage(identity){
  state.cacheIdentity=(state.cacheIdentity||0)+1;
  cacheEpoch++;cacheRequests.clear();
  state.modelRevision=identity.modelRevision||'';
  await ReadingCache.init(identity.cacheScope||'reading');ReadingSync.init(identity);
  ReadingSync.drain().catch(()=>{});
}
const cacheAuth=typeof BroadcastChannel==='function'?new BroadcastChannel('kandu-reading-auth'):null;
cacheAuth?.addEventListener('message',event=>{if(event.data==='logout'&&state.csrf){state.csrf='';cacheEpoch++;cacheRequests.clear();localReading.clear();ReadingSync.reset();ReadingCache.clear();showLogin();}});
window.addEventListener('online',()=>{ReadingSync.drain().catch(()=>{});refreshRemoteProgress();if(state.reader)loadVocab(state.reader,{fresh:true}).catch(()=>{});});
setInterval(()=>{if(state.csrf){ReadingSync.drain().catch(()=>{});refreshRemoteProgress();}},15_000);
function action(callback) { return (...args) => { if(args[0]?.type==='submit')args[0].preventDefault();return Promise.resolve().then(() => callback(...args)).catch(error => {readerDiagnostics.error('page.error',error);toast(error.message);}); }; }
function empty(title, text='') { return el('div', {class:'empty'}, el('h2', {}, title), el('p', {}, text)); }
function heading(kicker, title, subtitle, actions=[]) {
  return el('div', {class:'page-heading'}, el('div', {}, el('span', {class:'eyebrow'}, kicker), el('h1', {}, title),
    subtitle ? el('p', {class:'muted'}, subtitle) : null), el('div', {class:'row'}, ...actions));
}
function linkFor(bookId, index, paragraph=null) {
  return `#/read/${encodeURIComponent(bookId)}/${index}`+(Number.isInteger(paragraph)?`?paragraph=${paragraph}`:'');
}
function baseFor(reader=state.reader) { return `/books/${encodeURIComponent(reader.bookId)}/articles/${reader.index}`; }
let sheetCloseEvents=0;
function hideSheetDialog() {
  if($('#sheet').open){sheetCloseEvents++;$('#sheet').close();restoreReaderHighlights();}
}
function restoreReaderHighlights() {
  const reader=state.reader;if(!reader)return;
  reader.highlightsSuspended=false;
  if(reader.highlightRestoreFrame)return;
  reader.highlightRestoreFrame=requestAnimationFrame(()=>{
    reader.highlightRestoreFrame=null;
    if(state.reader!==reader||reader.highlightsSuspended||$('#sheet').open)return;
    if(reader.vocabHighlightsDirty||!sameVocabHighlightWindow(reader,vocabHighlightWindow(reader)))updateVocabHighlights(reader);
    else if(reader.vocabHighlightEnabled&&reader.suspendedVocabHighlight)
      window.CSS?.highlights?.set('kandu-vocabulary',reader.suspendedVocabHighlight);
    reader.suspendedVocabHighlight=null;
  });
}
function clearSheetWait() {
  const wait=state.sheetWait;if(!wait)return;
  cancelAnimationFrame(wait.frame);
  for(const name of ['scroll','resize'])window.removeEventListener(name,wait.reposition);
  for(const name of ['scroll','resize'])window.visualViewport?.removeEventListener(name,wait.reposition);
  wait.card.remove();state.sheetWait=null;
  $('#sheet-background').hidden=true;
}
function closeSheet() {
  readerDiagnostics.event('sheet.close');
  readingClockTick();state.sheet++;clearSheetWait();hideSheetDialog();readingClockTick();
  readerDiagnostics.event('sheet.closed');
}
function centerSheet() {
  readerDiagnostics.event('sheet.center');
  const x=scrollX,y=scrollY;
  state.reader?.hoverHide?.();
  readingClockTick();
  // WebKit can stall painting a modal over thousands of Custom Highlight
  // ranges. The prose is covered while modal: restore its tint after closing.
  if(state.reader){
    state.reader.highlightsSuspended=true;
    const highlight=window.CSS?.highlights?.get('kandu-vocabulary');
    if(highlight)state.reader.suspendedVocabHighlight=highlight;
  }
  window.CSS?.highlights?.delete('kandu-vocabulary');
  window.CSS?.highlights?.delete('kandu-touch-selection');
  if(!$('#sheet').open){
    $('#sheet').showModal();
    // The shared dialog retains its previous scroll offset, and native dialog
    // autofocus may scroll to an action near the end of a long explanation.
    // Reset only when opening; streaming updates must respect reader scrolling.
    $('#sheet-title').focus({preventScroll:true});
    $('#sheet').scrollTo({left:0,top:0,behavior:'instant'});
  }
  window.scrollTo({left:x,top:y,behavior:'instant'});
  readingClockTick();flushReadingClock();
  readerDiagnostics.event('sheet.centered');
}
function positionSheetWait() {
  const wait=state.sheetWait;if(!wait||wait.card.hidden)return;
  const {left,top,width,height}=readingViewport();
  const card=wait.card,body=$('#reader-body');if(!body)return;
  card.style.width=Math.min(272,width-24)+'px';
  const bounds=card.getBoundingClientRect(),prose=body.getBoundingClientRect();
  let x=left+width-bounds.width-12,y=top+height-bounds.height-12;
  if(x<prose.right+12) {
    if(prose.left-left>=bounds.width+24)x=left+12;
    else {
      let anchor=wait.range?.startContainer.isConnected?wait.range.getBoundingClientRect():null;
      if(!anchor||anchor.bottom<top||anchor.top>top+height) {
        const index=currentPosition(wait.reader)?.paragraphIndex??wait.paragraph;
        anchor=$(`#para-${index} p`)?.getBoundingClientRect();
      }
      // Narrow screens have no side gutter: choose the edge furthest from
      // the selected line. Keep the card compact and the prose interactive.
      if(anchor&&anchor.bottom>y&&anchor.top<top+height)y=top+12;
    }
  }
  card.style.left=x+'px';card.style.top=y+'px';
}
function dockSheet(sheet) {
  const wait=state.sheetWait;if(!wait||sheet!==state.sheet)return;
  readerDiagnostics.event('sheet.dock');
  const x=scrollX,y=scrollY,wasOpen=$('#sheet').open;
  readingClockTick();hideSheetDialog();wait.card.hidden=false;
  $('#sheet-background').hidden=true;
  if(wasOpen)view.focus({preventScroll:true});
  window.scrollTo({left:x,top:y,behavior:'instant'});
  positionSheetWait();readingClockTick();
  readerDiagnostics.event('sheet.docked');
}
function waitForSheet(sheet, reader, paragraph=null, status='正在准备请求…') {
  if(sheet!==state.sheet||state.reader!==reader)return;
  if(!state.sheetWait) {
    const selection=getSelection(),range=selection&&!selection.isCollapsed?selection.getRangeAt(0).cloneRange():reader.selectionRange?.cloneRange()||null;
    const title=el('strong',{},$('#sheet-title').textContent),label=el('p',{class:'sheet-wait-status','aria-live':'polite'},status);
    const card=el('aside',{id:'sheet-wait',role:'region','aria-label':'AI 请求进度'},
      el('div',{class:'sheet-wait-head'},el('span',{class:'spinner','aria-hidden':'true'}),title,
        button('×',closeSheet,'sheet-wait-close')),
      label,el('div',{class:'sheet-wait-footer'},el('small',{},'可继续阅读 · 完成后自动展开'),
        button('查看',()=>{if(sheet!==state.sheet)return;card.hidden=true;$('#sheet-background').hidden=false;centerSheet();},'text-button')));
    $('.sheet-wait-close',card).setAttribute('aria-label','关闭等待提示');
    $('.sheet-wait-close',card).title='关闭提示，已提交的任务继续在后台执行';
    const wait=state.sheetWait={sheet,reader,paragraph,range,card,label,frame:null};
    wait.reposition=()=>{if(!wait.frame)wait.frame=requestAnimationFrame(()=>{wait.frame=null;positionSheetWait();});};
    document.body.append(card);
    getSelection()?.removeAllRanges();
    for(const name of ['scroll','resize'])window.addEventListener(name,wait.reposition,{passive:true});
    for(const name of ['scroll','resize'])window.visualViewport?.addEventListener(name,wait.reposition,{passive:true});
  }
  state.sheetWait.label.textContent=status;dockSheet(sheet);
}
function updateSheetWait(sheet,status) {
  if(sheet===state.sheet&&state.sheetWait){
    state.sheetWait.label.textContent=status||'正在等待模型响应…';
    state.sheetWait.reposition();
  }
}
function finishSheetWait(sheet) {
  readerDiagnostics.event('sheet.finish');
  if(sheet!==state.sheet)return false;
  if(state.sheetWait&&state.sheetWait.reader!==state.reader)return false;
  clearSheetWait();centerSheet();return true;
}
function showSheet(title, content, wait=null) {
  state.reader?.hoverHide?.();
  if(state.reader?.clock){readingClockTick(state.reader);flushReadingClock(state.reader);}
  const x=scrollX,y=scrollY;
  clearSheetWait();hideSheetDialog();
  state.sheet += 1;
  $('#sheet-title').textContent = title;
  $('#sheet-content').replaceChildren(content);
  if(wait)waitForSheet(state.sheet,wait.reader,wait.paragraph,wait.status);
  else centerSheet();
  window.scrollTo({left:x,top:y,behavior:'instant'});
  const selectionBar=$('#selection-tools');if(selectionBar)selectionBar.hidden=true;
  if(state.reader)clearReaderSelection(state.reader);
  return state.sheet;
}
function ratingLabel(rating){return rating?'评分 '+'★'.repeat(rating):'给文章评分';}
function setReaderRating(reader,rating){
  reader.rating=rating||null;
  if(state.reader!==reader)return;
  const control=$('#reader-rating');if(!control)return;
  control.textContent=ratingLabel(reader.rating);
  control.hidden=reader.state!=='read'&&!reader.rating;
  control.setAttribute('aria-label',reader.rating?`文章评分 ${reader.rating} / 5 星，点击修改`:'给文章评分');
}
function articleRatingSheet({bookId,index,title,rating=null,parentBookId=null,onSaved=()=>{}}){
  let selected=rating||0;
  const descriptions=['选择星星，记录这篇文章带给你的收获','不太喜欢','一般','还不错','很喜欢','值得重读'];
  const hint=el('p',{class:'rating-hint',role:'status','aria-live':'polite'},descriptions[selected]);
  const group=el('div',{class:'rating-stars',role:'radiogroup','aria-label':'文章评分，最低 1 星，最高 5 星'});
  const save=el('button',{type:'submit',class:'primary',disabled:!selected},'保存评分');
  const skip=button('暂不评分',()=>closeSheet(),'rating-skip');
  const error=el('p',{class:'error',role:'alert',hidden:true});
  function choose(value){
    selected=value;hint.textContent=`${value} 星 · ${descriptions[value]}`;save.disabled=false;
    for(const choice of group.children)choice.classList.toggle('filled',Number($('input',choice).value)<=selected);
  }
  for(let value=1;value<=5;value++){
    const input=el('input',{type:'radio',name:'article-rating',value,class:'sr-only','aria-label':`${value} 星`,checked:value===selected});
    input.onchange=()=>choose(value);
    group.append(el('label',{class:'rating-choice'+(value<=selected?' filled':'')},input,el('span',{'aria-hidden':'true'},'★')));
  }
  const form=el('form',{class:'article-rating'},
    el('div',{class:'rating-complete','aria-hidden':'true'},'✓'),
    el('p',{class:'rating-intro'},'读完啦，这篇文章怎么样？'),
    el('p',{class:'rating-article-title'},title),group,hint,error,
    el('div',{class:'rating-actions'},save,skip),
    el('p',{class:'rating-note'},'评分仅供自己参考，可随时修改。'));
  form.onsubmit=async event=>{
    event.preventDefault();if(!selected||save.disabled)return;
    save.disabled=true;skip.disabled=true;error.hidden=true;
    for(const input of group.querySelectorAll('input'))input.disabled=true;
    save.textContent='正在保存…';
    try{
      const path=`/books/${encodeURIComponent(bookId)}/articles/${index}`;
      const result=await api(path+'/rating',{method:'POST',data:{rating:selected}});
      const cached=await ReadingCache.get(path);
      if(cached)await ReadingCache.put(path,{...cached.value,rating:result.rating},{...cached,checked:0});
      if(parentBookId)await ReadingCache.remove(key=>key===`/books/${encodeURIComponent(parentBookId)}`);
      await onSaved(result.rating);
      if(sheet===state.sheet){closeSheet();toast('评分已保存');}
    }catch(failure){if(sheet===state.sheet){error.textContent=failure.message;error.hidden=false;}}
    finally{
      save.disabled=false;skip.disabled=false;save.textContent='保存评分';
      for(const input of group.querySelectorAll('input'))input.disabled=false;
    }
  };
  const sheet=showSheet('文章评分',form);
  if(selected)choose(selected);
}
$('#sheet-close').before(el('button',{id:'sheet-background',type:'button',hidden:true,onclick:()=>dockSheet(state.sheet)},'继续阅读'));
$('#sheet-close').onclick = closeSheet;
$('#sheet').addEventListener('cancel',event=>{event.preventDefault();closeSheet();});
$('#sheet').addEventListener('click', event => { if (event.target === $('#sheet')) { const r=$('#sheet').getBoundingClientRect(); if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom) closeSheet(); } });
$('#sheet').addEventListener('close', () => { readerDiagnostics.event('sheet.native-close');if(sheetCloseEvents){sheetCloseEvents--;return;}state.sheet++;clearSheetWait();restoreReaderHighlights(); });
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&state.sheetWait&&!$('#sheet').open){event.preventDefault();closeSheet();}});
$('#logout').onclick = action(async () => {
  if(state.reader){state.reader.hoverCleanup?.();saveProgress(true);stopReadingClock(state.reader);}
  if(ReadingSync.pending())await ReadingSync.drain();
  await api('/logout', {method:'POST', data:{}});state.csrf='';cacheEpoch++;cacheRequests.clear();cacheAuth?.postMessage('logout');ReadingSync.reset();localReading.clear();await ReadingCache.clear();state.reader=null;showLogin();
});

function showLogin() {
  state.pwaCleanup?.();state.pwaCleanup=null;
  state.cacheIdentity=(state.cacheIdentity||0)+1;
  state.route++;
  state.reader?.hoverCleanup?.();
  state.reader?.touchCleanup?.();
  if(state.reader)stopReadingClock(state.reader,false);
  state.reader=null;
  $('#navigation').hidden = true;
  closeSheet();
  view.replaceChildren($('#login-template').content.cloneNode(true));
  $('#login-form').onsubmit = async event => {
    event.preventDefault(); const submit=$('button', event.target); submit.disabled=true;
    try {
      const response=await api('/login', {method:'POST', data:{password:$('#password').value}});
      state.csrf=response.csrf;await initReadingStorage(response); await route();
    } catch(error) { $('#login-error').textContent=error.message; }
    finally { submit.disabled=false; }
  };
}

function displayJobBar() {
  $('#jobbar').hidden=state.activeJobs.size===0;
  if(state.activeJobs.size) $('#job-status').textContent=[...state.activeJobs.values()].map(j=>j.status).join(' · ');
  $('#import-status-button').hidden=!state.importBatch?.running;
}
$('#jobbar').append(el('button',{id:'import-status-button',type:'button',hidden:true,onclick:()=>showImportBatch(state.importBatch)},'查看导入进度'));
async function runJob(path, data={}, onDone, onUpdate, onFailure) {
  const settled=path.endsWith('/generate-vocab')?pauseVocabularyGeneration(path):()=>{};
  try {
    let response;
    try{response=await api(path,{method:'POST',data,timeoutMs:60_000});}
    catch(error){if(error.transient)error.message+='任务可能已提交，服务器仍会保存已生成的结果；请稍后重新打开查看。';throw error;}
    const {jobId}=response;
    if(state.activeJobs.has(jobId))toast('这个任务已经在进行中');
    return watchJob(jobId,onDone,onUpdate,settled,onFailure);
  } catch(error) {settled();throw error;}
}
function watchJob(jobId,onDone,onUpdate,onSettled,onFailure) {
  if(!state.jobObservers.has(jobId))state.jobObservers.set(jobId,[]);
  state.jobObservers.get(jobId).push({onDone,onUpdate,onSettled,onFailure});
  if(state.activeJobs.has(jobId))return jobId;
  const started=Date.now();let failures=0,disconnectedAt=0;
  state.activeJobs.set(jobId,{status:'任务已提交'}); displayJobBar();
  const poll=async()=>{
    let received=false;
    try {
      const job=await api('/jobs/'+jobId,{retries:0});
      received=true;
      failures=0;disconnectedAt=0;
      const elapsed=Math.round((Date.now()-started)/1000);
      state.activeJobs.set(jobId,{status:`${job.status} · ${elapsed} 秒`}); displayJobBar();
      for(const observer of state.jobObservers.get(jobId)||[])if(observer.onUpdate)observer.onUpdate(job);
      if(job.state==='done'||job.state==='stopped'||job.state==='error') {
        state.activeJobs.delete(jobId); displayJobBar();
        if(job.state==='error') toast(job.error);
        else if(job.state==='done') toast(job.result?.failed?'部分完成，可再次补缺':'已完成并保存');
        const observers=state.jobObservers.get(jobId)||[];state.jobObservers.delete(jobId);
        try {for(const observer of observers)if(observer.onDone)await observer.onDone(job);}
        finally {for(const observer of observers)if(observer.onSettled)observer.onSettled();}
        return;
      }
      setTimeout(poll,650);
    } catch(error) {
      const observers=state.jobObservers.get(jobId)||[];
      if(error.transient&&!received){
        failures++;disconnectedAt ||= Date.now();
        if(failures<=5&&Date.now()-disconnectedAt<90_000){
          const status=`网络暂时不稳定，正在重新连接（第 ${failures} 次）· 后台任务继续执行`;
          state.activeJobs.set(jobId,{status});displayJobBar();
          for(const observer of observers)if(observer.onUpdate)observer.onUpdate({state:'running',status,reconnecting:true});
          setTimeout(poll,Math.min(1000*2**(failures-1),8000));return;
        }
      }
      readerDiagnostics.error('page.error',error);
      state.activeJobs.delete(jobId);state.jobObservers.delete(jobId);
      for(const observer of observers)if(observer.onSettled)observer.onSettled();
      for(const observer of observers)if(observer.onFailure)observer.onFailure(error);
      displayJobBar(); toast('连接中断，服务器任务仍会保存结果。'+error.message);
    }
  };
  poll(); return jobId;
}

const publicationLink=name=>'#/publication/'+encodeURIComponent(name);
const isLibraryShelf=()=>!location.hash||location.hash==='#/library'||location.hash.startsWith('#/publication/');
function sortedIssues(books){
  return [...books].sort((a,b)=>a.sourceType==='podcast'&&b.sourceType==='podcast'?
    b.episodeNumber-a.episodeNumber:b.fileName.localeCompare(a.fileName,undefined,{numeric:true}));
}
function libraryBookCard(book){
  const isPodcast=book.sourceType==='podcast'||book.sourceType==='podcast-series';
  const cover=book.cover?cachedCover(book):el('span',{class:'cover-placeholder'},book.publication);
  const articleCount=book.articleCountKnown?`${book.articleCount} 篇文章`:'待解析文章';
  const unreadCount=book.articleCountKnown?`未读 ${book.unreadCount} 篇`:null;
  const summaryCount=book.articleCountKnown&&book.articleCount===0?'本期均为重复文章':book.summaryCount?`${book.summaryCount} 篇已有摘要`:'待生成摘要';
  const href=`#/book/${encodeURIComponent(book.id)}`;
  return el('article',{class:'book-card','data-book-id':book.id},el('a',{class:'cover-link',href},cover,
    el('span',{class:'format-tag'},isPodcast?'PODCAST':book.ext.toUpperCase())),
    el('h3',{},el('a',{href},book.title||book.fileName.replace(/\.(epub|pdf)$/i,''))),
    el('div',{class:'count'},[articleCount,unreadCount,summaryCount,book.available?null:'原文件暂不可用'].filter(Boolean).join(' · ')));
}
async function library(token,{fresh=false}={}) {
  const [data,stats]=await Promise.all([api('/library',{fresh}),api('/reading-stats',{fresh})]); if(token!==state.route)return;
  for(const [path,history] of localReading){
    const match=path.match(/^\/books\/([^/]+)\/articles\/(\d+)$/);if(!match)continue;
    const bookId=decodeURIComponent(match[1]),articleIndex=Number(match[2]);
    const previous=data.recent.find(r=>r.bookId===bookId&&r.articleIndex===articleIndex);
    if(!previous||history.lastReadAt>=previous.lastReadAt){
      data.recent=data.recent.filter(r=>r!==previous);data.recent.push({...history,bookId,articleIndex});
    }
  }
  // Local position samples must not restore a shortcut removed by a read mark.
  data.recent=data.recent.filter(r=>data.articleStates?.[r.bookId]?.[r.articleIndex]!=='read');
  data.recent.sort((a,b)=>b.lastReadAt-a.lastReadAt);data.recent=data.recent.slice(0,80);
  const content=el('div');
  state.pwaCleanup?.();
  const updateControl=window.KanduPWA?.updateControl();state.pwaCleanup=()=>updateControl?.cleanup();
  const publications=[...new Set(data.books.map(b=>b.publication))];
  content.append(heading('A WINDOW TO THE WORLD','我的阅读室',`${publications.length} 类刊物 · ${data.books.length} 本 · 各设备接续阅读`,[
    updateControl,
    button('刊物来源',action(podcastSheet)),
    button('＋ 添加刊物',uploadSheet,'primary')
  ]));
  content.append(el('a',{class:'reading-milestone',href:'#/reading-stats'},
    el('div',{},el('span',{class:'eyebrow'},'EVERY ARTICLE COUNTS'),el('strong',{},`已读 ${stats.articleCount.toLocaleString()} 篇 · 已完成文章共 ${stats.totalWords.toLocaleString()} 词`)),
    el('span',{},'查看阅读足迹 →')));
  if(data.recent.length) {
    const list=el('div',{class:'recent-grid',id:'recent-reading'});
    let expanded=false;
    const more=button('更多 →',()=>{expanded=!expanded;renderRecent();},'text-button');
    more.setAttribute('aria-controls','recent-reading');
    more.classList.toggle('recent-more-desktop-empty',data.recent.length===3);
    const renderRecent=()=>{
      more.textContent=expanded?'收起 ↑':'更多 →';
      more.setAttribute('aria-expanded',String(expanded));
      more.hidden=data.recent.length<=2;
      list.classList.toggle('expanded',expanded);
      list.replaceChildren(...data.recent.slice(0,expanded?data.recent.length:3).map(r=>el('a',{class:'recent-card',href:linkFor(r.bookId,r.articleIndex)},
        el('small',{},r.bookTitle),el('h3',{},r.title),
        el('div',{class:'recent-bottom'},el('span',{},`第 ${r.paragraphIndex+1} 段 · ${Math.round(r.progress*100)}%`),el('span',{},'继续阅读 →')),
        el('div',{class:'progress-line'},el('progress',{max:1,value:r.progress})))));
    };
    content.append(el('div',{class:'section-title'},el('h2',{},'继续阅读'),more),list); renderRecent();
  }
  const search=el('input',{class:'search',type:'search',placeholder:'搜索刊名、期号，找到对应目录…','aria-label':'搜索刊物'});
  const select=el('select',{'aria-label':'按刊物筛选'},el('option',{value:''},'全部刊物'),...publications.map(p=>el('option',{value:p},p)));
  const result=el('div');
  function renderBooks() {
    const q=search.value.trim().toLowerCase();
    const groups=new Map();for(const book of data.books){if(!groups.has(book.publication))groups.set(book.publication,[]);groups.get(book.publication).push(book);}
    result.querySelectorAll('img').forEach(img=>img.coverObserver?.disconnect());result.replaceChildren();
    const grid=el('div',{class:'publication-grid book-grid'});
    for(const [name,items] of groups) {
      if((select.value&&name!==select.value)||!items.some(b=>(name+' '+b.fileName+' '+(b.title||'')).toLowerCase().includes(q)))continue;
      const books=sortedIssues(items),representative=books.find(b=>b.cover)||books[0];
      const isPodcast=books.length===1&&books[0].sourceType==='podcast-series';
      if(isPodcast){const card=libraryBookCard(books[0]);card.classList.add('publication-card');grid.append(card);continue;}
      const unread=books.reduce((sum,b)=>sum+(b.unreadCount||0),0),unknown=books.some(b=>!b.articleCountKnown);
      const href=publicationLink(name);
      grid.append(el('article',{class:'publication-card','data-publication':name},
        el('a',{class:'cover-link publication-cover',href,'aria-label':`浏览 ${name}，${books.length} 期刊物`},
          representative.cover?cachedCover(representative):el('span',{class:'cover-placeholder'},name),
          el('span',{class:'publication-folder-label'},`${books.length} 期刊物`)),
        el('h3',{},el('a',{href},name)),el('div',{class:'count'},`${books.length} 期 · ${unknown?'已解析刊物':''}未读 ${unread} 篇`),
        el('a',{class:'publication-open',href},'浏览各期 →')));
    }
    if(!grid.children.length)result.append(empty(data.books.length?'没有匹配的刊物':'从一本刊物开始','添加 EPUB 或 PDF，已有摘要和词表会自动复用。'));
    else result.append(grid);
  }
  search.oninput=renderBooks;select.onchange=renderBooks;
  content.append(el('div',{class:'filters'},search,select),result);view.replaceChildren(content);renderBooks();
}

async function publicationPage(name,token,{fresh=false}={}){
  const data=await api('/library',{fresh});if(token!==state.route)return;
  const books=sortedIssues(data.books.filter(book=>book.publication===name));
  const search=el('input',{class:'search',type:'search',placeholder:'搜索本类刊物的期号、文件名…','aria-label':'搜索本类刊物'});
  const count=el('span',{class:'count',role:'status','aria-live':'polite'});
  const grid=el('div',{class:'book-grid issue-shelf'});
  function render(){
    grid.querySelectorAll('img').forEach(img=>img.coverObserver?.disconnect());
    const q=search.value.trim().toLowerCase();
    const filtered=books.filter(book=>(book.fileName+' '+(book.title||'')).toLowerCase().includes(q));
    count.textContent=q?`找到 ${filtered.length} / ${books.length} 期`:`共 ${books.length} 期 · 从新到旧`;
    grid.replaceChildren(...filtered.map(libraryBookCard));
    if(!filtered.length)grid.append(empty(books.length?'没有匹配的刊物':'本类别暂无刊物',books.length?'试试其他期号或清空搜索。':'返回书库浏览其他类别。'));
  }
  view.replaceChildren(el('a',{class:'back',href:'#/library'},'← 全部刊物类别'),
    heading('PUBLICATION ARCHIVE',name,`${books.length} 期刊物`,[button('＋ 添加刊物',uploadSheet,'primary')]),
    el('div',{class:'filters'},search,count),grid);
  search.oninput=render;render();
}

async function podcastSheet() {
  const data=await api('/podcast-sources');
  const body=el('div',{class:'form-stack'},el('p',{class:'muted'},'从官方网站导入文字稿，或在服务器本地将节目音频转为文字。同一播客作为一本书，每期作为一篇文章。自动生成中文摘要，暂不生成生词表；再次导入会跳过已有内容并补缺。'));
  const sheet=showSheet('刊物来源 · Podcast',body);
  for(const source of data.sources) {
    let jobId=source.jobId;
    const count=el('select',{'aria-label':`${source.name} 导入期数`},...Array.from(new Set([1,3,source.limit])).map(n=>el('option',{value:n,selected:n===(source.defaultLimit||source.limit)},`最近 ${n} 期`)));
    const status=el('p',{class:'podcast-status','aria-live':'polite'},source.status.status||'尚未导入');
    const progress=el('progress',{max:source.limit*2,value:0,'aria-label':'Podcast 导入进度'});
    const failures=el('div',{class:'podcast-failures'});
    const render=job=>{
      if(sheet!==state.sheet)return;
      const result=job.result||source.status;
      status.textContent=(job.state==='done'?result.status:'')||job.status||result.status||'准备中';
      stop.disabled=!['queued','running'].includes(job.state||result.state);
      progress.max=Math.max(1,(result.total||source.limit)*2);
      progress.value=(result.imported||0)+(result.existing||0)+(result.summaries||0)+(result.failures||[]).length+2*(result.skipped||0);
      failures.replaceChildren(...(result.failures||[]).map(f=>el('p',{},`${f.stage==='summary'?'摘要':'Transcript'}待补缺：${f.title}。${f.message||''}`)));
    };
    const done=async job=>{if(sheet===state.sheet){render(job);start.disabled=false;}if(location.hash==='#/library'||!location.hash)await library(state.route,{fresh:true});};
    const stop=button('停止导入',action(async()=>{
      if(jobId)await api(`/jobs/${encodeURIComponent(jobId)}/stop`,{method:'POST',data:{}});
      stop.disabled=true;
    }));
    stop.disabled=true;
    const start=button(source.transcription?'导入 / 更新所选期数':`导入 / 更新最近 ${source.limit} 期`,action(async()=>{
      start.disabled=true;
      try{jobId=await runJob(`/podcast-sources/${encodeURIComponent(source.id)}/import`,{limit:source.transcription?Number(count.value):source.limit},done,render);}
      catch(error){start.disabled=false;throw error;}
    }),'primary');
    const running=['queued','running'].includes(source.status.state);
    start.disabled=running;
    body.append(el('section',{class:'podcast-source'},el('h3',{},source.name),
      el('a',{href:source.url,target:'_blank',rel:'noopener noreferrer',class:'duplicate-source'},'官方网站 ↗'),
      el('p',{class:'count'},source.transcription?'本地音频转写，默认先导入 1 期；可选官网当前目录最近 3 或 9 期。首次需下载语音模型；正文标注机器转写，可能存在听写错误。':source.htmlTranscript?'读取官网最新 50 期的 Transcript，无网页文字稿的节目自动跳过。BBC 文字稿可能经过编辑，并非逐字转录；只保存文字并生成摘要，不下载音视频。':'首页只显示一个系列入口，使用官网封面。长篇摘要采用覆盖全文的分段摘录。'),
      status,progress,failures,el('div',{class:'row'},source.transcription?count:null,start,stop)));
    if(running&&source.jobId)watchJob(source.jobId,done,render);
    render({status:source.status.status,result:source.status});
  }
}

function showImportBatch(batch) {
  if(!batch)return;
  const summary=el('p',{class:'import-batch-summary',role:'status'});
  const progress=el('progress',{max:batch.rows.length,value:0,'aria-label':'批量导入进度'});
  const note=el('p',{class:'muted import-batch-note'});
  const list=el('div',{class:'import-result-list'});
  const content=el('section',{class:'form-stack import-batch'},summary,progress,note,list,
    button('返回书库',action(async()=>{closeSheet();if(isLibraryShelf())await route({refresh:true});else location.hash='#/library';})));
  const labels={pending:'等待中',running:'处理中',added:'已导入',skipped:'已跳过',failed:'失败'};
  const elements=batch.rows.map(row=>{
    const status=el('span',{class:'import-result-state'}),error=el('small',{class:'error',hidden:true});
    const node=el('div',{class:'import-result'},el('div',{},el('strong',{},row.name),error),status);
    list.append(node);return {node,status,error};
  });
  batch.render=()=>{
    const counts={added:0,skipped:0,failed:0};
    batch.rows.forEach((row,index)=>{
      if(row.status in counts)counts[row.status]++;
      const ui=elements[index];ui.status.textContent=labels[row.status];ui.node.dataset.status=row.status;
      ui.error.hidden=!row.error;ui.error.textContent=row.error||'';
    });
    const completed=counts.added+counts.skipped+counts.failed;
    progress.value=completed;
    summary.textContent=`${batch.running?'正在导入':'导入完成'} · ${completed}/${batch.rows.length} 本 · 成功 ${counts.added} · 跳过 ${counts.skipped} · 失败 ${counts.failed}`;
    note.textContent=batch.running?(batch.kind==='upload'?'上传期间请保持此页面开启；可关闭本窗口继续浏览。':'任务在服务器后台执行，可关闭本窗口继续浏览。'):'失败详情见下方清单；已成功导入的刊物不会重复添加。';
  };
  showSheet('批量导入',content);batch.render();
}
function updateImportBatch(batch,status) {
  batch.render?.();
  if(batch.running)state.activeJobs.set('publication-import-batch',{status});
  else state.activeJobs.delete('publication-import-batch');
  displayJobBar();
}
async function finishImportBatch(batch) {
  batch.running=false;updateImportBatch(batch,'');
  const count=status=>batch.rows.filter(row=>row.status===status).length;
  await staleReadingCache().catch(()=>{});
  if(!$('#sheet').open&&isLibraryShelf())await route({refresh:true});
  toast(`导入完成：成功 ${count('added')}，跳过 ${count('skipped')}，失败 ${count('failed')}`);
}
function followLocalBatch(jobId,files) {
  const batch={kind:'local',running:true,rows:files.map(item=>({...item,fileId:item.id,status:'pending'}))};
  state.importBatch=batch;showImportBatch(batch);updateImportBatch(batch,'准备批量导入');
  const poll=async()=>{
    if(!state.csrf){setTimeout(poll,3000);return;}
    try{
      const job=await api('/jobs/'+jobId),result=job.result||job.importProgress;
      if(result){
        const rows=new Map(result.items.map(row=>[row.fileId,row]));
        for(const row of batch.rows){if(rows.has(row.fileId))Object.assign(row,rows.get(row.fileId));else row.status='pending';}
        if(job.state==='running'){const next=batch.rows.find(row=>row.status==='pending');if(next)next.status='running';}
      }
      if(['done','error','stopped'].includes(job.state)){
        for(const row of batch.rows)if(['pending','running'].includes(row.status)){row.status='failed';row.error=job.error||'任务未完成';}
        await finishImportBatch(batch);return;
      }
      updateImportBatch(batch,job.status);setTimeout(poll,700);
    }catch(error){
      if([400,403,404].includes(error.status)){
        for(const row of batch.rows)if(['pending','running'].includes(row.status)){row.status='failed';row.error='任务记录不可用，请在书库核对导入结果';}
        await finishImportBatch(batch);return;
      }
      // A transient loss of connectivity must not report a running server job as failed.
      updateImportBatch(batch,'连接中断，正在重新查询导入进度');setTimeout(poll,3000);
    }
  };poll();
}
async function uploadBatch(files) {
  const batch={kind:'upload',running:true,rows:files.map(file=>({name:file.name,status:'pending'}))};
  state.importBatch=batch;showImportBatch(batch);
  for(let index=0;index<files.length;index++){
    if(!state.csrf){for(const row of batch.rows.slice(index))Object.assign(row,{status:'failed',error:'已退出登录，文件尚未上传'});break;}
    const file=files[index],row=batch.rows[index];
    row.status='running';updateImportBatch(batch,`正在上传 ${index+1}/${files.length} · ${file.name}`);
    try{
      const quota=await api('/upload-quota');
      if(!/\.(epub|pdf)$/i.test(file.name))throw new Error('仅支持 EPUB 和 PDF');
      if(file.size>quota.fileBytes)throw new Error('单个文件不得超过 50 MB');
      if(file.size>quota.remainingBytes)throw new Error('今日上传额度不足，每日累计最多 500 MB');
      const body=new FormData();body.append('file',file);
      const {jobId}=await api('/books',{method:'POST',form:body,uploadSize:file.size});
      let job;
      for(;;){
        try{job=await api('/jobs/'+jobId);}
        catch(error){
          if(error.status===401||error.status===404)throw error;
          updateImportBatch(batch,`连接中断，正在查询 ${file.name} 的导入结果`);
          await new Promise(resolve=>setTimeout(resolve,3000));continue;
        }
        updateImportBatch(batch,`${index+1}/${files.length} · ${file.name} · ${job.status}`);
        if(!['queued','running'].includes(job.state))break;
        await new Promise(resolve=>setTimeout(resolve,700));
      }
      if(job.state!=='done')throw new Error(job.error||'刊物处理失败');
      Object.assign(row,job.result,{status:'added'});
    }catch(error){row.status=error.status===409?'skipped':'failed';row.error=error.message;}
    updateImportBatch(batch,`已处理 ${index+1}/${files.length} 本`);
  }
  await finishImportBatch(batch);
}
async function uploadSheet() {
  if(state.importBatch?.running){showImportBatch(state.importBatch);return;}
  let quota,local;
  try {[quota,local]=await Promise.all([api('/upload-quota'),api('/local-library')]);} catch(error){toast(error.message);return;}
  function followImport(jobId) {
    closeSheet();
    state.activeJobs.set(jobId,{status:'正在添加刊物'});displayJobBar();
    const poll=async()=>{
      try{const job=await api('/jobs/'+jobId);state.activeJobs.set(jobId,{status:job.status});displayJobBar();
        if(job.state==='done'||job.state==='error'){state.activeJobs.delete(jobId);displayJobBar();
          if(job.error)toast(job.error);else {toast(job.result.storage==='reference'?'刊物已加入，直接使用原文件':'刊物已加入书库');location.hash=`#/book/${encodeURIComponent(job.result.bookId)}`;}return;}
        setTimeout(poll,700);
      }catch(error){state.activeJobs.delete(jobId);displayJobBar();toast(error.message);}
    };poll();
  }
  const content=el('div',{class:'form-stack'});
  if(state.importBatch)content.append(button('查看上次导入结果',()=>showImportBatch(state.importBatch),'text-button'));
  if(local.enabled){
    const available=local.files.filter(item=>!item.imported);
    const count=el('span',{class:'count'}),list=el('div',{class:'local-import-files','aria-label':'服务器目录中的刊物'});
    const choices=available.map(item=>{
      const input=el('input',{type:'checkbox','aria-label':item.name,onchange:()=>refresh()});
      list.append(el('label',{class:'local-import-choice'},input,
        el('span',{},el('strong',{},item.name),el('small',{},`${(item.size/1024**2).toFixed(1)} MB`))));
      return {input,item};
    });
    function refresh(){const selected=choices.filter(c=>c.input.checked).length;count.textContent=`已选 ${selected} / ${available.length} 本`;start.disabled=!selected;}
    const start=button('直接导入，不复制',action(async()=>{
      const selected=choices.filter(c=>c.input.checked).map(c=>c.item);
      if(!selected.length)throw new Error('请先选择刊物');
      if(selected.length>200)throw new Error('每次最多选择 200 本刊物');
      start.disabled=true;
      try{
        const data=selected.length===1?{fileId:selected[0].id}:{fileIds:selected.map(item=>item.id)};
        const {jobId}=await api('/local-library/import',{method:'POST',data});
        if(selected.length===1)followImport(jobId);else followLocalBatch(jobId,selected);
      }finally{refresh();}
    }),'primary');
    refresh();
    const controls=el('div',{class:'row'},button('全选未导入',()=>{for(const c of choices)c.input.checked=true;refresh();},'text-button'),
      button('清空选择',()=>{for(const c of choices)c.input.checked=false;refresh();},'text-button'),count);
    if(!available.length)list.append(el('p',{class:'muted'},'目录内刊物均已导入或暂无文件'));
    content.append(el('section',{class:'form-stack local-import'},el('h3',{},'从服务器目录导入'),
      el('p',{class:'muted'},'可多选或全选，每批最多 200 本。直接使用原文件，无需上传或复制；请保留原文件的位置与名称。'),controls,list,start));
  }
  const file=el('input',{type:'file',accept:'.epub,.pdf',multiple:true,'aria-label':'选择刊物'});
  const megabytes=bytes=>(bytes/1024**2).toLocaleString(undefined,{maximumFractionDigits:1});
  const usage=el('p',{class:'muted upload-quota'},`单个文件最多 ${megabytes(quota.fileBytes)} MB；每日合计 ${megabytes(quota.dailyBytes)} MB，今天剩余 ${megabytes(quota.remainingBytes)} MB（按服务器日期 ${quota.day}）。`);
  const form=el('form',{class:'form-stack upload-form'},el('p',{class:'muted'},'选择一个或多个 EPUB / PDF；多文件逐本上传并显示结果。摘要可在文章目录中生成。'),usage,file,
    el('button',{type:'submit',class:'primary'},'上传并加入书库'));
  form.onsubmit=action(async event=>{
    event.preventDefault();if(!file.files.length)return;
    if(file.files.length>1){void uploadBatch([...file.files]).catch(error=>toast(error.message));return;}
    if(file.files[0].size>quota.fileBytes)throw new Error('单个文件不得超过 50 MB');
    const submit=$('button',form);submit.disabled=true;
    try {
      quota=await api('/upload-quota');
      usage.textContent=`单个文件最多 ${megabytes(quota.fileBytes)} MB；每日合计 ${megabytes(quota.dailyBytes)} MB，今天剩余 ${megabytes(quota.remainingBytes)} MB（按服务器日期 ${quota.day}）。`;
      if(file.files[0].size>quota.remainingBytes)throw new Error('今日上传额度不足，每日累计最多 500 MB，请明天再试');
      const body=new FormData();body.append('file',file.files[0]);
      const {jobId}=await api('/books',{method:'POST',form:body,uploadSize:file.files[0].size});
      followImport(jobId);
    }finally{submit.disabled=false;}
  });
  content.append(form);
  showSheet('添加刊物',content);
}

const labels={unread:'未读',read:'已读',uninterested:'不感兴趣'};
// Pasted text and mobile IMEs can produce full-width letters or invisible marks.
const articleSearchText=value=>String(value??'').normalize('NFKC').replace(/[\u200B-\u200D\u2060\uFEFF]/g,'').toLowerCase();
const articleSearchFields=a=>articleSearchText([a.titleEn,a.titleZh,a.summaryZh,
  a.episodeNumber?'#'+a.episodeNumber:'',a.publishedAt,a.guest,...(a.tags||[])].filter(Boolean).join(' '));
function issueRecentReading(articles,articleLink,isSeries) {
  const list=el('div',{class:'issue-recent-list',id:'issue-recent-list'});
  const count=el('span',{class:'count'});
  let expanded=false;
  const more=button('更多',()=>{expanded=!expanded;render();},'text-button');
  more.setAttribute('aria-controls','issue-recent-list');
  const section=el('section',{class:'issue-recent',id:'issue-recent',hidden:true,'aria-label':isSeries?'本系列最近阅读':'本刊最近阅读'},
    el('div',{class:'issue-recent-heading'},el('h2',{},'最近阅读'),count,more),list);
  function render() {
    // Only an explicit read mark removes a completed shortcut, not scrolling to
    // the end. Search, tags and duplicate hiding stay independent.
    const recent=articles.filter(a=>a.history?.lastReadAt>0&&a.state!=='read'&&a.state!=='uninterested')
      .sort((a,b)=>b.history.lastReadAt-a.history.lastReadAt||a.index-b.index);
    section.hidden=!recent.length;
    if(recent.length<=3)expanded=false;
    count.textContent=`${isSeries?'本系列':'本刊'} · ${recent.length} 篇`;
    more.hidden=recent.length<=3;more.textContent=expanded?'收起':'更多';more.setAttribute('aria-expanded',String(expanded));
    list.replaceChildren(...recent.slice(0,expanded?recent.length:3).map(a=>{
      const h=a.history,date=new Date(h.lastReadAt),title=a.titleEn||h.title;
      return el('a',{class:'issue-recent-link',href:articleLink(a),'aria-label':'返回阅读：'+title,title:[title,a.titleZh].filter(Boolean).join('\n')},
        el('strong',{class:'issue-recent-title'},title),
        el('time',{datetime:date.toISOString()},date.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})),
        el('span',{class:'issue-recent-position'},
          el('span',{class:'issue-recent-state'},a.state==='read'?'已读':h.atEnd||h.progress>=.995?'已到文末':'阅读中'),
          el('span',{},`第 ${h.paragraphIndex+1} 段 · ${Math.round(h.progress*100)}%`)),
        el('span',{class:'issue-recent-arrow','aria-hidden':'true'},'→'));
    }));
  }
  return {section,render};
}
async function digestPage(bookId,token) {
  const data=await api('/books/'+encodeURIComponent(bookId));if(token!==state.route)return;
  const shelf=await ReadingCache.get('/library');if(token!==state.route)return;
  const shelfBook=shelf?.value?.books?.find(book=>book.id===bookId);
  const parentPublication=shelfBook&&shelfBook.sourceType!=='podcast-series'?shelfBook.publication:null;
  for(const article of data.articles){
    const history=localReading.get(`/books/${encodeURIComponent(article.bookId||bookId)}/articles/${article.articleIndex??article.index}`);
    if(history&&history.lastReadAt>=(article.history?.lastReadAt||0)){article.history=history;}
  }
  const isSeries=data.sourceType==='podcast-series';
  const articleLink=a=>linkFor(a.bookId||bookId,a.articleIndex??a.index);
  const recent=issueRecentReading(data.articles,articleLink,isSeries);
  const q=el('input',{class:'search',type:'search',placeholder:isSeries?'搜索期号、嘉宾、摘要、标签…':'搜索标题、摘要、标签…','aria-label':'搜索文章',autocapitalize:'none',spellcheck:false});
  const searchStatus=el('p',{class:'muted',id:'issue-search-status',role:'status',hidden:true});
  const searchTexts=new Map(data.articles.map(a=>[a.index,articleSearchFields(a)]));
  const topicKey='kandu-topic:'+bookId;
  let topic=sessionStorage.getItem(topicKey)||'';
  const topics=el('div',{class:'topic-filters',role:'group','aria-label':'主题标签'});
  let filter='unread';const grid=el('div',{class:'article-grid'}),tabs=el('div',{class:'tabs'});
  const duplicateCount=data.articles.filter(a=>a.earlierOccurrence).length;
  const showDuplicates=el('input',{type:'checkbox',id:'show-duplicate-articles'});
  const issueCount=el('span',{class:'count',id:'issue-article-count','aria-live':'polite'});
  const visibleArticles=()=>data.articles.filter(a=>showDuplicates.checked||!a.earlierOccurrence);
  const counts=articles=>Object.fromEntries(['all',...Object.keys(labels)].map(k=>[k,k==='all'?articles.length:articles.filter(a=>a.state===k).length]));
  const cards=new Map();
  const chooseTopic=tag=>{topic=tag;sessionStorage.setItem(topicKey,tag);render();};
  const tagRow=a=>el('div',{class:'article-tags'},...(a.tags||[]).map(tag=>{
    const b=button(tag,()=>chooseTopic(tag),'topic-tag');b.setAttribute('aria-label','筛选标签：'+tag);return b;
  }));
  const editTags=a=>{
    const input=el('input',{type:'text',value:(a.tags||[]).join('，'),placeholder:'例如：AI 精选，AI 产业','aria-label':'文章标签',maxlength:240});
    const error=el('p',{class:'error',role:'alert',hidden:true});
    const submit=el('button',{type:'submit',class:'primary'},'保存标签');
    const form=el('form',{class:'form-stack'},el('p',{class:'muted'},'用逗号分隔，最多 8 个标签，每个不超过 24 个字；清空后保存可移除全部标签。'),input,error,
      el('div',{class:'row'},submit,button('取消',()=>closeSheet())));
    form.onsubmit=async event=>{
      event.preventDefault();submit.disabled=true;error.hidden=true;
      try{
        const result=await api(`/books/${encodeURIComponent(a.bookId||bookId)}/articles/${a.articleIndex??a.index}/tags`,{
          method:'POST',data:{tags:input.value.split(/[,，、;；\n]+/).map(s=>s.trim()).filter(Boolean)}});
        if(token!==state.route)return;
        a.tags=result.tags;await ReadingCache.put('/books/'+encodeURIComponent(bookId),data);$('.article-tags',cards.get(a.index)).replaceWith(tagRow(a));
        searchTexts.set(a.index,articleSearchFields(a));
        if(sheet===state.sheet)closeSheet();render();toast('标签已保存');
      }catch(failure){error.textContent=failure.message;error.hidden=false;}finally{submit.disabled=false;}
    };
    const sheet=showSheet('编辑文章标签',form);input.focus();
  };
  const rateArticle=a=>articleRatingSheet({bookId:a.bookId||bookId,index:a.articleIndex??a.index,
    title:a.titleEn,rating:a.rating,parentBookId:bookId,onSaved:async rating=>{
      a.rating=rating;
      await ReadingCache.put('/books/'+encodeURIComponent(bookId),data);
      if(token!==state.route)return;
      const control=$('.article-rating-button',cards.get(a.index));control.textContent=ratingLabel(rating);
      control.setAttribute('aria-label',`文章评分 ${rating} / 5 星，点击修改`);
    }});
  const stateSelect=(a)=>{
    const select=el('select',{'aria-label':'文章标记'},...Object.entries(labels).map(([k,v])=>el('option',{value:k},v)));
    select.value=a.state;
    select.onchange=action(async()=>{const previous=a.state;select.disabled=true;
      try{await api(`/books/${encodeURIComponent(a.bookId||bookId)}/state`,{method:'POST',data:{articleIndex:a.articleIndex??a.index,state:select.value}});a.state=select.value;
        await ReadingCache.put('/books/'+encodeURIComponent(bookId),data);await ReadingCache.remove(key=>key==='/library');
        $('.state-pill',cards.get(a.index)).textContent=labels[a.state];
        $('.article-rating-button',cards.get(a.index)).hidden=a.state!=='read'&&!a.rating;render();
        if(a.state==='read'&&previous!=='read'&&token===state.route)rateArticle(a);}
      catch(error){select.value=previous;throw error;}finally{select.disabled=false;}
    });return select;
  };
  for(const a of data.articles) {
    const card=el('article',{class:'article-card'},
      el('div',{class:'card-top'},el('span',{},isSeries?`${a.episodeNumber?'EPISODE #'+a.episodeNumber:'EPISODE'} · ${a.publishedAt||''}`:`ARTICLE ${String(a.index+1).padStart(2,'0')}`),el('span',{class:'state-pill'},labels[a.state])),
      el('a',{href:articleLink(a)},el('h2',{},a.titleEn),a.titleZh?el('h3',{},a.titleZh):null),
      tagRow(a),
      el('p',{},a.summaryZh||'这篇文章尚未生成摘要，可以直接打开原文阅读。'),
      a.earlierOccurrence?el('a',{class:'duplicate-source',href:linkFor(a.earlierOccurrence.bookId,a.earlierOccurrence.articleIndex)},
        '更早收录于 '+a.earlierOccurrence.fileName.replace(/\.(epub|pdf)$/i,'')+' ↗'):null,
      el('div',{class:'card-bottom'},stateSelect(a),button('标签',()=>editTags(a),'edit-tags'),
        el('button',{type:'button',class:'article-rating-button',onclick:()=>rateArticle(a),
          hidden:a.state!=='read'&&!a.rating,
          'aria-label':a.rating?`文章评分 ${a.rating} / 5 星，点击修改`:'给文章评分'},ratingLabel(a.rating)),
        el('a',{href:articleLink(a)},a.history?`继续阅读 ${Math.round(a.history.progress*100)}% →`:'打开文章 →')));
    cards.set(a.index,card);
  }
  const tabButtons=new Map();for(const [key,label] of [['all','全部'],...Object.entries(labels)]){
    const b=button(label,()=>{filter=key;render();});tabButtons.set(key,b);tabs.append(b);
  }
  function render(){
    recent.render();
    const visible=visibleArticles(),tagCounts=new Map();
    for(const a of visible)for(const tag of a.tags||[])tagCounts.set(tag,(tagCounts.get(tag)||0)+1);
    if(topic&&!tagCounts.has(topic)){topic='';sessionStorage.removeItem(topicKey);}
    const articles=visible.filter(a=>!topic||(a.tags||[]).includes(topic)),c=counts(articles);
    topics.hidden=tagCounts.size===0;topics.replaceChildren();
    for(const tag of ['',...Array.from(tagCounts.keys()).sort((a,b)=>a==='AI 精选'?-1:b==='AI 精选'?1:a.localeCompare(b,'zh-CN'))]){
      const b=button(`${tag||'全部主题'} ${tag?tagCounts.get(tag):visible.length}`,()=>chooseTopic(tag));
      b.setAttribute('aria-pressed',String(topic===tag));topics.append(b);
    }
    issueCount.textContent=(duplicateCount?`共 ${data.articles.length} 篇 · ${showDuplicates.checked?'包含 '+duplicateCount+' 篇重复文章':'已隐藏 '+duplicateCount+' 篇重复文章'}`:`${data.articles.length} ${isSeries?'期节目':'篇文章'}`)+(topic?` · ${topic} ${articles.length} 篇`:'');
    for(const [k,b]of tabButtons){b.textContent=`${k==='all'?'全部':labels[k]} ${c[k]}`;b.classList.toggle('active',k===filter);}
    const terms=articleSearchText(q.value).trim().split(/\s+/).filter(Boolean);
    const matches=articles.filter(a=>(filter==='all'||a.state===filter)&&terms.every(t=>searchTexts.get(a.index).includes(t)));
    searchStatus.hidden=!terms.length;
    searchStatus.textContent=`找到 ${matches.length} 篇 · ${filter==='all'?'全部':labels[filter]}${topic?' · '+topic:''} · 搜索标题、摘要、标签${isSeries?'、期号与嘉宾':''}（不含正文）`;
    grid.replaceChildren(...matches.map(a=>cards.get(a.index)));
    if(!matches.length)grid.append(!articles.length&&duplicateCount&&!showDuplicates.checked?
      empty('本期文章均已在更早刊物出现','勾选“显示重复文章”可查看原目录，摘要和阅读记录仍保留。'):el('div',{},
        empty('没有匹配的文章',terms.length?'搜索仅匹配当前筛选范围内的标题、摘要和标签，不包含正文。可切换“全部”或清除主题筛选后重试。':''),
        ...(terms.length?[button('重新读取目录',()=>route({refresh:true}))]:[])));
  }
  q.oninput=render;showDuplicates.onchange=render;
  view.replaceChildren(el('a',{href:parentPublication?publicationLink(parentPublication):'#/library',class:'back'},parentPublication?'← '+parentPublication:'← 我的书库'),
    el('div',{class:'digest-head'},heading(isSeries?'PODCAST EPISODES':'ISSUE CONTENTS',data.title||data.fileName.replace(/\.(epub|pdf)$/i,''),issueCount,[
      button('生成 / 补缺摘要',action(()=>runJob(`/books/${encodeURIComponent(bookId)}/generate-digest`,{},()=>{if(token===state.route)route();})),'primary')
    ])),...(data.sourceUrl?[el('div',{class:'podcast-provenance'},el('a',{href:data.sourceUrl,target:'_blank',rel:'noopener noreferrer'},isSeries?'播客官网 ↗':data.transcriptType==='machine'?'官方节目 / 音频 ↗':'官方 Transcript ↗'),
      data.machineTranscripts||data.transcriptType==='machine'?el('span',{class:'count'},'机器转写 · 保留时间戳，可能存在听写错误，原文未经 LLM 改写。'):null,
      data.excerpted?el('span',{class:'count'},'摘要基于覆盖全文的分段摘录；正文为完整 Transcript。'):null)]:[]),
    recent.section,el('div',{class:'filters'},q,duplicateCount?el('label',{class:'duplicate-toggle'},showDuplicates,`显示重复文章（${duplicateCount}）`):null),topics,tabs,searchStatus,grid);
  render();
}

function currentPosition(reader=state.reader) {
  if(!reader||!reader.ready)return null;
  const paragraphs=reader.paragraphNodes;
  if(!paragraphs.length)return null;
  const top=$('.reader-toolbar')?.getBoundingClientRect().bottom||80;
  let chosen=paragraphs.find(p=>p.getBoundingClientRect().bottom>top+8)||paragraphs.at(-1);
  const index=Number(chosen.dataset.index),paragraph=$('p',chosen),rect=paragraph.getBoundingClientRect();
  const fraction=Math.max(0,Math.min(1,(top-rect.top)/Math.max(1,rect.height)));
  let offset=Math.floor(reader.article.paragraphs[index].length*fraction);
  let atEnd=window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-65;
  if(atEnd){chosen=paragraphs.at(-1);offset=reader.article.paragraphs[Number(chosen.dataset.index)].length;}
  return {paragraphIndex:Number(chosen.dataset.index),paragraphOffset:offset};
}
function updateReaderProgress(reader=state.reader) {
  if(state.reader!==reader)return;
  const position=currentPosition(reader);if(!position)return;
  const value=Math.max(0,Math.min(1,((reader.paragraphOffsets[position.paragraphIndex]||0)+position.paragraphOffset)/Math.max(1,reader.totalCharacters)));
  $('#reader-progress-bar').value=value;
  $('#reader-percentage').textContent=`阅读进度 ${value===1?100:Math.min(99,Math.floor(value*100))}%`;
  $('#reader-paragraph').textContent=`第 ${position.paragraphIndex+1} / ${reader.article.paragraphs.length} 段`;
}
function progressStatus(reader,text) {
  if(state.reader===reader&&$('#reader-save-state'))$('#reader-save-state').textContent=text;
}
function saveProgress(keepalive=false,reader=state.reader) {
  if(reader?.remoteProgress||reader?.restoringProgress)return Promise.resolve();
  const position=currentPosition(reader);if(!position)return Promise.resolve();
  const key=JSON.stringify(position);if(reader.lastPosition===key)return Promise.resolve();
  reader.lastPosition=key;
  const path=baseFor(reader),observedAt=ReadingSync.now();
  const progress=((reader.paragraphOffsets[position.paragraphIndex]||0)+position.paragraphOffset)/Math.max(1,reader.totalCharacters);
  const record={...position,title:reader.article.title,titleZh:reader.titleZh,bookTitle:reader.bookTitle,lastReadAt:observedAt,
    paragraphCount:reader.article.paragraphs.length,wordCount:reader.wordCount,contentVersion:reader.contentVersion,progress,atStart:progress===0,atEnd:progress>=.995,completionMode:'explicit'};
  reader.history=record;localReading.set(path,record);
  updateCachedHistory(path,record);
  ReadingSync.add(path+'/progress',{...position,observedAt,basedOnReadAt:reader.progressServerAt||0,contentVersion:reader.contentVersion});
  progressStatus(reader,'本机已保存 · 待同步');
  return ReadingSync.drain().catch(()=>{progressStatus(reader,'本机已保存 · 待同步');});
}
const localReading=new Map();
async function updateCachedHistory(path,history,progressServerAt){
  const record=await ReadingCache.get(path);
  if(record)await ReadingCache.put(path,{...record.value,history,
    ...(progressServerAt===undefined?{}:{progressServerAt})},{...record,checked:0});
}
function progressOffset(reader,position){
  return (reader.paragraphOffsets[position.paragraphIndex]||0)+(position.paragraphOffset||0);
}
function receiveRemoteProgress(reader,record){
  if(state.reader!==reader||!record||!Number.isInteger(record.paragraphIndex)||record.paragraphIndex>=reader.paragraphNodes.length)return;
  if(record.lastReadAt<(reader.progressServerAt||0))return;
  reader.progressServerAt=record.lastReadAt;
  reader.history=record;localReading.set(baseFor(reader),record);
  updateCachedHistory(baseFor(reader),record,record.lastReadAt);
  const position=currentPosition(reader);
  const notice=$('#reader-remote-progress');
  if(!position||progressOffset(reader,record)<=progressOffset(reader,position)){
    reader.remoteProgress=null;notice.hidden=true;return;
  }
  reader.remoteProgress=record;
  $('#remote-progress-label',notice).textContent=`其他设备已读到第 ${record.paragraphIndex+1} 段 · ${Math.floor(record.progress*100)}%`;
  notice.hidden=false;
  progressStatus(reader,'发现其他设备的新进度');
}
async function refreshRemoteProgress(reader=state.reader){
  if(!reader?.ready||state.reader!==reader||!state.csrf||document.hidden||navigator.onLine===false)return;
  if(reader.progressChecking)return reader.progressChecking;
  const pending=(async()=>{
    try{
      const response=await networkApi(baseFor(reader)+'/progress');
      if(state.reader!==reader)return;
      if(response.contentVersion!==reader.contentVersion){cacheNotice('文章正文已更新，刷新后再同步其他设备的进度。');return;}
      if(response.state!==reader.state)setReaderState(reader,response.state);
      if(response.record&&response.record.lastReadAt>(reader.progressServerAt||0))receiveRemoteProgress(reader,response.record);
    }catch{} // Keep local reading usable while the tunnel or server is unavailable.
  })();
  reader.progressChecking=pending;
  try{await pending;}finally{if(reader.progressChecking===pending)reader.progressChecking=null;}
}
async function resumeRemoteProgress(reader){
  const record=reader.remoteProgress;if(!record||state.reader!==reader)return;
  const manualPaused=reader.clock?.manualPaused;
  // End this pass at the current position. The remote jump is the baseline of a
  // new pass, so skipped text never becomes measured reading volume or speed.
  readingClockTick(reader);flushReadingClock(reader);stopReadingClock(reader,false);
  if(reader.clock)reader.readingTiming={...reader.readingTiming,
    activeMs:reader.clock.serverMs+Math.max(0,reader.clock.elapsedMs-reader.clock.syncedElapsed)};
  reader.hoverHide?.();clearReaderSelection(reader,true);
  clearTimeout(progressTimer);reader.restoringProgress=true;reader.remoteProgress=null;
  $('#reader-remote-progress').hidden=true;
  const node=reader.paragraphNodes[record.paragraphIndex],p=$('p',node);
  const fraction=Math.min(1,record.paragraphOffset/Math.max(1,reader.article.paragraphs[record.paragraphIndex].length));
  const place=()=>{
    const top=$('.reader-toolbar').getBoundingClientRect().bottom,rect=p.getBoundingClientRect();
    scrollTo({top:scrollY+rect.top+rect.height*fraction-top,behavior:'instant'});
  };
  place();
  await new Promise(requestAnimationFrame);
  if(state.reader!==reader)return;
  // Leaving the page header pins the sticky toolbar at a different height.
  // Recompute once after that transition so the in-paragraph offset is retained.
  place();
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  if(state.reader!==reader)return;
  reader.restoringProgress=false;reader.lastPosition=JSON.stringify(currentPosition(reader));
  startReadingClock(reader,currentPosition(reader));
  reader.clock.manualPaused=manualPaused;updateReadingClockControl(reader);updateReaderProgress(reader);
  progressStatus(reader,'已接续其他设备的阅读进度');
}
window.addEventListener('reading-synced',event=>{
  const {path,data,result}=event.detail,reader=state.reader;
  if(path.endsWith('/progress')){
    const base=path.slice(0,-'/progress'.length),local=localReading.get(base);
    if(!local||result.accepted===false||result.record.lastReadAt>=local.lastReadAt){const history={...local,...result.record};localReading.set(base,history);updateCachedHistory(base,history,result.record.lastReadAt);}
    if(reader&&baseFor(reader)===base){
      if(result.accepted===false)receiveRemoteProgress(reader,result.record);
      else{
        reader.progressServerAt=Math.max(reader.progressServerAt||0,result.record.lastReadAt);
        if(reader.remoteProgress&&reader.remoteProgress.lastReadAt<=result.record.lastReadAt){
          reader.remoteProgress=null;$('#reader-remote-progress').hidden=true;
        }
      }
    }
    if(reader&&baseFor(reader)===base&&reader.lastPosition===JSON.stringify({paragraphIndex:data.paragraphIndex,paragraphOffset:data.paragraphOffset})){
      progressStatus(reader,result.accepted===false?'服务器有较新的阅读位置':'已同步');
    }
    ReadingCache.stale(key=>cacheable(key)&&!key.endsWith('/vocab'));
  }else if(reader&&path===baseFor(reader)+'/reading-time'&&reader.clock?.id===data.sessionId){
    reader.clock.serverMs=result.totalActiveMs;reader.clock.syncedElapsed=Math.max(reader.clock.syncedElapsed,data.elapsedMs);
    reader.clock.lastSaved=JSON.stringify([data.elapsedMs,{paragraphIndex:data.paragraphIndex,paragraphOffset:data.paragraphOffset}]);
    reader.clock.syncFailed=false;readingClockTick(reader);
  }
});

function readingDuration(ms) {
  const seconds=Math.floor(ms/1000),minutes=Math.floor(seconds/60);
  return minutes>=60?`${Math.floor(minutes/60)} 小时 ${minutes%60} 分`:minutes?`${minutes} 分 ${seconds%60} 秒`:`${seconds} 秒`;
}
function pauseVocabularyGeneration(path) {
  const token=Symbol(),articlePath=path.slice(0,-'/generate-vocab'.length);
  readingClockTick();state.vocabWaits.set(token,articlePath);readingClockTick();
  flushReadingClock();
  return ()=>{
    if(!state.vocabWaits.has(token))return;
    readingClockTick();state.vocabWaits.delete(token);readingClockTick();
  };
}
function readingClockReason(reader,now=performance.now()) {
  if(reader.clock.completedPaused)return '已读停计时';
  if(reader.markingRead)return '正在标记已读';
  if(reader.clock.manualPaused)return '已暂停';
  if(document.hidden)return '后台暂停';
  if(!document.hasFocus())return '失焦暂停';
  if([...state.vocabWaits.values()].includes(baseFor(reader)))return '生词生成暂停';
  if($('#sheet').open)return '弹窗暂停';
  if(reader.hoverVisible)return '词义提示暂停';
  if(now-reader.clock.lastInteraction>90_000)return '无操作暂停';
  return '计时中';
}
function setReaderState(reader,value){
  readingClockTick(reader);reader.state=value;
  if(reader.clock)reader.clock.completedPaused=value==='read';
  readingClockTick(reader);updateReadingClockControl(reader);
  if(state.reader!==reader)return;
  const read=value==='read';
  const mark=$('#reader-mark-read');if(mark)mark.textContent=read?'已读 ✓':'标记已读';
  setReaderRating(reader,reader.rating);
  if(read)flushReadingClock(reader);
}
function updateReadingClockControl(reader){
  if(state.reader!==reader)return;
  const timer=$('#reading-time-toggle');if(!timer)return;
  const paused=!!(reader.clock?.completedPaused||reader.clock?.manualPaused);
  timer.textContent=paused?'继续计时':'暂停计时';
  timer.setAttribute('aria-pressed',String(paused));
  timer.title=reader.clock?.completedPaused?'文章已读，点击可继续本次重读计时，保留已读标记。':'暂停期间不累计阅读时间；点击继续计时后恢复。';
}
function readingClockTick(reader=state.reader) {
  if(!reader?.clock||reader.clock.stopped)return;
  const clock=reader.clock,now=performance.now(),delta=now-clock.lastSample;
  // Long timer gaps indicate a suspended tab/device, not continuous reading.
  if(delta>=0&&delta<=2500&&readingClockReason(reader,clock.lastSample)==='计时中') {
    const until=Math.min(now,clock.lastInteraction+90_000);
    clock.elapsedMs+=Math.max(0,until-clock.lastSample);
  }
  clock.lastSample=now;
  const status=$('#reader-reading-time');
  if(state.reader===reader&&status) {
    const total=clock.serverMs+Math.max(0,clock.elapsedMs-clock.syncedElapsed);
    const message=`${readingClockReason(reader,now)} · ${readingDuration(total)}${clock.syncFailed?' · 待同步':''}`;
    if(status.textContent!==message)status.textContent=message;
  }
}
function flushReadingClock(reader=state.reader,keepalive=false,initialPosition=null) {
  if(!reader?.clock)return Promise.resolve();
  const clock=reader.clock;
  const position=initialPosition||currentPosition(reader);if(!position)return Promise.resolve();
  // pagehide/route changes may flush before the browser delivers its scroll
  // event. Apply the same guard here so that ordering cannot credit a jump.
  if(!initialPosition&&!clock.navigation&&isReadingNavigation(clock)){
    flushReadingClock(reader,keepalive,clock.scrollAnchor.position);clock.navigation=true;
  }
  const navigation=!!clock.navigation;
  const elapsedMs=Math.floor(clock.elapsedMs),signature=JSON.stringify([elapsedMs,position,navigation]);
  if(signature===clock.lastQueued)return clock.sending||Promise.resolve();
  clock.lastQueued=signature;
  const data={...position,sessionId:clock.id,sequence:clock.sequence++,elapsedMs,sampledAt:ReadingSync.now(),contentVersion:reader.contentVersion,navigation};
  ReadingSync.add(baseFor(reader)+'/reading-time',data);
  const pending=ReadingSync.drain().catch(()=>{clock.syncFailed=true;}).finally(()=>{if(clock.sending===pending)clock.sending=null;});
  clock.sending=pending;
  return clock.sending;
}
function isReadingNavigation(clock){
  return clock.scrollAnchor&&(clock.scrollbarHeld||Math.abs(scrollY-clock.scrollAnchor.y)>Math.max(600,innerHeight*1.25));
}
function trackReadingScroll(reader) {
  const clock=reader.clock;if(!clock||clock.stopped||reader.restoringProgress)return;
  const anchor=clock.scrollAnchor;
  // A large movement in one scrolling gesture is navigation. Flush the old
  // reading position first so time spent there cannot pay for the skipped text.
  if(anchor&&!clock.navigation&&isReadingNavigation(clock)){
    readingClockTick(reader);flushReadingClock(reader,false,anchor.position);
    clock.navigation=true;flushReadingClock(reader);
  }
  clearTimeout(clock.scrollSettled);
  clock.scrollSettled=setTimeout(()=>{
    if(clock.stopped||state.reader!==reader)return;
    if(clock.navigation){readingClockTick(reader);flushReadingClock(reader);clock.navigation=false;}
    clock.scrollAnchor={y:scrollY,position:currentPosition(reader)};
  },250);
}
function startReadingClock(reader,initialPosition) {
  const now=performance.now();
  reader.clock={id:readingId(),
    sequence:0,elapsedMs:0,syncedElapsed:0,serverMs:reader.readingTiming?.activeMs||0,
    lastSample:now,lastInteraction:now,manualPaused:false,completedPaused:reader.state==='read',stopped:false};
  const clock=reader.clock;
  clock.scrollAnchor={y:scrollY,position:initialPosition||currentPosition(reader)};
  clock.interaction=event=>{if(event.isTrusted){
    readingClockTick(reader);clock.lastInteraction=performance.now();
    if(event.type==='pointerdown'&&event.clientX>=document.documentElement.clientWidth)clock.scrollbarHeld=true;
  }};
  clock.pointerEnd=()=>{clock.scrollbarHeld=false;};
  for(const name of ['pointerup','pointercancel'])window.addEventListener(name,clock.pointerEnd,{passive:true});
  for(const name of ['pointerdown','pointermove','keydown','wheel','touchstart'])window.addEventListener(name,clock.interaction,{passive:true});
  clock.focus=()=>{readingClockTick(reader);clock.lastInteraction=performance.now();};
  window.addEventListener('focus',clock.focus);
  clock.blur=()=>{readingClockTick(reader);flushReadingClock(reader,true);};
  window.addEventListener('blur',clock.blur);
  clock.interval=setInterval(()=>{readingClockTick(reader);if(++clock.ticks%15===0)flushReadingClock(reader);},1000);
  clock.ticks=0;
  flushReadingClock(reader,false,initialPosition);readingClockTick(reader);
  setReaderState(reader,reader.state);
}
function stopReadingClock(reader,save=true) {
  if(!reader?.clock)return Promise.resolve();
  readingClockTick(reader);
  const clock=reader.clock;clock.stopped=true;clearInterval(clock.interval);clearTimeout(clock.scrollSettled);
  for(const name of ['pointerdown','pointermove','keydown','wheel','touchstart'])window.removeEventListener(name,clock.interaction);
  for(const name of ['pointerup','pointercancel'])window.removeEventListener(name,clock.pointerEnd);
  window.removeEventListener('focus',clock.focus);
  window.removeEventListener('blur',clock.blur);
  return save?flushReadingClock(reader,true):Promise.resolve();
}
function selectedQuote() {
  const selection=window.getSelection();if(!selection||selection.isCollapsed)return null;
  const node=selection.anchorNode?.parentElement?.closest('.paragraph');
  const end=selection.focusNode?.parentElement?.closest('.paragraph');
  if(!node||node!==end)return null;
  const quote=selection.toString().trim();if(!quote||quote.length>5000)return null;
  const range=selection.getRangeAt(0),text=$('p',node);
  if(!text.contains(range.startContainer)||!text.contains(range.endContainer))return null;
  const prefix=range.cloneRange();prefix.selectNodeContents(text);prefix.setEnd(range.startContainer,range.startOffset);
  const leading=selection.toString().match(/^\s*/)[0];
  return {quote,paragraph:Number(node.dataset.index),start:[...prefix.toString()].length+[...leading].length};
}
function clearReaderSelection(reader,clearNative=false) {
  reader.touchSelection=null;reader.selectionRange=null;state.selection=null;
  window.CSS?.highlights?.delete('kandu-touch-selection');
  const bar=$('#selection-tools');if(bar)bar.hidden=true;
  if(clearNative)getSelection()?.removeAllRanges();
}
function isLookupSelection(quote) {
  // One word, or a short phrase of two/three words; sentences use explanation.
  return /^[A-Za-z]+(?:['’‘-][A-Za-z]+)*(?:\s+[A-Za-z]+(?:['’‘-][A-Za-z]+)*){0,2}$/.test(quote.trim());
}
function showReaderSelection(reader,chosen,range,touch=false) {
  reader.hoverHide?.();state.selection=chosen;reader.selectionRange=range;
  reader.touchSelection=touch?chosen:null;
  window.CSS?.highlights?.delete('kandu-touch-selection');
  if(touch&&supportsVocabHighlights())CSS.highlights.set('kandu-touch-selection',new Highlight(range));
  const bar=$('#selection-tools');bar.hidden=false;bar.classList.toggle('touch-selection',touch);
  $('span',bar).textContent=chosen.quote;
  $('#selection-lookup').hidden=!isLookupSelection(chosen.quote);
  $('#selection-expand').hidden=!touch;
  const whole=touch&&chosen.quote===sentenceSelection(reader,chosen).quote;
  $('#selection-expand').disabled=whole;$('#selection-expand').textContent=whole?'已选整句':'选整句';
  positionSelectionBar(reader);
}
function sentenceSelection(reader,chosen) {
  const text=reader.article.paragraphs[chosen.paragraph];
  const at=Number.isInteger(chosen.start)?[...text].slice(0,chosen.start).join('').length:text.indexOf(chosen.quote);
  const segments=typeof Intl.Segmenter==='function'?[...new Intl.Segmenter('en',{granularity:'sentence'}).segment(text)]
    :(text.match(/[^.!?]+[.!?]+["'’”]?|[^.!?]+$/g)||[text]).map((segment,i,all)=>({segment,index:all.slice(0,i).join('').length}));
  const found=segments.find(s=>at>=s.index&&at<s.index+s.segment.length);
  const raw=found?.segment||text,start=(found?.index||0)+(raw.length-raw.trimStart().length),quote=raw.trim();
  return {quote,paragraph:chosen.paragraph,start:[...text.slice(0,start)].length};
}
function installTouchReading(reader,body,toggle) {
  const controller=new AbortController(),options={signal:controller.signal};
  const media=matchMedia('(pointer:coarse)');let touch=null,lastTap=null;
  const cancelPress=()=>{touch=null;body.classList.remove('point-press');};
  const cancelGesture=()=>{cancelPress();lastTap=null;};
  reader.pointMode=localStorage.getItem('kandu-touch-mode')!=='select';
  const update=()=>{
    reader.pointActive=media.matches&&reader.pointMode;
    body.classList.toggle('point-reading',reader.pointActive);
    toggle.textContent=reader.pointActive?'切换为系统选文':'切换为点词';
    toggle.setAttribute('aria-pressed',String(reader.pointActive));
    const help=$('#touch-reading-help');if(help)help.textContent=reader.pointActive?
      '轻点单词可查词、收藏，标出生词直接显示本文释义；双击单词讲解所在句子。「更多」中可切换系统选文。':'长按文字并拖动选区，可选短语；复制、讲解等刊读操作显示在屏幕底部。';
  };
  toggle.onclick=()=>{
    cancelGesture();
    clearReaderSelection(reader,true);reader.pointMode=!reader.pointMode;
    localStorage.setItem('kandu-touch-mode',reader.pointMode?'point':'select');update();
    $('.reader-toolbar')?.classList.remove('options-open');$('#reader-more-toggle')?.setAttribute('aria-expanded','false');
    toast(reader.pointActive?'点词模式：轻点查词、收藏，双击讲解所在句子。':'系统选文：长按并拖动选区，可选短语和复制文字。');
  };
  media.addEventListener('change',update,options);update();
  body.addEventListener('contextmenu',event=>{
    if(media.matches&&event.target.closest('.paragraph p'))event.preventDefault();
  },options);
  body.addEventListener('selectstart',event=>{
    const target=event.target instanceof Element?event.target:event.target.parentElement;
    if(reader.pointActive&&target?.closest('.paragraph p'))event.preventDefault();
  },options);
  body.addEventListener('pointerdown',event=>{
    cancelPress();
    if(!reader.pointActive||event.pointerType==='mouse'||!event.isPrimary||event.button!==0){lastTap=null;return;}
    const p=event.target.closest('.paragraph p');if(!p)return;
    touch={id:event.pointerId,x:event.clientX,y:event.clientY,time:performance.now(),scroll:scrollY,p};
    // WebKit skips Custom Highlight painting on user-select:none text. Suppress
    // native selection only during the press, so existing vocabulary and the
    // tapped range remain painted after release. Pan/pinch keep browser defaults.
    body.classList.add('point-press');
  },{...options,passive:true});
  body.addEventListener('pointermove',event=>{
    if(touch&&Math.hypot(event.clientX-touch.x,event.clientY-touch.y)>10)cancelGesture();
  },{...options,passive:true});
  body.addEventListener('pointercancel',cancelGesture,options);
  body.addEventListener('pointerup',event=>{
    const start=touch;cancelPress();
    if(!start||event.pointerId!==start.id||performance.now()-start.time>550||Math.abs(scrollY-start.scroll)>3||$('#sheet').open){lastTap=null;return;}
    const caret=document.caretPositionFromPoint?.(event.clientX,event.clientY);
    const fallback=caret?null:document.caretRangeFromPoint?.(event.clientX,event.clientY);
    const node=caret?.offsetNode||fallback?.startContainer,offset=caret?.offset??fallback?.startOffset;
    if(!node||!start.p.contains(node)){lastTap=null;return;}
    const prefix=document.createRange();prefix.selectNodeContents(start.p);prefix.setEnd(node,offset);
    const text=start.p.textContent,at=prefix.toString().length;
    const word=vocabHoverTokens(text).find(t=>at>=t.start&&at<=t.end);
    const range=word&&vocabHoverRange(start.p,word.start,word.end);
    if(!range||![...range.getClientRects()].some(r=>event.clientX>=r.left-1&&event.clientX<=r.right+1&&event.clientY>=r.top&&event.clientY<=r.bottom)){
      lastTap=null;clearReaderSelection(reader);return;
    }
    const paragraph=Number(start.p.closest('.paragraph').dataset.index);
    const chosen={quote:text.slice(word.start,word.end),paragraph,start:[...text.slice(0,word.start)].length};
    const now=performance.now(),double=lastTap&&now-lastTap.time<=400&&lastTap.paragraph===paragraph&&lastTap.start===word.start
      &&Math.abs(scrollY-lastTap.scroll)<3&&Math.hypot(event.clientX-lastTap.x,event.clientY-lastTap.y)<=24;
    lastTap=double?null:{time:now,paragraph,start:word.start,scroll:scrollY,x:event.clientX,y:event.clientY};
    if(double){
      event.preventDefault();reader.hoverHide?.();clearReaderSelection(reader,true);
      action(()=>{if(state.reader!==reader)return;state.selection=sentenceSelection(reader,chosen);return analyzeSelection(reader);})();
      return;
    }
    const known=reader.hoverWords?.get(paragraph)?.find(t=>t.entry&&t.start===word.start);
    if(known){
      const phraseRange=vocabHoverRange(start.p,known.highlightStart,known.highlightEnd);
      const rect=[...range.getClientRects()].find(r=>event.clientY>=r.top&&event.clientY<=r.bottom);
      clearReaderSelection(reader,true);
      reader.showVocabHint(known.entry,paragraph,rect,{range:phraseRange,chosen:{
        quote:text.slice(known.highlightStart,known.highlightEnd),paragraph,start:[...text.slice(0,known.highlightStart)].length}});
      return;
    }
    showReaderSelection(reader,chosen,range,true);
  },options);
  // A gesture that becomes a pan/pinch must never turn into a lookup.
  document.addEventListener('pointerdown',event=>{
    if(!event.isPrimary)cancelGesture();
    if(!event.target.closest('.paragraph p'))lastTap=null;
    if(reader.touchSelection&&!event.target.closest('#selection-tools,.paragraph p'))clearReaderSelection(reader);
    if(!event.target.closest('.reader-toolbar')){
      $('.reader-toolbar')?.classList.remove('options-open');$('#reader-more-toggle')?.setAttribute('aria-expanded','false');
    }
  },{...options,passive:true});
  document.addEventListener('keydown',event=>{
    lastTap=null;
    if(event.key!=='Escape'||$('#sheet').open)return;
    clearReaderSelection(reader);$('.reader-toolbar')?.classList.remove('options-open');$('#reader-more-toggle')?.setAttribute('aria-expanded','false');
  },options);
  for(const name of ['blur','resize'])window.addEventListener(name,cancelGesture,options);
  window.addEventListener('scroll',()=>{if(lastTap&&Math.abs(scrollY-lastTap.scroll)>3)lastTap=null;},{...options,passive:true});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelGesture();},options);
  reader.touchCleanup=()=>{cancelGesture();controller.abort();clearReaderSelection(reader);};
}
function selectionBar(reader) {
  if(!reader.hoverTouch||!getSelection()?.isCollapsed)reader.hoverHide?.();
  if($('#sheet').open)return;
  const selection=selectedQuote(),bar=$('#selection-tools');
  if(!selection&&reader.touchSelection){positionSelectionBar(reader);return;}
  if(!selection){bar.hidden=true;state.selection=null;reader.selectionRange=null;return;}
  showReaderSelection(reader,selection,window.getSelection().getRangeAt(0).cloneRange());
}
// Index existing entries once when the vocabulary changes. Prose stays as text,
// including search marks: no per-word DOM nodes, network calls or model requests.
function vocabHoverTokens(text) {
  return [...text.matchAll(/[A-Za-z]+(?:['’‘][A-Za-z]+)?/g)].map(m=>({
    word:m[0].toLowerCase().replace(/[’‘]/g,"'"),start:m.index,end:m.index+m[0].length
  }));
}
function vocabHoverForms(word) {
  const forms=new Set([word]);
  if(word.endsWith("'s"))forms.add(word.slice(0,-2));
  if(word.endsWith('s')&&!word.endsWith('ss'))forms.add(word.slice(0,-1));
  if(word.endsWith('es'))forms.add(word.slice(0,-2));
  if(word.endsWith('ies'))forms.add(word.slice(0,-3)+'y');
  if(word.endsWith('ed')) {
    forms.add(word.slice(0,-1));forms.add(word.slice(0,-2));
    if(word.length>4&&word.at(-3)===word.at(-4))forms.add(word.slice(0,-3));
    if(word.endsWith('ied'))forms.add(word.slice(0,-3)+'y');
  }
  if(word.endsWith('ing')) {
    forms.add(word.slice(0,-3));forms.add(word.slice(0,-3)+'e');
    if(word.length>5&&word.at(-4)===word.at(-5))forms.add(word.slice(0,-4));
    if(word.endsWith('ying'))forms.add(word.slice(0,-4)+'ie');
  }
  return forms;
}
function indexVocabHover(reader) {
  reader.hoverHide?.();
  const vocab=reader.vocab.vocab,byFirst=new Map(),groups=new Map();
  for(const section of [{index:-1,entries:vocab.titleEntries},...vocab.paragraphs]) {
    for(const entry of section.entries) {
      const words=vocabHoverTokens(entry.word||'').map(t=>t.word);if(!words.length)continue;
      const key=words.join(' ');
      if(!groups.has(key)) {
        const item={words,entries:new Map(),fallback:entry};groups.set(key,item);
        if(!byFirst.has(words[0]))byFirst.set(words[0],[]);
        byFirst.get(words[0]).push(item);
      }
      groups.get(key).entries.set(section.index,entry);
    }
  }
  reader.hoverWords=new Map();
  for(const [paragraph,text] of [[-1,reader.article.title],...reader.article.paragraphs.map((p,i)=>[i,p])]) {
    const tokens=vocabHoverTokens(text),forms=tokens.map(t=>vocabHoverForms(t.word));
    for(let i=0;i<tokens.length;i++) {
      for(const form of forms[i])for(const item of byFirst.get(form)||[]) {
        const {words}=item,local=item.entries.has(paragraph),entry=item.entries.get(paragraph)||item.fallback;
        if(i+words.length>tokens.length||!words.every((w,j)=>forms[i+j].has(w)))continue;
        // Match phrases across spaces/hyphens, never across sentence punctuation.
        if(words.some((_,j)=>j&&!/^[\s\-–—]+$/.test(text.slice(tokens[i+j-1].end,tokens[i+j].start))))continue;
        const score=(local?1000:0)+words.length*10+(form===tokens[i].word?1:0);
        for(let j=0;j<words.length;j++)if(!tokens[i+j].entry||score>tokens[i+j].score) {
          tokens[i+j].entry=entry;tokens[i+j].score=score;
          tokens[i+j].highlightStart=tokens[i].start;tokens[i+j].highlightEnd=tokens[i+words.length-1].end;
        }
      }
    }
    reader.hoverWords.set(paragraph,tokens);
  }
}
function supportsVocabHighlights() { return Boolean(window.CSS?.highlights&&typeof Highlight==='function'); }
function vocabHighlightWindow(reader) {
  const nodes=reader.paragraphNodes,count=nodes.length;
  // Keep short articles unchanged. Long transcripts must not register thousands
  // of offscreen Ranges: iOS can lose prose tiles even without an open modal.
  if(count<=32)return {start:0,end:count};
  const height=window.visualViewport?.height||innerHeight,top=window.visualViewport?.offsetTop||0;
  const lower=top-height*1.5,upper=top+height*2.5;
  const firstAfter=(edge,coordinate)=>{
    let low=0,high=count;
    while(low<high){const middle=(low+high)>>>1;
      if(nodes[middle].getBoundingClientRect()[edge]<coordinate)low=middle+1;else high=middle;}
    return low;
  };
  return {start:firstAfter('bottom',lower),end:firstAfter('top',upper)};
}
function sameVocabHighlightWindow(reader,bounds) {
  const previous=reader.vocabHighlightWindow;
  return previous&&previous.start===bounds.start&&previous.end===bounds.end;
}
function refreshVocabHighlightWindow(reader) {
  if(!reader.hoverWords||!reader.vocabHighlightEnabled||!supportsVocabHighlights())return;
  const bounds=vocabHighlightWindow(reader);
  if(!sameVocabHighlightWindow(reader,bounds))updateVocabHighlights(reader,bounds);
}
function updateVocabHighlights(reader,bounds=vocabHighlightWindow(reader)) {
  if(!supportsVocabHighlights())return;
  if(reader.highlightsSuspended){reader.vocabHighlightsDirty=true;CSS.highlights.delete('kandu-vocabulary');return;}
  reader.suspendedVocabHighlight=null;reader.vocabHighlightsDirty=false;
  reader.vocabHighlightWindow=bounds;
  const highlight=new Highlight();
  if(reader.vocabHighlightEnabled)for(let paragraph=bounds.start;paragraph<bounds.end;paragraph++) {
    const p=$('p',reader.paragraphNodes[paragraph]),spans=[];
    // Merge repeated phrase spans so the spaces in "paper over" share one tint.
    const matches=(reader.hoverWords?.get(paragraph)||[]).filter(t=>t.entry)
      .map(t=>({start:t.highlightStart,end:t.highlightEnd})).sort((a,b)=>a.start-b.start);
    for(const match of matches) {
      const previous=spans.at(-1);
      if(previous&&match.start<=previous.end)previous.end=Math.max(previous.end,match.end);
      else spans.push(match);
    }
    if(!spans.length)continue;
    const walker=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);let node,offset=0,first=0;
    while((node=walker.nextNode())) {
      const end=offset+node.length;
      while(first<spans.length&&spans[first].end<=offset)first++;
      // Search results keep their distinct gold background, even within a word.
      if(!node.parentElement.closest('mark'))for(let i=first;i<spans.length&&spans[i].start<end;i++) {
        const start=Math.max(offset,spans[i].start),stop=Math.min(end,spans[i].end);
        if(stop<=start)continue;
        const range=document.createRange();range.setStart(node,start-offset);range.setEnd(node,stop-offset);highlight.add(range);
      }
      offset=end;
    }
  }
  if(highlight.size)CSS.highlights.set('kandu-vocabulary',highlight);
  else CSS.highlights.delete('kandu-vocabulary');
}
function vocabHoverRange(p,start,end) {
  const range=document.createRange(),walker=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);
  let node,offset=0,started=false;
  while((node=walker.nextNode())) {
    const next=offset+node.length;
    if(!started&&start<next){range.setStart(node,start-offset);started=true;}
    if(started&&end<=next){range.setEnd(node,end-offset);return range;}
    offset=next;
  }
  return null;
}
function installVocabHover(reader,article) {
  const tip=el('aside',{id:'vocab-hover',class:'vocab-hover',role:'dialog','aria-label':'生词释义',hidden:true});
  article.append(tip);
  const controller=new AbortController(),options={signal:controller.signal,passive:true};
  let timer=null,hideTimer=null,hover=null;
  const cancelHide=()=>{clearTimeout(hideTimer);hideTimer=null;};
  const insideTip=event=>event.target instanceof Node&&tip.contains(event.target);
  reader.hoverHide=()=>{
    clearTimeout(timer);cancelHide();timer=null;hover=null;reader.hoverTouch=false;
    if(!reader.hoverVisible)return;
    readingClockTick(reader);reader.hoverVisible=false;tip.hidden=true;readingClockTick(reader);
  };
  const deferHide=()=>{
    if(reader.hoverTouch)return;
    if(!reader.hoverVisible){reader.hoverHide();return;}
    if(hideTimer)return;
    // Leave enough time to cross the small gap between the word and its card.
    hideTimer=setTimeout(()=>{hideTimer=null;
      const keyboardFocus=tip.contains(document.activeElement)&&document.activeElement.matches(':focus-visible');
      if(!tip.matches(':hover')&&!keyboardFocus)reader.hoverHide();
    },250);
  };
  reader.hoverCleanup=()=>{reader.hoverHide();controller.abort();tip.remove();cancelAnimationFrame(reader.highlightRestoreFrame);
    reader.highlightRestoreFrame=null;reader.suspendedVocabHighlight=null;window.CSS?.highlights?.delete('kandu-vocabulary');};
  // Both mouse dwell and touch taps reuse the same existing paragraph entry.
  reader.showVocabHint=(entry,paragraph,rect,touch=null)=>{
    if(state.reader!==reader||$('#sheet').open)return;
    reader.hoverTouch=!!touch;
    const collect=button(entry.inWordbook?'已在生词本 ✓':'＋ 加入生词本',action(async()=>{
      if(collect.disabled)return;
      collect.disabled=true;collect.textContent='正在加入…';
      try{
        const saved=await collectVocabEntry(entry,{bookId:reader.bookId,index:reader.index,paragraph});
        collect.textContent='已加入生词本 ✓';
        if(state.reader===reader){
          const spellings=new Set([saved.word,...saved.aliases].map(w=>w.toLowerCase().replaceAll('’',"'").trim()));
          for(const item of [...reader.vocab.vocab.titleEntries,...reader.vocab.vocab.paragraphs.flatMap(p=>p.entries)]){
            if(spellings.has((item.wordbookWord||item.word).toLowerCase().replaceAll('’',"'").trim())){
              item.inWordbook=true;item.wordbookWord=saved.word;
            }
          }
          await ReadingCache.put(baseFor(reader)+'/vocab',reader.vocab,{group:baseFor(reader),checked:0});
        }
        toast('已加入个人生词本');
      }catch(error){collect.disabled=false;collect.textContent='重试加入生词本';throw error;}
    }),'hover-collect');
    collect.disabled=!!entry.inWordbook;
    tip.replaceChildren(...[el('div',{class:'hover-heading'},el('strong',{},entry.word),el('span',{},[
      entry.phonetic?'/'+phoneticText(entry.phonetic).replaceAll('/','')+'/':'',entry.pos||''].filter(Boolean).join('  '))),
      el('p',{class:'hover-sense'},entry.sense||'暂无释义'),
      entry.inText?el('p',{class:'hover-context'},entry.inText):null,
      entry.root?el('p',{class:'hover-detail'},'词根 / 词源 · '+entry.root):null,
      entry.note?el('p',{class:'hover-detail'},'笔记 · '+entry.note):null,
      el('div',{class:'hover-actions'},
        touch?button('选词 / 讲解',()=>showReaderSelection(reader,touch.chosen,touch.range,true)):null,collect,
        touch?el('button',{type:'button','aria-label':'关闭生词释义',onclick:reader.hoverHide},'关闭'):null),
      el('small',{},'本文生词表 · 完整内容可点「本段生词」')].filter(node=>node!=null));
    const {left,top,width,height}=readingViewport(),margin=10;
    tip.style.maxWidth=Math.max(0,width-2*margin)+'px';tip.style.maxHeight=Math.max(0,height-2*margin)+'px';
    tip.hidden=false;
    const size=tip.getBoundingClientRect();let y=rect.bottom+8;
    if(y+size.height>top+height-margin)y=rect.top-size.height-8;
    tip.style.left=Math.max(left+margin,Math.min(rect.left,left+width-size.width-margin))+'px';
    tip.style.top=Math.max(top+margin,Math.min(y,top+height-size.height-margin))+'px';
    readingClockTick(reader);reader.hoverVisible=true;readingClockTick(reader);
  };
  const blocked=()=>state.reader!==reader||$('#sheet').open||document.hidden||!document.hasFocus()||!getSelection()?.isCollapsed;
  article.addEventListener('pointermove',event=>{
    if(event.pointerType!=='mouse')return;
    if(event.buttons||blocked()){reader.hoverHide();return;}
    if(insideTip(event)){cancelHide();return;}
    const p=event.target.closest('.paragraph p, .reader-head h1');
    if(!p){deferHide();return;}
    const caret=document.caretPositionFromPoint?.(event.clientX,event.clientY);
    const fallback=caret?null:document.caretRangeFromPoint?.(event.clientX,event.clientY);
    const node=caret?.offsetNode||fallback?.startContainer,offset=caret?.offset??fallback?.startOffset;
    if(!node||!p.contains(node)){deferHide();return;}
    const prefix=document.createRange();prefix.selectNodeContents(p);prefix.setEnd(node,offset);
    const at=prefix.toString().length,paragraph=Number(p.closest('.paragraph')?.dataset.index??-1);
    const token=reader.hoverWords?.get(paragraph)?.find(t=>t.entry&&at>=t.start&&at<=t.end);
    const range=token&&vocabHoverRange(p,token.start,token.end);
    const rect=range&&[...range.getClientRects()].find(r=>event.clientX>=r.left&&event.clientX<=r.right&&event.clientY>=r.top&&event.clientY<=r.bottom);
    if(!rect){deferHide();return;}
    cancelHide();
    if(hover?.token===token&&hover.p===p)return;
    reader.hoverHide();hover={token,p};
    timer=setTimeout(()=>{
      if(blocked()||!p.isConnected){reader.hoverHide();return;}
      reader.showVocabHint(token.entry,paragraph,rect);
    },1000);
  },options);
  tip.addEventListener('pointerenter',cancelHide,options);
  tip.addEventListener('pointerleave',deferHide,options);
  tip.addEventListener('focusin',cancelHide,options);
  tip.addEventListener('focusout',deferHide,options);
  article.addEventListener('pointerleave',deferHide,options);
  for(const type of ['pointerdown','keydown','wheel','scroll'])window.addEventListener(type,event=>{
    if(insideTip(event)&&!(type==='keydown'&&event.key==='Escape'))return;
    reader.hoverHide();
  },{...options,capture:true});
  for(const event of ['blur','resize','pagehide'])
    window.addEventListener(event,reader.hoverHide,options);
  document.addEventListener('visibilitychange',reader.hoverHide,options);
  window.visualViewport?.addEventListener('resize',reader.hoverHide,options);
  window.visualViewport?.addEventListener('scroll',reader.hoverHide,options);
}
function positionSelectionBar(reader) {
  const bar=$('#selection-tools');if(!bar||bar.hidden||!reader.selectionRange||$('#sheet').open)return;
  const {left,top,width,height}=readingViewport(),margin=10;
  const toolbarBottom=$('.reader-toolbar')?.getBoundingClientRect().bottom||top;
  const rects=[...reader.selectionRange.getClientRects()].filter(r=>r.width&&r.height&&r.bottom>Math.max(top,toolbarBottom)&&r.top<top+height);
  if(!rects.length){if(reader.touchSelection)clearReaderSelection(reader);else bar.hidden=true;return;}
  const selection=window.getSelection(),range=reader.selectionRange;
  const forward=selection?.anchorNode===range.startContainer&&selection?.anchorOffset===range.startOffset;
  const anchor=forward?rects.at(-1):rects[0];
  bar.style.maxWidth=Math.max(0,width-margin*2)+'px';
  // Native selection handles and the OS copy/translate menu stay near the text.
  // Keep our actions at the opposite edge while users adjust that selection.
  if(matchMedia('(pointer:coarse)').matches&&!reader.touchSelection){
    bar.classList.add('native-touch-selection');
    bar.style.left=(left+margin)+'px';bar.style.top=(top+height-bar.getBoundingClientRect().height-margin)+'px';return;
  }
  bar.classList.remove('native-touch-selection');
  const size=bar.getBoundingClientRect();
  let y=anchor.bottom+9;
  if(y+size.height>top+height-margin)y=anchor.top-size.height-9;
  const x=Math.max(left+margin,Math.min(anchor.left+anchor.width/2-size.width/2,left+width-size.width-margin));
  bar.style.left=x+'px';bar.style.top=Math.max(top+margin,Math.min(y,top+height-size.height-margin))+'px';
}
async function readerPage(bookId,index,token,startParagraph=null) {
  const data=await api(`/books/${encodeURIComponent(bookId)}/articles/${index}`);if(token!==state.route)return;
  const progressServerAt=data.progressServerAt??data.history?.lastReadAt??0;
  const path=`/books/${encodeURIComponent(bookId)}/articles/${index}`;
  const queued=ReadingSync.entries().filter(item=>item.path===path+'/progress').at(-1);
  const local=localReading.get(path);
  if(local&&(!local.contentVersion||local.contentVersion===data.contentVersion)&&local.lastReadAt>=(data.history?.lastReadAt||0))data.history=local;
  if(queued&&(!queued.data.contentVersion||queued.data.contentVersion===data.contentVersion)&&queued.data.observedAt>=(data.history?.lastReadAt||0))data.history={...queued.data,lastReadAt:queued.data.observedAt,atStart:queued.data.paragraphIndex===0&&queued.data.paragraphOffset===0};
  const reader={...data,bookId,index,progressServerAt,ready:false,vocab:null,fontSize:Number(localStorage.getItem('kandu-font')||21),
    vocabHighlightEnabled:localStorage.getItem('kandu-vocab-highlight')!=='off'};state.reader=reader;
  reader.paragraphOffsets=[];reader.totalCharacters=0;
  for(const paragraph of data.article.paragraphs){reader.paragraphOffsets.push(reader.totalCharacters);reader.totalCharacters+=paragraph.length;}
  const article=el('article',{class:'reader'});
  const remoteProgress=el('aside',{id:'reader-remote-progress',class:'reader-remote-progress',role:'status',hidden:true},
    el('span',{id:'remote-progress-label'}),el('div',{class:'row'},
      button('继续到新进度',action(()=>resumeRemoteProgress(reader)),'primary'),
      button('保持当前位置',action(async()=>{
        reader.remoteProgress=null;remoteProgress.hidden=true;reader.lastPosition=null;await saveProgress(false,reader);
      }))));
  const progress=el('div',{class:'reader-position'},el('div',{class:'reader-position-labels'},
    el('strong',{id:'reader-percentage'},'阅读进度 0%'),el('span',{id:'reader-paragraph'},`第 1 / ${data.article.paragraphs.length} 段`),
    el('span',{id:'reader-word-count'},`共 ${data.wordCount.toLocaleString()} 词`),
    el('span',{id:'reader-reading-time',title:'前台阅读自动计时；生词生成、词义提示、失焦、弹窗或 90 秒无操作时暂停。阅读速度根据计时期间前进的词数估算。'},'准备计时'),
    el('span',{class:'reader-save-state',id:'reader-save-state'},'自动同步')),
    el('progress',{id:'reader-progress-bar',max:1,value:0,'aria-label':'文章阅读进度'}));
  const vocabButton=button('生成生词表',action(()=>openVocab(null)),'primary');vocabButton.id='vocab-button';
  const find=el('input',{type:'search',placeholder:'在本文中查找…','aria-label':'查找原文'});
  const findRow=el('div',{class:'find-row',hidden:true},find,el('span',{class:'count',id:'find-count'}),button('×',()=>{find.value='';findArticle(reader,'');findRow.hidden=true;}));
  const pauseTimer=button('暂停计时',()=>{
    if(reader.markingRead)return;
    readingClockTick(reader);
    if(reader.clock.completedPaused){reader.clock.completedPaused=false;reader.clock.manualPaused=false;}
    else reader.clock.manualPaused=!reader.clock.manualPaused;
    reader.clock.lastInteraction=performance.now();updateReadingClockControl(reader);
    readingClockTick(reader);flushReadingClock(reader);
  });pauseTimer.id='reading-time-toggle';pauseTimer.setAttribute('aria-pressed','false');
  pauseTimer.title='暂停期间不累计阅读时间；点击继续计时后恢复。';
  progress.insertBefore(pauseTimer,progress.lastElementChild);
  const highlightToggle=button('生词标记',()=>{
    reader.vocabHighlightEnabled=!reader.vocabHighlightEnabled;
    localStorage.setItem('kandu-vocab-highlight',reader.vocabHighlightEnabled?'on':'off');
    highlightToggle.setAttribute('aria-pressed',String(reader.vocabHighlightEnabled));updateVocabHighlights(reader);
  },'vocab-highlight-toggle');
  highlightToggle.id='vocab-highlight-toggle';highlightToggle.hidden=!supportsVocabHighlights();
  highlightToggle.setAttribute('aria-pressed',String(reader.vocabHighlightEnabled));
  highlightToggle.title='用浅绿色背景标出本文词表中的生词和短语，可随时关闭；不额外生成词表。';
  const pointToggle=button('切换为系统选文',()=>{},'touch-mode-toggle');pointToggle.id='touch-mode-toggle';
  const rateArticle=()=>articleRatingSheet({bookId,index,title:data.article.title,rating:reader.rating,
    parentBookId:data.parentBookId,onSaved:rating=>setReaderRating(reader,rating)});
  const ratingButton=button(ratingLabel(reader.rating),rateArticle,'article-rating-button');ratingButton.id='reader-rating';
  ratingButton.hidden=reader.state!=='read'&&!reader.rating;
  ratingButton.setAttribute('aria-label',reader.rating?`文章评分 ${reader.rating} / 5 星，点击修改`:'给文章评分');
  const more=button('更多',()=>{
    const open=tools.classList.toggle('options-open');more.setAttribute('aria-expanded',String(open));
  },'reader-more-toggle');more.id='reader-more-toggle';more.setAttribute('aria-expanded','false');more.setAttribute('aria-controls','reader-options');
  const tools=el('div',{class:'reader-toolbar'},el('div',{class:'reader-primary'},
    el('a',{href:`#/book/${encodeURIComponent(data.parentBookId||bookId)}`},'← 目录'),vocabButton,
    button('与 AI 讨论',action(()=>discussionSheet(reader))),more),
    el('div',{class:'reader-options',id:'reader-options'},
    el('button',{type:'button',id:'reader-mark-read',onclick:action(async event=>{
      if(reader.state==='read'){rateArticle();return;}
      const target=event.target.closest('button');target.disabled=true;
      readingClockTick(reader);reader.markingRead=true;readingClockTick(reader);flushReadingClock(reader);
      try{await api(`/books/${encodeURIComponent(bookId)}/state`,{method:'POST',data:{articleIndex:index,state:'read'}});
        setReaderState(reader,'read');
        const cached=await ReadingCache.get(path);
        if(cached)await ReadingCache.put(path,{...cached.value,state:'read'},{...cached,checked:0});
        if(state.reader===reader)rateArticle();}finally{reader.markingRead=false;readingClockTick(reader);target.disabled=false;}
    })},data.state==='read'?'已读 ✓':'标记已读'),
    ratingButton,
    button('句子讲解记录',action(()=>analysisHistorySheet(reader))),
    button('查找',()=>{findRow.hidden=!findRow.hidden;if(!findRow.hidden){tools.classList.remove('options-open');more.setAttribute('aria-expanded','false');find.focus();}}),highlightToggle,pointToggle,
    el('span',{class:'grow'}),button('A−',()=>resizeReader(reader,-1)),button('A+',()=>resizeReader(reader,1)),
    el('a',{href:`/api/books/${encodeURIComponent(bookId)}/file`,target:'_blank',rel:'noopener'},data.ext==='pdf'?'原版 PDF ↗':'下载 EPUB ↗')),
    progress);
  tools.addEventListener('click',event=>{
    const target=event.target.closest('#reader-options button,#reader-options a');
    if(target&&!['A−','A+'].includes(target.textContent)){
      tools.classList.remove('options-open');more.setAttribute('aria-expanded','false');
    }
  });
  const selection=el('div',{class:'selection-tools',id:'selection-tools',hidden:true,role:'toolbar','aria-label':'选中文字操作',
    onpointerdown:event=>event.preventDefault()},el('span',{}),
    el('button',{type:'button',id:'selection-expand',hidden:true,onclick:()=>{
      const chosen=sentenceSelection(reader,state.selection),text=reader.article.paragraphs[chosen.paragraph];
      const start=[...text].slice(0,chosen.start).join('').length;
      showReaderSelection(reader,chosen,vocabHoverRange($('#para-'+chosen.paragraph+' p'),start,start+chosen.quote.length),true);
    }},'选整句'),
    el('button',{type:'button',id:'selection-lookup',onclick:action(()=>lookupSelection(reader))},'查词并收藏'),
    button('复制',action(async()=>{
      const quote=state.selection?.quote;if(!quote)return;
      if(!navigator.clipboard?.writeText){toast('当前浏览器不支持直接复制，请使用系统选文。');return;}
      await navigator.clipboard.writeText(quote);toast('已复制');
    })),button('句子讲解',action(()=>analyzeSelection(reader))),
    button('引用提问',action(()=>discussionSheet(reader,state.selection))),
    el('button',{type:'button','aria-label':'关闭选词操作',onclick:()=>clearReaderSelection(reader,true)},'×'));
  const body=el('div',{class:'reader-body',id:'reader-body'});
  body.style.setProperty('--reading-size',reader.fontSize+'px');
  data.article.paragraphs.forEach((text,i)=>{
    const badge=button('本段生词 · 读取中',action(()=>openVocab(i)),'para-badge');badge.id='badge-'+i;
    const paragraph=el('section',{class:'paragraph',id:'para-'+i,'data-index':i},badge,el('p',{},text));
    paragraph.addEventListener('dblclick',action(async event=>{
      if(event.target.closest('button'))return;
      // Touch double taps are handled by word/position above. Ignore the later
      // synthesized dblclick so a single gesture cannot start two requests.
      if(reader.pointActive)return;
      let chosen=selectedQuote();
      if(chosen) {
        chosen=sentenceSelection(reader,chosen);
      }else chosen={quote:text,paragraph:i};
      state.selection=chosen;await analyzeSelection(reader);
    }));body.append(paragraph);
  });
  reader.paragraphNodes=[...body.children];
  article.append(tools,findRow,el('header',{class:'reader-head'},el('span',{class:'eyebrow'},data.bookTitle),
    el('h1',{},data.article.title),data.titleZh?el('h2',{},data.titleZh):null,
    el('div',{class:'reader-meta'},el('span',{},`${data.wordCount.toLocaleString()} 词`),el('span',{},`约 ${Math.max(1,Math.ceil(data.wordCount/220))} 分钟`),
      el('span',{},`${data.article.paragraphs.length} 段`)),
    data.sourceUrl?el('a',{class:'duplicate-source',href:data.sourceUrl,target:'_blank',rel:'noopener noreferrer'},data.transcriptType==='machine'?'机器转写 · 官方音频 ↗':'官方 Transcript ↗'):null,
    data.summaryZh?el('details',{class:'reader-summary'},el('summary',{},data.excerpted?'整期摘要 · 全文分段摘录':'文章摘要'),el('p',{},data.summaryZh)):null),
    el('p',{class:'touch-reading-help',id:'touch-reading-help'}),selection,body,remoteProgress);
  view.replaceChildren(article);window.scrollTo(0,0);
  installVocabHover(reader,article);
  installTouchReading(reader,body,pointToggle);
  document.addEventListener('selectionchange',reader.selectionHandler=()=>{if(state.reader===reader)selectionBar(reader);});
  window.addEventListener('resize',reader.selectionResize=()=>{positionSelectionBar(reader);refreshVocabHighlightWindow(reader);});
  window.visualViewport?.addEventListener('resize',reader.selectionResize);
  window.visualViewport?.addEventListener('scroll',reader.selectionResize);
  find.oninput=()=>findArticle(reader,find.value);
  const explicitPosition=Number.isInteger(startParagraph)&&startParagraph>=-1&&startParagraph<data.article.paragraphs.length;
  const paragraph=explicitPosition?startParagraph:data.history&&!data.history.atStart?Math.min(data.history.paragraphIndex,data.article.paragraphs.length-1):null;
  if(paragraph!==null&&paragraph>=0) {
    const node=reader.paragraphNodes[paragraph];
    window.scrollTo({top:window.scrollY+node.getBoundingClientRect().top-tools.offsetHeight-8,behavior:'instant'});
    if(explicitPosition)node.classList.add('source-target');
  }
  reader.ready=true;
  readerDiagnostics.event('page.reading');
  startReadingClock(reader,explicitPosition||data.history&&!data.history.atStart?currentPosition(reader):{paragraphIndex:0,paragraphOffset:0});
  updateReaderProgress(reader);
  readerScroll=()=>{
    if(state.reader!==reader)return;
    trackReadingScroll(reader);
    if(!progressFrame)progressFrame=requestAnimationFrame(()=>{progressFrame=null;updateReaderProgress(reader);positionSelectionBar(reader);refreshVocabHighlightWindow(reader);});
    if(reader.restoringProgress)return;
    progressStatus(reader,'阅读中');clearTimeout(progressTimer);progressTimer=setTimeout(()=>saveProgress(),850);
  };
  window.addEventListener('scroll',readerScroll,{passive:true});
  // Record this article in recent reading even if the user stays at its beginning.
  saveProgress();
  refreshRemoteProgress(reader);
  await loadVocab(reader);
}
function resizeReader(reader,delta){reader.hoverHide?.();reader.fontSize=Math.max(16,Math.min(30,reader.fontSize+delta));$('#reader-body').style.setProperty('--reading-size',reader.fontSize+'px');localStorage.setItem('kandu-font',reader.fontSize);updateReaderProgress(reader);refreshVocabHighlightWindow(reader);}
function findArticle(reader,query) {
  reader.hoverHide?.();
  clearReaderSelection(reader);
  let count=0;const needle=query.toLocaleLowerCase();
  reader.article.paragraphs.forEach((text,i)=>{
    const p=$('#para-'+i+' p');p.replaceChildren();
    if(!needle){p.textContent=text;return;}
    const lower=text.toLocaleLowerCase();let cursor=0,index=lower.indexOf(needle);
    while(index>=0){p.append(text.slice(cursor,index),el('mark',{},text.slice(index,index+needle.length)));cursor=index+needle.length;count++;index=lower.indexOf(needle,cursor);}
    p.append(text.slice(cursor));
  });$('#find-count').textContent=query?`${count} 处匹配`:'';
  updateVocabHighlights(reader);
}
async function loadVocab(reader,{fresh=false}={}) {
  if(!fresh&&reader.vocabLoading)return reader.vocabLoading;
  const pending=(async()=>{
    const response=await api(baseFor(reader)+'/vocab',{fresh,onUpdate:value=>applyVocab(reader,value)});
    applyVocab(reader,response);
  })();
  reader.vocabLoading=pending;
  try{await pending;}finally{if(reader.vocabLoading===pending)reader.vocabLoading=null;}
}
function applyVocab(reader,response){
  if(state.reader!==reader)return;
  if(response.contentVersion&&reader.contentVersion&&response.contentVersion!==reader.contentVersion){cacheNotice('文章正文已更新，刷新后查看新版正文与词表。');return;}
  reader.vocabLoadedAt=Date.now();
  const signature=JSON.stringify(response);
  if(reader.vocabSignature===signature)return;
  reader.vocabSignature=signature;
  reader.vocab=response;
  indexVocabHover(reader);
  updateVocabHighlights(reader);
  const count=response.vocab.titleEntries.length+response.vocab.paragraphs.reduce((n,p)=>n+p.entries.length,0);
  $('#vocab-button').textContent=!response.generated?'生成生词表':response.missing.length?`补缺生词表 · ${response.missing.length} 段`:`生词表 ${count}`;
  const sections=new Map(response.vocab.paragraphs.map(p=>[p.index,p.entries])),missing=new Set(response.missing);
  for(let i=0;i<reader.article.paragraphs.length;i++) {
    const entries=sections.get(i)||[];
    $('#badge-'+i).textContent=missing.has(i)?`本段生词 · 待生成${entries.length?' · 已有 '+entries.length+' 项':''}`:`词 ${entries.length} · 本段生词`;
  }
}
function sourceNode(source) {
  if(!source||typeof source!=='object'||!source.articleTitle&&!source.bookTitle) {
    return el('p',{class:'word-source-empty'},'未记录文章来源 · 手动添加或早期收藏');
  }
  const title=source.articleTitle||source.bookTitle;
  const canOpen=typeof source.bookId==='string'&&Number.isInteger(source.articleIndex)&&source.articleIndex>=0;
  const paragraph=Number.isInteger(source.paragraph)?source.paragraph:null;
  const heading=canOpen?el('a',{class:'word-source-link',href:linkFor(source.bookId,source.articleIndex,paragraph),
    onclick:()=>{closeSheet();}},title+' ↗'):el('span',{class:'word-source-link'},title);
  const time=Number(source.recordedAt);
  const when=Number.isFinite(time)&&time>0?new Date(time):null;
  const location=paragraph===-1?'文章标题':paragraph===null?'文章收藏':`第 ${paragraph+1} 段`;
  return el('div',{class:'word-source'},el('div',{class:'word-source-heading'},el('span',{},'最近来源'),
    when?el('time',{datetime:when.toISOString()},when.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})):null),
    heading,el('div',{class:'word-source-meta'},[source.bookTitle,location].filter(Boolean).join(' · ')),
    source.context?el('p',{class:'word-source-context',title:source.context},source.context):null,
    source.contextMeaning?contextMeaningNode(source.contextMeaning,true):null);
}
function entryNode(entry,onSave,source=null) {
  const collect=button(entry.inWordbook?'编辑收藏':'＋ 加入生词本',action(async()=>{
    if(entry.inWordbook){await editWord(entry.wordbookWord||entry.word);return;}
    await collectVocabEntry(entry,source);
    collect.textContent='编辑收藏';toast('已加入个人生词本');if(onSave)await onSave();
  }));
  return el('div',{class:'vocab-entry'},el('div',{class:'entry-top'},el('div',{},el('span',{class:'vocab-word'},entry.word),
      el('span',{class:'phonetic'},[entry.phonetic?'/'+phoneticText(entry.phonetic).replaceAll('/','')+'/':'',entry.pos||''].filter(Boolean).join('  '))),collect),
    entry.senseSource==='wordbook'?el('small',{class:'muted'},'个人收藏释义'):entry.senseSource==='dictionary'?el('small',{class:'muted'},'本地词典释义 · 可补充本文含义'):entry.senseSource==='phrase_rule'?el('small',{class:'muted'},'本地短语提示 · 可补充本文含义'):null,
    el('p',{class:'entry-sense'},entry.sense||''),entry.inText?el('p',{class:'quote'},entry.inText):null,
    entry.root?el('p',{class:'entry-root'},entry.root):null,entry.note?el('p',{class:'entry-root'},'笔记 · '+entry.note):null);
}
async function collectVocabEntry(entry,source=null){
  const value={...entry,word:entry.wordbookWord||entry.word};
  const result=source?await api(`/books/${encodeURIComponent(source.bookId)}/articles/${source.index}/collect`,
    {method:'POST',data:{entry:value,paragraph:source.paragraph}}):await api('/wordbook',{method:'POST',data:value});
  entry.inWordbook=true;entry.wordbookWord=result.word.word;
  return result.word;
}
async function openVocab(paragraph) {
  const reader=state.reader;if(!reader)return;
  if(!reader.vocab){
    const sheet=showSheet('生词与短语',el('p',{class:'muted',role:'status'},'正在读取已有词表…'));
    try{await loadVocab(reader);}catch(error){
      if(sheet===state.sheet)$('#sheet-content').replaceChildren(el('p',{class:'error'},error.message),button('重试',action(()=>openVocab(paragraph))));
      return;
    }
    if(state.reader!==reader||sheet!==state.sheet)return;
    if(!reader.vocab){$('#sheet-content').replaceChildren(el('p',{},'正文版本已更新，请刷新文章后再打开词表。'));return;}
  }else if(Date.now()-reader.vocabLoadedAt>30_000){
    // Render from memory first. Validation must never delay opening a paragraph,
    // even when IndexedDB is busy or the server is reached over a slow tunnel.
    reader.vocabLoadedAt=Date.now();
    setTimeout(()=>{if(state.reader===reader)loadVocab(reader).catch(()=>{});},0);
  }
  // Toolbar starts full generation directly for ungenerated/partial article vocabulary.
  if(paragraph===null&&(!reader.vocab.generated||reader.vocab.missing.length)) {
    await generateReaderVocab(reader,null);return;
  }
  await vocabSheet(reader,paragraph);
}
async function generateReaderVocab(reader,paragraph,request={}) {
  const output=el('div',{},el('p',{class:'muted'},'正在生成生词与短语…'));
  const sheet=showSheet('生词与短语',output,{reader,paragraph});
  const failure=message=>{if(sheet!==state.sheet)return;output.replaceChildren(el('p',{class:'error'},message));finishSheetWait(sheet);};
  try {
    await runJob(baseFor(reader)+'/generate-vocab',request,async job=>{
      if(state.reader!==reader)return;
      if(job.state!=='done'){failure(job.error||'生成已停止，可再次补缺');return;}
      try {
        await loadVocab(reader,{fresh:true});
        if(sheet===state.sheet&&state.reader===reader)await vocabSheet(reader,paragraph);
      }catch(error){failure('生词已生成，加载词表失败：'+error.message);}
    },job=>updateSheetWait(sheet,job.status),()=>failure('连接中断，服务器任务仍会保存结果。可稍后重新打开生词表。'));
  }catch(error){failure(error.message);}
}
async function vocabSheet(reader,paragraph) {
  if(state.reader!==reader)return;
  const data=reader.vocab,body=el('div');
  const missing=paragraph===null?data.missing.length:data.missing.includes(paragraph);
  if(missing)body.append(el('p',{class:'notice'},paragraph===null?`全文还有 ${data.missing.length} 段待生成，当前只展示已有词条和个人收藏。`:'本段生词尚未生成，当前只展示已有词条和个人收藏。'));
  const actions=el('div',{class:'row'},button('生成 / 补缺全文生词',action(()=>generateReaderVocab(reader,paragraph)),'primary'),
    button('补充短语解释',action(()=>generateReaderVocab(reader,paragraph,{phrasesOnly:true,paragraph}))));body.append(actions);
  const models=data.vocab.generationStats?.modelsUsed;
  if(models?.length)body.append(el('p',{class:'muted generation-models'},'最近一次生成使用的 LLM：'+models.map(m=>m.name&&m.model&&m.name!==m.model?`${m.name}（${m.model}）`:m.name||m.model).join(' / ')));
  const search=el('input',{type:'search',class:'search',placeholder:'查找词条…','aria-label':'查找词条'}),list=el('div');
  body.append(el('div',{class:'filters'},search),list);
  function render(){
    list.replaceChildren();let total=0;
    const groups=[...(paragraph===null?[{index:-1,entries:data.vocab.titleEntries}]:[]),...data.vocab.paragraphs.filter(p=>paragraph===null||p.index===paragraph)];
    for(const group of groups){const entries=group.entries.filter(e=>e.word.toLowerCase().includes(search.value.toLowerCase()));if(!entries.length)continue;
      list.append(el('div',{class:'vocab-section'},group.index===-1?'标题生词':`第 ${group.index+1} 段 · ${entries.length} 项`));
      for(const entry of entries){list.append(entryNode(entry,()=>loadVocab(reader,{fresh:true}),{bookId:reader.bookId,index:reader.index,paragraph:group.index}));total++;}
    }
    if(paragraph===null&&data.vocab.idioms?.length){list.append(el('div',{class:'vocab-section'},'熟词僻义'));for(const idiom of data.vocab.idioms)if(idiom.word.toLowerCase().includes(search.value.toLowerCase())){list.append(entryNode({...idiom,sense:idiom.inText,root:'常见义 · '+idiom.common},null,{bookId:reader.bookId,index:reader.index,paragraph:null}));total++;}}
    if(!total)list.append(empty('当前没有可显示的词条',missing?'点击上方按钮生成词表。':'可以补充短语解释，或选中原文查词。'));
  }search.oninput=render;render();showSheet(paragraph===null?'本篇生词与短语':`第 ${paragraph+1} 段 · 生词与短语`,body);
}
async function lookupSelection(reader) {
  const cacheOwner=state.cacheIdentity;
  const chosen={...state.selection};if(!chosen.quote||!isLookupSelection(chosen.quote))return;
  const output=el('div',{},el('p',{class:'muted'},'正在查词…'));
  const sheet=showSheet('查词 · 本文含义',output,{reader,paragraph:chosen.paragraph,status:'正在查词…'});
  $('#selection-tools').hidden=true;
  const request={word:chosen.quote,paragraph:chosen.paragraph,start:chosen.start};
  const cacheKey='meaning:'+JSON.stringify([baseFor(reader),reader.contentVersion,state.modelRevision,request]);
  const saved=await ReadingCache.get(cacheKey);
  let response;
  try{response=saved?.value||await api(baseFor(reader)+'/lookup',{method:'POST',data:request,timeoutMs:60_000});}
  catch(error){if(sheet===state.sheet){output.replaceChildren(el('p',{class:'error'},error.message),button('重试查词',action(()=>{if(state.reader!==reader)return;state.selection={...chosen};return lookupSelection(reader);})));finishSheetWait(sheet);}return;}
  if(sheet!==state.sheet)return;
  const context=el('section',{class:'lookup-context','aria-live':'polite'});
  const details=el('details',{class:'lookup-dictionary'},el('summary',{},'词典 / 个人释义 · 已加入个人生词本'),
    entryNode({...response.saved,inWordbook:true,senseSource:'wordbook'}));
  output.replaceChildren(el('div',{class:'lookup-word'},el('strong',{},chosen.quote),el('span',{class:'phonetic'},phoneticText(response.saved.phonetic))),
    context,details,sourceNode({...response.saved.source,contextMeaning:null}));
  const refreshVocab=()=>{if(state.reader===reader)return loadVocab(reader,{fresh:true});};
  const explain=async()=>{
    context.replaceChildren(el('p',{class:'muted'},'AI 正在结合当前句子与段落解释…'));
    waitForSheet(sheet,reader,chosen.paragraph,'AI 正在结合本文解释词义…');
    try {
      await runJob(baseFor(reader)+'/lookup-context',{...request,savedWord:response.saved.word},async job=>{
        if(job.state==='done'&&state.csrf&&cacheOwner===state.cacheIdentity)await ReadingCache.put(cacheKey,{...response,contextMeaning:job.result.meaning},{group:baseFor(reader)});
        if(sheet!==state.sheet)return;
        if(job.state==='done'){context.replaceChildren(contextMeaningNode(job.result.meaning));finishSheetWait(sheet);await refreshVocab();}
        else showFailure(job.error||'本文解释未完成');
      },job=>{if(sheet===state.sheet&&job.state!=='done'&&$('p.muted',context)){$('p.muted',context).textContent=job.status;updateSheetWait(sheet,job.status);}},()=>{if(sheet===state.sheet)showFailure('连接中断，服务器仍会保存结果，请稍后重试。');});
    }catch(error){if(sheet===state.sheet)showFailure(error.message);}
  };
  const showFailure=message=>{details.open=true;context.replaceChildren(el('p',{class:'muted'},'本文含义暂未生成：'+message),button('重试本文解释',action(explain)));finishSheetWait(sheet);};
  if(response.contextMeaning){context.append(contextMeaningNode(response.contextMeaning));finishSheetWait(sheet);}
  else if(response.canExplain)await explain();
  else {details.open=true;context.append(el('p',{class:'muted'},'配置 LLM 后，可结合本文语境解释词义。'),el('a',{href:'#/settings'},'前往设置 →'));finishSheetWait(sheet);}
  if(!saved){if(response.contextMeaning&&state.csrf&&cacheOwner===state.cacheIdentity)await ReadingCache.put(cacheKey,response,{group:baseFor(reader)});await refreshVocab();}
  else{
    // Showing a cached explanation is instant; collection/source updates still
    // happen on the server and are never falsely reported as a new offline save.
    $('summary',details).textContent='词典 / 个人释义 · 已有收藏，正在核对';
    api(baseFor(reader)+'/lookup',{method:'POST',data:request}).then(async value=>{
      if(state.csrf&&cacheOwner===state.cacheIdentity)await ReadingCache.put(cacheKey,value,{group:baseFor(reader)});
      if(sheet===state.sheet)$('summary',details).textContent='词典 / 个人释义 · 已加入个人生词本';
      await refreshVocab();
    }).catch(()=>{if(sheet===state.sheet)$('summary',details).textContent='本机缓存 · 收藏与来源暂未更新';});
  }
}
function contextMeaningNode(meaning,compact=false) {
  return el('section',{class:'context-meaning'+(compact?' compact':'')},
    el('div',{class:'context-meaning-heading'},el('span',{},'AI · 本文含义'),meaning.pos?el('small',{},meaning.pos):null),
    el('p',{class:'context-sense'},meaning.sense),el('p',{class:'context-explanation'},meaning.explanation),
    !compact&&meaning.sentence?el('p',{class:'quote'},meaning.sentence):null,
    !compact&&meaning.translation?el('p',{class:'context-translation'},meaning.translation):null);
}
async function analysisHistorySheet(reader) {
  const owner=state.cacheIdentity;
  const output=el('div',{class:'analysis-history'},el('p',{class:'muted',role:'status'},'正在读取讲解记录…'));
  const sheet=showSheet('本篇句子讲解记录',output);
  const active=()=>sheet===state.sheet&&state.reader===reader;
  async function read(suffix='',immutable=false) {
    const path=baseFor(reader)+'/analysis-history'+suffix;
    const key='analysis-history:'+JSON.stringify([baseFor(reader),reader.contentVersion,suffix]);
    const cached=await ReadingCache.get(key);
    if(cached&&(immutable||navigator.onLine===false))return {value:cached.value,offline:!immutable};
    try {
      const value=await api(path);
      if(state.csrf&&owner===state.cacheIdentity)
        Promise.resolve().then(()=>ReadingCache.put(key,value,{group:baseFor(reader)})).catch(()=>{});
      return {value};
    }catch(error){if(cached)return {value:cached.value,offline:true};throw error;}
  }
  async function load() {
    try {
      const response=await read();if(!active())return;
      const rows=response.value.records||[],groups=new Map();
      for(const row of rows){const key=JSON.stringify([row.paragraph,row.start,row.sentence]);
        if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
      const search=el('input',{type:'search',placeholder:'查找解析过的句子…','aria-label':'搜索句子讲解记录'});
      const filter=el('select',{'aria-label':'筛选讲解记录'},el('option',{value:'all'},'全部讲解'),el('option',{value:'deep'},'含深度复核'));
      const count=el('p',{class:'muted analysis-history-count',role:'status'}),list=el('div',{class:'analysis-history-list'});
      output.replaceChildren(el('p',{class:'muted'},'按句子保存普通讲解和深度复核的成功结果，查看记录不会调用 AI。'),
        ...(response.offline?[el('p',{class:'muted'},'当前显示本机已缓存的记录，联网后重新打开可获取最新记录。')]:[]),
        el('div',{class:'analysis-history-tools'},search,filter),count,list);
      function render() {
        const query=search.value.trim().toLowerCase();let shown=0;
        list.replaceChildren();
        for(const versions of groups.values()) {
          const latest=versions[0];
          if(query&&!latest.sentence.toLowerCase().includes(query)||filter.value==='deep'&&!versions.some(row=>row.mode==='deep'))continue;
          shown++;
          const details=el('details',{class:'analysis-history-item'});
          const summary=el('summary',{},el('span',{class:'analysis-history-sentence'},latest.sentence),
            el('small',{},`第 ${latest.paragraph+1} 段 · ${versions.length} 个结果${versions.some(row=>row.mode==='deep')?' · 含深度复核':''}`));
          const body=el('div',{class:'analysis-history-body'}),result=el('div'),info=el('p',{class:'muted analysis-history-meta'});
          const choices=el('div',{class:'analysis-history-versions',role:'group','aria-label':'选择讲解版本'});
          let selected=null,loaded=false;
          async function select(row) {
            selected=row.id;loaded=true;
            for(const child of choices.children)child.setAttribute('aria-pressed',String(child.dataset.id===selected));
            result.replaceChildren(el('p',{class:'muted',role:'status'},'正在读取已保存的结果…'));
            info.textContent=[row.model?.name,row.model?.model,row.imported?'从旧缓存补入':''].filter(Boolean).join(' · ');
            try {
              const {value}=await read('/'+encodeURIComponent(row.id),true);
              if(active()&&selected===row.id)renderAnalysis(result,value.result,null,{bookId:reader.bookId,index:reader.index,paragraph:row.paragraph});
            }catch(error){if(active()&&selected===row.id)result.replaceChildren(el('p',{class:'error'},error.message),button('重试',()=>select(row)));}
          }
          for(const row of versions){const choice=button((row.mode==='deep'?'深度复核':'普通讲解')+' · '+new Date(row.createdAt).toLocaleString(),()=>select(row));
            choice.dataset.id=row.id;choice.setAttribute('aria-pressed','false');choices.append(choice);}
          body.append(choices,info,el('a',{href:linkFor(reader.bookId,reader.index,latest.paragraph),onclick:()=>closeSheet()},`查看原文第 ${latest.paragraph+1} 段 ↗`),result);
          details.append(summary,body);details.addEventListener('toggle',()=>{if(details.open&&!loaded)select(latest);});list.append(details);
        }
        count.textContent=`共 ${groups.size} 个句子 · ${rows.length} 个结果${shown!==groups.size?` · 显示 ${shown} 个句子`:''}`;
        if(!shown)list.append(el('p',{class:'empty'},rows.length?'没有符合条件的句子。':'本篇还没有已保存的句子讲解。双击正文中的句子完成讲解后，可在这里回看。'));
      }
      search.addEventListener('input',render);filter.addEventListener('change',render);render();
    }catch(error){if(active())output.replaceChildren(el('p',{class:'error'},error.message),button('重试',()=>load()));}
  }
  await load();
}

async function analyzeSelection(reader) {
  const cacheOwner=state.cacheIdentity;
  const chosen={...state.selection};if(!chosen.quote)return;
  const diagnostic=readerDiagnostics.start();
  const source={bookId:reader.bookId,index:reader.index,paragraph:chosen.paragraph};
  const status=el('p',{class:'muted analysis-status',role:'status'},'正在准备句子讲解…');
  const result=el('div',{},el('p',{class:'quote'},chosen.quote));
  const preview=el('section',{class:'analysis-preview'});preview.hidden=true;
  let busy=true,hasResult=false,signature='';
  const again=button('重新讲解',action(()=>request(false)));
  const review=button('深度复核',action(()=>request(true)));
  const controls=el('div',{class:'analysis-actions'},again,review);
  const setBusy=value=>{busy=value;again.disabled=value;review.disabled=value;};setBusy(true);
  const output=el('div',{},controls,el('p',{class:'analysis-help muted'},'深度复核会重新核对。思考强度以模型设置为准；沿用默认时，DeepSeek 普通讲解关闭思考，深度复核使用 medium。'),status,result,preview);
  const sheet=showSheet('句子讲解',output,{reader,paragraph:chosen.paragraph,status:'正在准备句子讲解…'});
  const cacheKey='analysis:'+JSON.stringify([3,baseFor(reader),reader.contentVersion,state.modelRevision,chosen.paragraph,chosen.start??null,chosen.quote]);
  const clearPreview=()=>{preview.hidden=true;preview.replaceChildren();signature='';
    if(sheet===state.sheet&&state.sheetWait)$('.sheet-wait-preview',state.sheetWait.card)?.remove();};
  const failure=message=>{diagnostic.step('failure');if(sheet!==state.sheet)return;
    clearPreview();if(!hasResult)result.replaceChildren(el('p',{class:'quote'},chosen.quote));
    setBusy(false);status.className='analysis-status error';
    status.textContent=message+(hasResult?'；已有讲解已保留。':'');finishSheetWait(sheet);};
  async function request(deep=false,force=true) {
    if(sheet!==state.sheet||state.reader!==reader||busy)return;
    setBusy(true);clearPreview();status.className='muted analysis-status';
    status.textContent=deep?'正在请求深度复核…':'正在请求句子讲解…';
    waitForSheet(sheet,reader,chosen.paragraph,status.textContent);
    try {
    diagnostic.step('submit');
    const jobId=await runJob(baseFor(reader)+'/analyze',{sentence:chosen.quote,paragraph:chosen.paragraph,start:chosen.start,force,deep},async job=>{
      if(sheet===state.sheet){
        if(job.state!=='done'||!job.result||job.result.partial){failure(job.error||'未能完成讲解');return;}
        diagnostic.step('render');renderAnalysis(result,job.result,chosen.quote,source);hasResult=true;
        clearPreview();setBusy(false);status.textContent=deep?'深度复核完成':'讲解已完成';
        finishSheetWait(sheet);diagnostic.step('rendered');
      }
      // Server already saved the explanation. A delayed local cache must not
      // prevent showing it or keep this job's completion callbacks pending.
      if(job.state==='done'&&job.result&&!job.result.partial&&state.csrf&&cacheOwner===state.cacheIdentity){
        diagnostic.step('cache-write');
        Promise.resolve().then(()=>ReadingCache.put(cacheKey,job.result,{group:baseFor(reader)}))
          .then(()=>diagnostic.step('cache-saved')).catch(error=>diagnostic.error(error));
      }
    },job=>{
      diagnostic.poll(job);if(sheet!==state.sheet||job.state!=='running'&&job.state!=='queued')return;
      status.textContent=job.status;updateSheetWait(sheet,job.status);
      if(!job.partial)return;
      const next=JSON.stringify(job.partial);if(next===signature)return;signature=next;
      const hasPreview=Boolean(job.partial.context||job.partial.translation||job.partial.grammarComponents?.length);
      if(!hasPreview){preview.hidden=true;preview.replaceChildren();if(!hasResult)result.replaceChildren(el('p',{class:'quote'},chosen.quote));}
      else if(hasResult){preview.hidden=false;renderAnalysis(preview,job.partial,null,source);preview.prepend(el('h3',{},'新讲解 · 生成中，尚未替换原结果'));}
      else renderAnalysis(result,job.partial,chosen.quote,source);
      const card=state.sheetWait?.card;if(!card)return;
      let snippet=$('.sheet-wait-preview',card);
      const text=job.partial.translation||job.partial.context||'';
      if(text){if(!snippet){snippet=el('p',{class:'sheet-wait-preview'});$('.sheet-wait-footer',card).before(snippet);}snippet.textContent=text;}
      else snippet?.remove();
      positionSheetWait();
    },
      ()=>failure('连接中断，服务器仍会保存结果。可稍后重新打开句子讲解。'));
    diagnostic.step('accepted',{job:jobId});
    }catch(error){diagnostic.error(error);failure(error.message);}
  }
  diagnostic.step('cache-read');
  const cached=await ReadingCache.get(cacheKey);
  diagnostic.step('cache-ready');
  if(sheet!==state.sheet)return;
  setBusy(false);
  if(cached&&!cached.value.partial){diagnostic.step('render');renderAnalysis(result,cached.value,chosen.quote,source);hasResult=true;
    status.textContent='已保存的讲解 · 可重新讲解或深度复核';finishSheetWait(sheet);diagnostic.step('rendered');return;}
  await request(false,false);
}
function renderAnalysis(output,data,sentence,source=null) {
  output.replaceChildren(...(sentence?[el('div',{class:'analysis-sentence'},sentence)]:[]));
  for(const [key,title]of [['context','语境与含义'],['translation','参考译文']])if(data[key])output.append(el('section',{class:'analysis-block'},el('h3',{},title),el('p',{},data[key])));
  if(data.grammarComponents?.length){const section=el('section',{class:'analysis-block'},el('h3',{},'句子结构与语法'));
    const components=(nodes,depth=0)=>{for(const c of nodes){const row=el('div',{class:'analysis-component'},el('span',{},c.text),el('small',{},c.label));if(depth)row.classList.add('secondary');section.append(row);if(c.children)components(c.children,depth+1);}};
    components(data.grammarComponents);output.append(section);
  }else if(data.grammarDiagram)output.append(el('details',{},el('summary',{},'查看原语法图解'),el('pre',{},data.grammarDiagram)));
  for(const point of data.grammarPoints||[])output.append(el('section',{class:'analysis-block'},el('h3',{},point.title),el('p',{},point.text)));
  if(data.vocab?.length){output.append(el('div',{class:'vocab-section'},'句中词汇'));for(const entry of data.vocab)output.append(entryNode(entry,null,source));}
}

async function discussionSheet(reader,selection=null) {
  const data=await api(baseFor(reader)+'/discussion');
  if(state.reader!==reader)return;
  const messages=el('div',{class:'discussion-list'}),status=el('span',{class:'muted'});
  const messageNode=(m)=>el('div',{class:'message '+m.role},el('small',{},m.role==='user'?'你':'刊读 AI'),
    m.quote?el('p',{class:'quote'},m.quote):null,el('div',{},m.content|| (m.status==='pending'?'等待回答…':'回答未完成')),m.error?el('p',{class:'error'},m.error):null);
  for(const message of data.messages)messages.append(messageNode(message));
  if(!data.messages.length)messages.append(el('p',{class:'muted'},'围绕作者观点、句意或背景提问。会话随文章保存，下次可继续。'));
  const input=el('textarea',{placeholder:'关于这篇文章，你想了解什么？','aria-label':'向 AI 提问',rows:3});
  const submit=el('button',{type:'submit',class:'primary'},'发送问题 →'),stop=button('停止回答',action(async()=>{if(jobId)await api('/jobs/'+jobId+'/stop',{method:'POST',data:{}});}));stop.hidden=true;
  const quote=selection?el('p',{class:'quote'},selection.quote):null;
  const form=el('form',{class:'discussion-input'},quote,input,el('div',{class:'row'},submit,stop,status));
  let jobId=null;
  const sheet=showSheet('与 AI 讨论',el('div',{},messages,form));
  messages.scrollTop=messages.scrollHeight;
  form.onsubmit=action(async event=>{
    event.preventDefault();const question=input.value.trim();if(!question||submit.disabled)return;
    submit.disabled=true;
    const user=messageNode({role:'user',content:question,quote:selection?.quote});
    const answer=el('div',{class:'message assistant'},el('small',{},'刊读 AI'),el('div',{class:'answer-text'},'等待回答…'));
    messages.append(user,answer);messages.scrollTop=messages.scrollHeight;
    waitForSheet(sheet,reader,selection?.paragraph,'正在提交问题…');
    const failure=message=>{if(sheet!==state.sheet)return;stop.hidden=true;submit.disabled=false;status.textContent=message;finishSheetWait(sheet);};
    try {
      jobId=await runJob(baseFor(reader)+'/discussion',{question,quote:selection?.quote||'',paragraph:selection?.paragraph},async job=>{
        if(sheet!==state.sheet)return;
        stop.hidden=true;submit.disabled=false;
        if(job.state==='error'){$('.answer-text',answer).textContent=job.text||job.error;status.textContent='回答未完成，可重新提问';}
        else status.textContent=job.state==='stopped'?'已停止，已收到的内容已保存':'会话已保存';
        finishSheetWait(sheet);
      },job=>{
        if(sheet!==state.sheet)return;
        status.textContent=job.status;
        updateSheetWait(sheet,job.status);
        if(job.text){$('.answer-text',answer).textContent=job.text;messages.scrollTop=messages.scrollHeight;}
      },()=>failure('连接中断，服务器仍会保存会话，请稍后重新打开。'));
      input.value='';stop.hidden=false;
    }catch(error){user.remove();answer.remove();submit.disabled=false;failure(error.message);}
  });
  input.onkeydown=event=>{if(event.ctrlKey&&event.key==='Enter'){event.preventDefault();form.requestSubmit();}};
}

async function wordbookPage(token) {
  const data=await api('/wordbook');if(token!==state.route)return;
  const search=el('input',{class:'search',type:'search',placeholder:'搜索单词、释义、来源…','aria-label':'搜索个人生词本'}),list=el('div',{class:'wordbook-list'});
  const render=()=>{const q=search.value.toLowerCase();const found=data.words.filter(w=>[w.word,w.sense,w.note,w.source?.articleTitle,w.source?.bookTitle,w.source?.context].join(' ').toLowerCase().includes(q));
    list.replaceChildren(...found.map(w=>{
      const entry=entryNode({...w,inWordbook:true});
      entry.append(sourceNode(w.source));
      $('.entry-top',entry).append(button('删除',action(async()=>{if(!confirm('从个人生词本删除 '+w.word+'？'))return;
        await api('/wordbook/'+encodeURIComponent(w.word),{method:'DELETE'});data.words=data.words.filter(v=>v.word!==w.word);render();toast('已删除');})));
      return entry;
    }));if(!found.length)list.append(empty('暂无词条','阅读时选中单词查词，会自动收藏到这里。'));
  };
  search.oninput=render;view.replaceChildren(heading('YOUR GROWING VOCABULARY','个人生词本',`${data.words.length} 个词条 · 各设备共用`,[button('＋ 添加词条',()=>editWord(),'primary')]),el('div',{class:'filters'},search),list);render();
}
async function editWord(word='') {
  let initial={word};if(word){const data=await api('/wordbook?q='+encodeURIComponent(word));initial=data.words.find(w=>w.word===word)||initial;}
  const fields={};const form=el('form',{class:'form-stack'});
  initial.phonetic=phoneticText(initial.phonetic);
  for(const [key,label]of [['word','单词 / 短语'],['phonetic','音标'],['pos','词性'],['sense','释义'],['root','词根 / 用法'],['note','个人笔记']]){
    const input=el(['sense','root','note'].includes(key)?'textarea':'input',{value:['sense','root','note'].includes(key)?null:initial[key]||'',required:key==='word'});
    if(input.tagName==='TEXTAREA')input.value=initial[key]||'';
    fields[key]=input;form.append(el('label',{},label,input));
  }
  if(word)form.append(sourceNode(initial.source));
  form.append(el('button',{type:'submit',class:'primary'},'保存词条'));
  form.onsubmit=action(async event=>{event.preventDefault();const data=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value]));
    if(word)data.original=word;await api('/wordbook',{method:'POST',data});closeSheet();toast('词条已保存');
    if(state.reader)await loadVocab(state.reader,{fresh:true});else if(location.hash==='#/wordbook')route();});
  showSheet(word?'编辑个人词条':'添加个人词条',form);
}

async function settingsPage(token) {
  const [data,sync,access]=await Promise.all([api('/preferences'),api('/reading-sync'),api('/settings/access')]);if(token!==state.route)return;
  const level=el('select',{},...Object.entries({cet4:'四级 CET-4',cet6:'六级 CET-6',toefl:'TOEFL',gre:'GRE'}).map(([k,v])=>el('option',{value:k},v)));level.value=data.vocabLevel;
  level.onchange=action(async()=>{await api('/preferences',{method:'POST',data:{vocabLevel:level.value}});toast('词汇水平已保存');});
  const modelPanels=el('div',{class:'settings-grid config-panels'});
  const installation=window.KanduPWA?.panel();state.pwaCleanup=()=>installation?.cleanup();
  view.replaceChildren(heading('MAKE IT YOURS','阅读设置','模型配置由独立密码保护，各设备共用阅读偏好'),
    el('section',{class:'panel'},el('h2',{},'阅读偏好'),el('label',{},'默认已掌握的词汇',level)),installation,modelPanels,readingCachePanel(),syncSettingsPanel(sync));
  if(!access.unlocked){
    const password=el('input',{type:'password',required:true,maxlength:200,autocomplete:'current-password','aria-label':'模型配置独立密码'});
    const error=el('p',{class:'error',role:'alert',hidden:true});
    const submit=el('button',{type:'submit',class:'primary',disabled:!access.configured},'解锁模型配置');
    const form=el('form',{class:'form-stack config-unlock-form'},el('label',{},'独立密码',password),error,submit);
    form.onsubmit=async event=>{
      event.preventDefault();submit.disabled=true;error.hidden=true;
      try {await api('/settings/unlock',{method:'POST',data:{password:password.value}});if(token===state.route)await route();}
      catch(failure){error.textContent=failure.message;error.hidden=false;}
      finally {password.value='';submit.disabled=false;}
    };
    modelPanels.append(el('section',{class:'panel config-locked'},el('h2',{},'模型配置已锁定'),
      el('p',{class:'muted'},access.configured?'查看、编辑和导入 LLM 配置需要独立密码，解锁有效期为 15 分钟。':'请先在服务器运行 tools/set_config_password.py 设置独立密码。'),form));
    return;
  }
  const settings=await api('/settings');if(token!==state.route)return;
  state.settingsTimer=setTimeout(()=>{if(token===state.route)route();},Math.max(0,access.expiresAt-Date.now())+100);
  const models=el('div');
  for(const item of settings.models)models.append(el('div',{class:'model-item'},el('div',{},item.name,el('small',{},item.provider+' · '+item.model+' · 思考：'+(THINKING_LABELS[item.thinkingLevel||'auto']||'沿用当前默认'))),
    el('div',{class:'model-actions'},button('编辑',()=>editModel(item)),
      button(item.name===settings.defaultModel?'默认模型':'设为默认',action(async()=>{await api('/settings',{method:'POST',data:{defaultModel:item.name}});route();}),item.name===settings.defaultModel?'secondary':''))));
  if(!settings.models.length)models.append(el('p',{class:'muted'},'尚未配置模型。已有的阅读结果仍可浏览。'));
  const name=el('input',{placeholder:'配置名称（可留空）'}),json=el('textarea',{placeholder:'粘贴完整 cc-switch / Claude Code / OpenAI 配置 JSON',rows:7,spellcheck:false,autocomplete:'off'});
  const thinking=thinkingSelect();
  const form=el('form',{class:'form-stack'},el('label',{},'名称',name),el('label',{},'配置 JSON',json),
    el('label',{},'思考强度',thinking),thinkingHelp(),
    el('small',{class:'muted'},'密钥只保存在服务器，不会回传到页面。'),el('button',{type:'submit',class:'primary'},'保存并设为默认'));
  form.onsubmit=action(async event=>{event.preventDefault();await api('/settings',{method:'POST',data:{name:name.value,configJson:json.value,thinkingLevel:thinking.value}});json.value='';toast('模型配置已保存');route();});
  modelPanels.append(el('section',{class:'panel'},el('h2',{},'模型配置'),
    el('p',{class:'muted'},'已临时解锁，到期后自动锁定。'),
    button('立即锁定模型配置',action(async()=>{await api('/settings/lock',{method:'POST',data:{}});route();})),models),
    el('section',{class:'panel'},el('h2',{},'导入模型配置'),form));
}

function readingCachePanel(){
  const details=el('p',{class:'muted'},'正在检查本机缓存…');
  const panel=el('section',{class:'panel'},el('h2',{},'本机阅读缓存'),details,
    el('p',{class:'muted'},'最多保存最近 20 篇文章及相关词表、讲解，容量上限 50 MB。优先显示本机内容，后台核对更新；缓存只属于当前浏览器。'),
    el('div',{class:'row'},button('立即同步阅读记录',action(async()=>{
      await ReadingSync.drain();await refresh();toast(ReadingSync.pending()?'还有记录等待同步':'阅读记录已同步');
    })),button('清空阅读缓存',action(async()=>{
      cacheEpoch++;await ReadingCache.clear();await refresh();toast('本机阅读缓存已清空，未同步记录和服务器数据保留');
    }))));
  async function refresh(){const info=await ReadingCache.info();
    details.textContent=`已缓存 ${info.articles} 篇 · ${(info.bytes/1024/1024).toFixed(1)} / 50 MB · ${ReadingSync.pending()} 条阅读记录待同步`+
      (info.persistent?'':' · 浏览器持久缓存不可用，当前使用临时缓存');}
  refresh();return panel;
}

function syncSettingsPanel(initial) {
  const status=el('p',{class:'muted','aria-live':'polite'});
  const devices=el('div',{class:'sync-devices'});
  const name=el('input',{placeholder:'例如：办公室电脑 Chrome',maxlength:80,autocomplete:'off','aria-label':'同步设备名称'});
  const output=el('div',{class:'form-stack',hidden:true});
  let issuedId=null;
  const formatTime=value=>value?new Date(value).toLocaleString():'暂无记录';
  const render=()=>{
    const items=initial.devices||[];
    status.textContent=items.length?`已启用 ${items.length} 个设备同步码。新增设备不会影响其他设备。`:'尚未开启插件阅读同步。';
    devices.replaceChildren(...items.map(device=>el('article',{class:'sync-device'},
      el('div',{class:'sync-device-info'},el('strong',{},device.name),
        el('span',{class:'count'},device.lastSyncAt?'已连接 · 最近成功同步：'+formatTime(device.lastSyncAt):'等待插件连接 · 尚无成功同步记录'),
        el('small',{class:'muted'},'创建：'+(device.createdAt?formatTime(device.createdAt):'旧版未记录')+
          (device.lastUploadAt?` · 最近上传：${device.lastBatchCount} 条（${formatTime(device.lastUploadAt)}）`:'')),
        device.legacy?el('small',{class:'muted'},'旧码继续有效，可能由多台设备共用；建议逐台改用独立同步码。'):null),
      button('停用此设备',action(async()=>{
        if(!confirm(`停用「${device.name}」的同步码？已上传的阅读记录会保留。`))return;
        await api('/reading-sync/'+encodeURIComponent(device.id),{method:'DELETE'});
        if(issuedId===device.id){output.replaceChildren();output.hidden=true;issuedId=null;}
        await refresh();toast('该设备同步码已停用');
      }))
    )));
  };
  async function refresh(){initial=await api('/reading-sync');render();}
  const form=el('form',{class:'sync-device-form'},el('label',{},'设备备注名称',name),
    el('button',{type:'submit',class:'primary'},'新增设备同步码'));
  form.onsubmit=action(async event=>{
    event.preventDefault();
    const submit=form.querySelector('button');submit.disabled=true;
    try{
      const {token,device}=await api('/reading-sync',{method:'POST',data:{name:name.value}});
      issuedId=device.id;name.value='';
      const server=el('input',{value:location.origin,readonly:true,'aria-label':'Web 同步地址'});
      const code=el('input',{value:token,readonly:true,'aria-label':'阅读同步码',autocomplete:'off',spellcheck:false});
      output.replaceChildren(el('p',{},`「${device.name}」的同步码仅此次显示，请复制到这台设备的插件设置。`),
        el('label',{},'Web 地址',server),el('label',{},'同步码',code),
        button('复制同步码',action(async()=>{await navigator.clipboard.writeText(token);toast('同步码已复制');})));
      output.hidden=false;await refresh();
    }finally{submit.disabled=false;}
  });
  const panel=el('section',{class:'panel sync-panel'},el('h2',{},'Chrome 插件阅读同步'),
    el('p',{class:'muted'},'把网页文章的标题、原文链接、总词数和完成时间汇总到已读统计。文章正文和模型密钥不会上传。'),status,
    el('p',{class:'muted'},'每台设备请使用独立同步码；列表按同步码区分设备，并不代表实时在线状态。忘记旧码可直接新增，已保存的同步码无法再次显示。'),
    form,output,el('div',{class:'row'},button('刷新设备列表',action(refresh)),
      button('停用全部同步码',action(async()=>{
        if(!initial.enabled)return;
        if(!confirm('停用全部设备同步码？所有插件都需要填写新码，已上传的阅读记录会保留。'))return;
        await api('/reading-sync',{method:'DELETE'});output.replaceChildren();output.hidden=true;issuedId=null;
        await refresh();toast('全部同步码已停用');
      }))),devices);
  render();return panel;
}

async function readingStatsPage(token) {
  const path='/reading-stats?days=365&timezoneOffset='+new Date().getTimezoneOffset();
  let data,chartPanel,analyticsSignature='',refreshing=null,refreshQueued=false;
  const controller=new AbortController();
  const search=el('input',{type:'search',class:'search',placeholder:'搜索标题、刊物或网站…','aria-label':'搜索已读文章'});
  const list=el('div',{class:'completed-list'}),count=el('span',{class:'count'});
  const render=()=>{
    const query=search.value.trim().toLocaleLowerCase();
    const found=data.articles.filter(a=>[a.title,...a.sources.map(s=>s.source)].join(' ').toLocaleLowerCase().includes(query));
    count.textContent=`${found.length} 篇`;
    list.replaceChildren(...found.map(a=>el('article',{class:'completed-card'},
      el('div',{class:'completed-heading'},el('h2',{},a.title),el('strong',{},a.wordCount?`${a.wordCount.toLocaleString()} 词`:'词数待补全')),
      el('div',{class:'completed-meta'},el('time',{datetime:new Date(a.readAt).toISOString()},new Date(a.readAt).toLocaleDateString()),
        el('span',{},a.sources.length>1?`${a.sources.length} 个出处 · 标题去重后计为 1 篇`:'已读文章'),
        el('span',{class:'article-reading-time'},a.timing.activeMs?`有效阅读 ${readingDuration(a.timing.activeMs)}`:'未计时'),
        el('span',{class:'article-reading-speed'},a.timing.wordsPerMinute!==null?`约 ${a.timing.wordsPerMinute} 词/分钟`:'速度样本不足')),
      a.timing.activeMs?el('div',{class:'count'},`计时期间约阅读 ${a.timing.measuredWords.toLocaleString()} 词；估算速度包含停留阅读时间，跳转及重复回滚不累计前进词数。`):null,
      el('div',{class:'completed-sources'},...a.sources.map(s=>el('a',s.kind==='chrome'?{href:s.url,target:'_blank',rel:'noopener noreferrer'}:
        {href:linkFor(s.bookId,s.articleIndex)},`${s.kind==='chrome'?'网页':'刊物'} · ${s.source}${s.kind==='chrome'?' ↗':' →'}`))))));
    if(!found.length)list.append(empty(query?'没有匹配的已读文章':'你的阅读积累，从这里开始',
      '读到文章结尾或标记为已读，即可加入；Chrome 网页文章也可以同步到这里。'));
  };
  search.oninput=render;
  const metrics=[['measured-words','累计实际阅读词数（估算）'],['words','已完成文章总词数'],
    ['articles','已读文章 · 按标题去重'],['active-time','有效阅读时长'],['speed','平均估算速度 · 按总时间加权'],
    ['active-days','计时阅读天数'],['streak','当前连续阅读']];
  const totals=el('div',{class:'reading-totals'},...metrics.map(([key,label])=>
    el('div',{},el('strong',{'data-stat':key},'—'),el('span',{},label))));
  const charts=el('div');
  const applyData=value=>{
    if(!value||token!==state.route||controller.signal.aborted)return;
    data=value;
    const analytics=data.analytics,total=analytics.totals;
    const values={'measured-words':(analytics.readingVolume?.totalWords??total.measuredWords).toLocaleString(),words:data.totalWords.toLocaleString(),
      articles:data.articleCount.toLocaleString(),'active-time':readingDuration(total.activeMs),
      speed:total.wordsPerMinute===null?'—':`${total.wordsPerMinute} 词/分`,
      'active-days':`${analytics.activeDays} 天`,streak:`${analytics.currentStreak} 天`};
    for(const [key,value]of Object.entries(values))totals.querySelector(`[data-stat="${key}"]`).textContent=value;
    const signature=JSON.stringify(analytics);
    if(signature!==analyticsSignature){
      const range=charts.querySelector('[aria-label="图表日期范围"]')?.value;
      const selectedWeek=charts.querySelector('[aria-label="选择阅读周"]')?.value;
      const sourceSelect=charts.querySelector('[aria-label="阅读来源统计范围"]');
      const sourceMode=sourceSelect&&!sourceSelect.options[0].disabled?sourceSelect.value:null;
      const expanded=charts.querySelector('.reading-measurement-notes')?.open;
      chartPanel?.cleanup();chartPanel=readingAnalyticsPanel(analytics);
      charts.replaceChildren(chartPanel);analyticsSignature=signature;
      if(range){const select=charts.querySelector('[aria-label="图表日期范围"]');select.value=range;select.dispatchEvent(new Event('change'));}
      if(selectedWeek){const select=charts.querySelector('[aria-label="选择阅读周"]');
        if([...select.options].some(option=>option.value===selectedWeek)){select.value=selectedWeek;select.dispatchEvent(new Event('change'));}}
      if(sourceMode){const select=charts.querySelector('[aria-label="阅读来源统计范围"]');
        if(!select.querySelector(`option[value="${sourceMode}"]`).disabled){select.value=sourceMode;select.dispatchEvent(new Event('change'));}}
      if(expanded)charts.querySelector('.reading-measurement-notes').open=true;
    }
    render();
  };
  // Show cached statistics immediately, then replace their values in place. Wait
  // for any older GET before fetching after an outbox acknowledgement, so a
  // pre-upload snapshot cannot leave the newly measured words invisible.
  const refresh=()=>{
    if(token!==state.route||controller.signal.aborted||ReadingSync.pending())return;
    if(refreshing){refreshQueued=true;return;}
    refreshing=(async()=>{
      await cacheRequests.get(path)?.catch(()=>{});
      if(token===state.route&&!controller.signal.aborted)applyData(await api(path,{fresh:true,onUpdate:applyData}));
    })().catch(()=>{}).finally(()=>{refreshing=null;if(refreshQueued){refreshQueued=false;refresh();}});
  };
  window.addEventListener('reading-synced',refresh,{signal:controller.signal});
  state.statsCleanup=()=>{controller.abort();chartPanel?.cleanup();};
  const initial=await api(path,{onUpdate:applyData});if(token!==state.route)return;
  view.replaceChildren(heading('YOUR READING JOURNEY','已读统计','看见每天的积累，也看见阅读节奏的变化。'),
    totals,
    el('p',{class:'count'},'累计实际阅读词数＝已完成文章全文词数＋未读完文章的计时阅读估算。完成后用全文替换部分阅读量，同标题去重；提前标记已读也按全文计算。阅读记录同步后自动更新。'),
    charts,el('div',{class:'filters'},search,count),list);
  applyData(initial);ReadingSync.drain().catch(()=>{});
}

const THINKING_LABELS={auto:'沿用当前默认',disabled:'关闭思考',low:'低 · low',medium:'中 · medium',high:'高 · high'};
function thinkingSelect(value='auto'){
  const select=el('select',{'aria-label':'思考强度'},...Object.entries(THINKING_LABELS).map(([key,label])=>el('option',{value:key},label)));
  select.value=value in THINKING_LABELS?value:'auto';return select;
}
function thinkingHelp(){
  return el('small',{class:'muted'},'默认保持现有行为：DeepSeek 的普通句子讲解、生词、查词和讨论关闭思考，深度复核使用 medium；其他请求沿用接口默认。主动选档后应用于此模型的所有 AI 请求，包括深度复核。支持程度取决于模型与接口；DeepSeek 将 medium 和 high 都映射为 high，low 为较低档。提高强度可能增加等待时间。已有结果不会自动重做，可点击重新讲解。');
}
function editModel(initial) {
  const name=el('input',{value:initial.name,required:true,maxlength:80,autocomplete:'off'});
  const provider=el('select',{'aria-label':'接口类型'},el('option',{value:'openai'},'OpenAI 兼容'),el('option',{value:'anthropic'},'Anthropic 兼容'));
  provider.value=initial.provider;
  const baseUrl=el('input',{type:'url',value:initial.baseUrl,required:true,maxlength:4000,spellcheck:false});
  const model=el('input',{value:initial.model,required:true,maxlength:200,spellcheck:false});
  const thinking=thinkingSelect(initial.thinkingLevel||'auto');
  const key=el('input',{type:'password',autocomplete:'new-password',spellcheck:false,maxlength:8192,
    required:!initial.hasApiKey,placeholder:initial.hasApiKey?'已保存，留空保留原密钥':'输入 API Key'});
  const submit=el('button',{type:'submit',class:'primary'},'保存模型配置');
  const error=el('p',{class:'error',role:'alert',hidden:true});
  const form=el('form',{class:'form-stack'},el('label',{},'配置名称',name),el('label',{},'接口类型',provider),
    el('label',{},'API 地址',baseUrl),el('label',{},'模型名称',model),el('label',{},'思考强度',thinking),thinkingHelp(),el('label',{},'API Key',key),
    el('small',{class:'muted'},'原密钥不会回传到页面。留空保留，填写新密钥则替换。'),error,
    el('div',{class:'row'},submit,button('取消',()=>closeSheet())));
  form.onsubmit=async event=>{
    event.preventDefault();submit.disabled=true;error.hidden=true;
    try {
      await api('/settings',{method:'POST',data:{originalName:initial.name,modelConfig:{name:name.value,
        provider:provider.value,baseUrl:baseUrl.value,model:model.value,thinkingLevel:thinking.value,apiKey:key.value}}});
      key.value='';closeSheet();toast('模型配置已更新');await route();
    } catch(failure) {error.textContent=failure.message;error.hidden=false;}
    finally {submit.disabled=false;}
  };
  showSheet('编辑模型配置',form);
}

async function route({refresh=false}={}) {
  state.pwaCleanup?.();state.pwaCleanup=null;
  clearTimeout(toastTimer);$('#toast').hidden=true;
  view.querySelectorAll('img').forEach(img=>img.coverObserver?.disconnect());
  state.reader?.touchCleanup?.();
  state.reader?.hoverCleanup?.();
  clearTimeout(state.settingsTimer);
  if(!state.csrf){showLogin();return;}
  state.statsCleanup?.();state.statsCleanup=null;
  if(state.reader){saveProgress(true);stopReadingClock(state.reader);document.removeEventListener('selectionchange',state.reader.selectionHandler);
    window.removeEventListener('resize',state.reader.selectionResize);
    window.visualViewport?.removeEventListener('resize',state.reader.selectionResize);
    window.visualViewport?.removeEventListener('scroll',state.reader.selectionResize);}
  clearTimeout(progressTimer);cancelAnimationFrame(progressFrame);progressFrame=null;if(readerScroll)window.removeEventListener('scroll',readerScroll);readerScroll=null;
  state.reader=null;state.selection=null;
  closeSheet();
  const token=++state.route;$('#navigation').hidden=false;
  state.forceReadingRefresh=refresh;
  const [path,query='']=(location.hash.slice(1)||'/library').split('?');
  const parts=path.split('/').filter(Boolean).map(decodeURIComponent);
  const requestedParagraph=new URLSearchParams(query).get('paragraph');
  const startParagraph=requestedParagraph!==null&&/^-?\d+$/.test(requestedParagraph)?Number(requestedParagraph):null;
  view.replaceChildren(el('div',{class:'loading'},'正在打开…'));window.scrollTo(0,0);
  try {
    if(parts[0]==='publication'&&parts[1])await publicationPage(parts[1],token);
    else if(parts[0]==='book'&&parts[1])await digestPage(parts[1],token);
    else if(parts[0]==='read'&&parts[1]&&/^\d+$/.test(parts[2]))await readerPage(parts[1],Number(parts[2]),token,startParagraph);
    else if(parts[0]==='wordbook')await wordbookPage(token);
    else if(parts[0]==='settings')await settingsPage(token);
    else if(parts[0]==='reading-stats')await readingStatsPage(token);
    else await library(token);
  }catch(error){if(token===state.route&&state.csrf)view.replaceChildren(empty('暂时无法打开',error.message),button('重试',()=>route({refresh:true}),'primary'));}
  finally{if(token===state.route)state.forceReadingRefresh=false;}
}
window.addEventListener('hashchange',route);
window.addEventListener('pagehide',()=>{readingClockTick();flushReadingClock(state.reader,true);saveProgress(true);});
document.addEventListener('visibilitychange',()=>{readingClockTick();if(document.hidden){flushReadingClock(state.reader,true);saveProgress(true);}else{if(state.reader?.clock)state.reader.clock.lastInteraction=performance.now();refreshRemoteProgress();}});
window.addEventListener('focus',()=>refreshRemoteProgress());
window.addEventListener('pageshow',()=>refreshRemoteProgress());
async function preparePwaReload(){
  if(state.activeJobs.size)throw new Error('有 AI 或导入任务正在运行，请等结果保存后再更新。');
  readingClockTick();saveProgress(true);
  try{await flushReadingClock();await ReadingSync.drain();}
  catch{throw new Error('阅读记录尚未同步，请联网同步完成后再更新。');}
  if(ReadingSync.pending())throw new Error('阅读记录尚未同步，请联网同步完成后再更新。');
}
let startupPending=false,startupFailed=false;
async function startApplication(){
  if(startupPending)return;
  startupPending=true;
  try{
    const session=await api('/session');startupFailed=false;
    if(session.authenticated){state.csrf=session.csrf;await initReadingStorage(session);await route();}
    else{ReadingSync.reset();await ReadingCache.init('');await ReadingCache.clear();showLogin();}
  }catch(error){
    startupFailed=true;
    view.replaceChildren(empty(navigator.onLine===false?'当前离线':'暂时无法连接书库',
      '请联网确认登录后继续阅读。已保存的阅读缓存和待同步记录仍保留在本机。'),
      button('重试连接',()=>startApplication(),'primary'));
  }finally{startupPending=false;}
}
window.addEventListener('online',()=>{if(startupFailed)startApplication();});
startApplication();
