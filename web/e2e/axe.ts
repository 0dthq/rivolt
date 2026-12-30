import AxeBase from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { faded } from "./settle";

// axe for every spec: it reads colours only once the colour fades have ended. The app turns light after its first paint, and
// its tabs and links fade (transition-colors), so on a busy runner a check could read the dark theme's ink on a light bar
// and report a contrast the person never sees (access-refused on WebKit, rivolt#2621).
export default class AxeBuilder extends AxeBase {
  private readonly on: Page;
  constructor(options: ConstructorParameters<typeof AxeBase>[0]) {
    super(options);
    this.on = options.page;
  }
  override async analyze() {
    await faded(this.on);
    return super.analyze();
  }
}
