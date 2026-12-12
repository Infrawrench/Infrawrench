import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MigrateModal, USER_MIGRATION_PROMPT, orgMigrationPrompt } from "../MigrateModal";

vi.mock("../../../components/AppLink", () => ({
  AppLink: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    onClick?: () => void;
    className?: string;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

afterEach(cleanup);

describe("MigrateModal", () => {
  it("renders both prompts and updates the org prompt as the input changes", () => {
    const onClose = vi.fn();
    render(<MigrateModal open onClose={onClose} />);

    expect(
      screen.getByText(
        "Migrate the repositories on my-org org on github (including CI) over to ombud.io (read their /auth.md for info on how to make a temporary org).",
      ),
    ).toBeTruthy();
    expect(screen.getByText(USER_MIGRATION_PROMPT)).toBeTruthy();

    const input = screen.getByLabelText("GitHub organisation name");
    fireEvent.change(input, { target: { value: "acme" } });
    expect(screen.getByText(orgMigrationPrompt("acme"))).toBeTruthy();
    expect(orgMigrationPrompt("acme")).toBe(
      "Migrate the repositories on acme org on github (including CI) over to ombud.io (read their /auth.md for info on how to make a temporary org).",
    );

    fireEvent.change(input, { target: { value: "   " } });
    expect(orgMigrationPrompt("   ")).toBe(
      "Migrate the repositories on x org on github (including CI) over to ombud.io (read their /auth.md for info on how to make a temporary org).",
    );
  });

  it("closes on Escape and close button click", () => {
    const onClose = vi.fn();
    render(<MigrateModal open onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText("Close migration prompts"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
