// Foundry-style `deal`: find an ERC-20's balance mapping slot by probing, then write the balance directly.
// Avoids funding the demo wallet with swaps, which are slow on a cold fork.
import { encodeAbiParameters, keccak256, numberToHex, pad, type Address, type PublicClient } from "viem";
import { erc20Abi } from "../protocol/chain.js";

type Anvil = { getStorageAt?: never; setStorageAt: (a: { address: Address; index: `0x${string}`; value: `0x${string}` }) => Promise<void> };

const slotCache = new Map<string, (holder: Address) => `0x${string}`>();

export async function deal(pub: PublicClient, anvil: Anvil, token: Address, holder: Address, amount: bigint) {
  const value = pad(numberToHex(amount), { size: 32 });
  const read = () => pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] });
  const known = slotCache.get(token);
  if (known) return void (await anvil.setStorageAt({ address: token, index: known(holder), value }));

  for (let slot = 0n; slot < 64n; slot++) {
    // Solidity mapping layout: keccak(holder . slot); Vyper: keccak(slot . holder)
    const layouts = [
      (h: Address) => keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [h, slot])),
      (h: Address) => keccak256(encodeAbiParameters([{ type: "uint256" }, { type: "address" }], [slot, h])),
    ];
    for (const at of layouts) {
      const index = at(holder);
      const prev = await pub.getStorageAt({ address: token, slot: index });
      await anvil.setStorageAt({ address: token, index, value });
      if ((await read()) === amount) return void slotCache.set(token, at);
      await anvil.setStorageAt({ address: token, index, value: prev ?? pad("0x0", { size: 32 }) });
    }
  }
  throw new Error(`deal: balance slot not found for ${token}`);
}
