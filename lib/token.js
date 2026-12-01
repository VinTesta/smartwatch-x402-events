// Token de pagamento: USDT (United States Dollar Testa), ERC-20 de teste com EIP-3009, implantado
// pelo próprio projeto na Ethereum Sepolia (contracts/USDT.sol, registro em
// contracts/deployments/11155111.json).
//
// Fixo no código, como no relógio (zepp-app/shared/config.js): o domínio EIP-712 é parte do que
// se assina e não deve vir de configuração externa. Trocar de token = mudar aqui E no relógio.
const TOKEN = Object.freeze({
  chainId: 11155111, // Ethereum Sepolia
  address: "0xaD7F53169D4462b03a4Eab55CD65085921259961",
  name: "United States Dollar Testa", // EIP712 name (construtor do contrato)
  version: "1", // EIP712 version
  symbol: "USDT",
  decimals: 6,
});

module.exports = { TOKEN };
