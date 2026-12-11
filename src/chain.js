// A viem chain for Pharos Atlantic that knows type 0x53. With it, a viem wallet client can sign a
// sponsored transaction just by adding `payer` (and optionally `payerData`) to the request.
import { defineChain, defineTransaction, defineTransactionReceipt, defineTransactionRequest } from 'viem';
import { serializeSponsored } from './encode.js';

export const pharosAtlantic = defineChain({
  id: 688689,
  name: 'Pharos Atlantic Testnet',
  nativeCurrency: { name: 'PROS', symbol: 'PROS', decimals: 18 },
  rpcUrls: { default: { http: ['https://atlantic.dplabs-internal.com'] } },
  blockExplorers: { default: { name: 'PharosScan', url: 'https://atlantic.pharosscan.xyz' } },
  testnet: true,
  serializers: { transaction: serializeSponsored },
  formatters: {
    transactionRequest: defineTransactionRequest({
      format: (r) => (r.payer ? { payer: r.payer, payerData: r.payerData ?? '0x' } : {}),
    }),
    transaction: defineTransaction({
      format: (t) => (t.type === '0x53' ? { type: 'sponsored', typeHex: '0x53', payer: t.payer, payerData: t.payerData } : {}),
    }),
    transactionReceipt: defineTransactionReceipt({
      // Note: receipt.payer is the DECLARED payer, not proof of who paid. Use prove().
      format: (r) => (r.type === '0x53' ? { type: 'sponsored', typeHex: '0x53', declaredPayer: r.payer } : {}),
    }),
  },
});
