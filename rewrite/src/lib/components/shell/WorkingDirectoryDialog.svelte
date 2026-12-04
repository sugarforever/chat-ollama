<script lang="ts">
  import { tick } from "svelte";
  import { Dialog } from "bits-ui";
  import { FolderOpen } from "@lucide/svelte";
  import Button from "$lib/components/ui/button/button.svelte";

  import WorkingDirectoryBrowser from "./WorkingDirectoryBrowser.svelte";

  let { open = $bindable(false), oncreate, restoreFocus }: {
    open?: boolean;
    oncreate: (workingDirectory: string) => Promise<boolean>;
    restoreFocus: () => void;
  } = $props();

  let desktop = $derived(typeof window === "undefined" ? undefined : (
    window as Window & { chatOllamaDesktop?: { chooseDirectory?: () => Promise<string | null> } }
  ).chatOllamaDesktop);
  let path = $state("");
  let pathInput: HTMLInputElement;
  let browserOpen = $state(false);
  let error = $state("");
  let browsing = $state(false);
  let submitting = $state(false);
  let created = false;
  $effect(() => {
    if (open) {
      path = "";
      browserOpen = false;
      error = "";
      created = false;
    }
  });

  async function browse() {
    error = "";
    if (!desktop?.chooseDirectory) {
      browserOpen = true;
      return;
    }
    browsing = true;
    try {
      const chosen = await desktop.chooseDirectory();
      if (chosen) path = chosen;
    } catch {
      error = "Could not open the folder picker. Enter the folder path instead.";
    } finally {
      browsing = false;
    }
  }

  async function closeBrowser() {
    browserOpen = false;
    await tick();
    pathInput?.focus();
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (submitting || browsing || browserOpen || !path.trim()) return;
    submitting = true;
    error = "";
    try {
      created = await oncreate(path);
      if (created) open = false;
    } catch (e) {
      error = (e as Error).message;
    } finally {
      submitting = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Portal>
    <Dialog.Overlay class="drawer-overlay workdir-overlay" />
    <Dialog.Content
      class="workdir-dialog"
      onEscapeKeydown={(event) => { if (submitting || browsing) event.preventDefault(); }}
      onInteractOutside={(event) => { if (submitting || browsing) event.preventDefault(); }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (created) document.getElementById("message")?.focus();
        else restoreFocus();
      }}
    >
      <Dialog.Title class="workdir-title">New conversation in a folder</Dialog.Title>
      <Dialog.Description class="workdir-description">
        Choose an existing folder on the computer running ChatOllama. The conversation’s coding tools start in this folder.
      </Dialog.Description>
      <form onsubmit={create}>
        <label for="conversation-working-directory">Working directory</label>
        <div class="path-row">
          <input
            id="conversation-working-directory"
            type="text"
            bind:value={path}
            bind:this={pathInput}
            placeholder="/absolute/path/to/project"
            required
            spellcheck={false}
            disabled={submitting || browserOpen}
          />
          <Button type="button" variant="outline" onclick={browse} disabled={browsing || browserOpen || submitting}>
            <FolderOpen size={16} />Browse
          </Button>
        </div>
        {#if browserOpen}
          <WorkingDirectoryBrowser
            initialPath={path}
            onselect={(selected) => {
              path = selected;
              void closeBrowser();
            }}
            onclose={closeBrowser}
          />
        {/if}
        {#if error}<p class="workdir-error" role="alert">{error}</p>{/if}
        <div class="workdir-actions">
          <Button type="button" variant="ghost" disabled={submitting || browsing} onclick={() => { open = false; }}>Cancel</Button>
          <Button type="submit" disabled={submitting || browsing || browserOpen || !path.trim()}>
            {submitting ? "Creating…" : "Create conversation"}
          </Button>
        </div>
      </form>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<style>
  :global(.workdir-dialog) {
    position: fixed;
    top: 50%;
    left: 50%;
    z-index: 51;
    transform: translate(-50%, -50%);
    width: min(460px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px);
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--surface);
    padding: 20px;
    box-shadow: 0 12px 36px #00000018;
  }
  :global(.workdir-overlay) { z-index: 50; }
  :global(.workdir-title) { margin: 0; font-size: 17px; font-weight: 600; }
  :global(.workdir-description) { margin: 8px 0 16px; color: var(--muted); font-size: 13px; }
  label { display: block; margin-bottom: 6px; font-size: 13px; font-weight: 500; }
  .path-row { display: flex; align-items: center; gap: 8px; }
  input { flex: 1; min-width: 0; }
  .workdir-error { margin: 8px 0 0; font-size: 13px; color: var(--destructive); }
  .workdir-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
