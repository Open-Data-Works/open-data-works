/** "BIRMINGHAM CITY" → "Birmingham City"; a name that already has lower case is left alone. */
export function displayName(name: string): string {
  if (/[a-z]/.test(name)) return name;
  return name
    .toLowerCase()
    .replace(/(^|[\s'-])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase())
    .replace(/(?<=\S) Of /g, " of ");
}
