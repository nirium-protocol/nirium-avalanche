// Compiles NiriumPqKeyRegistry.sol with solc-js 0.8.28 (pinned) and writes artifact.json (abi + bytecode).
// --check: compile and fail if artifact.json differs, so the committed bytecode always matches the source.
import { readFileSync, writeFileSync } from "node:fs";
import solc from "solc";

const SOURCE = "NiriumPqKeyRegistry.sol";
const input = {
  language: "Solidity",
  sources: { [SOURCE]: { content: readFileSync(new URL(SOURCE, import.meta.url), "utf8") } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "paris",
    metadata: { bytecodeHash: "none" },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } },
  },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors ?? []).filter((e) => e.severity === "error");
if (errors.length) { for (const e of errors) console.error(e.formattedMessage); process.exit(1); }
const c = out.contracts[SOURCE].NiriumPqKeyRegistry;
const artifact = {
  contractName: "NiriumPqKeyRegistry",
  compiler: `solc ${solc.version()}`,
  settings: { optimizer: input.settings.optimizer, evmVersion: input.settings.evmVersion, bytecodeHash: "none" },
  abi: c.abi,
  bytecode: "0x" + c.evm.bytecode.object,
  deployedBytecode: "0x" + c.evm.deployedBytecode.object,
};
const text = JSON.stringify(artifact, null, 2) + "\n";
const path = new URL("artifact.json", import.meta.url);
if (process.argv.includes("--check")) {
  let committed = "";
  try { committed = readFileSync(path, "utf8"); } catch {}
  if (committed !== text) { console.error("artifact.json does not match the source: run `npm run build`"); process.exit(1); }
  console.log("artifact.json matches the source");
} else {
  writeFileSync(path, text);
  console.log(`wrote artifact.json (${artifact.compiler}, ${(artifact.deployedBytecode.length - 2) / 2} bytes deployed)`);
}
