/** Java checks UTF-16 length before the MySQL 5.7 VARCHAR constraints. */
const label = (value: string, limit: number): string =>
  value.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');

export function registrationLabels(name: string, hostName: string, instanceLabel: string) {
  return { name: label(name, 100), hostName: label(hostName, 255), instanceLabel: label(instanceLabel, 64) };
}
