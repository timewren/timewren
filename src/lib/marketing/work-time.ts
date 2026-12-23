export function elapsedMinutes(startTime: string, endTime: string) {
  const parseMinutes = (time: string) => {
    const [h, m] = time.split(":").map(Number);
    return h * 60 + m;
  };

  const startMinutes = parseMinutes(startTime);
  const endMinutes = parseMinutes(endTime);
  const totalMinutesRaw =
    endMinutes >= startMinutes
      ? endMinutes - startMinutes
      : 24 * 60 - startMinutes + endMinutes; // overnight
  return totalMinutesRaw;
}
export function freelanceRate(
  monthlyIncome: number,
  monthlyExpenses: number,
  hoursPerWeek: number,
  vacationWeeks: number,
  billablePercent: number,
) {
  const workWeeksPerYear = 52 - vacationWeeks;
  const totalHoursPerYear = hoursPerWeek * workWeeksPerYear;
  const billableHoursPerYear = totalHoursPerYear * (billablePercent / 100);
  const yearlyNeed = (monthlyIncome + monthlyExpenses) * 12;
  const hourlyRateExMoms =
    billableHoursPerYear > 0 ? yearlyNeed / billableHoursPerYear : 0;
  return {
    workWeeksPerYear,
    totalHoursPerYear,
    billableHoursPerYear,
    yearlyNeed,
    hourlyRateExMoms,
  };
}
