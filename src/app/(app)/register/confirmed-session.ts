/**
 * "Tjek din indbakke" fortsætter selv, når bekræftelseslinket er klikket i
 * samme browser. Det må kun ske for den konto, der lige er oprettet, og når
 * adressen faktisk er bekræftet: logger en anden konto ind i en anden fane,
 * bliver tilmeldingen stående.
 */
export function confirmsSignup(
  session:
    | { user?: { email?: string | null; emailVerified?: boolean | null } }
    | null
    | undefined,
  sentTo: string,
): boolean {
  const user = session?.user;
  if (!user?.email || user.emailVerified !== true) return false;
  return user.email.trim().toLowerCase() === sentTo.trim().toLowerCase();
}
