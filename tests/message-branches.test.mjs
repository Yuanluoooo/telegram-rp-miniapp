import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { loadTs, root } from './load-ts.mjs';
import { createDatabase } from './sqlite-db.mjs';

const store = loadTs(path.join(root, 'lib/chat-store.ts'));
const credits = loadTs(path.join(root, 'lib/credits.ts'));
const branches = loadTs(path.join(root, 'lib/message-branches.ts'));
const { buildChatboxMessages } = loadTs(path.join(root, 'lib/chatbox-request.ts'));
const viewer = { id: 'owner', displayName: 'Member', authMethod: 'email', locale: 'zh-CN' };
function fixture(t) {
  const f = createDatabase(); t.after(() => f.sqlite.close());
  f.sqlite.exec(`INSERT INTO users (id, display_name, credit_balance, welcome_credit_granted_at) VALUES ('owner','Member',50000,1),('other','Other',50000,1);
    INSERT INTO characters (id,slug,name,subtitle,description,system_prompt,first_message,accent,monogram) VALUES ('guide','guide','Guide','Museum','Museum','Current card','Greeting','','G');
    INSERT INTO conversations (id,user_id,character_id,title) VALUES ('c','owner','guide','Museum'),('foreign','other','guide','Other');
    INSERT INTO conversation_states VALUES ('owner','guide',3,NULL),('other','guide',0,NULL);`);
  const now = Math.floor(Date.now()/1000) - 10;
  // Same timestamps deliberately exercise the rowid tiebreaker.
  for (const [id,role,content,kind] of [['card','user','Original card','character_card'],['a0','assistant','Opening','chat'],
    ['u1','user','Original question','chat'],['a1','assistant','Original answer','chat'],['u2','user','Later question','chat'],['a2','assistant','Later answer','chat']]) {
    f.sqlite.prepare('INSERT INTO messages(id,conversation_id,role,content,kind,created_at) VALUES (?,?,?,?,?,?)').run(id,'c',role,content,kind,now);
  }
  return { ...f, balance: () => f.sqlite.prepare("SELECT credit_balance AS b FROM users WHERE id='owner'").get().b,
    version: () => f.sqlite.prepare("SELECT revision FROM conversation_states WHERE user_id='owner' AND character_id='guide'").get().revision,
    snapshot: () => store.readConversationSnapshot(f.db, 'owner', 'guide'),
    active: () => f.sqlite.prepare("SELECT active_branch_id AS id FROM conversations WHERE id='c'").get().id };
}
async function fork(f, action='edit', target='u1', content='Edited question', version=f.version()) {
  const prepared = await branches.prepareBranchChange(f.db,'c','owner',target,action);
  assert.ok(prepared);
  const id = crypto.randomUUID();
  const input = action === 'regenerate' ? prepared.sourceContent : content;
  const charged = await credits.chargeAndSaveUserMessage({ db:f.db, viewer, conversationId:'c',characterId:'guide',characterName:'Guide',
    messageId:id,content:input,isNewConversation:false,conversationVersion:version,branchChange:prepared.change,
    messageKind:prepared.isOpening ? 'character_card':'chat' });
  return { id, prepared, input, charged };
}
async function complete(f, request, text='New answer') {
  const id = crypto.randomUUID();
  await store.saveAssistantMessage({ db:f.db,userId:'owner',conversationId:'c',userMessageId:request.id,messageId:id,content:text,model:'synthetic',reasoning:'Synthetic reasoning' });
  return id;
}
const ids = snapshot => snapshot.messages.map(m=>m.id);

