<script lang="ts">
  import { onDestroy } from 'svelte';
  import Button from '$lib/components/ui/button/button.svelte';

  let { content }: { content: string } = $props();
  let label = $state('Copy Markdown');
  let copying = $state(false);
  let reset: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  onDestroy(() => { disposed = true; clearTimeout(reset); });

  async function copy() {
    copying = true;
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(content);
      label = 'Copied';
    } catch {
      label = 'Copy failed';
    } finally {
      copying = false;
      if (!disposed) reset = setTimeout(() => { label = 'Copy Markdown'; }, 2000);
    }
  }
</script>

<Button type="button" variant="outline" size="sm" onclick={copy} disabled={copying} aria-live="polite">{label}</Button>
