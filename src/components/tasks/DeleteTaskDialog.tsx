"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/ui/Modal";

/** Keeps a double click on "Continue" from also confirming the second step */
export const SECOND_STEP_DELAY_MS = 500;

interface DeleteTaskDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: ReactNode;
  isLoading?: boolean;
}

/**
 * Asks twice before tasks are deleted: first the question itself, then a step
 * that says what is lost and that it cannot be undone.
 */
export function DeleteTaskDialog({ isOpen, ...props }: DeleteTaskDialogProps) {
  // Mounted per opening, so it always starts at the first step
  return isOpen ? <Steps {...props} /> : null;
}

function Steps({
  onClose,
  onConfirm,
  title,
  description,
  isLoading,
}: Omit<DeleteTaskDialogProps, "isOpen">) {
  const t = useTranslations("tasks");
  const [isSecondStep, setIsSecondStep] = useState(false);
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    if (!isSecondStep) return;
    const timer = setTimeout(() => setIsReady(true), SECOND_STEP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isSecondStep]);

  // The keys make the second step a new dialog: focus moves to Cancel, and
  // screen readers announce the new title and text.
  return isSecondStep ? (
    <ConfirmDialog
      key="second"
      isOpen
      onClose={onClose}
      onConfirm={onConfirm}
      title={t("deleteDialog.title")}
      description={t("deleteDialog.description")}
      confirmLabel={t("deleteDialog.confirm")}
      variant="danger"
      isLoading={isLoading}
      confirmDisabled={!isReady}
    />
  ) : (
    <ConfirmDialog
      key="first"
      isOpen
      onClose={onClose}
      onConfirm={() => setIsSecondStep(true)}
      title={title}
      description={description}
      confirmLabel={t("deleteDialog.continue")}
      variant="warning"
    />
  );
}
