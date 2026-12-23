/**
 * "Cloud vs. self-hosted" (forsiden og /pricing). Teksten har rækkerne som
 * [etiket, selvhost, cloud]; Cloud vises i første kolonne. Ét sted, så de to
 * sider ikke kan give forskellige svar.
 */
export function CloudSelfHostedTable({
  caption,
  cloud,
  cloudStatus,
  selfHosted,
  rows,
}: {
  caption: string;
  cloud: string;
  /** Lille status under Cloud-overskriften (kun forsiden). */
  cloudStatus?: string;
  selfHosted: string;
  rows: readonly (readonly [string, string, string])[];
}) {
  return (
    <div className="table-scroll">
      <table className="compare">
        <caption>{caption}</caption>
        <thead>
          <tr>
            <td />
            <th scope="col">
              {cloud}
              {cloudStatus && <span className="status">{cloudStatus}</span>}
            </th>
            <th scope="col">{selfHosted}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, self, cloudValue]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{cloudValue}</td>
              <td>{self}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
