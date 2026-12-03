// Facilitator x402 PRÓPRIO, dentro do servidor: a lógica oficial do esquema "exact" EVM
// (ExactEvmScheme do @x402/evm, a mesma do facilitator público) com uma carteira nossa que paga o
// gás do transferWithAuthorization.
//
// Por que próprio: o facilitator público (x402.org) só liquida tokens conhecidos (USDC) e não
// atende a Ethereum Sepolia; o nosso token é o USDT de contracts/USDT.sol. O facilitator nunca
// toca nos fundos: o contrato só move `value` de `from` para `to` exatamente como o relógio assinou.
const { createPublicClient, createWalletClient, http } = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const { sepolia } = require("viem/chains");
const { toFacilitatorEvmSigner } = require("@x402/evm");
const { ExactEvmScheme } = require("@x402/evm/exact/facilitator");

/**
 * @param {{ privateKey: string, rpcUrl: string, confirmationTimeoutMs?: number }} opts
 *   confirmationTimeoutMs: espera máxima pelo recibo. Abaixo do limite da função na Vercel (60 s):
 *   se estourar, o facilitator responde settlement_pending com o hash em vez de a função morrer.
 * @returns {{ address: string, verify: Function, settle: Function }} mesma interface de lib/facilitator.js
 */
function createLocalFacilitator({ privateKey, rpcUrl, confirmationTimeoutMs = 40000 }) {
  const account = privateKeyToAccount(privateKey);
  const transport = http(rpcUrl);
  const publicClient = createPublicClient({ chain: sepolia, transport });
  const wallet = createWalletClient({ account, chain: sepolia, transport });

  const signer = toFacilitatorEvmSigner(
    {
      address: account.address,
      readContract: (args) => publicClient.readContract({ ...args, args: args.args || [] }),
      verifyTypedData: (args) => publicClient.verifyTypedData(args),
      writeContract: (args) => wallet.writeContract({ ...args, args: args.args || [] }),
      sendTransaction: (args) => wallet.sendTransaction(args),
      waitForTransactionReceipt: (args) => publicClient.waitForTransactionReceipt(args),
      getCode: (args) => publicClient.getCode(args),
    },
    { confirmationTimeoutMs }
  );
  const scheme = new ExactEvmScheme(signer);

  return {
    kind: "local",
    address: account.address,
    verify: (paymentPayload, paymentRequirements) => scheme.verify(paymentPayload, paymentRequirements),
    settle: (paymentPayload, paymentRequirements) => scheme.settle(paymentPayload, paymentRequirements),
  };
}

module.exports = { createLocalFacilitator };