test('edit creates a fixed prefix, activates only on success, and switching restores full old continuation for free', async t => {
  const f=fixture(t), old=await f.snapshot(); const request=await fork(f);
  assert.equal(request.charged.ok,true); assert.equal(f.active(),''); assert.equal(f.balance(),49000);
  assert.deepEqual(ids(await f.snapshot()),ids(old)); assert.equal((await f.snapshot()).pending,true);
  assert.deepEqual((await store.listMessages(f.db,'c',request.id)).map(m=>m.id),['card','a0']);
  const answer=await complete(f,request);
  assert.equal(f.active(),request.id); assert.deepEqual(ids(await f.snapshot()),['a0',request.id,answer]);
  assert.deepEqual((await f.snapshot()).branches.map(b=>b.id),['',request.id]);
  assert.equal(await branches.selectConversationBranch(f.db,'owner','guide','c',f.version(),''),true);
  assert.deepEqual(ids(await f.snapshot()),ids(old)); assert.equal(f.balance(),49000);
  const id=crypto.randomUUID();
  assert.equal((await credits.chargeAndSaveUserMessage({db:f.db,viewer,conversationId:'c',characterId:'guide',characterName:'Guide',messageId:id,
    content:'Root only',isNewConversation:false,conversationVersion:f.version()})).ok,true);
  await complete(f,{id},'Root followup');
  assert.equal(await branches.selectConversationBranch(f.db,'owner','guide','c',f.version(),request.id),true);
  assert.deepEqual(ids(await f.snapshot()),['a0',request.id,answer], 'later parent append cannot enter an existing child prefix');
  const inbox=await store.listRecentConversations(f.db,'owner'); assert.equal(inbox[0].lastMessage,'New answer');
});

test('regeneration excludes original input, answer and later history; opening uses the saved card', async t => {
  const f=fixture(t);
  for (const [target,expectedPrefix,expectedInput,opening] of [['a1',['card','a0'],'Original question',false],['a0',[],'Original card',true]]) {
    const r=await fork(f,'regenerate',target);
    assert.equal(r.charged.ok,true); assert.equal(r.input,expectedInput); assert.equal(r.prepared.isOpening,opening);
    const history=await store.listMessages(f.db,'c',r.id); assert.deepEqual(history.map(m=>m.id),expectedPrefix);
    const wire=buildChatboxMessages({systemPrompt:'Global',characterCard:opening?r.input:'Current card',isOpening:opening,greeting:'Greeting',history,userMessage:r.input,model:'deepseek-v4-pro'});
    const text=JSON.stringify(wire);
    assert.equal(text.split(expectedInput).length-1,1); assert.equal(text.includes('Original answer'),false); assert.equal(text.includes('Later question'),false);
    await credits.refundMessageCharge(f.db,'owner',r.id);
  }
  assert.equal(f.balance(),50000);
});

test('failed or canceled branch preserves the old version and cannot be selected, even after a late save', async t => {
  const f=fixture(t), old=ids(await f.snapshot()), r=await fork(f);
  await credits.refundMessageCharge(f.db,'owner',r.id); await credits.refundMessageCharge(f.db,'owner',r.id);
  await assert.rejects(complete(f,r)); assert.equal(f.active(),''); assert.equal(f.balance(),50000);
  assert.deepEqual(ids(await f.snapshot()),old);
  assert.equal(await branches.selectConversationBranch(f.db,'owner','guide','c',f.version(),r.id),false);
  assert.equal((await f.snapshot()).branches.length,1);
});

test('save winning cancel remains charged; stale competing writes and switches do not mutate', async t => {
  const f=fixture(t), version=f.version();
  const [one,two]=await Promise.all([fork(f,'edit','u1','A',version),fork(f,'regenerate','a1','',version)]);
  assert.deepEqual([one.charged.ok,two.charged.ok].sort(),[false,true]); const r=one.charged.ok?one:two;
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM chat_branches').get().n,1);
  assert.equal(await branches.selectConversationBranch(f.db,'owner','guide','c',f.version(),''),false,'processing blocks a switch');
  await complete(f,r); await assert.rejects(credits.refundMessageCharge(f.db,'owner',r.id));
  assert.equal(f.balance(),49000); assert.equal(f.active(),r.id);
  assert.equal(await branches.selectConversationBranch(f.db,'owner','guide','c',version,''),false);
  assert.equal(await branches.selectConversationBranch(f.db,'other','guide','foreign',0,r.id),false);
  assert.equal(await branches.prepareBranchChange(f.db,'c','other','u1','edit'),null);
  assert.equal(await branches.prepareBranchChange(f.db,'c','owner','a1','regenerate'),null,'off-branch target rejected');
});

