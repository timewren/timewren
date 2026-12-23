import { z } from "zod";

/** Signaturfeltets koordinatsystem (SignaturePad tegner i en 600×200-viewBox). */
export const SIGNATURE_WIDTH = 600;
export const SIGNATURE_HEIGHT = 200;

/**
 * Præcis det format, SignaturePad skriver (strokesToPath): "M x y", fulgt af
 * " M x y" eller " L x y", med hele tal og ét mellemrum som eneste
 * skilletegn. Kommaer, dobbelte mellemrum, decimaler og alt andet afvises, så
 * serveren aldrig gemmer en sti, som en browser læser anderledes end vi gør.
 */
export const SIGNATURE_PATH_FORMAT =
  /^M \d{1,3} \d{1,3}(?: [ML] \d{1,3} \d{1,3})*$/;

/**
 * Samlet længde af de synlige linjestykker i stidata i SignaturePads format
 * (SIGNATURE_PATH_FORMAT) med kun punkter inde i feltet. Alt andet (andre
 * skilletegn, relative kommandoer, L uden startpunkt, punkter uden for
 * feltet, ufuldstændige par) giver 0, så det aldrig kan gemmes som en
 * underskrift. Et M uden L, eller et L til samme punkt, tegner intet.
 */
export function visibleStrokeLength(path: string): number {
  if (!SIGNATURE_PATH_FORMAT.test(path)) return 0;
  const tokens = path.split(" ");
  let length = 0;
  let current: [number, number] | null = null;
  for (let i = 0; i < tokens.length; i += 3) {
    const cmd = tokens[i];
    const xs = tokens[i + 1];
    const ys = tokens[i + 2];
    const x = Number(xs);
    const y = Number(ys);
    if (x > SIGNATURE_WIDTH || y > SIGNATURE_HEIGHT) return 0;
    if (cmd === "L" && current) {
      length += Math.hypot(x - current[0], y - current[1]);
    }
    current = [x, y];
  }
  return length;
}

/** Mindste synlige streg (i signaturfeltets 600×200-koordinater). */
export const MIN_SIGNATURE_LENGTH = 10;

/**
 * Kundens underskrift på en timeseddel: SVG-stidata fra signaturfeltet
 * (SignaturePad) i præcis dets format (SIGNATURE_PATH_FORMAT): M/L, hele tal
 * og enkelte mellemrum. Tegnes igen som `<path d=…>`, så en underskrift
 * aldrig kan bære markup eller scripts. Den skal indeholde mindst én synlig
 * streg inde i feltet, så et tomt felt, et par tryk eller en streg uden for
 * feltet aldrig gemmes som en godkendelse.
 */
export const signatureSchema = z
  .string()
  .min(10)
  .max(60_000)
  .regex(SIGNATURE_PATH_FORMAT)
  .refine((v) => visibleStrokeLength(v) >= MIN_SIGNATURE_LENGTH, {
    message: "signature_empty",
  });

export const signerNameSchema = z.string().trim().min(2).max(200);
