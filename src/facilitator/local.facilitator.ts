// Facilitator x402 PRÓPRIO, dentro do servidor: a lógica oficial do esquema "exact" EVM
// (ExactEvmScheme do @x402/evm, a mesma do facilitator público) com uma carteira nossa que paga o
// gás do transferWithAuthorization.
//
// Por que próprio: o facilitator público (x402.org) só liquida tokens conhecidos (USDC) e não
// atende a Ethereum Sepolia; o nosso token é o USDT de contracts/USDT.sol. O facilitator nunca toca
// nos fundos: o contrato só move `value` de `from` para `to` exatamente como o relógio assinou.
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import type { Facilitator, SettleResponse, VerifyResponse } from "./facilitator";
import type { PaymentPayload, PaymentRequirements } from "../x402/x402";

export class LocalFacilitator implements Facilitator {
  readonly kind = "local" as const;
  readonly address: string;
  private readonly scheme: ExactEvmScheme;

  /**
   * @param confirmationTimeoutMs espera máxima pelo recibo, abaixo do limite da função na Vercel
   *   (60 s): se estourar, o facilitator responde settlement_pending com o hash.
   */
  constructor(privateKey: string, rpcUrl: string, confirmationTimeoutMs = 40000) {
    const account = privateKeyToAccount(privateKey as `0x${string}`);
    const transport = http(rpcUrl);
    const publicClient = createPublicClient({ chain: sepolia, transport });
    const wallet = createWalletClient({ account, chain: sepolia, transport });
    this.address = account.address;
    const signer = toFacilitatorEvmSigner(
      {
        address: account.address,
        readContract: (args: any) => publicClient.readContract({ ...args, args: args.args || [] }),
        verifyTypedData: (args: any) => publicClient.verifyTypedData(args),
        writeContract: (args: any) => wallet.writeContract({ ...args, args: args.args || [] }),
        sendTransaction: (args: any) => wallet.sendTransaction(args),
        waitForTransactionReceipt: (args: any) => publicClient.waitForTransactionReceipt(args),
        getCode: (args: any) => publicClient.getCode(args),
      } as any,
      { confirmationTimeoutMs }
    );
    this.scheme = new ExactEvmScheme(signer);
  }

  verify(paymentPayload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse> {
    return this.scheme.verify(paymentPayload as any, requirements as any) as Promise<VerifyResponse>;
  }

  settle(paymentPayload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse> {
    return this.scheme.settle(paymentPayload as any, requirements as any) as Promise<SettleResponse>;
  }
}