test('switch or reset between preparation and charge fences the old request; reset removes every branch and mapping', async t => {
  const f=fixture(t), r=await fork(f); await complete(f,r);
  const oldVersion=f.version(); const prepared=await branches.prepareBranchChange(f.db,'c','owner',r.id,'edit');
  assert.equal(await branches.selectConversationBranch(f.db,'owner','guide','c',oldVersion,''),true);
  const charged=await credits.chargeAndSaveUserMessage({db:f.db,viewer,conversationId:'c',characterId:'guide',characterName:'Guide',messageId:crypto.randomUUID(),
    content:'Stale',isNewConversation:false,conversationVersion:oldVersion,branchChange:prepared.change});
  assert.equal(charged.ok,false); assert.equal(f.balance(),49000);
  const ledgerCount=f.sqlite.prepare('SELECT COUNT(*) AS n FROM usage_ledger').get().n;
  const reset=await store.resetCharacterConversations(f.db,'owner','guide',f.version(),'c');
  assert.equal(reset.expired,false);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM chat_branches').get().n,0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM branch_messages').get().n,0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM usage_ledger').get().n,ledgerCount);
});

test('branch map insertion failure rolls back charge, request, branch and epoch together', async t => {
  const f=fixture(t);
  f.sqlite.exec("CREATE TRIGGER fail_prefix BEFORE INSERT ON branch_messages BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
  await assert.rejects(fork(f)); assert.equal(f.balance(),50000); assert.equal(f.version(),3);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM chat_branches').get().n,0);
});

function httpFixture(f,t) {
  const { SESSION_COOKIE }=loadTs(path.join(root,'lib/email-auth.ts'));
  const token='e'.repeat(64),now=Math.floor(Date.now()/1000);
  f.sqlite.prepare('INSERT INTO web_sessions(token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)')
    .run(createHash('sha256').update(token).digest('hex'),'owner',now,now+3600);
  const config={modelApiKey:'synthetic-key',modelBaseUrl:'https://provider.test',modelName:'deepseek-v4-pro'};
  const calls=[],lifetimes=[];
  t.mock.method(globalThis,'fetch',async(url,init)=> {
    calls.push({url,body:JSON.parse(init.body)});
    return new Response('data: '+JSON.stringify({choices:[{delta:{content:'New museum reply.'},finish_reason:null}]})+'\n\n'+
      'data: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  const stubs={'@/lib/database':{getDatabase:()=>f.db,getRuntimeConfig:()=>config},
    '@/lib/system-prompt':{GLOBAL_SYSTEM_PROMPT:'Synthetic global'},'cloudflare:workers':{waitUntil:value=>lifetimes.push(value)}};
  const api=loadTs(path.join(root,'app/api/chat/route.ts'),stubs);
  const select=loadTs(path.join(root,'app/api/conversations/branch/route.ts'),stubs);
  const req=(body,{guest=false,origin='https://app.test',route='/api/chat'}={})=>new Request('https://app.test'+route,{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json',...(guest?{}:{Cookie:`${SESSION_COOKIE}=${token}`,'X-Muyu-User-Id':'owner'})},body:JSON.stringify(body)});
  return {api,select,req,calls,done:()=>Promise.all(lifetimes)};
}

test('real chat HTTP + model serializer edit and regenerate use exact isolated context, including an old opening card', async t => {
  const f=fixture(t), h=httpFixture(f,t);
  for (const [mode,targetMessageId,content] of [['edit','u1','Edited museum question'],['regenerate','a0','ignored client content']]) {
    const id=crypto.randomUUID();
    const r=await h.api.POST(h.req({mode,targetMessageId,content,characterId:'guide',conversationId:'c',conversationVersion:f.version(),messageId:id}));
    assert.equal(r.status,200); assert.equal(r.headers.get('content-type'),'text/event-stream; charset=utf-8');
    assert.match(await r.text(),/"type":"done"/); await h.done();
    const wire=h.calls.at(-1).body.messages;
    assert.equal(wire[0].role,'system'); assert.ok(wire[0].content.includes('Synthetic global'));
    assert.equal(wire[1].role,'user'); assert.equal(wire[1].content,'Original card');
    assert.equal(JSON.stringify(wire).includes('Current card'),false);
    assert.equal(JSON.stringify(wire).includes('Later question'),false);
    if(mode==='edit') { assert.equal(wire.at(-1).content,content); assert.equal(wire.length,4); }
    else { assert.equal(wire.length,2); assert.equal(JSON.stringify(wire).includes('ignored client content'),false); }
    assert.equal(f.active(),id);
    const switchResponse=await h.select.POST(h.req({characterId:'guide',conversationId:'c',conversationVersion:f.version(),branchId:''},{route:'/api/conversations/branch'}));
    assert.equal(switchResponse.status,200); assert.equal(switchResponse.headers.get('cache-control'),'no-store');
  }
  assert.equal(f.balance(),48000); assert.equal(h.calls.length,2);
});

test('branch HTTP rejects guests, foreign targets, bad methods, cross-origin writes and stale switch revisions without charging', async t => {
  const f=fixture(t), h=httpFixture(f,t);
  const body={mode:'edit',targetMessageId:'u1',content:'Edit',characterId:'guide',conversationId:'c',conversationVersion:f.version(),messageId:crypto.randomUUID()};
  assert.equal((await h.api.POST(h.req(body,{guest:true}))).status,401);
  assert.equal((await h.api.POST(h.req({...body,targetMessageId:'missing'}))).status,409);
  assert.equal((await h.api.POST(h.req({...body,targetMessageId:'a1'}))).status,409);
  assert.equal((await h.api.POST(h.req({...body,targetMessageId:'card'}))).status,409);
  assert.equal((await h.api.POST(h.req({...body,content:''}))).status,400);
  assert.equal((await h.api.POST(h.req(body,{origin:'https://evil.test'}))).status,401);
  const selection={characterId:'guide',conversationId:'c',conversationVersion:f.version(),branchId:''};
  assert.equal((await h.select.POST(h.req(selection,{guest:true}))).status,401);
  assert.equal((await h.select.POST(h.req(selection,{origin:'https://evil.test'}))).status,401);
  assert.equal((await h.select.POST(h.req({...selection,conversationId:'foreign'}))).status,409);
  assert.equal((await h.select.POST(h.req({...selection,branchId:'unknown'}))).status,409);
  assert.equal((await h.select.POST(h.req(selection))).status,200);
  assert.equal((await h.select.POST(h.req(selection))).status,409);
  assert.equal((await h.api.POST(h.req(body))).status,409);
  assert.equal(f.balance(),50000); assert.equal(h.calls.length,0);
});

test('activation SQL failure rolls back completion and new assistant so the normal refund can restore credits', async t => {
  const f=fixture(t),r=await fork(f);
  f.sqlite.exec("CREATE TRIGGER fail_activation BEFORE UPDATE OF active_branch_id ON conversations BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;");
  await assert.rejects(complete(f,r));
  assert.equal(f.sqlite.prepare('SELECT status FROM messages WHERE id=?').get(r.id).status,'processing');
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM messages WHERE branch_id=? AND role='assistant'").get(r.id).n,0);
  await credits.refundMessageCharge(f.db,'owner',r.id); assert.equal(f.balance(),50000); assert.equal(f.active(),'');
});

test('insufficient credits and stale admin edits never create a branch or advance the epoch', async t => {
  const f=fixture(t);
  f.sqlite.exec("UPDATE users SET credit_balance=999 WHERE id='owner'");
  const r=await fork(f); assert.equal(r.charged.reason,'insufficient'); assert.equal(f.balance(),999); assert.equal(f.version(),3);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM chat_branches').get().n,0);
  f.sqlite.exec("UPDATE users SET credit_balance=50000 WHERE id='owner'");
  const prepared=await branches.prepareBranchChange(f.db,'c','owner','a1','regenerate');
  f.sqlite.exec("UPDATE messages SET content='Admin edit', admin_version=admin_version+1 WHERE id='u1'");
  const charge=await credits.chargeAndSaveUserMessage({db:f.db,viewer,conversationId:'c',characterId:'guide',characterName:'Guide',messageId:crypto.randomUUID(),
    content:prepared.sourceContent,isNewConversation:false,conversationVersion:3,branchChange:prepared.change});
  assert.equal(charge.ok,false); assert.equal(f.balance(),50000); assert.equal(f.version(),3);
});
