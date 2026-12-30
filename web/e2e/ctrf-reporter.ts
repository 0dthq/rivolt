import type { FullConfig, Reporter, Suite, TestError } from "@playwright/test/reporter";
import CtrfReport from "playwright-ctrf-json-reporter";

// The CTRF file only feeds the run-page summary (build.yml's test-report). Playwright fails the whole run when a reporter
// throws, so whatever this one throws is printed and dropped: the tests alone decide the run.
export default class CtrfReporter implements Reporter {
  private inner?: InstanceType<typeof CtrfReport>;

  constructor(options: ConstructorParameters<typeof CtrfReport>[0]) {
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
    this.quietly(() => this.inner?.onEnd());
  }
  printsToStdio() {
    return false;
  }
}
