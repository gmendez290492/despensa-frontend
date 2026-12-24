import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type LogoutOptions = { onSettled?: (data: unknown, error: unknown) => void };
const mutate = vi.fn<(variables: unknown, options?: LogoutOptions) => void>();
const replace = vi.fn();
const refresh = vi.fn();
let isPending = false;

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh }) }));
vi.mock("@/features/auth/client", () => ({
  useLogoutMutation: () => ({ mutate, isPending }),
}));

const { LogoutButton } = await import("@/features/auth/components/logout-button");

beforeEach(() => {
  mutate.mockReset();
  replace.mockReset();
  refresh.mockReset();
  isPending = false;
});

describe("LogoutButton", () => {
  it("cierra sesión directamente y navega a /login al completarse", () => {
    mutate.mockImplementation((_variables, options) => options?.onSettled?.(undefined, null));
    render(<LogoutButton />);
    fireEvent.click(screen.getByRole("button", { name: "Cerrar sesión" }));

    expect(mutate).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith("/login");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("ignora pulsaciones mientras el cierre de sesión está en curso", () => {
    isPending = true;
    render(<LogoutButton />);
    const button = screen.getByRole("button", { name: "Cerrando sesión…" });
    expect(button).toHaveAttribute("aria-busy", "true");
    fireEvent.click(button);
    expect(mutate).not.toHaveBeenCalled();
  });
});
