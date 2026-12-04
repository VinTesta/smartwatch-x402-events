// Token de pagamento: USDT (United States Dollar Testa), ERC-20 de teste com EIP-3009, implantado
// pelo próprio projeto na Ethereum Sepolia (contracts/USDT.sol, contracts/deployments/11155111.json).
//
// Fixo no código, como no relógio (zepp-app/shared/config.js): o domínio EIP-712 é parte do que
// se assina e não deve vir de configuração externa. Trocar de token = mudar aqui E no relógio.
export const TOKEN = Object.freeze({
  chainId: 11155111, // Ethereum Sepolia
  address: "0xaD7F53169D4462b03a4Eab55CD65085921259961" as `0x${string}`,
  name: "United States Dollar Testa", // EIP712 name (construtor do contrato)
  version: "1", // EIP712 version
  symbol: "USDT",
  decimals: 6,
});

/** Domínio EIP-712: o mesmo fixo no relógio. */
export const DOMAIN = Object.freeze({
  name: TOKEN.name,
  version: TOKEN.version,
  chainId: TOKEN.chainId,
  verifyingContract: TOKEN.address,
});

export const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export const PRIMARY_TYPE = "TransferWithAuthorization";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export function isAddress(value: unknown): value is string {
  return typeof value === "string" && ADDRESS_RE.test(value);
}

/** Comparação sem checksum (o relógio manda endereços em minúsculas). */
export function sameAddress(a: unknown, b: unknown): boolean {
  return isAddress(a) && isAddress(b) && a.toLowerCase() === b.toLowerCase();
}
