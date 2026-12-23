/**
 * Henter fakturaen med portalsessionen i en header, så sessionen ikke havner i
 * adresser, browserhistorik og logs, og gemmer den under serverens filnavn.
 */
export async function downloadPortalInvoice(
  invoiceId: string,
  sessionToken: string,
): Promise<void> {
  const response = await fetch(`/api/portal/invoices/${invoiceId}/pdf`, {
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const disposition = response.headers.get("content-disposition") ?? "";
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "Faktura.pdf";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Først i næste runde: nogle browsere læser adressen efter klikket
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
