import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import i18n from "./i18n";
import { ApiError } from "./api/client";

const api = vi.fn();
const signIn = vi.fn(async () => {});
vi.mock("./api/client", async (orig) => ({ ...(await orig<typeof import("./api/client")>()), api: (...a: unknown[]) => api(...a) }));
vi.mock("./auth/msal", () => ({ signIn: () => signIn(), signOut: vi.fn(async () => {}) }));

const { App, START_MAX_TRIES, START_RETRY_MS, startFailure } = await import("./App");

function start() {
  return render(
    <MemoryRouter>
      <App initialAccount="vigen@medilis.ai" />
    </MemoryRouter>,
  );
}
const flush = () => act(async () => {});

afterEach(() => {
  api.mockReset();
  vi.useRealTimers();
});

describe("starting the Studio", () => {
  it("names each failure by what the person can do", () => {
    expect(startFailure(new ApiError(401, "error", "invalid token"))).toBe("expired");
    expect(startFailure(new ApiError(403, "error", "no access"))).toBe("noAccess");
    expect(startFailure(new ApiError(503, "starting", "x"))).toBe("starting");
    expect(startFailure(new ApiError(500, "internal", "Something went wrong"))).toBe("starting");
    expect(startFailure(new TypeError("Failed to fetch"))).toBe("starting");
    expect(startFailure(Object.assign(new Error("x"), { name: "InteractionRequiredAuthError" }))).toBe("redirecting");
    expect(startFailure(new ApiError(400, "bad", "x"))).toBe("failed");
  });

  it("an expired session asks to sign in again, not 'Something went wrong'", async () => {
    await i18n.changeLanguage("en");
    api.mockRejectedValue(new ApiError(401, "error", "invalid token: JWTExpired"));
    start();
    await flush();
    expect(screen.getByRole("heading", { name: "Your session has expired" })).toBeInTheDocument();
    expect(screen.queryByText(/Something went wrong|JWTExpired/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(signIn).toHaveBeenCalled();
  });

  it("waits while the Studio wakes up, then opens by itself", async () => {
    await i18n.changeLanguage("en");
    vi.useFakeTimers();
    api
      .mockRejectedValueOnce(new ApiError(503, "starting", "x"))
      .mockRejectedValueOnce(new ApiError(503, "starting", "x"))
      .mockResolvedValue({ user: { id: "u", tenantId: "t", email: "v@m.ai", displayName: "Vigen S (Admin)", role: "author" } });
    start();
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Starting the Studio");
    await act(async () => vi.advanceTimersByTime(START_RETRY_MS));
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Starting the Studio");
    await act(async () => vi.advanceTimersByTime(START_RETRY_MS));
    await flush();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: /Account: Vigen S/ })).toBeInTheDocument();
    expect(api).toHaveBeenCalledTimes(3);
  });

  it("stops after about two minutes and offers Try again", async () => {
    await i18n.changeLanguage("en");
    vi.useFakeTimers();
    api.mockRejectedValue(new TypeError("Failed to fetch"));
    start();
    await flush();
    for (let i = 0; i < START_MAX_TRIES; i++) {
      await act(async () => vi.advanceTimersByTime(START_RETRY_MS));
      await flush();
    }
    expect(screen.getByRole("heading", { name: "The Studio couldn't load" })).toBeInTheDocument();
    const calls = api.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(api.mock.calls.length).toBe(calls + 1);
  });
});
