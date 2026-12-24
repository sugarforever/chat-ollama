import type { ConversationSnapshot, PublicEntry } from '../../contracts';
import { failureCategory } from './failure';
import type { EntryRecord, LiveState, SubmissionRecord } from '@earendil-works/pi-durable';
export type ProjectionInput = { id: string; revision: string; entries: readonly EntryRecord[]; live?: LiveState; latest?: SubmissionRecord; abortRequested?: boolean };
export function projectState(raw: ProjectionInput): ConversationSnapshot {
  const entries: PublicEntry[] = [];
  // Scope identities to the assistant entry: providers may reuse call IDs in later rounds.
  const calls = new Map<string, PublicEntry>();
  let source: PublicEntry['source'];
  // The after-run entry owns the summary. Only inspect the bounded watch,
  // even when a conversation has accumulated months of hourly checks.
  type QuietCheck = { first: number; last: number; count: number; at: number; tools: string[] };
  const ranges = raw.entries.filter(e => e.kind === 'app.quiet').map(e => e.data as QuietCheck);
  let range = 0;
  for (const entry of raw.entries) {
    while (range < ranges.length && ranges[range].last < entry.id) range++;
    if (range < ranges.length && entry.id >= ranges[range].first) continue;
    if (entry.kind === 'app.quiet') {
      const { first, count, at, tools } = ranges[range - 1];
      const previous = entries.at(-1);
      if (previous?.quietCount && count > 1) {
        previous.quietCount = count;
        previous.checks?.push({ at, tools });
      } else
        entries.push({
          id: 'quiet:' + first,
          kind: 'assistant',
          content: '',
          quietCount: count,
          checks: [{ at, tools }],
        });
      source = undefined;
      continue;
    }
    if (entry.kind === 'app.v1-import') {
      entries.push({
        id: String(entry.id),
        kind: 'assistant',
        content: String(entry.data),
      });
      continue;
    }
    if (entry.kind === 'app.heartbeat') source = 'heartbeat';
    if (entry.kind === 'app.scheduled') source = 'scheduled';
    if (entry.kind === 'pi.user') source = undefined;
    if (entry.kind === 'app.heartbeat' || entry.kind === 'app.scheduled') {
      entries.push({
        id: String(entry.id),
        kind: 'user',
        source,
        content: source === 'heartbeat' ? 'Goal check' : 'Scheduled task',
      });
      continue;
    }
    const kind = entry.kind === 'pi.user' ? 'user' : entry.kind === 'pi.assistant' ? 'assistant' : entry.kind === 'pi.tool-result' ? 'tool' : undefined;
    if (!kind) continue;
    let content = (entry.model ?? []).map(message => typeof message.content === 'string' ? message.content : message.content.map(part => 'text' in part ? part.text : '').join('')).join('');
    if (kind === 'tool') {
      const message = entry.model?.find(message => message.role === 'toolResult');
      const callId = message?.role === 'toolResult' ? message.toolCallId : undefined;
      const data = entry.data as { diagnostics?: { code?: string }[] } | undefined;
      const uncertain = data?.diagnostics?.some(diagnostic => diagnostic.code === 'interrupted') || undefined;
      let call = callId ? calls.get(callId) : undefined;
      if (!call) {
        // A bounded history window may start after the request that produced this result.
        call = { id: String(entry.id), kind: 'tool', content: '' };
        entries.push(call);
        if (callId) calls.set(callId, call);
      }
      Object.assign(call, {
        content,
        toolName: message?.role === 'toolResult' ? message.toolName : undefined,
        toolStatus: 'done',
        ...(message?.role === 'toolResult' && message.isError ? { toolError: true } : {}),
        ...(uncertain ? { uncertain } : {}),
      });
      continue;
    }
    const timestamp = entry.model?.find(message => 'timestamp' in message)?.timestamp;
    if (source === 'heartbeat') content = content.replaceAll('[quiet]', '').trim();
    if (content || kind === 'user') entries.push({ ...(source ? {source} : {}), id: String(entry.id), kind, content, ...(typeof timestamp === 'number' ? { timestamp } : {}) });
    if (kind === 'assistant') {
      for (const message of entry.model ?? []) {
        if (message.role !== 'assistant') continue;
        for (const part of message.content) {
          if (part.type !== 'toolCall') continue;
          const call: PublicEntry = {
            id: `tool:${entry.id}:${part.id}`,
            kind: 'tool',
            toolName: part.name,
            toolArguments: part.arguments,
            content: '',
            toolStatus: 'pending',
          };
          entries.push(call);
          calls.set(part.id, call);
        }
      }
    }
  }
  const partial = raw.live?.generation?.message;
  if (partial) {
    const content = partial.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('');
    if (content && !(source === 'heartbeat' && '[quiet]'.startsWith(content.trim()))) entries.push({ id: `assistant:${raw.live?.run?.taskId}`, kind: 'assistant', content, partial: true });
  }
  for (const tool of [...(raw.live?.tools ?? []), ...(raw.live?.nestedTools ?? [])]) {
    let call = calls.get(tool.callId);
    if (call?.toolStatus === 'done') continue;
    const toolStatus = tool.status === 'sleeping' || tool.status === 'waiting' ? 'running' : tool.status;
    if (!call) {
      call = { id: `tool:${tool.callId}`, kind: 'tool', toolName: tool.name, content: '', toolStatus };
      if ('arguments' in tool) call.toolArguments = tool.arguments;
      entries.push(call);
    }
    call.content = tool.output ?? '';
    call.toolStatus = toolStatus;
  }
  const lastUser = entries.findLastIndex(entry => entry.kind === 'user');
  const uncertain = entries.slice(lastUser + 1).some(entry => entry.uncertain);
  let status: ConversationSnapshot['status'] = 'idle';
  if (raw.live?.run) status = raw.abortRequested ? 'cancelling' : 'running';
  else if (raw.live?.runFailure && raw.live.runFailure.reason !== "aborted") status = ["orphaned", "interrupted"].includes(raw.live.runFailure.reason) ? "interrupted" : "failed";
  else if (raw.latest?.status === 'unanswered' && raw.latest.reason !== 'aborted') status = ['orphaned', 'interrupted'].includes(raw.latest.reason) ? 'interrupted' : 'failed';
  else if (uncertain) status = 'interrupted';
  // Failure details stay server-side: only the derived category reaches the browser.
  const detail = raw.live?.runFailure && raw.live.runFailure.reason !== 'aborted' ? raw.live.runFailure.detail
    : raw.latest?.status === 'unanswered' && raw.latest.reason !== 'aborted' ? raw.latest.detail : undefined;
  const category = status === 'failed' ? failureCategory(detail) : undefined;
  return { id: raw.id, revision: raw.revision, status, entries, ...(category ? { failureCategory: category } : {}) };
}
