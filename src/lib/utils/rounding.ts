export type RoundingMethod = "up" | "nearest" | "down";

export interface RoundingConfig {
  enabled: boolean;
  minutes: number;
  method: RoundingMethod;
}

interface RoundingFields {
  roundingEnabled: boolean | null;
  roundingMinutes: number | null;
  roundingMethod: string | null;
}

/**
 * Resolve rounding config from the hierarchy: project → client → user.
 * Returns null if no level has rounding configured.
 */
export function resolveRoundingConfig(
  user: RoundingFields,
  client: RoundingFields,
  project: RoundingFields,
): RoundingConfig | null {
  // Project overrides all
  if (project.roundingEnabled != null) {
    return {
      enabled: project.roundingEnabled,
      minutes: project.roundingMinutes ?? 15,
      method: (project.roundingMethod as RoundingMethod) ?? "up",
    };
  }

  // Client overrides user
  if (client.roundingEnabled != null) {
    return {
      enabled: client.roundingEnabled,
      minutes: client.roundingMinutes ?? 15,
      method: (client.roundingMethod as RoundingMethod) ?? "up",
    };
  }

  // User global
  if (user.roundingEnabled != null) {
    return {
      enabled: user.roundingEnabled,
      minutes: user.roundingMinutes ?? 15,
      method: (user.roundingMethod as RoundingMethod) ?? "up",
    };
  }

  return null;
}

/** Half a hundredth of an hour, in minutes (plus float slack). */
export const STORED_MINUTE_TOLERANCE = 0.3 + 1e-9;

/**
 * Minutes from an hours value, snapped back to the whole minute it was saved
 * from. `time_entries.hours` keeps two decimals, so 10 min is stored as 0.17 h
 * (10.2 min) and 20 min as 0.33 h (19.8 min). Without the snap, "up to 10 min"
 * bills 10 minutes as 20 and "down to 10 min" bills 20 minutes as 10. A whole
 * minute is never more than 0.3 min (half a hundredth of an hour) away from its
 * stored value; anything further off is kept as it is.
 */
export function storedMinutes(hours: number): number {
  const minutes = hours * 60;
  const whole = Math.round(minutes);
  return Math.abs(minutes - whole) <= STORED_MINUTE_TOLERANCE ? whole : minutes;
}

/**
 * Round hours according to config.
 * Returns original value if config is null or disabled.
 */
export function roundHours(
  hours: number,
  config: RoundingConfig | null,
): number {
  if (!config?.enabled) return hours;

  const totalMinutes = storedMinutes(hours);
  const interval = config.minutes;

  switch (config.method) {
    case "up":
      return (Math.ceil(totalMinutes / interval) * interval) / 60;
    case "down":
      return (Math.floor(totalMinutes / interval) * interval) / 60;
    case "nearest":
      return (Math.round(totalMinutes / interval) * interval) / 60;
    default:
      return hours;
  }
}
