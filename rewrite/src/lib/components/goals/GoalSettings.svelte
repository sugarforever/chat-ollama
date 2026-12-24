<script lang="ts">
  import { onMount } from "svelte";
  import { api } from "$lib/client";
  import Button from "$lib/components/ui/button/button.svelte";
  let limit: number | undefined;
  let message = "";
  onMount(() => {
    void api("/api/settings/goals")
      .then((value) => (limit = value.limit))
      .catch((e) => (message = e.message));
  });
  async function save(e: SubmitEvent) {
    e.preventDefault();
    try {
      await api("/api/settings/goals", { limit });
      message = "Saved";
    } catch (error) {
      message = (error as Error).message;
    }
  }
</script>

<form class="card stack" onsubmit={save}>
  <h2>Goals</h2>
  <label
    >Unattended runs per day <input type="number" required min="0" max="10000" bind:value={limit} /></label
  >
  <p class="muted">
    Goal checks and scheduled tasks share this limit. It resets at midnight on the server. Enter 0 to prevent
    new unattended runs.
  </p>
  <Button disabled={limit === undefined} type="submit">Save limit</Button>
  <p role="status">{message}</p>
</form>
