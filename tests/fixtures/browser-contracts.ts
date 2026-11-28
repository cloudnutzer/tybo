/// <reference path="../../types/browser.d.ts" />
import type { JobItem } from "../../src/web/jobs";
import type { PipelineItem } from "../../src/web/pipelines";

// Typbeleg: Die Browser-Deklarationen müssen die tatsächlichen API-Daten annehmen.
export function browserContracts(job: JobItem, pipeline: PipelineItem): [BrowserJob, BrowserPipeline] {
  return [job, pipeline];
}
