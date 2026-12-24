<script lang="ts">
  import { base } from "$app/paths";
  import { Dialog } from "bits-ui";
  import { tick, untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { ChevronDown, ChevronRight, Folder, FolderPlus, Menu, Plus, SquarePen, Settings, Target, X } from "@lucide/svelte";
  import Button from "$lib/components/ui/button/button.svelte";
  import WorkingDirectoryDialog from "./WorkingDirectoryDialog.svelte";
  import type { ConversationSummary } from "$lib/contracts";

  let {
    goals, notices, ongoal, onnewgoal,
    conversations,
    current,
    onselect,
    onnew,
    oncreatefolder,
    creating = false,
  }: {
    notices: Record<string,string>;
    goals: import("$lib/persistent-goals").GoalSummary[];
    ongoal: (conversation:string,goal:string)=>void;
    onnewgoal: ()=>void;
    conversations: ConversationSummary[];
    current: string;
    onselect: (id: string) => void;
    onnew: (workingDirectory?: string) => void;
    oncreatefolder: (workingDirectory: string) => Promise<boolean>;
    creating?: boolean;
  } = $props();
  let open = $state(false);
  let folderDialog = $state(false);
  let folderTrigger: HTMLElement | null = null;
  const collapsed = new SvelteSet<string | undefined>();
  const flagged = $derived(new Set(goals.filter(g => g.attention).map(g => g.conversationId)));
  const groups = $derived.by(() => {
    const byDirectory = new Map<string | undefined, ConversationSummary[]>();
    for (const conversation of conversations) {
      const path = conversation.config.workingDirectory;
      const entries = byDirectory.get(path) ?? [];
      entries.push(conversation);
      byDirectory.set(path, entries);
    }
    return byDirectory;
  });
  const selected = $derived(conversations.find(({ id }) => id === current));
  $effect(() => {
    if (selected) {
      const path = selected.config.workingDirectory;
      untrack(() => collapsed.delete(path));
    }
  });

  function folderName(path: string | undefined) {
    if (path === undefined) return "Default workspace";
    const segments = path.startsWith("/") ? path.split("/") : path.split(/[\\/]+/);
    return segments.filter(Boolean).at(-1) ?? path;
  }

</script>

{#snippet navigation()}
  <div class="sidebar-heading">
    <a href="/" class="brand">
      <img src={`${base}/logo.svg`} alt="" width="32" height="32" />
      ChatOllama
    </a>
    <div class="heading-actions">
      <Button
        variant="ghost"
        size="icon"
        aria-label="New conversation in a folder"
        title="New conversation in a folder"
        disabled={creating}
        onclick={async (event) => {
          folderTrigger = open ? document.getElementById("history-trigger") : event.currentTarget;
          open = false;
          await tick();
          folderDialog = true;
        }}><FolderPlus size={18} /></Button
      >
      <Button
        variant="ghost"
        size="icon"
        aria-label="New conversation"
        data-tip="New conversation"
        disabled={creating}
        onclick={() => {
          open = false;
          onnew();
        }}><SquarePen size={18} /></Button
      >
    </div>
  </div>
  <nav aria-label="Conversations" class="conversation-list">
    <div class="folder-heading goal-heading">
      <Target size={15}/><strong>Goals</strong>
      <Button variant="ghost" size="icon" aria-label="New goal" title="New goal" disabled={creating} onclick={()=>{open=false;onnewgoal();}}><Plus size={16}/></Button>
    </div>
    {#each goals as goal (goal.id)}
      <a class="goal-link" class:active={goal.conversationId===current} href={"/?conversation="+goal.conversationId+"&goal="+goal.id}
        onclick={(event)=>{if(event.metaKey||event.ctrlKey||event.shiftKey)return; event.preventDefault();open=false;ongoal(goal.conversationId,goal.id);}}>
        <span class="truncate">{goal.title}
          {#if goal.nextCheck}<time datetime={new Date(goal.nextCheck).toISOString()}>{new Date(goal.nextCheck).toLocaleString(undefined,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})}</time>{/if}
        </span>
        <small class:attention={goal.attention!==null}>{goal.attention || goal.status}</small>
      </a>
    {/each}
    {#each groups as [path, entries] (path)}
      {@const name = folderName(path)}
      {@const expanded = !collapsed.has(path)}
      <div role="group" aria-label={path ?? name} class="folder-group">
        <div class="folder-heading">
          <button
            type="button"
            class="folder-toggle"
            aria-expanded={expanded}
            title={path ?? name}
            onclick={() => {
              if (expanded) collapsed.add(path);
              else collapsed.delete(path);
            }}
          >
            {#if expanded}<ChevronDown size={14} />{:else}<ChevronRight size={14} />{/if}
            <Folder size={15} />
            <span class="truncate">{name}</span>
          </button>
          {#if path}
            <Button
              variant="ghost"
              size="icon"
              class="folder-new"
              aria-label={`New conversation in ${name}`}
              title={`New conversation in ${path}`}
              disabled={creating}
              onclick={() => {
                open = false;
                collapsed.delete(path);
                onnew(path);
              }}><Plus size={15} /></Button
            >
          {/if}
        </div>
        {#if expanded}
          {#each entries as conversation (conversation.id)}
            <a
              href={`/?conversation=${encodeURIComponent(conversation.id)}`}
              class:active={current === conversation.id}
              aria-current={current === conversation.id ? "page" : undefined}
              title={conversation.title}
              onclick={(event) => {
                if (
                  event.button ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                open = false;
                onselect(conversation.id);
              }}
            >
              <span class="truncate">{conversation.title ?? "New conversation"}</span>
              {#if notices[conversation.id] && !flagged.has(conversation.id)}<small class="chat-notice">{notices[conversation.id]}</small>{/if}
            </a>
          {/each}
        {/if}
      </div>
    {:else}<p class="muted">No conversations yet</p>{/each}
  </nav>
  <div class="sidebar-footer">

    <a href="/settings"><Settings size={18} />Settings</a>
  </div>
{/snippet}

<aside class="sidebar desktop-history" aria-label="Conversation navigation">
  {@render navigation()}
</aside>
<Dialog.Root bind:open>
  <Dialog.Trigger
    id="history-trigger"
    class="mobile-history icon-button"
    aria-label="Open conversations"
    title="Open conversations"><Menu size={20} /></Dialog.Trigger
  >
  <Dialog.Portal>
    <Dialog.Overlay class="drawer-overlay" />
    <Dialog.Content class="history-drawer">
      <Dialog.Title class="sr-only">Conversations</Dialog.Title>
      <Dialog.Description class="sr-only"
        >Choose a conversation or start a new one.</Dialog.Description
      >
      <Dialog.Close
        class="drawer-close icon-button"
        aria-label="Close conversations"><X size={18} /></Dialog.Close
      >
      {@render navigation()}
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<WorkingDirectoryDialog bind:open={folderDialog} oncreate={oncreatefolder} restoreFocus={() => folderTrigger?.focus()} />

<style>
  .goal-heading{padding-left:8px;gap:6px}
  .goal-heading strong{flex:1}
  .goal-link time{display:block;color:var(--muted);font-size:11px}
  .chat-notice{margin-left:auto;color:var(--accent);font-weight:600}
  .goal-link{gap:6px;justify-content:space-between}
  .goal-link small{border-radius:1em;padding:2px 6px;background:var(--inset);color:var(--muted)}
  .goal-link .attention{color:var(--warning);background:#fff0d6}
  .heading-actions { display: flex; align-items: center; }
  .folder-group + .folder-group { margin-top: 8px; }
  .folder-heading {
    display: flex;
    align-items: center;
    min-height: 36px;
    gap: 2px;
    color: var(--muted);
  }
  .folder-toggle {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: flex-start;
    min-width: 0;
    min-height: 36px;
    gap: 6px;
    padding: 0 4px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: inherit;
    text-align: left;
    font-size: 13px;
    font-weight: 500;
  }
  .folder-toggle :global(svg) { flex-shrink: 0; }
  .folder-toggle:hover { background: #efefec; }
  .folder-group a { margin-left: 18px; }
  :global(.folder-new) { width: 32px; height: 32px; flex-shrink: 0; }
</style>
