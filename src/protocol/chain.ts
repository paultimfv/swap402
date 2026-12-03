// Chain constants + ABIs. Base mainnet (the fork demo) and Base Sepolia (the testnet demo).
// The active network is picked with X402_CHAIN=base-sepolia; default is Base mainnet.
import { parseAbi, type Address, type Chain } from "viem";
import { base, baseSepolia } from "viem/chains";

export interface ChainInfo {
  chainId: number;
  viemChain: Chain;
  explorer: string;
  network: string;
  swapRouter02: Address;
  quoterV2: Address;
  v3Factory: Address;
  weth: Address;
  usdc: Address;
}

export const BASE: ChainInfo = {
  chainId: 8453,
  viemChain: base,
  explorer: "https://basescan.org",
  network: "eip155:8453",
  swapRouter02: "0x2626664c2603336E57B271c5C0b26F421741e481",
  quoterV2: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
  v3Factory: "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
  weth: "0x4200000000000000000000000000000000000006",
  usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
};

export const BASE_SEPOLIA: ChainInfo = {
  chainId: 84532,
  viemChain: baseSepolia,
  explorer: "https://sepolia.basescan.org",
  network: "eip155:84532",
  swapRouter02: "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4",
  quoterV2: "0xC5290058841028F1614F3A6F0F5816cAd0df5E27",
  v3Factory: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
  weth: "0x4200000000000000000000000000000000000006",
  usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", // Circle testnet USDC
};

const env = typeof process !== "undefined" ? process.env.X402_CHAIN : undefined;
export const CHAIN: ChainInfo = env === "base-sepolia" ? BASE_SEPOLIA : BASE;
export const chainById = (id: number) => (id === BASE_SEPOLIA.chainId ? BASE_SEPOLIA : BASE);

export interface TokenInfo {
  symbol: string;
  address: Address;
  decimals: number;
}

/** Tokens the demo funds the payer with. Any ERC-20 with a Uniswap V3 route to USDC works.
 *  The testnet demo replaces these with its own deployed tokens at startup. */
export const DEMO_TOKENS: TokenInfo[] = [
  { symbol: "USDC", address: BASE.usdc, decimals: 6 },
  { symbol: "WETH", address: BASE.weth, decimals: 18 },
  { symbol: "DEGEN", address: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed", decimals: 18 },
  { symbol: "cbBTC", address: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", decimals: 8 },
  { symbol: "AERO", address: "0x940181a94A35A4569E4529A3CDfB74e38FD98631", decimals: 18 },
  { symbol: "BRETT", address: "0x532f27101965dd16442E59d40670FaF5eBB142E4", decimals: 18 },
  { symbol: "VVV", address: "0xacfE6019Ed1A7Dc6f7B508C02d1b04ec88cC21bf", decimals: 18 },
];

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function deposit() payable",
]);

// QuoterV2 is non-view (revert-based) but safe to eth_call; typed as view so viem reads it.
export const quoterV2Abi = parseAbi([
  "function quoteExactOutput(bytes path, uint256 amountOut) view returns (uint256 amountIn, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
  "function quoteExactInput(bytes path, uint256 amountIn) view returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

export const swapRouterAbi = parseAbi([
  "struct ExactInputParams { bytes path; address recipient; uint256 amountIn; uint256 amountOutMinimum; }",
  "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
]);

export const settlerAbi = parseAbi([
  "struct TokenPermissions { address token; uint256 amount; }",
  "struct PermitTransferFrom { TokenPermissions permitted; uint256 nonce; uint256 deadline; }",
  "struct Payment { address payTo; address tokenOut; uint256 amountOut; bytes32 resource; }",
  "function settle(PermitTransferFrom permit, address payer, Payment payment, bytes path, bytes signature) returns (uint256 amountIn)",
  "event Settled(address indexed payer, address indexed payTo, address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut, bytes32 indexed resource)",
  "error BadPath()",
  "error TransferFailed()",
]);
