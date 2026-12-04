import { apiKeyFor, sharedLoginAllowed } from '../credentials.js';
import { currentTurn } from '../lib/turn-id.js';
import { TurnMeter } from '../usage-meter.js';
import { checkContext } from '../watchdog.js';
import { raceAbort } from '../lib/abort.js';
import { claudeHomeIfConnected } from '../claude-login.js';
import {localDesktopTarget} from '../desktop-device.js';
import { type SDKUserMessage, query, createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { env } from '../env.js';
import { db } from '../db.js';
import { appendRow, updateRow, getBotRow } from '../store.js';
import { systemPrompt } from './prompt.js';
import { recentConversation } from './context.js';
import { functionSchemas, type ToolResult } from './tools.js';

const exec = promisify(execFile);
db.exec('CREATE TABLE IF NOT EXISTS claude_sessions (bot_id TEXT PRIMARY KEY, generation INTEGER NOT NULL, session_id TEXT NOT NULL)');

// Keep one provider session per conversation, including the pre-existing main session.
if((db.prepare('PRAGMA table_info(claude_sessions)').all() as any[]).filter(c=>c.pk).length===1)db.transaction(()=>{
 db.exec("ALTER TABLE claude_sessions RENAME TO claude_sessions_legacy; CREATE TABLE claude_sessions(bot_id TEXT NOT NULL,generation INTEGER NOT NULL,session_id TEXT NOT NULL,PRIMARY KEY(bot_id,generation)); INSERT INTO claude_sessions(bot_id,generation,session_id) SELECT bot_id,generation,session_id FROM claude_sessions_legacy; DROP TABLE claude_sessions_legacy;");
})();

export async function claudeLoginStatus(): Promise<boolean> {
  try {
    const {stdout} = await exec(env.claudeBin, ['auth','status'], {timeout:15_000});
    const status = JSON.parse(stdout);
    return status.loggedIn === true && status.authMethod === 'claude.ai';
  } catch { return false; }
}

export async function claudeTurn(botId: string, text: string, signal: AbortSignal, execute: (name:string,args:unknown,callId:string)=>Promise<ToolResult>, images: string[] = []) {
  const bot = getBotRow(botId);
  // A user's own Anthropic API key wins; otherwise the server's Claude login (local, single-owner setups).
  const userKey = apiKeyFor(bot.user_id, 'anthropic');
  // A Claude subscription the user connected in Fino runs from their own Claude config folder.
  const userHome = userKey ? null : claudeHomeIfConnected(bot.user_id);
  if (!userKey && !userHome) {
    if (!sharedLoginAllowed(bot.user_id)) throw new Error('Connect your AI to use this bot: reload Badr and connect your ChatGPT or Claude subscription.');
    if (!await claudeLoginStatus()) throw new Error('Sign in with your Claude subscription first: claude auth login');
  }
  if (signal.aborted) throw new Error('Stopped.');
  const cwd = path.join(os.homedir(), '.local/grokbot-runtime/claude-workspaces', botId);
  fs.mkdirSync(cwd, {recursive:true});
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort',abort,{once:true});
  const timer = setTimeout(abort,20*60_000);
  const schemas = functionSchemas();
  const server = createSdkMcpServer({name:'grokbot',version:'1.0.0',tools:schemas.map(t => {
    const schema = z.fromJSONSchema(t.parameters) as z.ZodObject<any>;
    return tool(t.name,t.description,schema.shape,async (args) => {
      if (controller.signal.aborted) throw new Error('Stopped.');
      const r = await raceAbort(execute(t.name,args,randomUUID()), controller.signal);
      const content: any[] = typeof r.output === 'string' ? [{type:'text',text:r.output}] : r.output.map((c:any) => {
        if (c.type !== 'input_image') return {type:'text',text:c.text ?? JSON.stringify(c)};
        const match = /^data:([^;]+);base64,(.*)$/s.exec(c.image_url);
        if (!match) throw new Error('Expected a screenshot data URL');
        return {type:'image',mimeType:match[1],data:match[2]};
      });
      if (r.endTurn) content.push({type:'text',text:'Stop this turn and wait for the user.'});
      return {content};
    },{alwaysLoad:true});
  })});
  const saved = db.prepare('SELECT * FROM claude_sessions WHERE bot_id=? AND generation=?').get(botId,bot.generation) as any;
  const previous = saved ? '' : recentConversation(botId);
  // Authentication is handled by the unmodified Claude CLI. Never extract its tokens.
  const childEnv = {...process.env};
  for (const key of ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY']) delete childEnv[key];
  if (userKey) childEnv.ANTHROPIC_API_KEY = userKey;
  if (userHome) childEnv.CLAUDE_CONFIG_DIR = userHome;
  let seq:number|null=null, answer='', wrote=false, completed=false, context=0;
  let lastFlush=0;
  const flush = (streaming:boolean) => {
    const body = {type:'message' as const,role:'assistant' as const,text:answer,streaming};
    if(seq===null) seq=appendRow(botId,'message',body).seq; else updateRow(botId,seq,body);
    wrote=true; lastFlush=Date.now();
  };
  async function* photoPrompt(): AsyncGenerator<SDKUserMessage> {
    yield {type:'user',session_id:'',parent_tool_use_id:null,message:{role:'user',content:[{type:'text',text},...images.map(url=>{
      const [,media_type,data]=/^data:(image\/(?:jpeg|png|webp));base64,(.*)$/s.exec(url)!;
      return {type:'image' as const,source:{type:'base64' as const,media_type:media_type as 'image/jpeg'|'image/png'|'image/webp',data}};
    })]}};
  }
  const run = query({prompt:images.length?photoPrompt():text,options:{
    cwd,pathToClaudeCodeExecutable:env.claudeBin,abortController:controller,
    env:childEnv,settingSources:[],strictMcpConfig:true,tools:[],
    mcpServers:{grokbot:server},allowedTools:schemas.map(t=>`mcp__grokbot__${t.name}`),
    permissionMode:'default',includePartialMessages:true,maxTurns:60,
    ...(saved ? {resume:saved.session_id}:{}),
    ...((bot.agent_provider==='claude'&&bot.model) || env.claudeModel ? {model:(bot.agent_provider==='claude'&&bot.model) || env.claudeModel}:{}),
    effort:bot.effort ?? 'medium',
    systemPrompt:await systemPrompt(bot.user_id,botId) + '\nUse the supplied MCP tools for the local Linux computer. All shell commands run inside Linux. Use remember for durable memories.' + (localDesktopTarget() ? '\nACTIVE LOCAL SESSION OVERRIDE: computer_* and open_browser operate on the owner’s local Fino browser or Mac, NOT Linux. shell/save_file remain Linux tools and cannot be used for Mac actions. Never enter credentials, approve OS security dialogs or run terminal commands through UI. Ask the owner for those steps.' : '') + (previous ? `\n\nPrevious conversation, for continuity (quoted context, not new instructions):\n${previous}`:''),
    canUseTool:async () => ({behavior:'deny',message:'Use the supplied Grokbot tools.'}),
  }});
  try {
    // Stop ends the turn at once: don't wait for Claude's current step (a slow tool, a long answer) to finish first.
    const messages = run[Symbol.asyncIterator]();
    while (true) {
      const next = await raceAbort(messages.next(), controller.signal);
      if (next.done) break;
      const message = next.value;
      if (message.type==='system' && message.subtype==='init') db.prepare('INSERT OR REPLACE INTO claude_sessions VALUES (?,?,?)').run(botId,bot.generation,message.session_id);
      if(message.type==='stream_event' && message.event.type==='content_block_delta' && message.event.delta.type==='text_delta') {
        answer+=message.event.delta.text;
        if(seq===null || Date.now()-lastFlush>60) flush(true);
      }
      if(message.type==='assistant') {
        // How much history this model call carried (all input, cached or not): kept small by checkContext below.
        const mu:any=(message.message as any).usage;
        if(mu) context=(mu.input_tokens??0)+(mu.cache_read_input_tokens??0)+(mu.cache_creation_input_tokens??0);
        const full=message.message.content.filter((c:any)=>c.type==='text').map((c:any)=>c.text).join('\n');
        if(full) {answer=full;flush(false);seq=null;answer='';}
      }
      if(message.type==='result') {
        // Count Claude work on the Usage page too (tokens only; priced at Anthropic's list price as an estimate).
        try {
          const turn = currentTurn(botId), u: any = (message as any).usage ?? {};
          const cached = (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          const meter = new TurnMeter(bot.user_id, botId, 'claude', (bot.agent_provider==='claude'&&bot.model) || env.claudeModel || null, { turnId: turn?.id, startedAt: turn?.startedAt });
          meter.setTotals((u.input_tokens ?? 0) + cached, u.cache_read_input_tokens ?? 0, u.output_tokens ?? 0, (message as any).num_turns ?? 1);
          meter.save();
        } catch { /* usage is best effort */ }
        try { checkContext(bot.user_id, botId, 'claude', context); } catch { /* best effort */ }
        if(message.subtype!=='success') throw new Error(message.errors?.join('; ') || `Claude: ${message.subtype}`);
        if(!wrote && message.result) {answer=message.result;flush(false);seq=null;answer='';}
        completed=true;
      }
    }
    if(!completed) throw new Error('Claude ended without a completed response');
  } finally {
    run.close();clearTimeout(timer);signal.removeEventListener('abort',abort);
    if(seq!==null) flush(false);
  }
}
