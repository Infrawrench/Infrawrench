import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  visible: false,
  listeners: new Set<() => void>(),
  accept: vi.fn(),
  decline: vi.fn(),
}));

vi.mock("@infrawrench/analytics", () => ({
  acceptAnalytics: () => mocks.accept(),
  declineAnalytics: () => mocks.decline(),
  consentPromptVisible: () => mocks.visible,
  subscribeConsentPrompt: (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => {
      mocks.listeners.delete(listener);
    };
  },
}));

import { AnalyticsConsent } from "../AnalyticsConsent";

afterEach(() => {
  cleanup();
  mocks.visible = false;
  mocks.listeners.clear();
  mocks.accept.mockClear();
  mocks.decline.mockClear();
});

describe("AnalyticsConsent", () => {
  it("renders nothing while the prompt is hidden", () => {
    mocks.visible = false;
    const { container } = render(<AnalyticsConsent />);
    expect(container.innerHTML).toBe("");
  });

  it("renders the banner with equal-weight Decline and Accept controls and a privacy link", () => {
    mocks.visible = true;
    render(<AnalyticsConsent />);

    const region = screen.getByRole("region", { name: "Cookie preferences" });
    expect(region).toBeTruthy();

    const privacy = screen.getByRole("link", { name: "Privacy policy" });
    expect(privacy.getAttribute("href")).toBe("https://infrawrench.com/privacy#telemetry");

    const decline = screen.getByRole("button", { name: "Decline" });
    const accept = screen.getByRole("button", { name: "Accept" });
    expect(decline.className).toBe(accept.className);

    fireEvent.click(decline);
    expect(mocks.decline).toHaveBeenCalledTimes(1);

    fireEvent.click(accept);
    expect(mocks.accept).toHaveBeenCalledTimes(1);
  });
});
