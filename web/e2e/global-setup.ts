import { fileURLToPath } from "node:url";
import { staleBuild } from "../scripts/stale-build.mjs";

// Only on a laptop: on GitHub the build comes from another job and the file times mean nothing; a live run serves no local build.
export default function globalSetup() {
  if (process.env.CI || process.env.E2E_LIVE_URL) return;
  const why = staleBuild(fileURLToPath(new URL("..", import.meta.url)));
  if (why) throw new Error(why);
}
