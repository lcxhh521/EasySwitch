import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfigLink, ConfigLinkError } from "../src/config-link-import.ts";
import { createEasySwitchServer } from "../src/server.ts";
import { Store } from "../src/store.ts";
import { sourceProtocols } from "../src/outbound.ts";
import { endpointUrl } from "../src/upstream.ts";

const FIXTURE_KEY = "fixture-link-key",
  CHAT = "https://example.invalid/v1",
  MESSAGES = "https://example.invalid/anthropic/v1";
function link(parameters: Record<string, string> = {name:"Local Fixture",chat:CHAT,key:FIXTURE_KEY,models:"demo-1,lab/demo-2"}, prefix = "magpie://import?") {
  return prefix + new URLSearchParams(parameters).toString();
}
test("both pasted forms parse signed-off names, explicit URLs and model order, without guessing presets", () => {
  for (const prefix of ["magpie://import?", "https://usemagpie.ai/import#"]) {
    const parsed = parseConfigLink(link({name:"本地 示例",chat:CHAT,responses:CHAT+"/",anthropic:MESSAGES,models:"lab/demo,demo",key:FIXTURE_KEY},prefix));
    assert.equal(parsed.name, "本地 示例");
    assert.deepEqual(parsed.models, ["lab/demo","demo"]);
    assert.deepEqual(parsed.endpoints, [
      {protocol:"chat",url:CHAT},{protocol:"responses",url:CHAT},{protocol:"messages",url:MESSAGES},
    ]);
  }
});
test("URL/protocol validation rejects ambiguity without echoing metadata or credentials", () => {
  const bad = [
    link({name:"X",preset:"deepseek",key:FIXTURE_KEY}), link({name:"X",chat:CHAT,icon:"https://image.invalid/logo"}),
    link({name:"X",chat:CHAT,id:"replace-a-provider"}), link({name:"X",chat:CHAT,catalog:"provider"}),
    link({name:"X",chat:CHAT,responses:"https://example.invalid/other"}),
    link({name:"X",chat:CHAT,anthropic:"https://other.invalid/v1"}),
    link({name:"X",chat:CHAT,anthropic:"http://127.0.0.1:8/v1"}),
    link({name:"X",chat:CHAT,anthropic:"https://example.invalid:777/v1"}),
    ...["https://user:secret@example.invalid/v1","https://example.invalid/v1?token=private","https://example.invalid/v1#secret",
      "http://example.invalid/v1","http://127.1/v1","https://example.invalid/p/%2e%2e/v1","https://example.invalid/../v1",
      "https://example.invalid/{project}/v1","https://example.invalid:invalid/v1","https://api.hyperbolic.xyz/v1","file:///tmp/config"].map(chat=>link({name:"X",chat})),
    link({name:"X",chat:CHAT,models:"m,m"}), link({name:"X",chat:CHAT,models:"m,,n"}),
    link({name:FIXTURE_KEY,chat:CHAT,key:FIXTURE_KEY}), link({name:"X",chat:CHAT+"/"+FIXTURE_KEY,key:FIXTURE_KEY}),
    link({name:"X",chat:CHAT,models:FIXTURE_KEY,key:FIXTURE_KEY}), link({name:"encoded%2Dname",chat:CHAT}),
    link({name:"X",chat:CHAT,key:"es-session-fixture"}), link({name:"X",chat:CHAT,key:"sk-ant-oat-fixture"}),
    link({name:"X",chat:CHAT,key:"${SECRET_REF}"}), link({name:"X",chat:CHAT,key:"line\nfeed"}),
    link() + "&%6Bey=again", link() + "&models=%e0", link() + "&", link() + "#extra",
    "https://usemagpie.ai.evil.invalid/import#name=X", "https://usemagpie.ai/import?name=X", "magpie://import/?name=X",
    link({name:"A".repeat(16_500),chat:CHAT}), link({name:"display\u202Ereverse",chat:CHAT}),
  ];
  for (const candidate of bad) assert.throws(() => parseConfigLink(candidate), (error: unknown) => error instanceof ConfigLinkError && error.status===400 && !/fixture|secret|https:/i.test(error.message));
  assert.equal(parseConfigLink(link({name:"Loopback only",chat:"http://[::1]:34266/v1"})).baseUrl,"http://[::1]:34266/v1");
});

