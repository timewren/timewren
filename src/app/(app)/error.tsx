"use client";

import { RouteError } from "@/components/dashboard-route/RouteError";

/** Portal, login, registrering, delte rapporter og admin: fejlen holdes inde i layoutet. */
export default function AppError(props: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <RouteError {...props} neutral />;
}
