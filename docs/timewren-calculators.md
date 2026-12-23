# TimeWren calculators

The public [English](https://timewren.com/calculators), [German](https://timewren.com/de/calculators) and [Spanish](https://timewren.com/es/calculators) tools run in the browser. No account is required. Use one currency for all amounts. Pay estimates exclude taxes.

- **Work hours** accepts a single shift or seven days. Enter overnight shifts on the day they start. An earlier end time means the following day. Equal times mean zero. Enter unpaid breaks in whole minutes. Pay uses total minutes before rounding.
- **Hourly rate** spreads annual target income and expenses across billable hours (1–100% of available time). Set the length of a billable day to see a day rate.
- **Hourly wage** converts gross pay using 52 weeks per year and 12 months.
- **Overtime** uses one threshold and premium per calculation. Check the rules that apply to your agreement.
- **Billable hours** values the gap between worked and billed hours at the selected rate. This is an estimate of potential value.
- **Timesheet template** exports a blank or filled week. CSV contains decimal hours with locale-specific separators. XLSX includes formulas for daily and weekly hours. ExcelJS loads only when requested.

Sharing creates a URL fragment containing the calculator fields. Page anchors such as the skip link leave the form unchanged. Only the exact period codes 0 (hourly), 1 (monthly) and 2 (annual) are accepted. The browser keeps the fragment out of HTTP requests. Anyone with the link can read the values, including pay. Avoid sharing confidential figures. The Cloud link carries only the tool slug as `kilde`. The existing marketing listener records `calculator_cta_click` with that slug and the signup flow recognizes it on completion.
