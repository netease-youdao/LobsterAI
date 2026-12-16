import { SettingsRejected } from './AgentSettings.ts';
import type { PendingText } from './RemoteContinue';
import { commandErrorMessage } from './RemoteContinue.ts';

export class UnsentCommand extends Error {}

interface SavedPayload {
  text?:string;
  agentId?:string;
  inputPreparationId?:string;
  inputDigest?:string;
}
interface SavedCommand {
  commandId:string;
  deviceId:string;
  sessionId?:string;
  type:string;
  expiresAt:string;
  expectedControlVersion?:string;
  expectedInputVersion?:string;
  inputSchemaVersion?:number;
  payload:SavedPayload;
}
interface RecoveryCaps {
  serverTime:string;
  enabled:boolean;
  features?:RecoveryFeatures;
}
interface RecoveryFeatures { sessionControl?:boolean; textInput?:boolean }

export interface DesktopSendRecovery {
  read:(path:string)=>Promise<string>;
  current:()=>boolean;
  allowed:(control?:string,input?:string)=>boolean;
  claim:()=>boolean;
  post:(guard:()=>boolean)=>Promise<string>;
  now:()=>number;
  wait:(ms:number)=>Promise<void>;
  recheck:(ms:number)=>void;
}

function originalCommand(pending:PendingText):SavedCommand | undefined {
  let command:SavedCommand;
  try { command = JSON.parse(pending.body) as SavedCommand; } catch { return undefined; }
  if (!command?.payload || command.commandId!==pending.id || command.deviceId!==pending.device ||
      !Number.isFinite(pending.expires) || Date.parse(command.expiresAt)!==pending.expires) return undefined;
  if (pending.session) {
    if (command.type!=='send_message' || command.sessionId!==pending.session ||
        !/^\d+$/.test(command.expectedControlVersion || '')) return undefined;
  } else if (command.type!=='create_session' || command.sessionId!==undefined ||
      command.expectedControlVersion!==undefined || command.expectedInputVersion!==undefined) return undefined;
  if (command.inputSchemaVersion===2) {
    if (!command.payload.inputPreparationId || !command.payload.inputDigest ||
        pending.session && !/^\d+$/.test(command.expectedInputVersion || '')) return undefined;
  } else if (command.inputSchemaVersion!==undefined || !pending.draft.trim() ||
      command.payload.text!==pending.draft.trim() || command.payload.agentId!==pending.agentId) return undefined;
  return command;
}

function missing(error:Error):boolean {
  return error instanceof SettingsRejected && error.httpStatus===404 && error.code===47016;
}

// A lost command response is distinct from a failed command. Never repeat input
// preparation or attachment uploads. Only a definitive command lookup can authorize
// reusing the original id and bytes, once, for a still-current device and session.
export async function recoverDesktopSend(pending:PendingText,ctx:DesktopSendRecovery):Promise<string> {
  const check = ():void => { if (!ctx.current()) throw new Error('CONNECTION_NOT_READY'); };
  const path = '/api/remote/v1/commands/'+encodeURIComponent(pending.id);
  const lookup = async (delays:number[]):Promise<string> => {
    for (let i=0;i<delays.length;i++) {
      check();
      if (delays[i]) await ctx.wait(delays[i]);
      check();
      try {
        const raw = await ctx.read(path);
        check();
        return raw;
      } catch (e) {
        check();
        if (i===delays.length-1 || e instanceof SettingsRejected && !missing(e)) throw e as Error;
      }
    }
    throw new Error('CONNECTION_NOT_READY');
  };

  // Android's create-session reconciliation starts after 250 ms (the caller's
  // timer). Existing conversations already have a target and use one lookup.
  const freshCreate = !pending.session && pending.delivery==='unconfirmed';
  try { return await lookup(freshCreate ? [0,500,750,1000,1500,2000] : [0]); }
  catch (e) { if (!missing(e as Error)) throw e as Error; }
  check();
  const started = ctx.now();
  const caps = JSON.parse(await ctx.read('/api/remote/v1/capabilities')) as RecoveryCaps;
  check();
  const remaining = pending.expires-Date.parse(caps.serverTime);
  const unresolved = new Error('发送结果待确认，草稿已保留');
  if (!Number.isFinite(remaining) || remaining>55000 || pending.delivery==='confirmed') throw unresolved;
  if (remaining<=0) throw new UnsentCommand('消息未发送，草稿已保留。');
  // Use a monotonic deadline starting BEFORE the clock request. Network and
  // local persistence latency must count against the two-second safety margin.
  const deadline = started+remaining;
  const command = originalCommand(pending);
  const safe = ():boolean => !!command && ctx.current() && caps.enabled && caps.features?.sessionControl===true &&
    caps.features?.textInput===true && deadline-ctx.now()>2000 &&
    ctx.allowed(command.expectedControlVersion,command.expectedInputVersion);
  if (pending.delivery!=='unconfirmed' || !safe() || !ctx.claim()) {
    if (ctx.current()) ctx.recheck(remaining+250);
    throw unresolved;
  }
  pending.delivery = 'retried';
  if (!safe()) throw unresolved;
  try {
    const raw = await ctx.post(safe);
    check();
    return raw;
  } catch (e) {
    check();
    if (e instanceof SettingsRejected && e.code!==47011) {
      throw new UnsentCommand(commandErrorMessage(e.code,e.message));
    }
  }
  // Even if the second response is lost, the persisted marker forbids any
  // further POST. Look up this exact id again before leaving manual recovery.
  try { return await lookup(pending.session ? [1500] : [500,1000,1500]); }
  catch (e) {
    if (ctx.current() && missing(e as Error)) ctx.recheck(remaining+250);
    throw e as Error;
  }
}
