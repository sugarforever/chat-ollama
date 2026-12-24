<script lang="ts">
  import GoalCard from "$lib/components/goals/GoalCard.svelte";
  import Decisions from "$lib/components/goals/Decisions.svelte";
  import type {GoalSummary} from "$lib/persistent-goals";
  import ConversationTurn from "$lib/components/ConversationTurn.svelte";
  import { conversationTurns } from "$lib/tool-activity";
  import ChatNavigation from "$lib/components/shell/ChatNavigation.svelte";
  import Button from "$lib/components/ui/button/button.svelte";
  import Textarea from "$lib/components/ui/textarea/textarea.svelte";
  import { SquarePen, ArrowUp, Square, LoaderCircle } from "@lucide/svelte";
  import AppIcon from "$lib/AppIcon.svelte";
  import ConversationSkills from "$lib/components/ConversationSkills.svelte";
  import ModelSelector from "$lib/components/ModelSelector.svelte";
  import { onMount, tick } from "svelte";
  import { pushState, replaceState } from "$app/navigation";
  import MarkdownIt from "markdown-it";
  import { api } from "$lib/client";
  import type { ConversationSnapshot, ConversationSummary } from "$lib/contracts";
  let goals:GoalSummary[]=[];
  let notices:Record<string,string>={};
  let selectedGoal="";
  let goalVersion="";
  let goalRead=0;
  async function reloadGoals(){
    const read=++goalRead;
    try{
      const {goals:list,activity}=await api("/api/goals?sidebar");
      if(disposed||read!==goalRead)return;
      goals=list;
      const next:Record<string,string>={};
      for(const id of Object.keys(activity)){
        const {attention,lastReport}=activity[id];
        const key="goal-report:"+id;
        if(lastReport && id===current && !document.hidden) localStorage.setItem(key,String(lastReport));
        if(attention)next[id]=attention;
        else if(lastReport && localStorage.getItem(key)!==String(lastReport))next[id]="New";
      }
      notices=next;
    }catch(e){if(!disposed)error=(e as Error).message;}
  }
  async function newGoal(){
    try{
      if(await createConversation()){
        draft="/goal ";
        await tick();
        document.getElementById("message")?.focus();
      }
    }catch(e){error=(e as Error).message;}
  }
  let conversations: ConversationSummary[] = [];
  let catalog: { id: string; models: { id: string; name: string }[] }[] = [];
  let providers: import("$lib/contracts").PublicProvider[] = [];
  let current = "";
  let snapshot: ConversationSnapshot | undefined;
  let draft = "";
  let sending = false;
  let error = "";
  let steering = "";
  let connection = "Connecting";
  let creating = false;
  let loading = true;
  let source: any;
  let stream: EventSource | undefined;
  let validSources = new Set<string>();
  let generation = 0;
  // Local stream delivery order also survives process-local server revision resets.
  let streamUpdates = 0;
  const md = new MarkdownIt({ html: false, linkify: false });
  md.renderer.rules.image = (tokens, idx) =>
    md.utils.escapeHtml(tokens[idx].content);
  function render(content: string, allowed: Set<string>) {
    const tokens = md.parse(content, {});
    for (const token of tokens) {
      const children = token.children;
      if (!children) continue;
      const remove: number[] = [];
      for (let i = 0; i < children.length; i++) {
        const t = children[i];
        if (t.type !== "link_open") continue;
        const href = String(t.attrGet("href") ?? "");
        if (/^https?:\/\//i.test(href)) {
          t.attrSet("rel", "noopener noreferrer");
          continue;
        }
        if (allowed.has(href)) continue;
        remove.push(i);
        const end = children.findIndex(
          (v, j) => j > i && v.type === "link_close",
        );
        if (end >= 0) remove.push(end);
      }
      token.children = children.filter((_, i) => !remove.includes(i));
    }
    return md.renderer.render(tokens, md.options, {});
  }
  $: answering = snapshot?.pending?.some(p => p.kind === "question");
  $: busy = snapshot?.status === "running" || snapshot?.status === "cancelling";
  $: currentTitle = snapshot?.title ?? conversations.find((entry) => entry.id === current)?.title ?? "New conversation";
  $: turns = conversationTurns(snapshot?.entries.filter(e => e.content || e.kind === "tool" || e.quietCount) ?? [], busy);
  let disposed = false;
  function active(own: number, id: string) {
    return !disposed && own === generation && id === current;
  }
  function applySnapshot(
    own: number,
    id: string,
    next: ConversationSnapshot,
    expectedStreamUpdates = streamUpdates,
  ) {
    if (!active(own, id) || expectedStreamUpdates !== streamUpdates) return;
    snapshot = next;
    const version=JSON.stringify([id,next.goals?.map(g=>[g.id,g.revision]),next.pending?.map(p=>p.taskId),next.goalError]);
    if(version!==goalVersion){goalVersion=version;void reloadGoals();}
    if (next.title && conversations.some((entry) => entry.id === id && entry.title !== next.title))
      conversations = conversations.map((entry) => entry.id === id ? { ...entry, title: next.title } : entry);
    void validateCitations();
  }
  async function readSnapshot(own: number, id: string) {
    const beforeRead = streamUpdates;
    const next = await api(`/api/conversations/${id}`);
    applySnapshot(own, id, next, beforeRead);
  }
  async function refresh() {
    const nextConversations = await api("/api/conversations");
    if (!disposed) conversations = nextConversations;
  }

  async function open(
    id: string,
    navigation: "push" | "replace" | "none" = "push",
    goalId="",
  ) {
    if (disposed) return;
    const own = ++generation;
    stream?.close();
    if (current !== id) {
      snapshot = undefined;
      source = undefined;
      validSources = new Set();
    }
    const changed = current !== id;
    current = id;
    selectedGoal=goalId;
    const url = `/?conversation=${encodeURIComponent(id)}`+(goalId?"&goal="+encodeURIComponent(goalId):"");
    if (navigation === "replace") replaceState(url, {});
    else if (navigation === "push" && (changed || goalId)) pushState(url, {});
    connection = "Connecting";
    try {
      await readSnapshot(own, id);
      if (!active(own, id)) return;
      stream = new EventSource(`/api/conversations/${id}/events`);
      stream.onopen = () => {
        if (active(own, id)) connection = "Connected";
      };
      stream.onerror = () => {
        if (active(own, id))
          connection = "Reconnecting — confirmed messages are saved";
      };
      stream.onmessage = (event) => {
        if (!active(own, id)) return;
        streamUpdates++;
        applySnapshot(own, id, JSON.parse(event.data).snapshot);
      };
    } catch (e) {
      if (active(own, id)) error = (e as Error).message;
    }
  }
  async function validateCitations() {
    const own = generation,
      id = current;
    const urls = [
      ...new Set(
        (snapshot?.entries.map((e) => e.content).join("\n") ?? "").match(
          /\/sources\/[a-zA-Z0-9_-]+/g,
        ) ?? [],
      ),
    ];
    for (const url of urls) {
      if (!active(own, id)) return;
      if (validSources.has(url)) continue;
      try {
        await api(`/api${url}?conversationId=${encodeURIComponent(id)}`);
        if (!active(own, id)) return;
        validSources = new Set([...validSources, url]);
      } catch {
        /* Invalid citations stay inert. */
      }
    }
  }
  async function createConversation(workingDirectory?: string) {
    if (creating || loading) return false;
    creating = true;
    const own = generation,
      id = current;
    error = "";
    try {
      const settings = await api("/api/settings");
      if (!active(own, id)) return false;
      providers = settings.providers;
      catalog = settings.catalog;
      const provider = settings.providers.find(
        (provider: import("$lib/contracts").PublicProvider) =>
          provider.id === settings.defaultProviderId,
      );
      if (!provider?.modelId)
        throw new Error(
          "Choose a default provider and model in Settings → Providers.",
        );
      const c = await api("/api/conversations", {
        providerId: provider.id,
        modelId: provider.modelId,
        knowledgeBaseIds: [],
        mcpServerIds: [],
        workingDirectory,
      });
      if (disposed) return false;
      await refresh();
      if (active(own, id)) {
        await open(c.id);
        await tick();
        document.getElementById("message")?.focus();
        return true;
      }
      return false;
    } catch (e) {
      if (active(own, id)) throw e;
      return false;
    } finally {
      creating = false;
    }
  }
  async function startCreation(workingDirectory?: string) {
    try {
      await createConversation(workingDirectory);
    } catch (e) {
      error = (e as Error).message;
    }
  }
  async function selectModel(
    selection: import("$lib/contracts").ProviderSelection,
  ) {
    const own = generation,
      id = current;
    const beforeRead = streamUpdates;
    const next = await api(`/api/conversations/${id}`, selection, "PATCH");
    if (!active(own, id)) return;
    applySnapshot(own, id, next, beforeRead);
    const list = await api("/api/conversations");
    if (active(own, id)) conversations = list;
  }
  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (sending || snapshot?.status === "cancelling" || snapshot?.mcpUncertainty || !draft.trim()) return;
    sending = true;
    const own = generation,
      id = current,
      content = draft;
    error = "";
    try {
      await api(`/api/conversations/${id}/messages`, {
        content,
        timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
        requestId: crypto.randomUUID(),
      });
      if (!active(own, id)) return;
      if (draft === content) draft = "";
      await readSnapshot(own, id);
    } catch (e) {
      if (active(own, id)) error = (e as Error).message;
    } finally {
      sending = false;
    }
  }
  async function steer(submissionId: string) {
    const own = generation, id = current;
    steering = submissionId;
    error = "";
    try {
      await api(`/api/conversations/${id}/messages/${submissionId}/steer`, {});
      if (active(own, id)) await readSnapshot(own, id);
    } catch (e) {
      if (active(own, id)) {
        error = (e as Error).message;
        await readSnapshot(own, id);
      }
    } finally { steering = ""; }
  }
  async function action(name: string) {
    const own = generation,
      id = current;
    try {
      await api(`/api/conversations/${id}/${name}`, {});
      if (!active(own, id)) return;
      await readSnapshot(own, id);
    } catch (e) {
      if (active(own, id)) error = (e as Error).message;
    }
  }
  async function clickCitation(event: MouseEvent) {
    const anchor = (event.target as HTMLElement).closest("a");
    if (!anchor) return;
    const href = anchor.getAttribute("href") ?? "";
    if (href === "#" || href.startsWith("/sources/")) event.preventDefault();
    const own = generation,
      id = current;
    if (validSources.has(href)) {
      try {
        const next = await api(
          `/api${href}?conversationId=${encodeURIComponent(id)}`,
        );
        if (active(own, id)) source = next;
      } catch (e) {
        if (!active(own, id)) return;
        error = (e as Error).message;
        validSources = new Set([...validSources].filter((x) => x !== href));
      }
    }
  }
  onMount(() => {
    const initial = generation;
    const offline = () => {
      stream?.close();
      connection = "Reconnecting — confirmed messages are saved";
    };
    const online = () => {
      if (!disposed && current) void open(current, "none");
    };
    const navigateHistory = () => {
      const selected = new URLSearchParams(location.search).get("conversation");
      if (selected) void open(selected, "none",new URLSearchParams(location.search).get("goal")??"");
      else if (!selected) {
        generation++;
        stream?.close();
        current = "";
        snapshot = undefined;
        source = undefined;
      }
    };
    window.addEventListener("popstate", navigateHistory);
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    void (async () => {
      try {
        await refresh();
        if (disposed || initial !== generation) return;
        const settings = await api("/api/settings");
        if (disposed || initial !== generation) return;
        providers = settings.providers;
        catalog = settings.catalog;
        if (conversations.length) {
          const selected = new URLSearchParams(location.search).get(
            "conversation",
          );
          await open(
            conversations.find((c) => c.id === selected)?.id ??
              conversations[conversations.length - 1].id,
            "replace",new URLSearchParams(location.search).get("goal")??"",
          );
        }
      } catch (e) {
        if (!disposed && initial === generation) error = (e as Error).message;
      } finally {
        if (!disposed) loading = false;
      }
    })();
    const timer=setInterval(reloadGoals,15000);
    document.addEventListener("visibilitychange",reloadGoals);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange",reloadGoals);
      disposed = true;
      generation++;
      stream?.close();
      window.removeEventListener("popstate", navigateHistory);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  });
