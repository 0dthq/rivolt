import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { FullConfig, Reporter, Suite, TestError } from "@playwright/test/reporter";
import CtrfReport from "playwright-ctrf-json-reporter";

// The CTRF file only feeds the run-page summary (build.yml's test-report). Playwright fails the whole run when a reporter
// throws, so whatever this one throws is printed and dropped: the tests alone decide the run.
export default class CtrfReporter implements Reporter {
  private inner?: InstanceType<typeof CtrfReport>;
  private file: string;

  constructor(options: { outputDir: string; outputFile: string }) {
    this.file = join(options.outputDir, options.outputFile);
    this.quietly(() => (this.inner = new CtrfReport(options)));
  }

  private quietly(run: () => unknown) {
    try {
      run();
    } catch (err) {
      this.inner = undefined;
      console.warn(`no CTRF report for this run: ${String(err)}`);
    }
  }

  onBegin(config: FullConfig, suite: Suite) {
    this.quietly(() => this.inner?.onBegin(config, suite));
  }
  onError(error: TestError) {
    this.quietly(() => this.inner?.onError(error));
  }
  onEnd() {
    this.quietly(() => {
      if (!this.inner) return;
      this.inner.onEnd();
      this.nameTheFile();
    });
  }
  // The summary's tables show a test's name and nothing else, and several specs share a title: put the spec file in the name.
  private nameTheFile() {
    const report = JSON.parse(readFileSync(this.file, "utf8")) as { results: { tests: { name: string; filePath?: string }[] } };
    for (const t of report.results.tests) if (t.filePath) t.name = `${basename(t.filePath)} › ${t.name}`;
    writeFileSync(this.file, JSON.stringify(report));
  }
  printsToStdio() {
    return false;
  }
}
