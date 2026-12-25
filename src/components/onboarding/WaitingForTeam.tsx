"use client";

import { Building2, Clock } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useRef, useState } from "react";
import { BrandLogo as Logo } from "@/components/BrandContext";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { SIGN_IN_AGAIN_CODE } from "@/lib/auth/sign-in-again";
import { authClient } from "@/lib/auth-client";
import { SEAT_LIMIT_CODE } from "@/lib/billing/seat-limit";
import { switchActiveOrganization } from "@/lib/org-switch";

interface WaitingForTeamProps {
  /**
   * Åbne invitationer til brugerens egen adresse (getOpenInvitations).
   * Udeladt: de kunne ikke hentes.
   */
  invitations?: {
    invitationId: string;
    organizationName: string;
    hasSeat: boolean;
  }[];
  /** Adressen er ikke bekræftet, så en invitation til den vises ikke. */
  confirmEmail?: boolean;
  onSignOut: () => void;
  /** Invitationerne er ændret eller mangler: hent brugerens situation på ny. */
  onChanged: () => void;
}

/**
 * Dashboardet for en bruger uden organisation: teamet er fuldt, eller der er
 * ingen invitation. Brugeren bliver kun medlem eller får et arbejdsområde ved
 * selv at vælge det her, eller som medlem ved næste login
 * (auth/invited-signup.ts).
 */
export function WaitingForTeam({
  invitations: loaded,
  confirmEmail,
  onSignOut,
  onChanged,
}: WaitingForTeamProps) {
  const t = useTranslations("auth.invitation.waiting");
  const format = useFormatter();
  const [busy, setBusy] = useState<"join" | "create" | null>(null);
  const [message, setMessage] = useState("");
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  // Den samme i hvert forsøg, så et gentaget kald ikke opretter et til.
  const slug = useRef<string | null>(null);
  const [seatTaken, setSeatTaken] = useState(false);

  const invitations = loaded ?? [];
  const invited = invitations.length > 0;
  const ready = seatTaken
    ? []
    : invitations.filter((invitation) => invitation.hasSeat);
  const shown = ready.length > 0 ? ready : invitations;
  const org = format.list(
    shown.map((invitation) => invitation.organizationName),
    { type: "conjunction" },
  );

  const join = async () => {
    setBusy("join");
    setMessage("");
    let failed = false;
    try {
      for (const { invitationId } of shown) {
        const { data, error } = await authClient.organization.acceptInvitation({
          invitationId,
        });
        if (data) {
          await switchActiveOrganization(
            data.member.organizationId,
            "/dashboard",
          );
          return;
        }
        if (error?.code === "INVITATION_NOT_FOUND") {
          onChanged();
          return;
        }
        if (error?.code === SIGN_IN_AGAIN_CODE) {
          setMessage(error.message || t("failed"));
          return;
        }
        if (error?.code !== SEAT_LIMIT_CODE) failed = true;
      }
      if (!failed) setSeatTaken(true);
      setMessage(t(failed ? "failed" : "stillFull"));
    } catch {
      setMessage(t("failed"));
    } finally {
      setBusy(null);
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setBusy("create");
    setMessage("");
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
    slug.current ??= `${base || "workspace"}-${Math.random().toString(36).slice(2, 8)}`;
    const { data, error } = await authClient.organization
      .create({ name: name.trim(), slug: slug.current })
      .catch(() => ({ data: null, error: null }));
    // Findes det allerede, blev det oprettet i et forsøg, hvor svaret gik tabt.
    if (!data && error?.code !== "ORGANIZATION_ALREADY_EXISTS") {
      setMessage(t("createFailed"));
      setBusy(null);
      return;
    }
    // Arbejdsområdet findes og er aktivt fra oprettelsen. Knapperne er låst,
    // til dashboardet er hentet.
    try {
      if (!data) throw new Error("Workspace already exists");
      await switchActiveOrganization(data.id, "/dashboard");
    } catch {
      window.location.replace("/dashboard");
    }
  };

  const Icon = invited && ready.length === 0 ? Clock : Building2;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-8 bg-tt-flade px-4 py-8">
      <Logo size="lg" />
      <div className="w-full max-w-md rounded-lg bg-white p-6 text-center shadow-lg sm:p-8 dark:bg-gray-800">
        <Icon
          className="mx-auto h-12 w-12 text-brand-600 dark:text-brand-400"
          aria-hidden
        />
        <h1 className="mt-4 text-xl font-semibold text-gray-900 dark:text-white">
          {!loaded
            ? t("failed")
            : !invited
              ? t("noWorkspaceTitle")
              : ready.length > 0
                ? t("readyTitle")
                : t("fullTitle")}
        </h1>
        {loaded && (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {!invited
              ? t("noWorkspaceText")
              : ready.length > 0
                ? t("readyText", { org })
                : t("fullTextOrg", { org })}
          </p>
        )}
        {loaded && !invited && confirmEmail && (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {t("confirmEmail")}
          </p>
        )}
        <p
          role="status"
          className="mt-3 text-sm font-medium text-gray-900 empty:hidden dark:text-white"
        >
          {message}
        </p>
        <div className="mt-6 space-y-3">
          {!loaded && (
            <Button size="lg" fullWidth onClick={onChanged}>
              {t("retry")}
            </Button>
          )}
          {invited && (
            <Button
              size="lg"
              fullWidth
              isLoading={busy === "join"}
              disabled={busy !== null}
              onClick={() => void join()}
            >
              {ready.length > 0 ? t("join") : t("retry")}
            </Button>
          )}
          {loaded &&
            (naming ? (
              <form
                onSubmit={(event) => void create(event)}
                className="space-y-3 rounded-lg border border-tt-streg p-4 text-left"
              >
                <Input
                  id="workspace-name"
                  label={t("workspaceName")}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={100}
                  pattern=".*\S.*"
                  required
                  autoFocus
                />
                {invited && (
                  <p className="text-sm text-gray-600 dark:text-gray-400">
                    {t("createOwnHint")}
                  </p>
                )}
                <Button
                  type="submit"
                  variant="secondary"
                  size="lg"
                  fullWidth
                  isLoading={busy === "create"}
                  disabled={busy !== null}
                >
                  {t("create")}
                </Button>
              </form>
            ) : (
              <Button
                variant={invited ? "outline" : "primary"}
                size="lg"
                fullWidth
                disabled={busy !== null}
                onClick={() => setNaming(true)}
              >
                {t("createOwn")}
              </Button>
            ))}
          <Button variant="ghost" size="lg" fullWidth onClick={onSignOut}>
            {t("signOut")}
          </Button>
        </div>
      </div>
    </main>
  );
}
