<script lang="ts">
  import NativeSelect from "$lib/components/ui/native-select/native-select.svelte";
  import Button from "$lib/components/ui/button/button.svelte";
  import Input from "$lib/components/ui/input/input.svelte";

  import { CheckCircle2 } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { api } from "./client";
  export let id: string;
  export let mode: string;
  export let service = "";
  export let onStatus: (connected: boolean) => void = () => {};
  export let beforeConnect: () => Promise<unknown> = async () => {};
  let status: any;
  $: loginPending = status?.flow?.status === "pending";
  let error = "";
  let value = "";
  let promptId = "";
  let busy = false;
  let refreshing = false;
  let generation = 0;
  let loginRequested = false;
  let loginMethod = "browser";
  let loginWindow: Window | null = null;
  let openedUrl = "";
  const desktop = () => (window as Window & {
    chatOllamaDesktop?: { openExternal(url: string): Promise<void> };
  }).chatOllamaDesktop;
  let popupBlocked = false;
  const answeredPrompts = new Set<string>();
  const browserMethod = (prompt: any) =>
    loginRequested &&
    service === "openai-codex" &&
    prompt?.type === "select" &&
    prompt.options.some((option: any) => option.id === loginMethod);
  function closeLoginWindow() {
    // A provider may isolate its page; only the still-local preparation window is ours to close.
    if (loginWindow && !openedUrl) loginWindow.close();
    loginWindow = null;
  }
  async function receive(next: any, current = generation): Promise<void> {
    if (current !== generation) return;
    status = next;
    onStatus(!!next.connected);
    if (!loginRequested) return;
    if (next.flow?.status === "pending") {
      const prompt = next.flow.prompt;
      if (browserMethod(prompt) && !answeredPrompts.has(prompt.id)) {
        answeredPrompts.add(prompt.id);
        try {
          const nextStatus = await api(`/api/providers/${id}/auth`, {
            action: "answer",
            flowId: next.flow.id,
            promptId: prompt.id,
            value: loginMethod,
          });
          if (current === generation) {
            error = "";
            await receive(nextStatus, current);
          }
        } catch (e) {
          answeredPrompts.delete(prompt.id);
          if (current === generation) error = (e as Error).message;
        }
        return;
      }
      const event = [...next.flow.events]
        .reverse()
        .find(
          (event: any) =>
            event.type === "auth_url" || event.type === "device_code",
        );
      const url =
        event &&
        safe(event.type === "auth_url" ? event.url : event.verificationUri);
      if (url && url !== openedUrl) {
        if (desktop()) {
          openedUrl = url;
          try { await desktop()!.openExternal(url); }
          catch { if (current === generation) popupBlocked = true; }
        } else if (loginWindow && !loginWindow.closed) {
          openedUrl = url;
          loginWindow.location.href = url;
        } else popupBlocked = true;
      }
    } else {
      closeLoginWindow();
      loginRequested = false;
    }
  }
  $: if (status?.flow?.prompt?.id !== promptId) {
    promptId = status?.flow?.prompt?.id ?? "";
    value =
      status?.flow?.prompt?.type === "select"
        ? (status.flow.prompt.options[0]?.id ?? "")
        : "";
  }
  async function refresh() {
    if (busy || refreshing) return;
    refreshing = true;
    const current = generation;
    try {
      const next = await api(`/api/providers/${id}/auth`);
      if (current === generation) await receive(next, current);
    } catch (e) {
      if (current === generation && loginRequested)
        error = (e as Error).message;
    } finally {
      refreshing = false;
    }
  }
  async function command(action: string, method = "browser") {
    error = "";
    const current = ++generation;
    busy = true;
    if (action === "start" && mode === "oauth") {
      closeLoginWindow();
      loginRequested = true;
      loginMethod = method;
      openedUrl = "";
      popupBlocked = false;
      answeredPrompts.clear();
      // Open during the click, before saving or fetching the authorization URL.
      const width = Math.min(520, window.screen.availWidth || 520);
      const height = Math.min(
        720,
        Math.max(1, (window.screen.availHeight || 800) - 80),
      );
      const left = Math.round(
        window.screenX + Math.max(0, (window.outerWidth - width) / 2),
      );
      const top = Math.round(
        window.screenY + Math.max(0, (window.outerHeight - height) / 2),
      );
      loginWindow = desktop() ? null : window.open(
        "about:blank",
        "_blank",
        `popup=yes,width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`,
      );
      if (loginWindow) {
        loginWindow.opener = null;
        loginWindow.document.title = "Connecting account…";
        loginWindow.document.body.textContent =
          "Preparing secure sign-in. This window will continue to your provider automatically.";
      } else if (!desktop()) popupBlocked = true;
    }
    try {
      if (action === "start") await beforeConnect();
      if (current !== generation) return;
      await receive(
        await api(`/api/providers/${id}/auth`, {
          action,
          type: mode,
          ...(action === "answer"
            ? { flowId: status.flow.id, promptId: status.flow.prompt.id, value }
            : {}),
        }),
        current,
      );
      value = "";
    } catch (e) {
      if (current !== generation) return;
      error = (e as Error).message;
      if (action === "start") {
        closeLoginWindow();
        loginRequested = false;
      }
    } finally {
      if (current === generation) busy = false;
    }
  }
  const safe = (url: string) => (/^https?:\/\//.test(url) ? url : undefined);
  onMount(() => {
    void refresh();
    const sync = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    const timer = setInterval(() => void refresh(), 1000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
      generation++;
      loginRequested = false;
      if (!openedUrl) closeLoginWindow();
    };
  });
</script>

<div class="auth-setup">
  <div class="auth-summary">
    {#if mode === "oauth" && status?.connected}
      <p class="connection-success" role="status">
        <CheckCircle2 size={16} />Account connected.
      </p>
      <p class="muted">Credentials saved on the server.</p>
    {:else}
      <p>
        {mode === "ambient"
          ? "Uses credentials configured on the server."
          : status?.connected
            ? "Credentials saved on the server."
            : "Not connected."}
      </p>
    {/if}
    {#if status?.expiresAt}
      <p class="muted">Token refreshes automatically when needed.</p>
    {/if}
  </div>
  {#if mode !== "ambient" && !loginPending}
    <div class="row">
      <Button
        variant={status?.connected ? "outline" : "default"}
        disabled={busy}
        onclick={() => command("start")}
      >{mode === "oauth" ? "Connect account" : "Guided credential setup"}</Button>
      {#if status?.connected}
        <Button variant="ghost" disabled={busy} onclick={() => command("disconnect")}>
          Disconnect
        </Button>
      {/if}
    </div>
  {/if}
  {#if loginPending}
    <div class="login-steps">
      {#if mode === "oauth"}<p class="muted" role="status">
          {popupBlocked
            ? "The sign-in window could not be opened. Use the login link below to continue."
            : "Complete sign-in in the opened window. Your connection updates automatically."}
        </p>{/if}
      {#each status.flow.events as event}
        {#if event.type === "auth_url"}<a
            href={safe(event.url)}
            target="_blank"
            rel="noreferrer">Open official login</a
          >
          {#if mode !== "oauth"}<p>{event.instructions ?? ""}</p>{/if}
        {:else if event.type === "device_code"}<a
            href={safe(event.verificationUri)}
            target="_blank"
            rel="noreferrer">Open device login</a
          >
          <p>Device code: <strong>{event.userCode}</strong></p>
        {:else}<p>{event.message}</p>
          {#each event.links ?? [] as link}<a
              href={safe(link.url)}
              target="_blank"
              rel="noreferrer">{link.label ?? "Official instructions"}</a
            >{/each}{/if}
      {/each}
      {#if status.flow.prompt && !browserMethod(status.flow.prompt)}
        {#if status.flow.prompt.type === "manual_code" && mode === "oauth"}
          <details>
            <summary>Having trouble signing in?</summary>
            <p class="muted">
              If automatic sign-in cannot finish, paste the redirect URL from your
              sign-in window.
            </p>
            <label
              >{status.flow.prompt.message}<Input
                type="password"
                bind:value
                autocomplete="off"
                placeholder={status.flow.prompt.placeholder ?? ""}
              /></label
            >
            <div class="row">
              <Button disabled={busy} onclick={() => command("answer")}>Submit redirect URL</Button>
              {#if service === "openai-codex"}
                <Button variant="outline" disabled={busy} onclick={() => command("start", "device_code")}>
                  Use device code instead
                </Button>
              {/if}
            </div>
          </details>
        {:else}
          <label
            >{status.flow.prompt.message}
            {#if status.flow.prompt.type === "select"}<NativeSelect class="w-full"
                aria-label={status.flow.prompt.message}
                bind:value
                >{#each status.flow.prompt.options as option}<option
                    value={option.id}>{option.label}</option
                  >{/each}</NativeSelect
              >
            {:else}<Input
                type={status.flow.prompt.type === "secret" ||
                status.flow.prompt.type === "manual_code"
                  ? "password"
                  : "text"}
                bind:value
                placeholder={status.flow.prompt.placeholder ?? ""}
                autocomplete="off"
              />{/if}
          </label>
          <div class="row">
            <Button disabled={busy} onclick={() => command("answer")}>Continue login</Button>
          </div>
        {/if}
      {/if}
      <div class="row">
        <Button variant="outline" disabled={busy} onclick={() => command("cancel")}>Cancel login</Button>
      </div>
    </div>
  {:else if status?.flow?.status === "failed" || status?.flow?.status === "cancelled"}<p
      role="status"
    >
      {status.flow.message ?? "Login cancelled."}
    </p>{/if}
  {#if error}<p class="auth-error" role="alert">{error}</p>{/if}
</div>

<style>
  .auth-setup,
  .auth-summary,
  .login-steps {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  .auth-summary {
    gap: 4px;
    padding: 10px 12px;
    border-radius: var(--radius);
    background: var(--sidebar);
    color: var(--muted);
    font-size: 13px;
  }
  .auth-summary:has(.connection-success) {
    background: color-mix(in srgb, var(--success) 8%, var(--surface));
  }
  .auth-setup p {
    margin: 0;
  }
  .connection-success {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--success);
  }
  .login-steps {
    border-top: 1px solid var(--border);
    padding-top: 12px;
  }
  .login-steps summary {
    cursor: pointer;
    font-weight: 500;
  }
  .login-steps details > :not(summary) {
    margin-top: 10px;
  }
  .auth-error {
    border-radius: var(--radius);
    padding: 10px 12px;
    background: color-mix(in srgb, var(--destructive) 8%, var(--surface));
    color: var(--destructive);
    font-size: 13px;
  }
</style>
