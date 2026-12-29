import { type NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { loadAvatar } from "@/lib/avatar/load-avatar";
import { visibleAvatar } from "@/lib/avatar/visible-avatar";
import { db } from "@/lib/db";

/**
 * En brugers profilbillede, hentet af serveren (avatarSrc giver adressen).
 *
 * Billedadressen slås op ud fra bruger-id'et og tages aldrig fra kaldet. Alle
 * afvisninger og fejl giver samme 404, så svaret ikke afslører, om brugeren
 * findes.
 */
const notFound = () =>
  new NextResponse(null, {
    status: 404,
    headers: { "Cache-Control": "private, no-store" },
  });

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers });
    const viewerId = session?.user?.id;
    if (!viewerId) return notFound();

    const { id } = await params;
    const image = await visibleAvatar(db, viewerId, id);
    const avatar = image ? await loadAvatar(image) : null;
    if (!avatar) return notFound();

    return new NextResponse(new Uint8Array(avatar.data), {
      headers: {
        "Content-Type": avatar.mime,
        "Content-Disposition": "inline",
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("[Avatar] Could not load a profile picture:", error);
    return notFound();
  }
}
