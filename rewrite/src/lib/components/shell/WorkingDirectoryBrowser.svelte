<script lang="ts">
  import { ArrowUp, Folder, LoaderCircle } from "@lucide/svelte";
  import { onMount, tick } from "svelte";
  import Button from "$lib/components/ui/button/button.svelte";
  import { api } from "$lib/client";
  import type { WorkingDirectoryListing } from "$lib/contracts";

  let { initialPath, onselect, onclose }: {
    initialPath: string;
    onselect: (path: string) => void;
    onclose: () => void;
  } = $props();

  let listing = $state<WorkingDirectoryListing>();
  let loading = $state(true);
  let error = $state("");
  let currentPath = $state<HTMLParagraphElement>();
  let disposed = false;

  async function load(path?: string) {
    loading = true;
    error = "";
    try {
      const query = path ? `?${new URLSearchParams({ path })}` : "";
      const result: WorkingDirectoryListing = await api(`/api/working-directories${query}`);
      if (disposed) return;
      listing = result;
      await tick();
      if (!disposed) currentPath?.focus();
    } catch (e) {
      if (!disposed) error = (e as Error).message;
    } finally {
      if (!disposed) loading = false;
    }
  }

  onMount(() => {
    void load(initialPath);
    return () => { disposed = true; };
  });
</script>

<section aria-label="Browse server folders" class="folder-browser" aria-busy={loading}>
  <div class="browser-toolbar">
    <Button type="button" size="sm" variant="outline" onclick={() => load()} disabled={loading}>Home</Button>
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label="Up one folder"
      disabled={loading || !listing?.parentPath}
      onclick={() => load(listing?.parentPath ?? undefined)}
    ><ArrowUp size={15} />Up</Button>
    <Button type="button" size="sm" variant="ghost" onclick={onclose}>Close browser</Button>
  </div>
  {#if listing}
    <p class="browser-path" tabindex="-1" bind:this={currentPath}>{listing.path}</p>
  {/if}
  {#if error}<p class="browser-error" role="alert">{error}</p>{/if}
  {#if loading}
    <p class="browser-status" role="status"><LoaderCircle size={14} class="animate-spin" />Loading folders…</p>
  {:else if listing}
    <ul class="folder-list">
      {#each listing.folders as folder (folder.path)}
        <li><Button type="button" variant="ghost" onclick={() => load(folder.path)}>
          <Folder size={16} /><span>{folder.name}</span>
        </Button></li>
      {:else}
        <li class="browser-status">No subfolders</li>
      {/each}
    </ul>
  {/if}
  {#if listing}
    <div class="browser-selection">
      <Button type="button" size="sm" variant="outline" disabled={loading} onclick={() => listing && onselect(listing.path)}>
        Select this folder
      </Button>
    </div>
  {/if}
</section>

<style>
  .folder-browser { margin-top: 12px; padding: 8px; border: 1px solid var(--border); border-radius: 8px; }
  .browser-toolbar { display: flex; flex-wrap: wrap; gap: 6px; }
  .browser-path { overflow-wrap: anywhere; font-size: 13px; margin: 8px 0 4px; }
  .folder-list { list-style: none; margin: 4px 0; padding: 0; max-height: min(220px, 30dvh); overflow: auto; }
  .folder-list :global(button) { width: 100%; justify-content: flex-start; }
  .folder-list :global(svg) { flex-shrink: 0; }
  .folder-list span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .browser-status { display: flex; align-items: center; gap: 6px; margin: 8px 0; color: var(--muted); font-size: 13px; }
  .browser-error { margin: 8px 0; color: var(--destructive); font-size: 13px; }
  .browser-selection { display: flex; justify-content: flex-end; margin-top: 8px; }
</style>
