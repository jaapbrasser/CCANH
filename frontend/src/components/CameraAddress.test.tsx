import { fireEvent, render, screen } from "@testing-library/react";
import { CameraAddress } from "./CameraAddress";
import { cameraUrl } from "./cameraUrl";

describe("CameraAddress", () => {
  it("builds the camera's own URL with its scheme and port", () => {
    expect(cameraUrl({ scheme: "https", host: "192.0.2.10", port: 443 })).toBe("https://192.0.2.10:443/");
    expect(cameraUrl({ scheme: "http", host: "cam-1.example", port: 8080 })).toBe("http://cam-1.example:8080/");
    expect(cameraUrl({ scheme: "http", host: "2001:db8::5", port: 80 })).toBe("http://[2001:db8::5]:80/");
  });

  it("opens in a new tab without leaking the opener and stops the click", () => {
    const parent = vi.fn();
    render(
      <div onClick={parent}>
        <CameraAddress camera={{ scheme: "http", host: "192.0.2.10", port: 80 }} />
      </div>,
    );
    const link = screen.getByRole("link", { name: "192.0.2.10:80" });
    expect(link).toHaveAttribute("href", "http://192.0.2.10:80/");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    fireEvent.click(link);
    expect(parent).not.toHaveBeenCalled();
  });

  it("can show the full URL or only the host", () => {
    render(
      <>
        <CameraAddress camera={{ scheme: "https", host: "192.0.2.11", port: 443 }} show="url" />
        <CameraAddress camera={{ scheme: "https", host: "192.0.2.12", port: 443 }} show="host" />
      </>,
    );
    expect(screen.getByRole("link", { name: "https://192.0.2.11:443" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "192.0.2.12" })).toHaveAttribute("href", "https://192.0.2.12:443/");
  });
});
