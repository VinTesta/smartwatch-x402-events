// Consulta on-chain (Ethereum Sepolia) para reconciliar uma cobrança cuja liquidação pelo
// facilitator falhou ou se perdeu.
//
// Por que existe: a autorização EIP-3009 assinada pelo relógio passa pelo celular, e qualquer um
// com ela pode chamar transferWithAuthorization direto no token. Se alguém liquidar antes do
// servidor, o /settle falha com "nonce já usado", mas a cobrança FOI paga. Aqui conferimos: o nonce
// (= id da cobrança) foi usado pelo pagador? Em qual transação? Ela transferiu o valor certo ao payTo?
import { createPublicClient, http, isAddressEqual, parseAbi, parseEventLogs, PublicClient } from "viem";
import { sepolia } from "viem/chains";

// ABI mínima de um token EIP-3009 (o USDT de contracts/USDT.sol tem estes três).
export const TOKEN_ABI = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
const AUTHORIZATION_USED = TOKEN_ABI.find((item) => item.type === "event" && item.name === "AuthorizationUsed")!;

export interface AuthorizationPayment {
  used: boolean;
  transaction?: string | null;
  /** A transação que usou o nonce transferiu `amount` de `from` para `payTo` no `asset`. */
  matches?: boolean;
  reason?: string;
}

export interface FindAuthorizationParams {
  asset: string;
  from: string;
  nonce: string;
  payTo: string;
  amount: string;
}

export interface ChainReader {
  findAuthorizationPayment(params: FindAuthorizationParams): Promise<AuthorizationPayment>;
}

export class ViemChainReader implements ChainReader {
  private readonly client: PublicClient;

  /** lookbackBlocks: quantos blocos para trás procurar o evento (Sepolia: ~12 s/bloco; 5000 ≈ 16 h). */
  constructor(rpcUrl: string, private readonly lookbackBlocks = 5000n) {
    this.client = createPublicClient({ chain: sepolia, transport: http(rpcUrl) }) as PublicClient;
  }

  async findAuthorizationPayment({ asset, from, nonce, payTo, amount }: FindAuthorizationParams): Promise<AuthorizationPayment> {
    const used = await this.client.readContract({
      address: asset as `0x${string}`,
      abi: TOKEN_ABI,
      functionName: "authorizationState",
      args: [from as `0x${string}`, nonce as `0x${string}`],
    });
    if (!used) return { used: false };

    const latest = await this.client.getBlockNumber();
    const fromBlock = latest > this.lookbackBlocks ? latest - this.lookbackBlocks : 0n;
    const logs = await this.client.getLogs({
      address: asset as `0x${string}`,
      event: AUTHORIZATION_USED,
      args: { authorizer: from as `0x${string}`, nonce: nonce as `0x${string}` },
      fromBlock,
      toBlock: latest,
    });
    if (!logs.length) return { used: true, transaction: null, matches: false, reason: "evento AuthorizationUsed fora da janela consultada" };
    const transaction = logs[logs.length - 1].transactionHash;
    const receipt = await this.client.getTransactionReceipt({ hash: transaction! });
    const transfers = parseEventLogs({ abi: TOKEN_ABI, eventName: "Transfer", logs: receipt.logs }).filter((log) =>
      isAddressEqual(log.address, asset as `0x${string}`)
    );
    const matches =
      receipt.status === "success" &&
      transfers.some(
        (t) => isAddressEqual(t.args.from, from as `0x${string}`) && isAddressEqual(t.args.to, payTo as `0x${string}`) && t.args.value === BigInt(amount)
      );
    return { used: true, transaction, matches };
  }
}
