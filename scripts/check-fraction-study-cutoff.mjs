import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { checkFractionStudyCutoff } from "../src/knowledge/fraction-study-cutoff.mjs";

export { checkFractionStudyCutoff };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 1) {
    console.error("Usage: node scripts/check-fraction-study-cutoff.mjs timing.json");
    process.exitCode = 2;
  } else {
    try {
      const result = checkFractionStudyCutoff(JSON.parse(await readFile(args[0], "utf8")));
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = { "valid-cutoff-range": 0, "no-valid-cutoff": 1, "invalid-metadata": 2 }[result.status];
    } catch (error) {
      if (!(error instanceof SyntaxError) && error.syscall === undefined) throw error;
      console.error("Could not read the timing input as JSON.");
      process.exitCode = 2;
    }
  }
}
