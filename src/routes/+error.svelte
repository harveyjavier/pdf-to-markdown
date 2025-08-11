<script lang="ts">
  import { page } from "$app/state";
  import { Button } from "$lib/components/ui/button";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import HomeIcon from "@lucide/svelte/icons/home";

  function reload() {
    window.location.reload();
  }

  function goHome() {
    window.location.href = "/";
  }
</script>

<div class="min-h-screen bg-gray-50 flex items-center justify-center p-6">
  <div class="max-w-md w-full bg-white rounded-lg shadow-lg p-8 text-center">
    <div class="mb-6">
      <div class="text-6xl mb-4">⚠️</div>
      <h1 class="text-2xl font-bold text-gray-900 mb-2">
        Something went wrong
      </h1>
      <p class="text-gray-600 mb-4">
        The PDF conversion service encountered an error. This usually happens
        when:
      </p>
      <ul class="text-left text-gray-600 space-y-1 mb-6 text-sm">
        <li>• The conversion server is offline</li>
        <li>• There's a network connectivity issue</li>
        <li>• A temporary server error occurred</li>
      </ul>
    </div>

    {#if page.error?.message}
      <details
        class="text-left text-sm text-gray-500 bg-gray-100 p-3 rounded mb-6"
      >
        <summary class="cursor-pointer font-medium mb-2">Error Details</summary>
        <pre class="whitespace-pre-wrap overflow-auto">{page.error
            .message}</pre>
        {#if page.status}
          <div class="mt-2 text-xs">Status: {page.status}</div>
        {/if}
      </details>
    {/if}

    <div class="space-y-3">
      <Button onclick={reload} class="w-full">
        <RefreshCwIcon class="size-4 mr-2" />
        Try Again
      </Button>

      <Button variant="outline" onclick={goHome} class="w-full">
        <HomeIcon class="size-4 mr-2" />
        Back to Home
      </Button>
    </div>

    <div class="mt-6 text-xs text-gray-500">
      If the problem persists, please check your internet connection or try
      again later.
    </div>
  </div>
</div>
