"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { MIN_CLIENT_NAME_LENGTH } from "@/lib/clients/name-rules";
import { trpc } from "@/providers/trpc-provider";

// Delt med kundevælgerne, så de aldrig tilbyder et navn, hooken afviser
export { MIN_CLIENT_NAME_LENGTH };

/**
 * Opret en kunde med kun et navn, der hvor brugeren står (kundevælgeren,
 * gem-dialogen, Hjems promptfelt). Resten (timepris, CVR, adresse) kan
 * udfyldes senere på kunden. Returnerer den nye kundes id, eller null hvis
 * oprettelsen fejlede (fx Gratis-grænsen); fejlen vises som toast.
 */
export function useInlineClientCreate() {
  // Kun i appen (med next-intl-udbyder), i modsætning til selve primitiverne
  const tUi = useTranslations("ui");
  const utils = trpc.useUtils();
  const create = trpc.clients.create.useMutation();
  const [isCreating, setIsCreating] = useState(false);
  // Synkron lås: state når ikke at opdatere mellem to hurtige Enter, og
  // clients.create har intet navnetjek, så to kald gav to ens kunder
  const busy = useRef(false);

  const createClient = async (rawName: string): Promise<string | null> => {
    const name = rawName.trim();
    if (name.length < MIN_CLIENT_NAME_LENGTH || busy.current) return null;
    busy.current = true;
    setIsCreating(true);
    try {
      const client = await create.mutateAsync({ name });
      await utils.clients.list.invalidate();
      toast.success(tUi("client.created", { name: client.name }));
      return client.id;
    } catch (error) {
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : tUi("client.createFailed"),
      );
      return null;
    } finally {
      busy.current = false;
      setIsCreating(false);
    }
  };

  return { createClient, isCreating };
}
