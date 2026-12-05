// Deploys NiriumPqKeyRegistry from artifact.json.
//   NIRIUM_EVM_DEPLOYER_KEY=0x.. node deploy.mjs [--network eip155:43113]
// Fuji by default. C-Chain mainnet (eip155:43114) also needs NIRIUM_ALLOW_MAINNET=1.
// The key is read from the environment and never printed. The contract has no owner: the deployer
// gets no rights over it.
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { avalanche, avalancheFuji } from "viem/chains";

const CHAINS = { "eip155:43113": avalancheFuji, "eip155:43114": avalanche };
const args = process.argv.slice(2);
const network = args.includes("--network") ? args[args.indexOf("--network") + 1] : "eip155:43113";
const chain = CHAINS[network];
if (!chain) { console.error(`unsupported network ${network}`); process.exit(2); }
if (network === "eip155:43114" && process.env.NIRIUM_ALLOW_MAINNET !== "1") {
  console.error("refusing to deploy on C-Chain mainnet without NIRIUM_ALLOW_MAINNET=1"); process.exit(2);
}
const key = process.env.NIRIUM_EVM_DEPLOYER_KEY;
if (!/^0x[0-9a-fA-F]{64}$/.test(key ?? "")) { console.error("NIRIUM_EVM_DEPLOYER_KEY missing or malformed"); process.exit(2); }

const artifact = JSON.parse(readFileSync(new URL("artifact.json", import.meta.url), "utf8"));
const account = privateKeyToAccount(key);
const pub = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ chain, account, transport: http() });

const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode });
console.log(`deploy tx ${hash}`);
const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
if (receipt.status !== "success") { console.error(`deploy failed: ${receipt.status}`); process.exit(1); }
const code = await pub.getCode({ address: receipt.contractAddress });
if (code !== artifact.deployedBytecode) { console.error("deployed code differs from artifact.deployedBytecode"); process.exit(1); }
console.log(JSON.stringify({ network, address: receipt.contractAddress, tx: hash, block: Number(receipt.blockNumber), deployer: account.address, codeMatchesArtifact: true }, null, 2));
