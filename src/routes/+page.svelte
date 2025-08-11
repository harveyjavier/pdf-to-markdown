<script module lang="ts">
  async function getPdfPageCount(file: File): Promise<number> {
    const arrayBuffer = await file.arrayBuffer();
    const text = new TextDecoder("latin1").decode(arrayBuffer);
    const matches = text.match(/\/Type\s*\/Page\b/g);
    return matches ? matches.length : 0;
  }
</script>

<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { ScrollArea } from "$lib/components/ui/scroll-area";
  import {
    displaySize,
    FileDropZone,
    MEGABYTE,
  } from "$lib/components/file-drop-zone";
  import DownloadIcon from "@lucide/svelte/icons/download";
  import FileTextIcon from "@lucide/svelte/icons/file-text";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import StopCircleIcon from "@lucide/svelte/icons/stop-circle";
  import XIcon from "@lucide/svelte/icons/x";
  import ImageIcon from "@lucide/svelte/icons/image";
  import ImageOffIcon from "@lucide/svelte/icons/image-off";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import RefreshCWIcon from "@lucide/svelte/icons/refresh-cw";
  import { onDestroy, onMount } from "svelte";
  import { toast } from "svelte-sonner";
  import {
    convertPDF as convertPDFRemote,
    getJobResult,
    cancelJob as cancelJobRemote,
    type PDFFile,
    healthCheck,
  } from "$lib/api.remote";
  import SunIcon from "@lucide/svelte/icons/sun";
  import MoonIcon from "@lucide/svelte/icons/moon";
  import { toggleMode } from "mode-watcher";
  import { Toggle } from "$lib/components/ui/toggle";
  import { Separator } from "$lib/components/ui/separator";
  import siteConfig from "$lib/config/site";
  import { Progress } from "$lib/components/ui/progress";
  import * as Alert from "$lib/components/ui/alert";

  let { files, pollIntervals, serverStatus } = $state({
    files: [] as PDFFile[],
    pollIntervals: new Map<string, number>(),
    serverStatus: "unknown" as "online" | "offline" | "unknown",
  });

  let { isOnline } = $derived({
    isOnline: navigator.onLine,
  });

  const {
    isProcessing,
    hasFinishedFiles,
    canConvert,
    uploadedFilesCount,
    processingFilesCount,
    finishedFilesCount,
    allCancelled,
    hasServerErrors,
    hasProblematicErrors,
  } = $derived({
    isProcessing:
      files.length > 0 && files.some((file) => file.status === "processing"),
    hasFinishedFiles:
      files.length > 0 && files.some((file) => file.status === "finished"),
    canConvert:
      files.length > 0 && files.some((file) => file.status === "uploaded"),
    uploadedFilesCount: files.filter((f) => f.status === "uploaded").length,
    processingFilesCount: files.filter((f) => f.status === "processing").length,
    finishedFilesCount: files.filter(
      (f) => f.status === "finished" && f.downloadUrl,
    ).length,
    allCancelled:
      files.length > 0 && files.every((f) => f.status === "cancelled"),
    hasServerErrors:
      files.length > 0 &&
      files.some(
        (f) =>
          f.status === "cancelled" &&
          f.errorMessage &&
          (f.errorMessage.includes("offline") ||
            f.errorMessage.includes("unreachable") ||
            f.errorMessage.includes("Server is offline") ||
            f.errorMessage.includes("ECONNRESET") ||
            f.errorMessage.includes("ENOTFOUND") ||
            f.errorMessage.includes("ETIMEDOUT") ||
            f.errorMessage.includes("Connection lost")),
      ),
    hasProblematicErrors:
      files.length > 0 &&
      files.some(
        (f) =>
          f.errorMessage &&
          (f.errorMessage.includes(
            "Worker finished but no result was reported",
          ) ||
            f.errorMessage.includes("HTTP 500")),
      ),
  });

  const { expensive_process } = $derived({
    expensive_process: files.length > 5 || files.some((f) => f.pageCount >= 30),
  });

  function resetAll() {
    // Clear all polling intervals
    for (const interval of pollIntervals.values()) {
      clearInterval(interval);
    }
    pollIntervals.clear();

    // Revoke all download URLs
    for (const file of files) {
      if (file.downloadUrl) {
        URL.revokeObjectURL(file.downloadUrl);
      }
    }

    // Clear the files array
    files = [];

    toast.info("Ready for new files");
  }

  async function startPolling(pdfFile: PDFFile) {
    if (!pdfFile.jobId) return;

    const interval = setInterval(async () => {
      try {
        // Use remote function instead of direct API call
        const result = await getJobResult(pdfFile.jobId!);

        // Handle HTTP 202 (still processing)
        if (result.status === 202) {
          return;
        }

        // Handle successful completion
        if (result.status === 200) {
          // Convert arrayBuffer back to blob if present
          if (result.arrayBuffer && result.contentType) {
            const uint8Array = new Uint8Array(result.arrayBuffer);
            const blob = new Blob([uint8Array], { type: result.contentType });
            pdfFile.downloadUrl = URL.createObjectURL(blob);
          } else if (result.blob) {
            // Fallback for direct blob (shouldn't happen with new code)
            pdfFile.downloadUrl = URL.createObjectURL(result.blob);
          }

          pdfFile.status = "finished";

          clearInterval(interval);
          pollIntervals.delete(pdfFile.jobId!);

          toast.success(`${pdfFile.name} converted successfully!`);
          return;
        }

        // Handle cancellation
        if (result.status === 499) {
          throw new Error("Conversion was cancelled");
        }

        // Handle job not found (could be expired or cancelled)
        if (result.status === 404) {
          // If this file shows as cancelled, don't treat it as an error
          if (pdfFile.status === "cancelled") {
            console.warn(
              `Job ${pdfFile.jobId} was cancelled, stopping polling`,
            );
            clearInterval(interval);
            pollIntervals.delete(pdfFile.jobId!);
            return;
          }
          throw new Error("Job not found or expired");
        }

        // Handle 500 errors specifically
        if (result.status === 500) {
          console.error(`Server error for job ${pdfFile.jobId}:`, result);

          // Check if this is a permanent failure (worker finished without result)
          if (
            result.error &&
            result.error.includes("Worker finished but no result was reported")
          ) {
            throw new Error(`Server processing failed: ${result.error}`);
          }

          return console.warn(
            `Server error polling ${pdfFile.name}, will retry:`,
            result.error || result.statusText,
          );
        }

        throw new Error(`HTTP ${result.status}: ${result.statusText}`);
      } catch (error) {
        console.error("Polling error:", error);

        // Handle different types of errors
        if (error instanceof TypeError && error.message.includes("fetch")) {
          // Network error - server is likely offline
          console.warn(
            `Network error polling ${pdfFile.name}, server may be offline. Will stop polling.`,
            error,
          );

          // Stop polling and mark file as cancelled due to server offline
          pdfFile.status = "cancelled";
          pdfFile.errorMessage =
            "Server is offline or unreachable - please check your connection and retry";
          clearInterval(interval);
          pollIntervals.delete(pdfFile.jobId!);

          // Update server status
          serverStatus = "offline";

          toast.error(`Connection lost while converting ${pdfFile.name}`, {
            description:
              "Server appears to be offline. You can retry when it's back online.",
          });

          return;
        }

        // Handle server errors that indicate the job should be cancelled
        if (
          error instanceof Error &&
          (error.message.includes("Server is offline") ||
            error.message.includes("unreachable") ||
            error.message.includes("ECONNRESET") ||
            error.message.includes("ENOTFOUND") ||
            error.message.includes("ETIMEDOUT"))
        ) {
          // Stop polling and mark file as cancelled due to server issues
          pdfFile.status = "cancelled";
          pdfFile.errorMessage = error.message;
          clearInterval(interval);
          pollIntervals.delete(pdfFile.jobId!);

          // Update server status
          serverStatus = "offline";

          toast.error(`Connection lost while converting ${pdfFile.name}`, {
            description:
              "Server connection failed. You can retry when it's back online.",
          });

          return;
        }

        // Only stop polling on certain errors, continue on others
        if (
          error instanceof Error &&
          (error.message.includes("cancelled") ||
            error.message.includes("not found") ||
            error.message.includes("expired") ||
            error.message.includes("Server processing failed"))
        ) {
          pdfFile.status = "cancelled";
          pdfFile.errorMessage = error.message;
          clearInterval(interval);
          pollIntervals.delete(pdfFile.jobId!);

          toast.error(`Conversion failed for ${pdfFile.name}`, {
            description: pdfFile.errorMessage,
          });
        } else {
          // For other errors, just log and continue polling
          console.warn(
            `Temporary error polling ${pdfFile.name}, will retry:`,
            error,
          );
        }
      }
    }, 5000); // Poll every 5 seconds (less aggressive)

    pollIntervals.set(pdfFile.jobId, interval);
  }

  async function cancelJob(pdfFile: PDFFile) {
    if (!pdfFile.jobId) return;

    try {
      // Stop polling first
      const interval = pollIntervals.get(pdfFile.jobId);
      if (interval) {
        clearInterval(interval);
        pollIntervals.delete(pdfFile.jobId);
      }

      // Update status to cancelled immediately (before API call)
      pdfFile.status = "cancelled";
      pdfFile.errorMessage = "Cancelled by user";

      // Use remote function to cancel on server
      await cancelJobRemote(pdfFile.jobId);

      toast.info(`${pdfFile.name} conversion cancelled`);
    } catch (error) {
      console.error("Cancel error:", error);

      // Even if the server cancel fails, we've already stopped polling locally
      if (error instanceof TypeError && error.message.includes("fetch")) {
        toast.warning(`${pdfFile.name} conversion stopped locally`, {
          description:
            "Server is offline, but polling has been stopped locally",
        });
      } else {
        toast.warning(`${pdfFile.name} conversion stopped locally`, {
          description: "Server cancel may have failed, but polling has stopped",
        });
      }
    }
  }

  async function cancelProblematicJobs() {
    const problematicFiles = files.filter(
      (file) => file.status === "processing" && file.jobId,
    );

    if (problematicFiles.length === 0) {
      toast.info("No problematic jobs found to cancel");
      return;
    }

    console.log(
      `Attempting to cancel ${problematicFiles.length} problematic jobs`,
    );

    for (const file of problematicFiles) {
      try {
        await cancelJob(file);
      } catch (error) {
        console.error(`Failed to cancel job for ${file.name}:`, error);
      }
    }

    toast.info(`Cancelled ${problematicFiles.length} problematic job(s)`);
  }

  async function getResult(pdfFile: PDFFile) {
    if (!pdfFile.jobId) return;

    try {
      // Use remote function instead of direct API call
      const result = await getJobResult(pdfFile.jobId);

      if (result.status === 202) {
        // Still processing
        toast.info(`${pdfFile.name} is still being processed`, {
          description: "Please wait for the conversion to complete",
        });
        return;
      }

      if (result.status === 200) {
        // Completed - download immediately
        let blob;
        if (result.arrayBuffer && result.contentType) {
          const uint8Array = new Uint8Array(result.arrayBuffer);
          blob = new Blob([uint8Array], { type: result.contentType });
        } else if (result.blob) {
          blob = result.blob;
        }

        if (blob) {
          pdfFile.downloadUrl = URL.createObjectURL(blob);
          pdfFile.status = "finished";

          // Stop polling if it's running
          const interval = pollIntervals.get(pdfFile.jobId);
          if (interval) {
            clearInterval(interval);
            pollIntervals.delete(pdfFile.jobId);
          }

          // Trigger download
          const a = document.createElement("a");
          a.href = pdfFile.downloadUrl;
          a.download = `${pdfFile.name.replace(".pdf", "")}.zip`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);

          toast.success(`${pdfFile.name} conversion completed and downloaded!`);
        } else {
          toast.error(
            `${pdfFile.name} conversion completed but no file received`,
          );
        }
        return;
      }

      if (result.status === 499) {
        pdfFile.status = "cancelled";
        pdfFile.errorMessage = "Conversion was cancelled";
        toast.warning(`${pdfFile.name} conversion was cancelled`);
        return;
      }

      if (result.status === 404) {
        pdfFile.errorMessage = "Job not found or expired";
        toast.error(`${pdfFile.name} job not found`, {
          description: "The conversion job may have expired",
        });
        return;
      }

      if (result.status === 500) {
        pdfFile.status = "cancelled";
        pdfFile.errorMessage = result.error || "Server processing failed";

        // Stop polling if it's running
        const interval = pollIntervals.get(pdfFile.jobId);
        if (interval) {
          clearInterval(interval);
          pollIntervals.delete(pdfFile.jobId);
        }

        toast.error(`Conversion failed for ${pdfFile.name}`, {
          description: pdfFile.errorMessage,
        });
        return;
      }

      throw new Error(`HTTP ${result.status}: ${result.statusText}`);
    } catch (error) {
      console.error("Get result error:", error);

      // Handle different types of errors more gracefully
      if (error instanceof TypeError && error.message.includes("fetch")) {
        toast.error(
          `Server is offline - cannot get result for ${pdfFile.name}`,
          {
            description:
              "Please check your internet connection and try again later",
          },
        );
      } else {
        toast.error(`Failed to get result for ${pdfFile.name}`, {
          description: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }
  }

  const removeFile = (index: number) => {
    const file = files[index];

    // Cancel polling if active
    if (file.jobId && pollIntervals.has(file.jobId)) {
      const interval = pollIntervals.get(file.jobId);
      if (interval) {
        clearInterval(interval);
        pollIntervals.delete(file.jobId);
      }
    }

    // Revoke download URL if it exists
    if (file.downloadUrl) {
      URL.revokeObjectURL(file.downloadUrl);
    }

    files = [...files.slice(0, index), ...files.slice(index + 1)];
  };

  const retryFile = (index: number) => {
    const file = files[index];

    // Reset file status and error state
    files[index].status = "uploaded";
    files[index].errorMessage = undefined;
    files[index].jobId = undefined;
    files[index].downloadUrl = undefined; // Clear any previous download URL

    toast.info(`${file.name} ready for retry`);
  };

  async function checkServerStatus() {
    try {
      const online = await healthCheck();
      serverStatus = online ? "online" : "offline";

      if (
        serverStatus === "offline" &&
        files.some((f) => f.status === "processing")
      ) {
        files.forEach((file) => {
          if (file.status === "processing") {
            file.status = "cancelled";
            file.errorMessage =
              "Server is offline - conversion was interrupted";

            // Clear any polling for this file
            if (file.jobId && pollIntervals.has(file.jobId)) {
              clearInterval(pollIntervals.get(file.jobId));
              pollIntervals.delete(file.jobId);
            }
          }
        });

        toast.error("Server is offline", {
          description:
            "Ongoing conversions have been cancelled. You can retry when the server is back online.",
        });
      }

      return serverStatus;
    } catch (error) {
      console.error("Error checking server status:", error);
      serverStatus = "offline";

      // Cancel any processing files when server check fails
      if (files.some((f) => f.status === "processing")) {
        files.forEach((file) => {
          if (file.status === "processing") {
            file.status = "cancelled";
            file.errorMessage =
              "Server is unreachable - conversion was interrupted";

            // Clear any polling for this file
            if (file.jobId && pollIntervals.has(file.jobId)) {
              clearInterval(pollIntervals.get(file.jobId));
              pollIntervals.delete(file.jobId);
            }
          }
        });
      }

      throw new Error("offline");
    }
  }

  onMount(() => {
    checkServerStatus();
    const interval = setInterval(checkServerStatus, 30000); // Check every 30 seconds
    return () => clearInterval(interval);
  });

  onDestroy(() => {
    // Clean up all polling intervals
    for (const interval of pollIntervals.values()) {
      clearInterval(interval);
    }
    pollIntervals.clear();

    // Revoke all download URLs
    for (const file of files) {
      if (file.downloadUrl) {
        URL.revokeObjectURL(file.downloadUrl);
      }
    }
  });
</script>

<svelte:window
  ononline={() => {
    toast.success("You are back online!");
    isOnline = true;
  }}
  onoffline={() => {
    toast.warning("You are offline");
    isOnline = false;
  }}
/>

<svelte:head>
  <title>{siteConfig.name}</title>
  <meta name="description" content={siteConfig.description} />
</svelte:head>

<section class="p-6 lg:max-w-5xl mx-auto">
  <div class="text-center space-y-2 mb-2">
    <h1 class="text-3xl font-bold">{siteConfig.name}</h1>
    <p class="text-muted-foreground">
      {siteConfig.description} Convert multiple files at once!
    </p>

    {#if !isOnline}
      {@render alertBox(
        "offline",
        "🌐 You're currently offline. PDF conversion will not work until your connection is restored.",
      )}
    {:else if serverStatus === "offline"}
      {@render alertBox(
        "server-offline",
        "🔌 Server is currently offline or unreachable. PDF conversion is temporarily unavailable.",
      )}
    {:else if hasServerErrors}
      {@render alertBox(
        "warning",
        "⚠️ Some conversions failed due to server connectivity issues. You can retry failed files.",
      )}
    {/if}

    {#if expensive_process}
      <Alert.Root variant="warning">
        <AlertCircleIcon />
        <Alert.Title
          >There are too many files or pages to convert at once. This may affect
          performance.</Alert.Title
        >
      </Alert.Root>
    {/if}
  </div>

  <svelte:boundary>
    {@const cannot_upload =
      !isOnline || serverStatus === "offline" || allCancelled || isProcessing}
    <form
      class="space-y-4"
      enctype="multipart/form-data"
      {...convertPDFRemote.enhance(async ({ data, submit }) => {
        const filesToUpload = files.filter((f) => f.status === "uploaded");
        if (filesToUpload.length === 0) {
          toast.error("Please select at least one file first");
          return;
        }

        toast.loading(`Converting ${filesToUpload.length} file(s)...`, {
          id: "converting",
        });

        // Convert files one by one
        for (const f of filesToUpload) {
          try {
            // Set all the form fields using the FormData object
            data.set("file", f.file);
            data.set(
              "disable_image_extraction",
              f.disable_image_extraction ? "true" : "false",
            );

            await submit();

            const result = convertPDFRemote.result;

            if (!result) {
              const fileIndex = files.indexOf(f);
              files[fileIndex].status = "cancelled";
              files[fileIndex].errorMessage =
                "Server is offline or unavailable";
              toast.error(`Server is offline - ${f.name} conversion failed`);
              continue;
            }

            const { job_id } = result;

            if (job_id) {
              const fileIndex = files.indexOf(f);
              files[fileIndex].jobId = job_id;
              files[fileIndex].status = "processing";
              // Start polling for this file
              startPolling(files[fileIndex]);
            } else {
              const fileIndex = files.indexOf(f);
              files[fileIndex].status = "cancelled";
              files[fileIndex].errorMessage = "No job ID received from server";
              toast.error(
                `Oh no! Something went wrong with ${f.name} - no job ID received`,
              );
            }
          } catch (error) {
            console.error("Form submission error for", f.name, ":", error);
            const fileIndex = files.indexOf(f);
            files[fileIndex].status = "cancelled";

            if (error instanceof TypeError && error.message.includes("fetch")) {
              files[fileIndex].errorMessage =
                "Server is offline or unreachable - please check your connection";
              toast.error(`Server is offline - ${f.name} conversion failed`, {
                description:
                  "The conversion server is not responding. Please check your internet connection and try again later.",
              });
            } else if (error instanceof Error && error.name === "AbortError") {
              files[fileIndex].errorMessage =
                "Request timeout - server may be slow";
              toast.error(`Timeout error for ${f.name}`, {
                description:
                  "The server is not responding in time. Please try again.",
              });
            } else {
              files[fileIndex].errorMessage =
                error instanceof Error
                  ? error.message
                  : "Unknown error occurred";
              toast.error(`Conversion failed for ${f.name}`, {
                description: files[fileIndex].errorMessage,
              });
            }
          }
        }

        const successfulUploads = filesToUpload.filter((f, index) => {
          const fileIndex = files.indexOf(f);
          return files[fileIndex].status === "processing";
        });

        if (successfulUploads.length > 0) {
          toast.success(
            `Started conversion for ${successfulUploads.length} file(s)!`,
            {
              id: "converting",
            },
          );
        } else {
          toast.dismiss("converting");
        }
      })}
    >
      <FileDropZone
        name="file"
        disabled={cannot_upload}
        onUpload={async (filesArray: File[]) => {
          const t = toast.loading("Uploading...");
          let addedCount = 0;
          let duplicateCount = 0;

          for (const f of filesArray) {
            // Check if file already exists (by name and size)
            const existingFile = files.find(
              (existing) =>
                existing.name === f.name && existing.size === f.size,
            );

            if (existingFile) {
              duplicateCount++;
              continue;
            }

            const pageCount = await getPdfPageCount(f);

            files.push({
              name: f.name,
              size: f.size,
              status: "uploaded",
              uploadedAt: Date.now(),
              type: f.type,
              file: f,
              pageCount,
              disable_image_extraction: false,
            });
            addedCount++;
          }

          toast.dismiss(t);

          if (addedCount > 0) {
            toast.success(
              `Added ${addedCount} file(s)` +
                (duplicateCount > 0
                  ? `, skipped ${duplicateCount} duplicate(s)`
                  : ""),
            );
          } else if (duplicateCount > 0) {
            toast.info(
              `Skipped ${duplicateCount} duplicate file(s) - already uploaded`,
            );
          }
        }}
        onFileRejected={({ file, reason }) => {
          toast.error(`${file.name} failed to upload!`, {
            description: reason,
          });
        }}
        maxFileSize={50 * MEGABYTE}
        accept="application/pdf"
        fileCount={files.length}
      />
      {#if hasFinishedFiles && !canConvert && !isProcessing}
        <Button type="button" class="w-full" onclick={resetAll}>
          Convert New Files
        </Button>
      {:else}
        <Button
          type="submit"
          class="w-full"
          disabled={isProcessing || !canConvert}
        >
          <RefreshCWIcon
            class={{
              "animate-spin": isProcessing,
            }}
          />
          {#if !isOnline}
            Offline - Connection Required
          {:else if serverStatus === "offline"}
            Server Offline - Try Again Later
          {:else if isProcessing}
            {#if expensive_process}
              Converting... Please wait, this may take a while
            {:else}
              Converting... Please wait
            {/if}
          {:else}
            Convert {uploadedFilesCount > 1
              ? `${uploadedFilesCount} Files`
              : "File"}
          {/if}
        </Button>
      {/if}
      {#if files.length > 0}
        <div class="flex flex-col gap-2 overflow-hidden">
          <div class="flex items-center justify-between overflow-hidden">
            <h2 class="text-xl font-semibold">Conversion Status</h2>
            <div class="flex items-center gap-2">
              {#if processingFilesCount > 1}
                <Button
                  variant="destructive"
                  size="sm"
                  onclick={async () => {
                    const processingFiles = files.filter(
                      (f) => f.status === "processing",
                    );
                    for (const file of processingFiles) {
                      await cancelJob(file);
                    }
                    toast.success(
                      `Cancelled ${processingFiles.length} conversions!`,
                    );
                  }}
                >
                  <StopCircleIcon class="size-4" />
                  Cancel All ({processingFilesCount})
                </Button>
              {/if}
              {#if hasProblematicErrors}
                <Button
                  variant="destructive"
                  size="sm"
                  onclick={cancelProblematicJobs}
                  title="Cancel jobs that encountered server errors"
                >
                  <AlertCircleIcon class="size-4" />
                  Fix Errors
                </Button>
              {/if}
              {#if finishedFilesCount > 1}
                <Button
                  variant="outline"
                  size="sm"
                  onclick={() => {
                    const finishedFiles = files.filter(
                      (f) => f.status === "finished" && f.downloadUrl,
                    );
                    finishedFiles.forEach((file) => {
                      if (file.downloadUrl) {
                        const a = document.createElement("a");
                        a.href = file.downloadUrl;
                        a.download = `${file.name.replace(".pdf", "")}.zip`;
                        document.body.appendChild(a);
                        a.click();
                        document.body.removeChild(a);
                      }
                    });
                    toast.success(`Downloaded ${finishedFiles.length} files!`);
                  }}
                >
                  <DownloadIcon class="size-4" />
                  Download All ({finishedFilesCount})
                </Button>
              {/if}
            </div>
          </div>
          <ScrollArea class="h-[21rem] w-full rounded-md pr-2.5">
            <div class="space-y-4">
              {#each files as file, i (file.name + file.uploadedAt)}
                <div
                  class={{
                    "border rounded-lg p-4 space-y-3": true,
                    "opacity-60": file.status === "cancelled",
                    "border-orange-500/20": file.status === "cancelled",
                    "bg-orange-500/10": file.status === "cancelled",
                  }}
                >
                  <div
                    class="flex flex-col md:flex-row md:items-center justify-between"
                  >
                    {@render fileInfo(file)}
                    {@render actionButtons(file, i)}
                  </div>

                  <div class="space-y-2">
                    <div
                      class="flex items-center flex-col md:flex-row justify-cener gap-2 text-sm"
                    >
                      <span class="font-medium">
                        Status: {@render statusBadge(file.status, file.status)}
                      </span>
                      <Separator orientation="vertical" />
                      <span
                        >Image Extraction: <span
                          class={{
                            "text-destructive": file.disable_image_extraction,
                            "text-green-600 dark:text-green-400":
                              !file.disable_image_extraction,
                          }}
                        >
                          {file.disable_image_extraction
                            ? "Disabled"
                            : "Enabled"}
                        </span></span
                      >
                    </div>

                    {@render statusMessage(file)}
                  </div>
                </div>
              {/each}
            </div>
          </ScrollArea>
        </div>
      {/if}
    </form>

    {#snippet failed(error, reset)}
      <div class="mx-auto max-w-md">
        <div
          class="rounded-lg border border-destructive/20 bg-destructive/5 p-6"
        >
          <!-- Error Icon and Title -->
          <div class="flex flex-col items-center text-center mb-6">
            <div class="rounded-full bg-destructive/10 p-3 mb-3">
              <svg
                class="h-6 w-6 text-destructive"
                fill="none"
                viewBox="0 0 24 24"
                stroke-width="2"
                stroke="currentColor"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"
                />
              </svg>
            </div>
            <h2 class="text-lg font-semibold text-destructive">
              Application Error
            </h2>
            <p class="text-sm text-destructive/80 mt-1">
              Something went wrong with the PDF conversion interface
            </p>
          </div>

          <!-- Common Causes -->
          <div class="mb-6">
            <h3 class="text-sm font-medium text-destructive mb-3">
              Common causes:
            </h3>
            <ul class="space-y-2 text-sm text-destructive/80">
              <li class="flex items-start gap-2">
                <div
                  class="rounded-full bg-destructive/20 w-1.5 h-1.5 mt-2 flex-shrink-0"
                ></div>
                <span>The conversion server is offline</span>
              </li>
              <li class="flex items-start gap-2">
                <div
                  class="rounded-full bg-destructive/20 w-1.5 h-1.5 mt-2 flex-shrink-0"
                ></div>
                <span>Network connectivity issue</span>
              </li>
              <li class="flex items-start gap-2">
                <div
                  class="rounded-full bg-destructive/20 w-1.5 h-1.5 mt-2 flex-shrink-0"
                ></div>
                <span>Temporary server error occurred</span>
              </li>
            </ul>
          </div>

          <!-- Error Details (Collapsible) -->
          <details class="mb-6 group">
            <summary
              class="cursor-pointer text-sm font-medium text-destructive/70 hover:text-destructive transition-colors select-none"
            >
              <span class="inline-flex items-center gap-2">
                <svg
                  class="h-4 w-4 transition-transform group-open:rotate-90"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke-width="2"
                  stroke="currentColor"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    d="m8.25 4.5 7.5 7.5-7.5 7.5"
                  />
                </svg>
                Technical Error Details
              </span>
            </summary>
            <div
              class="mt-3 rounded border border-destructive/20 bg-destructive/5 p-3"
            >
              <pre
                class="text-xs text-destructive/70 whitespace-pre-wrap overflow-auto max-h-32">{error &&
                typeof error === "object" &&
                "message" in error
                  ? (error as any).message
                  : "Unknown error occurred"}</pre>
            </div>
          </details>

          <!-- Actions -->
          <div class="space-y-3">
            <Button onclick={reset} variant="destructive" class="w-full">
              <RefreshCwIcon class="size-4 mr-2" />
              Try Again
            </Button>

            <p class="text-xs text-center text-destructive/70">
              If the problem persists, please check your internet connection or
              try again later.
            </p>
          </div>
        </div>
      </div>
    {/snippet}
  </svelte:boundary>
</section>

<Button
  class="fixed top-4 right-4"
  onclick={toggleMode}
  variant="outline"
  size="icon"
>
  <SunIcon
    class="h-[1.2rem] w-[1.2rem] rotate-0 scale-100 !transition-all dark:-rotate-90 dark:scale-0"
  />
  <MoonIcon
    class="absolute h-[1.2rem] w-[1.2rem] rotate-90 scale-0 !transition-all dark:rotate-0 dark:scale-100"
  />
  <span class="sr-only">Toggle theme</span>
</Button>

{#snippet statusBadge(status: string, text?: string)}
  <span
    class={{
      capitalize: true,
      "text-blue-600 dark:text-blue-400": status === "processing",
      "text-green-600 dark:text-green-400": status === "finished",
      "text-destructive": status === "cancelled",
      "text-yellow-600 dark:text-yellow-400": status === "uploaded",
      "text-orange-600 dark:text-orange-400":
        status === "cancellation_requested",
    }}
  >
    {text || status}
  </span>
{/snippet}

{#snippet fileInfo(file: PDFFile)}
  <div class="flex md:items-center gap-3">
    <FileTextIcon
      class={[
        "size-8",
        {
          "text-orange-600 dark:text-orange-400": file.status === "cancelled",
        },
      ]}
    />
    <div class="flex flex-col min-w-0">
      <span
        class={[
          "text-wrap",
          {
            "font-medium truncate": true,
            "line-through": file.status === "cancelled",
            "text-orange-600 dark:text-orange-400": file.status === "cancelled",
          },
        ]}
      >
        {file.name}
      </span>
      <div class="flex items-center gap-2">
        <span class="text-muted-foreground text-sm"
          >{displaySize(file.size)}</span
        >
        |
        <span class="text-muted-foreground text-sm">
          {file.pageCount} Page{file.pageCount > 1 ? "s" : ""}
        </span>
      </div>
    </div>
  </div>
{/snippet}

{#snippet actionButtons(file: PDFFile, index: number)}
  <div class="flex justify-center items-center gap-2 h-10">
    {#if file.status === "finished" && file.downloadUrl}
      <Button
        variant="default"
        size="sm"
        onclick={() => {
          if (file.downloadUrl) {
            const a = document.createElement("a");
            a.href = file.downloadUrl;
            a.download = `${file.name.replace(".pdf", "")}.zip`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
          }
        }}
      >
        <DownloadIcon class="size-4" />
        Download
      </Button>
    {/if}

    {#if file.status === "processing"}
      <Button
        variant="outline"
        size="sm"
        onclick={() => getResult(file)}
        title="Check if conversion is complete and download if ready"
      >
        <RefreshCwIcon class="size-4" />
        Get Result
      </Button>

      <Button
        variant="destructive"
        size="sm"
        onclick={() => cancelJob(file)}
        title="Cancel the conversion job"
      >
        <StopCircleIcon class="size-4" />
        Cancel
      </Button>
    {/if}

    {#if file.status === "uploaded"}
      <Toggle
        aria-label="toggle image extraction"
        size="sm"
        title="Press to {file.disable_image_extraction
          ? 'enable'
          : 'disable'} image extraction"
        bind:pressed={
          () => !file.disable_image_extraction,
          (p) => {
            if (p) {
              toast.success("Image extraction enabled for " + file.name);
            } else {
              toast.warning("Image extraction disabled for " + file.name);
            }
            file.disable_image_extraction = !p;
            files[index].disable_image_extraction = !p;
          }
        }
      >
        {#if !file.disable_image_extraction}
          <ImageIcon class="size-4 text-green-600 dark:text-green-400" />
        {:else}
          <ImageOffIcon class="size-4 text-destructive" />
        {/if}
      </Toggle>
      <Separator orientation="vertical" />
      <Button
        variant="outline"
        size="sm"
        onclick={() => removeFile(index)}
        title="Remove this file from the list"
        class="size-8"
      >
        <XIcon class="size-4" />
      </Button>
    {/if}

    {#if file.status === "cancelled"}
      <Button
        variant="secondary"
        size="sm"
        onclick={() => retryFile(index)}
        title="Retry this file conversion"
      >
        <RefreshCwIcon class="size-4" />
        Retry
      </Button>
      <Button
        variant="outline"
        size="sm"
        onclick={() => removeFile(index)}
        title="Remove this file from the list"
      >
        <XIcon class="size-4" />
      </Button>
    {/if}
  </div>
{/snippet}

{#snippet statusMessage(file: PDFFile)}
  {#if file.status === "processing"}
    <div class="flex items-center gap-2">
      <span class="text-sm text-muted-foreground shrink-0"
        >Converting PDF to Markdown...</span
      >
      <Progress value={null} class="w-full" />
    </div>
  {/if}

  {#if file.status === "cancelled" && file.errorMessage}
    <div
      class={{
        "text-sm p-3 rounded border": true,
        "text-destructive":
          file.errorMessage.includes("offline") ||
          file.errorMessage.includes("unreachable"),
        "bg-destructive/10":
          file.errorMessage.includes("offline") ||
          file.errorMessage.includes("unreachable"),
        "border-destructive/20":
          file.errorMessage.includes("offline") ||
          file.errorMessage.includes("unreachable"),
        "text-orange-600 dark:text-orange-400":
          !file.errorMessage.includes("offline") &&
          !file.errorMessage.includes("unreachable"),
        "bg-orange-500/10":
          !file.errorMessage.includes("offline") &&
          !file.errorMessage.includes("unreachable"),
        "border-orange-500/20":
          !file.errorMessage.includes("offline") &&
          !file.errorMessage.includes("unreachable"),
      }}
    >
      {#if file.errorMessage.includes("offline") || file.errorMessage.includes("unreachable")}
        🌐 {file.errorMessage}
      {:else}
        🚫 {file.errorMessage}
      {/if}
    </div>
  {/if}

  {#if file.status === "finished"}
    <div
      class="text-sm text-green-600 dark:text-green-400 bg-green-500/10 border border-green-500/20 p-2 rounded"
    >
      ✅ Conversion completed successfully! Click Download to get your converted
      file.
    </div>
  {/if}
{/snippet}

{#snippet alertBox(type: string, message: string)}
  <div
    class={{
      "rounded-lg p-3 text-sm flex items-center justify-center gap-2": true,
      "bg-destructive/10 border border-destructive/20 text-destructive":
        type === "offline",
      "bg-orange-500/10 border border-orange-500/20 text-orange-600 dark:text-orange-400":
        type === "server-offline",
      "bg-yellow-500/10 border border-yellow-500/20 text-yellow-600 dark:text-yellow-400":
        type === "warning",
    }}
  >
    {message}
    {#if type === "server-offline"}
      <Button
        onclick={() =>
          toast.promise(checkServerStatus(), {
            loading: "Checking server status...",
            success: (d) => `Server is now ${d}`,
            error: "Server is still offline.",
          })}
        variant="secondary"
        size="sm"
      >
        Check again
      </Button>
    {/if}
  </div>
{/snippet}
