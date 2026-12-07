import fipsData from "../data/fips.json";

export interface FipsRecord {
  state: string;
  stateName: string;
  county: string;
}

export function lookupFips(fips: string): FipsRecord | null {
  const padded = fips.padStart(5, "0");
  return (fipsData as Record<string, FipsRecord>)[padded] ?? null;
}

export function lookupByState(stateCode: string): Record<string, FipsRecord> {
  const upper = stateCode.toUpperCase();
  return Object.fromEntries(
    Object.entries(fipsData as Record<string, FipsRecord>).filter(
      ([, record]) => record.state === upper,
    ),
  );
}

export function isValidFips(fips: string): boolean {
  return /^\d{5}$/.test(fips.padStart(5, "0")) && fips.padStart(5, "0") in fipsData;
}

export function stateFipsPrefix(stateCode: string): string[] {
  return Object.keys(lookupByState(stateCode));
}
