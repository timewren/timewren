/**
 * Må systemet selv opsige ekstra pladser hos Alunta? En opsigelse kan ikke
 * fortrydes ved at gå tilbage til en ældre version, så der er med vilje ingen
 * standardværdi: alt andet end præcis "true" betyder nej. Kundens egne valg og
 * et køb, der lige er betalt og erstatter pladser, er ikke omfattet.
 */
export function automaticSeatStopsEnabled(): boolean {
  return process.env.AUTOMATIC_SEAT_STOPS === "true";
}
