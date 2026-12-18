"use client";

import { useEffect, useState } from "react";
import { TimewrenBillingPanel } from "@/components/subscription/TimewrenBillingPanel";
import { Modal } from "@/components/ui/Modal";
import { trpc } from "@/providers/trpc-provider";

export function DeferredTimewrenPlans({
  createdAt,
  preferredTier,
  initialInterval,
}: {
  createdAt: Date;
  preferredTier?: string;
  initialInterval?: "year";
}) {
  const deadline = new Date(createdAt).getTime() + 3 * 86_400_000;
  const [due, setDue] = useState(() => Date.now() >= deadline);
  useEffect(() => {
    if (due || !Number.isFinite(deadline)) return;
    const timeout = setTimeout(
      () => setDue(true),
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [deadline, due]);
  const { data: hasEntry } = trpc.onboarding.hasPersonalTime.useQuery(
    undefined,
    { enabled: !due },
  );
  const utils = trpc.useUtils();
  const dismiss = trpc.user.dismissBanner.useMutation();
  const [closed, setClosed] = useState(false);
  if (closed || (!due && !hasEntry)) return null;

  const close = async () => {
    setClosed(true);
    await dismiss.mutateAsync({ key: "timewren-plans" });
    await utils.user.getProfile.invalidate();
  };
  // A failed preference write must not trap a Free user in the dialog.
  const continueFree = () => void close().catch(() => undefined);
  return (
    <Modal
      isOpen
      onClose={continueFree}
      size="full"
      closeOnOverlayClick={false}
    >
      <TimewrenBillingPanel
        preferredTier={preferredTier}
        initialInterval={initialInterval}
        afterCheckoutCreated={close}
        onContinueFree={continueFree}
      />
    </Modal>
  );
}
