import type { Port, Profile } from "./api/hardware";
export interface Row {
  native: string;
  trunk: boolean;
  tags: string;
}
export function editRows(p: Profile) {
  return p.ports.map((port) => ({
    native: String(port.native),
    trunk: port.tags.length > 0,
    tags: port.tags.join(", "),
  }));
}
export function readRow(r: Row, idx: number): Port | null {
  const valid = (s: string) => /^[1-9][0-9]{0,3}$/.test(s) && Number(s) <= 4094;
  if (
    !valid(r.native) ||
    ((idx === 4 || (idx === 5 && r.trunk)) && r.native !== "1")
  )
    return null;
  const tags = r.trunk ? r.tags.split(",").map((v) => v.trim()) : [];
  if (
    tags.length > 32 ||
    tags.some((v) => !valid(v) || v === r.native) ||
    new Set(tags).size !== tags.length
  )
    return null;
  return { native: Number(r.native), tags: tags.map(Number) };
}
export function flatProfile(): Profile {
  return {
    enabled: false,
    ports: Array.from({ length: 6 }, () => ({ native: 1, tags: [] })),
  };
}
