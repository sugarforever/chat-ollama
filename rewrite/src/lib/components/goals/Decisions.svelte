<script lang="ts">
  import { api } from "$lib/client";
  import type { PendingDecision } from "$lib/persistent-goals";
  import Button from "$lib/components/ui/button/button.svelte";
  export let id: string;
  export let pending: PendingDecision[];
  let error = "";
  let sending = false;
  async function reply(item: PendingDecision, value: boolean | string) {
    if (sending) return;
    sending = true;
    error = "";
    try {
      const answer = typeof value === "string";
      await api("/api/conversations/" + id + (answer ? "/answers" : "/approvals"), {
        taskId: item.taskId,
        ...(answer ? { requestId: crypto.randomUUID(), text: value } : { key: item.key, allow: value }),
      });
    } catch (e) {
      error = (e as Error).message;
    } finally {
      sending = false;
    }
  }
</script>

{#each pending as item (item.taskId)}
  <section class="notice" aria-label="Waiting for you">
    {#if item.kind === "approval"}
      <strong>Allow {item.name} for this call?</strong>
      <pre>{JSON.stringify(item.arguments, null, 2)}</pre>
      <Button size="sm" disabled={sending} onclick={() => reply(item, true)}>Allow</Button>
      <Button size="sm" disabled={sending} variant="outline" onclick={() => reply(item, false)}>Deny</Button>
    {:else}
      <strong>{String(item.arguments.question ?? "Reply below to continue")}</strong>
      {#if Array.isArray(item.arguments.choices)}
        {#each item.arguments.choices as choice}
          <Button size="sm" disabled={sending} variant="outline" onclick={() => reply(item, String(choice))}
            >{choice}</Button
          >
        {/each}
      {/if}
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </section>
{/each}

<style>
  section {
    max-height: 33dvh;
    overflow: auto;
    overflow-wrap: anywhere;
  }
  strong {
    display: block;
    margin-bottom: 8px;
  }
  pre {
    white-space: pre-wrap;
    margin: 8px 0;
  }
</style>
