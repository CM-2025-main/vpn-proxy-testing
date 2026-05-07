import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const target = "configs/baseline.local.json";

await mkdir(dirname(target), { recursive: true });
await copyFile("configs/test-cases.example.json", target);
console.log(`Created ${target}. Edit it before running npm run collect:baseline.`);
