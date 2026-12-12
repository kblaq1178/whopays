// WhoPays constants. Every address and selector here is copied from the official starter kit
// (config.atlantic.json, contracts/ChallengeSponsor.sol, lib/forensics.mjs, lib/sponsored_tx.js).
import { parseAbi, keccak256, toHex } from 'viem';

export const ATLANTIC = Object.freeze({
  chainId: 688689,
  name: 'Pharos Atlantic Testnet',
  symbol: 'PROS',
  defaultRpcUrl: 'https://atlantic.dplabs-internal.com',
  explorerUrl: 'https://atlantic.pharosscan.xyz',
  publicRpcMaxRequestsPer5Min: 500,
});

export const CONTRACTS = Object.freeze({
  challengeSponsor: '0xfa219F1493D5ee63cEbC266327E40F0A299D431B',
  referenceApp: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983',
  faucetSponsor: '0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356',
  targetedSponsor: '0x78e4F60a08118F57b63f063bAC296cC38a4adA66',
  sponsorRegistry: '0x6971878d08a820dcd2ac83a879752788ade4f6c5',
});

export const TX_TYPE_SPONSORED = 0x53;
export const WILLPAY_SELECTOR = '0x1e0cf379';
export const RUN_SELECTOR = '0xa444f5e9'; // ReferenceApp.run(uint256), ChallengeSponsor.allowedSelector

// Index order matches ChallengeSponsor.Decision.
export const CHALLENGE_DECISIONS = Object.freeze([
  'Approved',
  'Paused',
  'WrongChain',
  'SenderMismatch',
  'NotSingleCall',
  'WrongTarget',
  'NonZeroValue',
  'WrongSelector',
  'GasLimitTooHigh',
  'InsufficientBudget',
]);

const CTX = '(uint256 chainId, address sender, uint64 nonce, uint64 gasLimit, uint256 maxFeePerGas, uint256 effectivePriorityFeePerGas, (address to, uint256 value, bytes data)[] calls, bytes payerData)';

export const sponsorAbi = parseAbi([
  `function willPay(${CTX} ctx) returns (bool)`,
]);

export const challengeAbi = parseAbi([
  'function remainingBudgetWei(address account) view returns (uint256)',
  'function granted(address account) view returns (bool)',
  'function paused() view returns (bool)',
  'function allowedTarget() view returns (address)',
  'function allowedSelector() view returns (bytes4)',
  'function maxGasLimitPerTx() view returns (uint64)',
  `function checkPayment(${CTX} ctx) view returns (uint8 decision, uint256 reserveWei, uint256 remainingWei)`,
  'event QuotaReserved(address indexed sender, uint64 indexed nonce, uint256 reservedWei, uint256 remainingWei)',
]);

export const registryAbi = parseAbi([
  'function lockedBalanceOf(address sponsor) view returns (uint256)',
  'function maxGasPriceOf(address sponsor) view returns (uint256)',
  'function withdrawalOf(address sponsor) view returns (uint256 amount, uint256 readyBlock)',
]);

export const referenceAppAbi = parseAbi([
  'function run(uint256 input) returns (uint256)',
  'function ping() returns (bool)',
  'error ZeroInput()',
]);

// Payer log topics. The first two are the verified hashes the kit hard-codes in lib/forensics.mjs.
export const TOPICS = Object.freeze({
  quotaSponsored: '0x7aeb3a6fc5527c1e9210b99d13a68b8456610b8d2d24aa64cf8ae060a911f372',
  targetedSponsored: '0xb0cea34ae7776e233b4853d167b84e1b3c2cf280c406f3686b704fe85a9cf47b',
  challengeQuotaReserved: keccak256(toHex('QuotaReserved(address,uint64,uint256,uint256)')),
});

// Known custom errors so a revert can be explained in words.
export const KNOWN_ERRORS = Object.freeze({
  '0xaf458c07': 'ZeroInput() — ReferenceApp.run(0) rejects a zero input',
});

export const DEFAULTS = Object.freeze({
  gasBufferBps: 12000n, // +20%, same as the kit
  feeHeadroomBps: 12000n, // maxFee = baseFee * 1.2 (Atlantic baseFee is flat; eth_gasPrice over-reports)
  priorityFeeWei: 0n,
  fallbackGasLimit: 150000n,
  receiptTimeoutMs: 90_000,
  // Guardrail: send() refuses any tx whose upfront reserve is above this, unless overridden.
  maxReserveWei: 200_000_000_000_000n, // 0.0002 PROS
  // Warn when one tx would reserve more than this share of the remaining budget.
  budgetShareWarnBps: 2500n, // 25%
  // Warn when the remaining budget covers fewer than this many sends of this size.
  lowRunwaySends: 10n,
  // Water level = max txs per block × max gas per tx × maxGasPrice. Kit docs: ~200 PROS at 10 gwei, ~400 PROS at 20 gwei
  // (20 billion gas). An estimate: override with WHOPAYS_WATER_LEVEL_GAS.
  waterLevelGas: 20_000_000_000n,
  // Monitor: WARN when the locked balance is less than this share above the water level.
  poolWarnMarginBps: 500n, // 5%
  // Monitor runway reference send: right-sized run(1) (44,564 sponsored estimate +20%).
  monitorGasPerSend: 53477n,
  // Real gas used by an approved run(1) on Atlantic (measured), for pool headroom in sends.
  measuredSponsoredGasUsed: 34266n,
  // Monitor drain trend: compare the locked balance with this many blocks ago (about 1 hour on Atlantic).
  monitorLookbackBlocks: 3000n,
});