test("guarded loopback preview, not a fetch; exact confirmation, rollback, TTL, cancellation and unrelated sources stay isolated", {timeout:3000}, async t => {
  const root = mkdtempSync(join(tmpdir(),"easyswitch-link-test-"));
  const store = new Store(root), keys = new Map<string,string>();
  let reads=0, writes=0, deletes=0, environmentReads=0, outgoing=0, now=Date.now(), injectFailure="", blockCleanup=false, release: (() => void) | undefined;
  const consoleFetch = globalThis.fetch;
  globalThis.fetch = async () => { outgoing++; throw new Error("fixture rejects outbound"); };
  const server = createEasySwitchServer({store,port:0,providerImport:{home:join(root,"unread-missing"),environment:()=>{environmentReads++;throw Error();},now:()=>now},
    secrets:{get:async id=>{reads++;return keys.get(id);},set:async(id,key)=>{writes++;keys.set(id,key);if (injectFailure==="set") throw new Error("fixture-exception-private"); if (injectFailure==="delay") await new Promise<void>(r=>{release=r;});},
      delete:async id=>{deletes++;if (blockCleanup) throw new Error("fixture-exception-private");keys.delete(id);}}});
  t.after(async()=>{globalThis.fetch=consoleFetch;server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(root,{recursive:true,force:true});});
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const port = (server.address() as {port:number}).port;
  const api = async(path:string,body:unknown,options:{header?:boolean;method?:string;raw?:string}={}) => {
    const response=await consoleFetch(`http://127.0.0.1:${port}/api/config-link/`+path,{method:options.method??"POST",headers:{"content-type":"application/json",...(options.header===false?{}:{"x-easyswitch":"1"})},...(options.method==="GET"?{}:{body:options.raw??JSON.stringify(body)})});
    return {status:response.status,body:await response.json() as Record<string, unknown>,cache:response.headers.get("cache-control")};
  };
  const blank = {id:"existing",name:"Keep",baseUrl:CHAT,route:"responses-native" as const,routePinned:true,streamUsage:true,models:["m"],createdAt:new Date(now).toISOString()};
  store.upsertProvider(blank);
  const originalState=readFileSync(join(root,"state.json"),"utf8");
  assert.equal((await api("preview",{link:link()},{header:false})).status,403);
  assert.equal((await api("commit",{}, {method:"GET"})).status,405);
  const cors = await consoleFetch(`http://127.0.0.1:${port}/api/config-link/commit`,{method:"OPTIONS",
    headers:{origin:"https://untrusted.invalid","access-control-request-method":"POST","access-control-request-headers":"x-easyswitch"}});
  assert.equal(cors.status,403);assert.equal(cors.headers.has("access-control-allow-origin"),false);
  await cors.body?.cancel();
  assert.equal((await api("preview",null)).status,400);
  assert.equal((await api("preview",{link:link(),readEnvironment:true})).status,400);
  const invalid=await api("preview",null,{raw:'{"link": ' + FIXTURE_KEY + '}'});
  assert.equal(invalid.status,400); assert.doesNotMatch(JSON.stringify(invalid.body), /fixture|SyntaxError/);

  const data = link(), preview = await api("preview",{link:data});
  const {previewId} = preview.body;
  assert.equal(preview.status,200); assert.equal(preview.cache,"no-store");
  assert.deepEqual(preview.body,{previewId,name:"Local Fixture",models:["demo-1","lab/demo-2"],endpoints:[{protocol:"chat",url:CHAT}],keyIncluded:true});
  assert.doesNotMatch(JSON.stringify(preview.body),/fixture-link-key|magpie:\/\/|hash/);
  assert.equal((await api("commit",{previewId:"missing",link:data})).status,409);
  assert.equal((await api("commit",{previewId,link:data.replace("Fixture","Changed")})).status,409);
  assert.equal((await api("commit",{previewId,link:data,apiKey:"replacement"})).status,400);
  assert.equal(writes+reads+environmentReads+outgoing,0);assert.equal(readFileSync(join(root,"state.json"),"utf8"),originalState);
  assert.equal((await api("cancel",{previewId})).status,200); assert.equal((await api("commit",{previewId,link:data})).status,409);
  const prior=await api("preview",{link:data});now+=300001;
  assert.equal((await api("commit",{previewId:prior.body.previewId,link:data})).status,409);

  const addition=await api("preview",{link:data});injectFailure="delay";
  const pending=api("commit",{previewId:addition.body.previewId,link:data});
  while(!release) await new Promise<void>(r=>setTimeout(r,1));
  assert.deepEqual(store.providers(),[blank]);
  assert.equal((await api("commit",{previewId:addition.body.previewId,link:data})).status,409);
  release();injectFailure="";
  const saved=await pending;
  assert.equal(saved.status,201);
  const id=String(saved.body.providerId), provider=store.provider(id)!;
  assert.deepEqual(keys.get(id),FIXTURE_KEY);assert.equal(provider.off,true);assert.deepEqual(provider.protocols,["chat"]);assert.equal(provider.defaultModel,"demo-1");
  assert.deepEqual(store.provider(blank.id),blank);assert.deepEqual(store.allBindings(),[]);
  assert.doesNotMatch(readFileSync(join(root,"state.json"),"utf8")+JSON.stringify(saved.body),/fixture-link-key|magpie:\/\//);
  assert.equal((await api("commit",{previewId:addition.body.previewId,link:data})).status,409);

  const noKey = link({name:"No static key",chat:CHAT});const keyless=await api("preview",{link:noKey});
  assert.equal(keyless.body.keyIncluded,false);assert.deepEqual(keyless.body.models,[]);
  assert.equal((await api("commit",{previewId:keyless.body.previewId,link:noKey})).status,400);
  assert.equal((await api("commit",{previewId:keyless.body.previewId,link:noKey,apiKey:"No"})).status,400);
  assert.equal((await api("commit",{previewId:keyless.body.previewId,link:noKey,apiKey:"different-fixture-key"})).status,201);
  assert.equal(writes,2);assert.equal(reads,0);assert.equal(environmentReads,0);

  injectFailure="set";
  const again=await api("preview",{link:data});const failure=await api("commit",{previewId:again.body.previewId,link:data});
  assert.deepEqual(failure.body,{rolledBack:true});assert.equal(keys.size,2);assert.equal(store.providers().length,3);assert.equal(deletes,1);
  assert.equal((await api("commit",{previewId:again.body.previewId,link:data})).status,409);
  assert.equal(outgoing,0);
  blockCleanup=true;
  const unclean=await api("preview",{link:data});
  const uncertain=await api("commit",{previewId:unclean.body.previewId,link:data});
  assert.deepEqual(uncertain.body,{rolledBack:false});assert.equal(store.providers().length,3);
  assert.equal(keys.size,3);assert.doesNotMatch(JSON.stringify(uncertain.body),/fixture|secret|https:/);
  blockCleanup=false;
  injectFailure="";
  for (const [field, protocol, base, suffix] of [
    ["responses","responses",CHAT,"/responses"],["anthropic","messages",MESSAGES,"/messages"],["gemini","gemini","https://example.invalid/v1beta","/models/demo:generateContent"],
  ] as const) {
    const text=link({name:field,[field]:base,key:FIXTURE_KEY,models:"demo"});
    const routePreview=await api("preview",{link:text});assert.equal(routePreview.status,200);
    const routeSave=await api("commit",{previewId:routePreview.body.previewId,link:text});assert.equal(routeSave.status,201);
    const savedProvider=store.provider(String(routeSave.body.providerId))!;
    assert.equal(savedProvider.off,true);assert.deepEqual(sourceProtocols(savedProvider,"demo"),[protocol]);
    assert.equal(endpointUrl(savedProvider,protocol,"demo"),base+suffix);
  }
  assert.equal(outgoing,0);
});
