// Aviso de cobrança nova por push (ntfy.sh). O app ntfy no celular mostra a notificação e o app
// Zepp a espelha no relógio: zero código no relógio. O aviso é só um gatilho; quem decide o que
// assinar é o relógio, depois de buscar e conferir a cobrança.
//
// O tópico funciona como senha (quem souber o nome lê as mensagens): use um nome aleatório longo
// e não ponha identificadores no texto (sem endereço, sem id).
const { formatUnits, DISPLAY } = require("./invoices.js");

const DEFAULT_NTFY_URL = "https://ntfy.sh";

function notificationText(invoice) {
  const value = `${formatUnits(invoice.amount, DISPLAY.decimals)} ${DISPLAY.symbol}`;
  return invoice.description ? `${value} · ${invoice.description}` : value;
}

/**
 * @param {{ baseUrl?: string, topic?: string, fetchImpl?: Function, timeoutMs?: number }} opts
 * Sem tópico, o notificador fica desligado (não falha a criação da cobrança).
 */
function createNotifier({ baseUrl = DEFAULT_NTFY_URL, topic, fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  if (!topic) {
    return {
      enabled: false,
      async invoiceCreated() {
        return { sent: false, reason: "NTFY_TOPIC não configurado" };
      },
    };
  }
  const base = String(baseUrl).replace(/\/+$/, "");
  return {
    enabled: true,
    async invoiceCreated(invoice) {
      // Publicação em JSON (POST na raiz): aceita UTF-8 no título, ao contrário dos headers.
      try {
        const res = await fetchImpl(base + "/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            topic,
            title: "Nova cobrança x402",
            message: notificationText(invoice),
            tags: ["moneybag"],
            priority: 4,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        return res.ok ? { sent: true } : { sent: false, reason: "HTTP " + res.status };
      } catch (e) {
        return { sent: false, reason: e.message };
      }
    },
  };
}

module.exports = { DEFAULT_NTFY_URL, createNotifier, notificationText };
