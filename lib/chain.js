// Consulta on-chain (Base Sepolia) para reconciliar uma cobrança cuja liquidação pelo facilitator
// falhou ou se perdeu.
//
// Por que existe: a autorização EIP-3009 assinada pelo relógio passa pelo celular, e qualquer um
// com ela pode chamar transferWithAuthorization direto no USDC. Se alguém liquidar antes do
// servidor, o /settle do facilitator falha com "nonce já usado", mas a cobrança FOI paga. Aqui
// conferimos: o nonce (= id da cobrança) foi usado pelo pagador? Em qual transação? Essa transação
// transferiu o valor certo para o payTo certo?
const {
  createPublicClient,
  http,
  parseAbi,
  parseEventLogs,
  isAddressEqual,
} = require("viem");
const { baseSepolia } = require("viem/chains");

const DEFAULT_RPC_URL = "https://sepolia.base.org";

const USDC_ABI = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const AUTHORIZATION_USED = USDC_ABI.find((item) => item.type === "event" && item.name === "AuthorizationUsed");

/**
 * @param {{ rpcUrl?: string, client?: object, lookbackBlocks?: bigint }} opts
 *   client: um PublicClient do viem já pronto (testes); lookbackBlocks: quantos blocos para trás
 *   procurar o evento (Base: ~2 s por bloco; 5000 blocos ≈ 2,8 h).
 */
function createChainClient({ rpcUrl = DEFAULT_RPC_URL, client, lookbackBlocks = 5000n } = {}) {
  const pc = client || createPublicClient({ chain: baseSepolia, transport: http(rpcUrl) });

  return {
    /**
     * @returns {Promise<{ used: boolean, transaction?: string|null, matches?: boolean, reason?: string }>}
     *   matches = a transação que usou o nonce transferiu `amount` de `from` para `payTo` no `asset`.
     */
    async findAuthorizationPayment({ asset, from, nonce, payTo, amount }) {
      const used = await pc.readContract({
        address: asset,
        abi: USDC_ABI,
        functionName: "authorizationState",
        args: [from, nonce],
      });
      if (!used) return { used: false };

      const latest = await pc.getBlockNumber();
      const fromBlock = latest > lookbackBlocks ? latest - lookbackBlocks : 0n;
      const logs = await pc.getLogs({
        address: asset,
        event: AUTHORIZATION_USED,
        args: { authorizer: from, nonce },
        fromBlock,
        toBlock: latest,
      });
      if (!logs.length) {
        return { used: true, transaction: null, matches: false, reason: "evento AuthorizationUsed fora da janela consultada" };
      }
      const transaction = logs[logs.length - 1].transactionHash;
      const receipt = await pc.getTransactionReceipt({ hash: transaction });
      const transfers = parseEventLogs({ abi: USDC_ABI, eventName: "Transfer", logs: receipt.logs }).filter((log) =>
        isAddressEqual(log.address, asset)
      );
      const matches =
        receipt.status === "success" &&
        transfers.some(
          (t) => isAddressEqual(t.args.from, from) && isAddressEqual(t.args.to, payTo) && t.args.value === BigInt(amount)
        );
      return { used: true, transaction, matches };
    },
  };
}

module.exports = { DEFAULT_RPC_URL, USDC_ABI, createChainClient };
