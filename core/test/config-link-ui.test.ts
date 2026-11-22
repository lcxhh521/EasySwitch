import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const source = readFileSync(new URL("../../web/config-link.js",import.meta.url),"utf8");
const SAMPLE = "magpie://import?name=Sample&chat=https%3A%2F%2Fexample.invalid&key=fixture-no-display";
const RESPONSE = {previewId:"t1",name:"<Sample>",models:["demo"],endpoints:[{protocol:"chat",url:"https://example.invalid"}],keyIncluded:true};
function deferred<T>() {
  let resolve!: (value:T) => void;
  const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};
}
function fixture() {
  type Handler = (event: unknown) => Promise<void> | void;
  const events = new Map<string, Handler>(), requests: Array<{method:string;path:string;body:unknown}> = [], focus:string[] = [];
  let response: (path:string) => unknown = () => ({});
  let renders=0, refreshes=0;
  const ctx=createContext({
    document:{addEventListener:(name:string,handler:Handler)=>events.set(name,handler),querySelector:(selector:string)=>({focus:()=>focus.push(selector)})},
    render:()=>{renders++;}, refresh:async()=>{refreshes++;},
    call:async(method:string,path:string,body:unknown)=>{requests.push({method,path,body:structuredClone(body)});return response(path);},
    esc:(input:string)=>input.replaceAll("<","&lt;").replaceAll(">","&gt;"),
  });
  runInContext(source,ctx);
  function run(expression:string):unknown { return runInContext(expression,ctx); }
  const dispatch = (event:string, selector:string, val?:{value:string}) => events.get(event)?.({
    target:{matches:(s:string)=>s===selector,closest:(s:string)=>s===selector,querySelector:()=>val},
    preventDefault(){},stopImmediatePropagation(){},
  });
  return {run,requests,focus,dispatch,renderCount:()=>renders,refreshCount:()=>refreshes,
    respond:(f:(path:string)=>unknown)=>{response=f;},html:()=>String(run("configLinkCard()"))};
}
test("no action until explicit preview; masked paste is scrubbed, only redacted preview is rendered, and repeated save is blocked", async()=>{
  const f=fixture();f.run("resetConfigLink(true)");
  assert.equal(f.requests.length,0);assert.match(f.html(),/type="password" data-config-link-value/);assert.doesNotMatch(f.html(),/href=|src=/);
  const input={value:SAMPLE}; f.respond(()=>RESPONSE);
  await f.dispatch("submit","[data-config-link-preview]",input);
  assert.equal(input.value,"");assert.equal(f.requests[0]!.path,"/api/config-link/preview");
  assert.match(f.html(),/&lt;Sample&gt;|example\.invalid/);assert.match(f.html(),/确认保存为关闭来源/);
  assert.doesNotMatch(f.html(),/fixture-no-display|magpie:\/\/|href=|src=/);
  const commit=deferred<{providerId:string}>();f.respond(()=>commit.promise);
  const pending=f.dispatch("submit","[data-config-link-confirm]");
  await f.dispatch("submit","[data-config-link-confirm]");
  assert.equal(f.requests.length,2);assert.equal(f.requests[1]!.path,"/api/config-link/commit");
  assert.equal(f.run("previewedLink"),"");
  commit.resolve({providerId:"link-made"});await pending;
  assert.equal(f.refreshCount(),1);assert.match(f.html(),/已保存为关闭来源/);assert.doesNotMatch(f.html(),/link-made|fixture-no-display/);
});
test("navigate while previewing: late result is revoked without reviving the panel or losing new content",async()=>{
  const f=fixture();f.run("resetConfigLink(true)");
  const preview=deferred<typeof RESPONSE>();f.respond(path=>path.endsWith("/preview")?preview.promise:{ok:true});
  const pending=f.dispatch("submit","[data-config-link-preview]",{value:SAMPLE});
  f.run("resetConfigLink(false);resetConfigLink(true)");
  const before=f.renderCount();preview.resolve(RESPONSE);await pending;
  assert.equal(f.renderCount(),before);assert.match(f.html(),/data-config-link-preview/);assert.doesNotMatch(f.html(),/Sample|example\.invalid/);
  assert.deepEqual(f.requests.map(r=>[r.path,r.path.endsWith("/cancel")?r.body:null]),[
    ["/api/config-link/preview",null],["/api/config-link/cancel",{previewId:"t1"}],
  ]);
  assert.equal(f.run("previewedLink"),"");
});
test("reset and failed confirmation dispose credential text; missing key waits for an explicit masked entry", async()=>{
  const f=fixture();f.run("resetConfigLink(true)");f.respond(()=>({...RESPONSE,keyIncluded:false}));
  await f.dispatch("submit","[data-config-link-preview]",{value:SAMPLE});
  assert.match(f.html(),/type="password" data-config-link-key/);assert.deepEqual(f.focus,["[data-config-link-key]"]);
  await f.dispatch("submit","[data-config-link-confirm]",{value:""});assert.equal(f.requests.length,1);
  const key={value:"fixture-separately-entered"};f.respond(path=>{if(path.endsWith("/commit")) throw Object.assign(new Error(key.value+" fixture-debug"),{status:409});return {ok:true};});
  await f.dispatch("submit","[data-config-link-confirm]",key);
  assert.equal(key.value,"");
  assert.deepEqual(f.requests[1]?.body,{previewId:"t1",link:SAMPLE,apiKey:"fixture-separately-entered"});
  assert.equal(f.requests[2]?.path,"/api/config-link/cancel");
  assert.match(f.html(),/预览已经失效/);assert.doesNotMatch(f.html(),/fixture-|example\.invalid/);
  f.respond(path=>path.endsWith("/preview")?RESPONSE:{ok:true});
  await f.dispatch("submit","[data-config-link-preview]",{value:SAMPLE});
  await f.dispatch("click","[data-config-link-start-over]");
  assert.match(f.html(),/data-config-link-preview/);assert.doesNotMatch(f.html(),/fixture-|example\.invalid/);
  assert.equal(f.requests.at(-1)?.path,"/api/config-link/cancel");assert.equal(f.run("previewedLink"),"");
});
test("preview failures never reprint pasted text or errors",async()=>{
  const f=fixture();f.run("resetConfigLink(true)");
  f.respond(()=>{throw Object.assign(new Error(SAMPLE),{status:400});});
  await f.dispatch("submit","[data-config-link-preview]",{value:SAMPLE});
  assert.match(f.html(),/格式或参数不支持/);assert.doesNotMatch(f.html(),/fixture-|magpie:\/\/|example\.invalid/);
});