</script>

<svelte:head><title>{Object.keys(notices).length ? "● " : ""}Chat · Chat Ollama</title></svelte:head>
<svelte:window
  onkeydown={(e) => {
    if (e.key === "Escape") {
      source = undefined;
    }
  }}
/>
<div class="shell">
  <ChatNavigation
    {conversations}
    {goals}
    {notices}
    ongoal={(id,goal)=>void open(id,"push",goal)}
    onnewgoal={newGoal}
    {current}
    onselect={(id) => {
      void open(id);
    }}
    onnew={startCreation}
    oncreatefolder={createConversation}
    creating={creating || loading}
  />
  <main class="main">
    <header class="topbar">
      <h1 class="top-title" title={current ? currentTitle : undefined}>
        {current ? currentTitle : "ChatOllama"}
      </h1>
      {#if snapshot}{#key current}<ConversationSkills conversationId={current} busy={busy || !!snapshot.queue?.length} />{/key}{/if}
      {#if snapshot?.selection}
        {#key current}<ModelSelector
            {providers}
            {catalog}
            selection={snapshot.selection}
            onselect={selectModel}
          />{/key}
      {/if}
      <Button
        variant="ghost"
        size="icon"
        class="mobile-new"
        aria-label="New conversation"
        title="New conversation"
        disabled={creating || loading}
        onclick={() => startCreation()}><SquarePen size={18} /></Button
      >
    </header>
    {#if current && connection !== "Connected"}<p
        class="connection-line"
        role="status"
      >
        <LoaderCircle size={14} class="animate-spin" />{connection}
      </p>{/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if snapshot}
      {#if snapshot.goals?.length || snapshot.schedules?.length}
        {#key current}<GoalCard goals={snapshot.goals??[]} schedules={snapshot.schedules??[]} selected={selectedGoal} conversationId={current} refresh={reloadGoals}/>{/key}
      {/if}
      {#if snapshot.goalError}<p class="error" role="status">{snapshot.goalError}</p>{/if}
      {#if snapshot.status === "failed" && snapshot.failureCategory === "insufficient_balance"}
        <p class="error" role="status">
          This run failed because the provider refused payment for the request
          (HTTP 402). Check your provider account balance or billing, then send a
          new message.
        </p>
      {:else if snapshot.status === "failed"}
        <p class="error" role="status">
          Run failed. Check your provider authentication and model settings,
          then send a new message.
        </p>
      {:else if snapshot.status === "interrupted" && !snapshot.mcpUncertainty}
        <p class="notice" role="status">
          The previous run was interrupted. You can send a new message.
        </p>
      {/if}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions a11y_click_events_have_key_events -->
      <div
        class="transcript"
        onclick={clickCitation}
        role="log"
        aria-label="Conversation messages"
      >
        {#each turns as turn (turn.id)}
          <ConversationTurn {turn} {render} {validSources} />
        {/each}{#if !snapshot.entries.length}<div class="empty">
            <h1>What’s on your mind?</h1>
            <p class="muted">
              Ask a question, explore an idea, or search your selected
              knowledge.
            </p>
          </div>{/if}
      </div>
      {#if snapshot.pending?.length}<Decisions id={current} pending={snapshot.pending}/>{/if}
      {#if snapshot.mcpUncertainty}<div class="notice">
          <strong>An external action has an uncertain outcome.</strong>
          <p>{snapshot.mcpUncertainty}</p>
          <p>
            Check the external system before continuing. Acknowledging does not
            repeat the action.
          </p>
          <Button disabled={busy} onclick={() => action("acknowledge")}
            >I checked the outcome — acknowledge</Button
          >
        </div>{/if}
      <form class="composer-wrap" onsubmit={send}>
        {#if snapshot.queue?.length}
          <section class="message-queue" aria-label="Queued messages">
            <div class="queue-heading"><strong>Queued messages · {snapshot.queue.length}</strong>{#if !busy}<span>Paused — send a message to resume</span>{/if}</div>
            <ul>{#each snapshot.queue as message (message.id)}
              <li><p>{message.content}</p>
                {#if message.mode === "steer"}<span class="queue-status" role="status">Steering…</span>
                {:else}<Button type="button" variant="outline" size="sm" disabled={!busy || !!steering || snapshot.status === "cancelling" || !!snapshot.mcpUncertainty} onclick={() => steer(message.id)}>Steer</Button>{/if}
              </li>
            {/each}</ul>
            {#if !busy}<Button type="button" variant="outline" size="sm" onclick={() => action("stop")}>Clear queue</Button>{/if}
            <p class="queue-hint">Steer guides the next step. Stop clears the queue.</p>
          </section>
        {/if}
        {#if busy && !snapshot.pending?.length}<div class="composer-progress" role="status"><LoaderCircle size={14} class="animate-spin" aria-hidden="true" /><span>{snapshot.status === "cancelling" ? "Stopping…" : "Responding… You can queue another message."}</span></div>{/if}
        <div class="composer" class:working={busy}>
          <label for="message" class="composer-label">Message</label><Textarea
            id="message"
            bind:value={draft}
            placeholder={answering ? "Answer the question…" : busy ? "Queue a message, or steer the response…" : "Message"}
            rows={1}
            aria-keyshortcuts="Meta+Enter Control+Enter"
            onkeydown={(event) => {
              if (
                event.key !== "Enter" ||
                event.isComposing ||
                event.keyCode === 229 ||
                event.shiftKey ||
                event.altKey ||
                !(event.metaKey || event.ctrlKey)
              )
                return;
              event.preventDefault();
              if (!event.repeat) event.currentTarget.form?.requestSubmit();
            }}
            disabled={snapshot.status === "cancelling" || !!snapshot.mcpUncertainty}
          ></Textarea>
          {#if busy}<Button
              variant="outline"
              size="icon"
              type="button"
              class="stop-button"
              aria-label="Stop"
              title="Stop"
              onclick={() => action("stop")}
              disabled={snapshot.status === "cancelling"}
              ><Square size={12} fill="currentColor" /></Button
            >
          {/if}<Button
              type="submit"
              class="send-button"
              aria-label={answering ? "Send answer" : busy ? "Queue message" : "Send message"}
              title={busy ? "Queue message (⌘/Ctrl+Enter)" : "Send message (⌘/Ctrl+Enter)"}
              disabled={sending || snapshot.status === "cancelling" || !draft.trim() || !!snapshot.mcpUncertainty}
              ><ArrowUp size={20} /></Button
            >
        </div>
      </form>{:else}<div class="workspace-empty">
        <h1>What’s on your mind?</h1>
        <p class="muted">Start a conversation with your default model.</p>
        <Button
          class="primary"
          disabled={creating || loading}
          onclick={() => startCreation()}
          >Start a conversation<AppIcon name="arrow" size={16} /></Button
        ><a href="/settings" class="empty-settings"
          >Manage models and connections</a
        >
      </div>{/if}
  </main>
</div>
{#if source}<aside class="source" aria-label="Source excerpt">
    <div class="source-header">
      <span class="eyebrow">KNOWLEDGE / SOURCE</span><Button
        variant="ghost"
        class="subtle"
        onclick={() => (source = undefined)}
        ><AppIcon name="close" size={16} />Close source</Button
      >
    </div>
    <h2>{source.title}</h2>
    {#if source.page}<p class="muted">Page {source.page}</p>{/if}
    <p style="white-space:pre-wrap">{source.text}</p>
  </aside>{/if}
