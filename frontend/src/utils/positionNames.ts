import type { DiscoveredDevice } from "../api/discovery";

/** Camera positions on a crane, in address order: the lowest IP is the first. */
export const POSITION_NAMES = [
  "Trolley Water Side",
  "Trolley Land Side",
  "Bellow Operator Cabin",
  "Boomtip",
  "A Frame",
  "Backreach via MidSpan",
  "Backreach Overview",
  "Girder Beam WS Left",
  "Girder Beam WS Right",
  "Gantry WS Left",
  "Gantry WS Right",
  "Sill Beam WS Center Truck Lane",
  "Sill Beam LS Center Truck Lane",
  "Sill Beam LS Hatch Cover",
  "Lashing Platform Left",
  "Lashing Platform Right",
] as const;

/** Sort key for an IPv4 address, so .9 comes before .10. */
export function ipKey(ip: string): number {
  return ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
}

/** Devices in address order with their position; `null` once the list runs out. */
export function assignPositions<T extends Pick<DiscoveredDevice, "ip">>(devices: T[]) {
  return [...devices]
    .sort((a, b) => ipKey(a.ip) - ipKey(b.ip))
    .map((device, i) => ({ device, position: POSITION_NAMES[i] ?? null }));
}
