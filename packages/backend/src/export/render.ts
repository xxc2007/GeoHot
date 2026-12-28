// One entry point for both formats. Renderers expect a canonical snapshot from data.ts.
import { renderItemDocx, renderReportDocx } from "./docx.ts";
import { throwIfAborted } from "./errors.ts";
import { renderItemPdf, renderReportPdf } from "./pdf.ts";
import type { ExportData, ExportFormat } from "./types.ts";

export interface RenderExportOptions { signal?: AbortSignal; now?: Date }

export async function renderExport(data: ExportData, format: ExportFormat, opts: RenderExportOptions = {}): Promise<Buffer> {
  throwIfAborted(opts.signal);
  if (format === "pdf") return data.type === "item" ? renderItemPdf(data, opts) : renderReportPdf(data, opts);
  return data.type === "item" ? renderItemDocx(data, opts) : renderReportDocx(data, opts);
}
