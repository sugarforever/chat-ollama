<script lang="ts">
  import { Target } from "@lucide/svelte";
  import { api } from "$lib/client";
  import Button from "$lib/components/ui/button/button.svelte";
  import type { Goal, GoalCommand, Schedule } from "$lib/persistent-goals";

  export let goals: Goal[];
  export let schedules: Schedule[];
  export let conversationId: string;
  export let selected: string;
  export let refresh: () => Promise<void>;
  let editing: Goal | undefined;
  let saving = false;
  let error = "";
  $: goal = goals.find((g) => g.id === selected) ?? goals.at(-1);
  function time(at: number | null) {
    return at === null
      ? ""
      : new Date(at).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        });
  }
  function local(at: number | null) {
    if (at === null) return "";
    return new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  async function send(path: string, body: unknown) {
    if (saving) return;
    saving = true;
    error = "";
    try {
      await api(path, body);
      editing = undefined;
      await refresh();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      saving = false;
    }
  }
  function change(g: Goal, action: GoalCommand["action"], patch?: GoalCommand["patch"]) {
    return send("/api/goals/" + g.id + "/commands", {
      requestId: crypto.randomUUID(),
      expectedRevision: g.revision,
      action,
      patch,
    });
  }
  function save(event: SubmitEvent) {
    event.preventDefault();
    if (!editing) return;
    const data = new FormData(event.currentTarget as HTMLFormElement);
    const date = (key: string) => (data.get(key) ? Date.parse(String(data.get(key))) : null);
    void change(editing, "edit", {
      title: editing.title,
      outcome: editing.outcome,
      context: editing.context,
      nextCheck: date("check"),
      deadline: date("deadline"),
    });
  }
</script>

<section class="goals" aria-label="Conversation goals">
  {#if goals.length > 1}
    <select
      aria-label="Choose goal"
      value={goal?.id}
      onchange={(e) => {
        selected = e.currentTarget.value;
        editing = undefined;
      }}
    >
      {#each goals as item}<option value={item.id}>{item.title}</option>{/each}
    </select>
  {/if}
  {#if goal}
    <details open>
      <summary
        ><Target size={16} /><strong>{goal.title}</strong><span class:active={goal.status === "active"}
          >{goal.status}</span
        ></summary
      >
      {#if editing && editing.id === goal.id}
        <form onsubmit={save}>
          <label>Title<input required maxlength="120" bind:value={editing.title} /></label>
          <label>Outcome<textarea required maxlength="4000" bind:value={editing.outcome}></textarea></label>
          <label>Context<textarea maxlength="4000" bind:value={editing.context}></textarea></label>
          <div class="actions">
            <label
              >Next check<input type="datetime-local" name="check" value={local(editing.nextCheck)} /></label
            >
            <label
              >Deadline<input type="datetime-local" name="deadline" value={local(editing.deadline)} /></label
            >
          </div>
          <div class="actions">
            <Button size="sm" type="submit" disabled={saving}>Save</Button>
            <Button size="sm" type="button" variant="ghost" onclick={() => (editing = undefined)}
              >Cancel</Button
            >
          </div>
        </form>
      {:else}
        <dl>
          <dt>Outcome</dt>
          <dd>{goal.outcome}</dd>
          {#if goal.context}<dt>Context</dt>
            <dd>{goal.context}</dd>{/if}
          {#if goal.currentState}<dt>Now</dt>
            <dd>{goal.currentState}</dd>{/if}
          {#if goal.nextStep}<dt>Next</dt>
            <dd>{goal.nextStep}</dd>{/if}
          {#if goal.deadline}<dt>Deadline</dt>
            <dd>{time(goal.deadline)}</dd>{/if}
          {#if goal.status === "active"}<dt>Next check</dt>
            <dd>
              {time(goal.nextCheck ?? (goal.lastCheck ? goal.lastCheck.at + 3600000 : null)) || "Due now"}
            </dd>{/if}
          {#if goal.lastCheck}<dt>Last check</dt>
            <dd>{time(goal.lastCheck.at)} · {goal.lastCheck.note ?? "Check started"}</dd>{/if}
          {#if goal.resolution}<dt>Result</dt>
            <dd>
              {goal.resolution.summary}{#each goal.resolution.evidence as item}<p>{item}</p>{/each}
            </dd>{/if}
        </dl>
        <div class="actions">
          {#if goal.status === "draft"}<Button
              size="sm"
              disabled={saving}
              onclick={() => goal && change(goal, "start")}>Start</Button
            >
          {:else if goal.status === "active"}
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onclick={() => goal && change(goal, "pause")}>Pause</Button
            >
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onclick={() => goal && change(goal, "check")}>Check now</Button
            >
            <Button size="sm" variant="outline" disabled={saving} onclick={() => goal && change(goal, "done")}
              >Mark done</Button
            >
          {:else if goal.status === "paused"}<Button
              size="sm"
              disabled={saving}
              onclick={() => goal && change(goal, "resume")}>Resume</Button
            >
          {:else}<Button
              size="sm"
              variant="outline"
              disabled={saving}
              onclick={() => goal && change(goal, "reopen")}>Reopen</Button
            >{/if}
          {#if !goal.resolution}<Button
              size="sm"
              variant="ghost"
              onclick={() => (editing = goal && { ...goal })}>Edit</Button
            >{/if}
          <Button
            size="sm"
            variant="ghost"
            disabled={saving}
            onclick={() =>
              goal && confirm("Delete this goal and keep the conversation?") && change(goal, "delete")}
            >Delete</Button
          >
        </div>
      {/if}
    </details>
  {/if}
  {#if schedules.length}
    <details>
      <summary>Schedules ({schedules.length})</summary>
      {#each schedules as item}
        <div class="actions">
          {item.task} · {time(item.at)}
          <Button
            size="sm"
            variant="outline"
            disabled={saving}
            onclick={() => send("/api/conversations/" + conversationId + "/schedules", { id: item.id })}
            >Cancel schedule</Button
          >
        </div>
      {/each}
    </details>
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
</section>

<style>
  .goals {
    padding: 10px max(16px, calc((100% - 688px) / 2));
    border-bottom: 1px solid var(--border);
    max-height: 38dvh;
    overflow: auto;
    overflow-wrap: anywhere;
    font-size: 13px;
    background: var(--sidebar);
  }
  summary,
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  @media (max-width: 480px) {
    .actions { gap: 4px; }
    .actions :global(button) { padding-inline: 8px; }
  }
  summary {
    cursor: pointer;
    padding: 4px 0;
  }
  summary strong {
    font-size: 15px;
    flex: 1;
  }
  summary::after {
    content: "＋";
    margin-left: auto;
  }
  details[open] > summary::after {
    content: "−";
  }
  summary span {
    color: var(--muted);
    background: var(--border);
    border-radius: 1rem;
    padding: 2px 9px;
  }
  summary span.active {
    color: var(--success);
    background: #dff3e8;
  }
  dl {
    display: grid;
    grid-template-columns: 6rem minmax(0, 1fr);
    gap: 4px;
    margin: 8px 0 12px;
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    white-space: pre-wrap;
  }
  form,
  label {
    display: grid;
    gap: 6px;
  }
  input,
  textarea,
  select {
    min-width: 0;
    max-width: 100%;
    border: 1px solid var(--input);
    background: var(--surface);
    padding: 6px;
    border-radius: 6px;
  }
  [role="alert"] {
    color: var(--destructive);
  }
</style>
