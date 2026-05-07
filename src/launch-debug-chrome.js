import { mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";

function parseArgs(argv) {
  const args = {
    port: 9222,
    profileDir: "output/manual-chrome-profile",
    url: "https://chatgpt.com"
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port") args.port = Number(argv[++i]);
    else if (arg === "--profile-dir") args.profileDir = argv[++i];
    else if (arg === "--url") args.url = argv[++i];
    else if (arg === "--help" || arg === "-h") {
      console.log(`Usage: node src/launch-debug-chrome.js [options]

Options:
  --port <n>            Remote debugging port. Default: 9222
  --profile-dir <path>  Chrome profile directory. Default: output/manual-chrome-profile
  --url <url>           Initial URL. Default: https://chatgpt.com
`);
      process.exit(0);
    }
  }

  return args;
}

const args = parseArgs(process.argv.slice(2));
await mkdir(args.profileDir, { recursive: true });

const chromeArgs = [
  "-na",
  "Google Chrome",
  "--args",
  `--remote-debugging-port=${args.port}`,
  `--user-data-dir=${path.resolve(args.profileDir)}`,
  "--no-first-run",
  "--no-default-browser-check",
  args.url
];

console.log(`Opening Chrome with remote debugging on http://127.0.0.1:${args.port}`);
console.log(`Profile: ${path.resolve(args.profileDir)}`);
console.log("Use that Chrome window normally, then run the CDP collector.");

const child = spawn("open", chromeArgs, { stdio: "inherit" });
child.on("exit", (code) => {
  process.exitCode = code ?? 0;
});
