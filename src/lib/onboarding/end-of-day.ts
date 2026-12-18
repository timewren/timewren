// Only the signup hook writes null. Missing rows and historical false values
// stay off. Explicit choices survive the end of the onboarding period.
export const REMINDER_PERIOD_MS = 14 * 86_400_000;

export function endOfDayEnabled(
  choice: boolean | null | undefined,
  createdAt: Date,
  now = new Date(),
) {
  if (choice !== null) return choice === true;
  const age = now.getTime() - new Date(createdAt).getTime();
  return age >= 0 && age < REMINDER_PERIOD_MS;
}
