import { assignPositions, POSITION_NAMES } from "./positionNames";

const ips = (...last: number[]) => last.map((n) => ({ ip: `192.0.2.${n}` }));

describe("assignPositions", () => {
  it("goes by address, not by selection or text order", () => {
    const out = assignPositions(ips(10, 9, 100));
    expect(out.map((o) => [o.device.ip, o.position])).toEqual([
      ["192.0.2.9", "Trolley Water Side"],
      ["192.0.2.10", "Trolley Land Side"],
      ["192.0.2.100", "Bellow Operator Cabin"],
    ]);
  });

  it("names the 16th camera Lashing Platform Right and leaves the rest alone", () => {
    const out = assignPositions(ips(...Array.from({ length: 18 }, (_, i) => i + 1)));
    expect(POSITION_NAMES).toHaveLength(16);
    expect(out[15]!.position).toBe("Lashing Platform Right");
    expect(out.slice(16).map((o) => o.position)).toEqual([null, null]);
  });
});
