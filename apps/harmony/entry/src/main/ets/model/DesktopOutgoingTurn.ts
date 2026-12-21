import { compareRevision } from './ArtifactHistory.ts';
import type { ConversationMessage, HomeAttachment } from './Conversation';

function ordinal(row:ConversationMessage):string {
  return row.displayOrdinal || row.ordinal || '';
}

// Keep local input outside the server snapshot. A receipt, user row and AI response
// can arrive in any order, including while a previous run is still updating.
export class DesktopOutgoingTurn {
  session:string;
  commandId?:string;
  runId?:string;
  readonly scope:string;
  readonly device:string;
  readonly user:ConversationMessage;
  readonly previousRun:string;
  readonly baselineOrdinal:string;
  private previousIds:Set<string>;

  constructor(scope:string,device:string,session:string,id:string,text:string,attachments:HomeAttachment[],
    previous:ConversationMessage[],previousRun:string = '',baselineOrdinal:string = '') {
    this.scope = scope;
    this.device = device;
    this.session = session;
    this.previousRun = previousRun;
    this.previousIds = new Set(previous.map(row => row.messageId));
    this.baselineOrdinal = previous.reduce((max,row) => compareRevision(ordinal(row),max)>0 ? ordinal(row) : max,baselineOrdinal);
    this.user = {messageId:'pending:'+id,role:'user',text:text.trim(),attachments,contentState:'pending'};
  }

  private newRow(row:ConversationMessage):boolean {
    if (row.type === 'reference') return false;
    if (this.commandId && row.commandId === this.commandId || this.runId && row.runId === this.runId) return true;
    return !this.previousIds.has(row.messageId) &&
      (!this.baselineOrdinal || !!ordinal(row) && compareRevision(ordinal(row),this.baselineOrdinal)>0);
  }

  forDisplay(messages:ConversationMessage[]):ConversationMessage[] {
    return this.presentation(messages).rows;
  }

  canRetire(messages:ConversationMessage[]):boolean {
    return this.presentation(messages).confirmed;
  }

  private presentation(messages:ConversationMessage[]):TurnPresentation {
    const fresh = messages.filter(row => this.newRow(row));
    const run = this.runId || (this.commandId ? fresh.find(row => row.commandId === this.commandId && !!row.runId)?.runId : '');
    const compatible = (row:ConversationMessage):boolean => !(this.commandId && row.commandId && row.commandId !== this.commandId) &&
      !(run && row.runId && run !== row.runId) && !(row.runId && row.runId === this.previousRun && row.runId !== run);
    const matches = (row:ConversationMessage):boolean => (this.commandId && row.commandId) ?
      row.commandId === this.commandId : !!run && row.runId === run;
    const users = fresh.filter(row => row.role === 'user' && compatible(row));
    const response = fresh.find(row => row.role !== 'user' && compatible(row) && matches(row));
    let projected = users.find(matches);
    if (!projected) {
      const same = users.filter(row => {
        if (row.commandId || !this.user.text) return false;
        const text = row.blocks?.filter(block => block.type === 'text' || block.type === 'markdown')
          .map(block => block.text).join('\n\n') || row.text || row.preview || '';
        return text.trim() === this.user.text;
      });
      if (same.length === 1) projected = same[0];
    }
    if (!projected && response && ordinal(response)) {
      // Some desktops omit both IDs on the user row (including attachment-only input).
      const preceding = fresh.filter(row => row.role === 'user' && !!ordinal(row) &&
        compareRevision(ordinal(row),ordinal(response))<0);
      const nearest = preceding[preceding.length-1];
      if (nearest && !nearest.commandId && !nearest.runId) projected = nearest;
    }
    // Anonymous fragments have no ownership until a projected user marks the turn.
    const visible = projected ? messages : messages.filter(row => row.role === 'user' || row.commandId || row.runId || !this.newRow(row));
    let reply = response;
    if (!reply && !projected && !run) {
      reply = fresh.find(row => row.role !== 'user' && compatible(row) && (!!row.commandId || !!row.runId) &&
        !fresh.some(user => user.role === 'user' && (row.runId && row.runId === user.runId ||
          !!ordinal(user) && !!ordinal(row) && compareRevision(ordinal(user),ordinal(row))<=0)));
    }
    if (projected && (!reply || visible.indexOf(projected) < visible.indexOf(reply))) {
      return {rows:visible,confirmed:!!response};
    }
    const display = visible.filter(row => row !== projected);
    const index = reply ? display.indexOf(reply) : display.length;
    display.splice(index,0,projected || this.user);
    return {rows:display,confirmed:false};
  }
}

interface TurnPresentation { rows:ConversationMessage[]; confirmed:boolean }
