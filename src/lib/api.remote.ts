import { query, command, form } from '$app/server';
import { API_KEY, API_URL } from '$env/static/private';
import { z } from 'zod';

const JobIdSchema = z.uuid();

export type ConversionStatus =
  | "stale"
  | "uploaded"
  | "processing"
  | "already_processing"
  | "cancellation_requested"
  | "cancelled"
  | "finished";

export type APIConversionResult = {
  job_id: string;
  status: Omit<ConversionStatus, "uploading" | "cancelled" | "finished">;
};

export type ConversionBody = {
  file: File;
  output_format?: string;
  force_ocr?: boolean;
  strip_existing_ocr?: boolean;
  disable_image_extraction?: boolean;
  page_range?: string | null;
  langs?: string | null;
  use_llm?: boolean;
  block_correction_prompt?: string | null;
  llm_service?: string | null;
  redo_inline_math?: boolean;
};

export type PDFFile = {
  name: string;
  type: string;
  size: number;
  uploadedAt: number;
  status: ConversionStatus;
  jobId?: string;
  downloadUrl?: string;
  errorMessage?: string;
  file: File;
  pageCount: number;
  disable_image_extraction: boolean;
};

/**
 * Convert a PDF file to markdown using form function for file uploads
 */
export const convertPDF = form(async (data) => {
  const file = data.get('file') as File;
  const output_format = (data.get('output_format') as string) || 'markdown';
  const force_ocr = (data.get('force_ocr') as string) || 'false';
  const strip_existing_ocr = (data.get('strip_existing_ocr') as string) || 'false';
  const disable_image_extraction = (data.get('disable_image_extraction') as string) || 'false';
  const use_llm = (data.get('use_llm') as string) || 'false';
  console.log({
    file,
    output_format,
    force_ocr,
    strip_existing_ocr,
    disable_image_extraction,
    use_llm
  })

  if (!file || !(file instanceof File)) {
    throw new Error('No file provided');
  }

  const formData = new FormData();
  formData.append('file', file);
  formData.append('output_format', output_format);
  formData.append('force_ocr', force_ocr);
  formData.append('strip_existing_ocr', strip_existing_ocr);
  formData.append('disable_image_extraction', disable_image_extraction);
  formData.append('use_llm', use_llm);

  const response = await fetch(`${API_URL}/convert`, {
    method: 'POST',
    headers: {
      'X-API-Key': API_KEY,
    },
    body: formData,
  });

  console.log("Convert API Response", response)

  if (!response.ok) {
    const errorText = await response.text().catch(() => response.statusText);
    throw new Error(`HTTP ${response.status}: ${errorText || response.statusText}`);
  }

  const result: APIConversionResult = await response.json();
  return result;
});

/**
 * Get the status/result of a conversion job
 */
export const getJobResult = query(JobIdSchema, async (jobId) => {
  console.log(`Requesting result for job: ${jobId}`);

  try {
    const response = await fetch(`${API_URL}/result/${jobId}`, {
      headers: {
        'X-API-Key': API_KEY,
      },
    });

    console.log(`Response for job ${jobId}:`, {
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers.entries())
    });

    // For 500 errors, try to get error details
    if (response.status === 500) {
      let errorMessage;
      try {
        const errorText = await response.text();
        console.log(`Error response body for job ${jobId}:`, errorText);
        errorMessage = errorText;
      } catch {
        errorMessage = response.statusText;
      }

      return {
        status: response.status,
        statusText: response.statusText,
        blob: null,
        error: errorMessage
      };
    }

    // For 200 responses, convert blob to ArrayBuffer which can be serialized
    if (response.status === 200 && response.ok) {
      try {
        const arrayBuffer = await response.arrayBuffer();
        const contentType = response.headers.get('content-type') || 'application/octet-stream';

        return {
          status: response.status,
          statusText: response.statusText,
          arrayBuffer: Array.from(new Uint8Array(arrayBuffer)), // Convert to serializable array
          contentType: contentType,
          blob: null
        };
      } catch (error) {
        console.error(`Failed to read response body for job ${jobId}:`, error);
        return {
          status: response.status,
          statusText: response.statusText,
          blob: null,
          error: 'Failed to read response body'
        };
      }
    }

    // For other status codes (202, 404, 499, etc.), don't include blob
    return {
      status: response.status,
      statusText: response.statusText,
      blob: null
    };
  } catch (error) {
    console.error(`Network error for job ${jobId}:`, error);

    // Re-throw with more specific error information
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new Error('Server is offline or unreachable - please check your connection');
    }

    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('Request timeout - server may be slow or unresponsive');
    }

    throw error;
  }
});

/**
 * Cancel a conversion job
 */
export const cancelJob = command(JobIdSchema, async (jobId) => {
  const response = await fetch(`${API_URL}/cancel/${jobId}`, {
    method: 'POST',
    headers: {
      'X-API-Key': API_KEY,
    },
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => response.statusText);
    throw new Error(`Failed to cancel job: HTTP ${response.status}: ${errorText || response.statusText}`);
  }

  return { success: true };
});

/**
 * Health check if online or not
 */
export const healthCheck = command(async () => {
  const response = await fetch(`${API_URL}`, {
    headers: {
      'X-API-Key': API_KEY,
    },
  });
  return response.ok && response.status === 200;
});
